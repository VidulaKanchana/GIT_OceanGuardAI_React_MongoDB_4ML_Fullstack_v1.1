"""
Component 2 — Fish Abundance Location Mapping & PFZ (Pasan)
Backend Prediction Service (Offline-first using Copernicus ocean dataset + XGBoost .joblib)

Given:
  - boat_type: "IMUL" | "DAY-B" | "OFRP" | "MTRB"
  - lat, lon or harbour_name (user location or home harbour)
  - date: optional ISO date string (YYYY-MM-DD)

Returns:
  - boat reachability limits (max_range_km, depth range)
  - summary counts of High / Medium / Low zones in reachable area
  - top_zones: top 12 recommended PFZ coordinates with distance, depth, SST, Chl-a, current, confidence %
  - map_zones: up to 80 sampled zones for plotting on the Sri Lanka fishing grounds map
"""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd


ROOT_DIR = Path(__file__).resolve().parents[2]
C2_DIR = ROOT_DIR / "component_2_fish_abundance"
MODEL_PATH = C2_DIR / "saved_models" / "component2_pfz_model.joblib"
DATA_PATH = C2_DIR / "data" / "processed" / "pfz_colab_ready.parquet"
RULES_PATH = C2_DIR / "data" / "processed" / "boat_zone_rules.json"
HARBOURS_PATH = C2_DIR / "data" / "raw" / "habour.json"

EARTH_RADIUS_KM = 6371.0


def haversine_km(lat1: float, lon1: float, lat2: np.ndarray, lon2: np.ndarray) -> np.ndarray:
    lat1_r, lon1_r = np.radians(lat1), np.radians(lon1)
    lat2_r, lon2_r = np.radians(lat2), np.radians(lon2)
    dlat = lat2_r - lat1_r
    dlon = lon2_r - lon1_r
    a = np.sin(dlat / 2.0) ** 2 + np.cos(lat1_r) * np.cos(lat2_r) * np.sin(dlon / 2.0) ** 2
    return EARTH_RADIUS_KM * 2.0 * np.arcsin(np.sqrt(np.clip(a, 0.0, 1.0)))


class PFZPredictor:
    def __init__(self) -> None:
        self.bundle = joblib.load(MODEL_PATH)
        self.model = self.bundle["model"]
        self.feature_columns: list[str] = self.bundle["feature_columns"]
        self.season_map: dict[str, int] = self.bundle["season_map"]
        self.label_map: dict[int, str] = {int(k): v for k, v in self.bundle["label_map"].items()}

        with open(RULES_PATH, "r", encoding="utf-8") as f:
            raw_rules = json.load(f)
        self.boat_rules = {r["code"]: r for r in raw_rules}

        with open(HARBOURS_PATH, "r", encoding="utf-8") as f:
            self.harbours = json.load(f)

        self.df = pd.read_parquet(DATA_PATH)
        self.df["time"] = pd.to_datetime(self.df["time"])
        self.df["season_id"] = self.df["monsoon_season"].map(self.season_map).fillna(0).astype("int8")
        # Latest snapshot index per grid cell for fast seasonal lookup
        self.latest_date = self.df["time"].max()

    def predict_zones(
        self,
        boat_type: str,
        lat: float | None = None,
        lon: float | None = None,
        harbour_name: str | None = None,
        date_str: str | None = None,
        top_k: int = 12,
    ) -> dict[str, Any]:
        boat_code = boat_type.upper()
        if boat_code not in self.boat_rules:
            raise ValueError(f"Unsupported boat_type '{boat_type}'. Must be one of {list(self.boat_rules.keys())}.")

        rule = self.boat_rules[boat_code]

        # Resolve start location
        resolved_harbour = None
        if (lat is None or lon is None) and harbour_name:
            match = next((h for h in self.harbours if h["name"].lower() == harbour_name.lower()), None)
            if match is None:
                match = next((h for h in self.harbours if harbour_name.lower() in h["name"].lower()), self.harbours[0])
            lat, lon = float(match["lat"]), float(match["lon"])
            resolved_harbour = match["name"]
        elif lat is None or lon is None:
            lat, lon = float(self.harbours[0]["lat"]), float(self.harbours[0]["lon"])
            resolved_harbour = self.harbours[0]["name"]

        if not resolved_harbour:
            h_lats = np.array([h["lat"] for h in self.harbours])
            h_lons = np.array([h["lon"] for h in self.harbours])
            idx = int(np.argmin(haversine_km(lat, lon, h_lats, h_lons)))
            resolved_harbour = self.harbours[idx]["name"]

        target_dt = datetime.fromisoformat(date_str[:10]) if date_str else datetime.now()
        target_month = target_dt.month

        # Select latest representative snapshot matching the target month (for fast offline speed)
        month_df = self.df[self.df["month"] == target_month]
        pool = month_df if len(month_df) > 0 else self.df
        day_df = (
            pool.sort_values("time")
            .groupby(["latitude", "longitude"], as_index=False)
            .tail(1)
            .copy()
        )

        # Compute distance from user's location / harbour
        day_df["distance_km"] = haversine_km(
            lat, lon, day_df["latitude"].to_numpy(), day_df["longitude"].to_numpy()
        )

        # Filter to reachable & depth-appropriate ocean zones for this boat type
        reachable = day_df[
            (day_df["distance_km"] <= rule["max_range_km"])
            & (day_df["deptho"] >= rule["min_depth_m"])
            & (day_df["deptho"] <= rule["max_depth_m"])
        ].copy()

        # Graceful fallback for very small near-shore boats if coarse grid has few coastal points
        range_relaxed = False
        if len(reachable) < 5:
            reachable = day_df.sort_values("distance_km").head(25).copy()
            range_relaxed = True

        # Batch XGBoost prediction across all candidate zones
        X = reachable[self.feature_columns]
        pred_ids = self.model.predict(X)
        probas = self.model.predict_proba(X)

        reachable["pred_id"] = pred_ids.astype(int)
        reachable["pfz_level"] = reachable["pred_id"].map(self.label_map)
        reachable["prob_low"] = np.round(probas[:, 0] * 100.0, 1)
        reachable["prob_medium"] = np.round(probas[:, 1] * 100.0, 1)
        reachable["prob_high"] = np.round(probas[:, 2] * 100.0, 1)
        reachable["confidence_pct"] = np.round(np.max(probas, axis=1) * 100.0, 1)
        # Composite rank: High-PFZ probability first, closer distance as tie-breaker
        reachable["rank_score"] = (
            reachable["prob_high"] * 1.0
            + reachable["prob_medium"] * 0.35
            - reachable["distance_km"] * 0.04
        )
        reachable = reachable.sort_values("rank_score", ascending=False).reset_index(drop=True)

        def to_zone_dict(r: pd.Series) -> dict[str, Any]:
            return {
                "lat": round(float(r["latitude"]), 4),
                "lon": round(float(r["longitude"]), 4),
                "distance_km": round(float(r["distance_km"]), 1),
                "depth_m": round(float(r["deptho"]), 0),
                "sst_c": round(float(r["thetao"]), 2),
                "chl_mg_m3": round(float(r["chl"]), 3),
                "current_speed_ms": round(float(r["current_speed_ms"]), 2),
                "pfz_level": str(r["pfz_level"]),
                "confidence_pct": float(r["confidence_pct"]),
                "prob_high": float(r["prob_high"]),
                "prob_medium": float(r["prob_medium"]),
                "prob_low": float(r["prob_low"]),
            }

        counts = reachable["pfz_level"].value_counts().to_dict()
        top_zones = [to_zone_dict(row) for _, row in reachable.head(top_k).iterrows()]
        map_sample = reachable.head(120) if len(reachable) <= 120 else reachable.sample(n=120, random_state=42)
        map_zones = [to_zone_dict(row) for _, row in map_sample.iterrows()]

        return {
            "boat_type": boat_code,
            "boat_name": rule["name"],
            "limits": {
                "max_range_km": rule["max_range_km"],
                "min_depth_m": rule["min_depth_m"],
                "max_depth_m": rule["max_depth_m"],
            },
            "origin": {
                "lat": round(lat, 4),
                "lon": round(lon, 4),
                "harbour": resolved_harbour,
            },
            "target_date": target_dt.strftime("%Y-%m-%d"),
            "range_relaxed": range_relaxed,
            "summary": {
                "total_zones": int(len(reachable)),
                "high_zones": int(counts.get("High", 0)),
                "medium_zones": int(counts.get("Medium", 0)),
                "low_zones": int(counts.get("Low", 0)),
            },
            "top_zones": top_zones,
            "map_zones": map_zones,
            "harbours": self.harbours,
            "model_info": {
                "model_name": self.bundle["model_name"],
                "accuracy": self.bundle["metrics"][self.bundle["model_name"]]["accuracy"],
                "macro_f1": self.bundle["best_macro_f1"],
            },
        }
