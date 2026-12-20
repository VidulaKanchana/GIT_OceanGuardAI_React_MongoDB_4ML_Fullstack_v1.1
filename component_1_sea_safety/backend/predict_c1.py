"""
Component 1 — Sea Safety & Boat Risk Prediction (Vidula)
Backend Prediction Service (Offline-first using ERA5 ocean grid + RandomForest .joblib)

Given 3 simple user inputs:
  - boat_type: "IMUL" | "DAY-B" | "OFRP" | "MTRB"
  - lat, lon: float (live GPS or selected harbour coordinates)
  - timestamp: optional ISO string (defaults to current time / matching seasonal hour)

Builds all 40 features expected by `component1_sea_safety_model.joblib` and returns:
  - risk_level: "Safe" | "Caution" | "Dangerous"
  - risk_code: 0 | 1 | 2
  - probabilities: {Safe, Caution, Dangerous} (0–100%)
  - weather: wind_gust_kmh, swh_est_m, hmax_m, mpww_s, monsoon_season, nearest_harbour, distance_km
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
C1_DIR = ROOT_DIR / "component_1_sea_safety"
MODEL_PATH = C1_DIR / "saved_models" / "component1_sea_safety_model.joblib"
OCEAN_DATA_PATH = C1_DIR / "data" / "processed" / "era5_ocean_clean.parquet"
THRESHOLDS_PATH = C1_DIR / "data" / "raw" / "boat_thresholds.json"
HARBOURS_PATH = C1_DIR / "data" / "raw" / "habour.json"

EARTH_RADIUS_KM = 6371.0


def haversine_km(lat1: float, lon1: float, lat2: np.ndarray, lon2: np.ndarray) -> np.ndarray:
    lat1_r, lon1_r = np.radians(lat1), np.radians(lon1)
    lat2_r, lon2_r = np.radians(lat2), np.radians(lon2)
    dlat = lat2_r - lat1_r
    dlon = lon2_r - lon1_r
    a = np.sin(dlat / 2.0) ** 2 + np.cos(lat1_r) * np.cos(lat2_r) * np.sin(dlon / 2.0) ** 2
    return EARTH_RADIUS_KM * 2.0 * np.arcsin(np.sqrt(np.clip(a, 0.0, 1.0)))


def assign_monsoon_season(month: int) -> str:
    if month in (12, 1, 2):
        return "NE_Monsoon"
    if month in (3, 4):
        return "First_Inter_Monsoon"
    if month in (5, 6, 7, 8, 9):
        return "SW_Monsoon"
    return "Second_Inter_Monsoon"


class SeaSafetyPredictor:
    def __init__(self) -> None:
        self.bundle = joblib.load(MODEL_PATH)
        self.model = self.bundle["model"]
        self.feature_columns: list[str] = self.bundle["feature_columns"]
        self.boat_code_map: dict[str, int] = self.bundle["boat_code_map"]
        self.season_map: dict[str, int] = self.bundle["season_map"]
        self.label_map: dict[int, str] = self.bundle["label_map"]

        with open(THRESHOLDS_PATH, "r", encoding="utf-8") as f:
            raw_thresholds = json.load(f)
        self.boat_thresholds = {b["code"]: b for b in raw_thresholds}

        with open(HARBOURS_PATH, "r", encoding="utf-8") as f:
            self.harbours = json.load(f)

        # Load compact ocean lookup table once at startup
        self.df_ocean = pd.read_parquet(OCEAN_DATA_PATH)
        self.df_ocean["valid_time"] = pd.to_datetime(self.df_ocean["valid_time"])
        self.grid_pts = (
            self.df_ocean[["latitude", "longitude"]]
            .drop_duplicates()
            .reset_index(drop=True)
        )
        self.grid_lats = self.grid_pts["latitude"].to_numpy()
        self.grid_lons = self.grid_pts["longitude"].to_numpy()

    def get_harbours(self) -> list[dict]:
        return self.harbours

    def get_boat_types(self) -> list[dict]:
        return list(self.boat_thresholds.values())

    def _find_nearest_ocean_point(self, lat: float, lon: float) -> tuple[float, float, float]:
        dists = haversine_km(lat, lon, self.grid_lats, self.grid_lons)
        idx = int(np.argmin(dists))
        return float(self.grid_lats[idx]), float(self.grid_lons[idx]), float(dists[idx])

    def _find_matching_row(self, grid_lat: float, grid_lon: float, dt: datetime) -> pd.Series:
        sub = self.df_ocean[
            (self.df_ocean["latitude"] == grid_lat)
            & (self.df_ocean["longitude"] == grid_lon)
        ]
        # Prefer exact month & nearest hour for offline seasonal realism
        same_month = sub[sub["month"] == dt.month]
        pool = same_month if len(same_month) > 0 else sub
        hour_diff = (pool["hour"] - dt.hour).abs()
        best_hour_pool = pool[hour_diff == hour_diff.min()]
        day_diff = (best_hour_pool["day_of_year"] - dt.timetuple().tm_yday).abs()
        return best_hour_pool.loc[day_diff.idxmin()]

    def predict(
        self,
        boat_type: str,
        lat: float | None = None,
        lon: float | None = None,
        harbour_name: str | None = None,
        timestamp: str | None = None,
    ) -> dict[str, Any]:
        boat_code = boat_type.upper()
        if boat_code not in self.boat_thresholds:
            raise ValueError(f"Unsupported boat_type '{boat_type}'. Must be one of {list(self.boat_thresholds.keys())}.")

        # Resolve location from GPS or harbour name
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

        dt = datetime.fromisoformat(timestamp.replace("Z", "+00:00")) if timestamp else datetime.now()
        grid_lat, grid_lon, grid_dist_km = self._find_nearest_ocean_point(lat, lon)
        row = self._find_matching_row(grid_lat, grid_lon, dt)

        boat_spec = self.boat_thresholds[boat_code]
        max_wind = float(boat_spec["max_safe_wind_kmh"])
        max_wave = float(boat_spec["max_safe_wave_m"])

        # Nearest harbour distance for user's coordinates
        h_lats = np.array([h["lat"] for h in self.harbours])
        h_lons = np.array([h["lon"] for h in self.harbours])
        h_dists = haversine_km(lat, lon, h_lats, h_lons)
        nearest_h_idx = int(np.argmin(h_dists))
        nearest_harbour = resolved_harbour or self.harbours[nearest_h_idx]["name"]
        dist_to_harbour_km = float(h_dists[nearest_h_idx])

        season = assign_monsoon_season(dt.month)
        month = dt.month
        day_of_year = dt.timetuple().tm_yday
        hour = dt.hour

        wind_gust_kmh = float(row["wind_gust_kmh"])
        swh_est_m = float(row["swh_est_m"])
        current_risk_ratio = max(wind_gust_kmh / max_wind, swh_est_m / max_wave)

        feature_dict: dict[str, Any] = {
            "latitude": grid_lat,
            "longitude": grid_lon,
            "dist_to_nearest_harbour_km": dist_to_harbour_km,
            "boat_code_id": self.boat_code_map[boat_code],
            "max_safe_wind_kmh": max_wind,
            "max_safe_wave_m": max_wave,
            "month": month,
            "day_of_year": day_of_year,
            "hour": hour,
            "is_daytime": 1 if 6 <= hour <= 17 else 0,
            "month_sin": float(np.sin(2.0 * np.pi * month / 12.0)),
            "month_cos": float(np.cos(2.0 * np.pi * month / 12.0)),
            "hour_sin": float(np.sin(2.0 * np.pi * hour / 24.0)),
            "hour_cos": float(np.cos(2.0 * np.pi * hour / 24.0)),
            "season_id": self.season_map[season],
            "fg10": float(row["fg10"]),
            "wind_gust_kmh": wind_gust_kmh,
            "hmax": float(row["hmax"]),
            "swh_est_m": swh_est_m,
            "mpww": float(row["mpww"]),
            "shww_filled": float(row["shww_filled"]),
            "has_direct_shww": int(row["has_direct_shww"]),
            "mwd_sin": float(row["mwd_sin"]),
            "mwd_cos": float(row["mwd_cos"]),
            "cbh": float(row["cbh"]),
            "cbh_is_missing": int(row["cbh_is_missing"]),
            "cp": float(row["cp"]),
            "mntpr": float(row["mntpr"]),
            "wind_gust_kmh_lag1": float(row["wind_gust_kmh_lag1"]),
            "hmax_lag1": float(row["hmax_lag1"]),
            "swh_est_lag1": float(row["swh_est_lag1"]),
            "mpww_lag1": float(row["mpww_lag1"]),
            "cp_lag1": float(row["cp_lag1"]),
            "wind_gust_kmh_diff1": float(row["wind_gust_kmh_diff1"]),
            "hmax_diff1": float(row["hmax_diff1"]),
            "swh_est_diff1": float(row["swh_est_diff1"]),
            "wind_gust_kmh_roll3_mean": float(row["wind_gust_kmh_roll3_mean"]),
            "hmax_roll3_mean": float(row["hmax_roll3_mean"]),
            "swh_est_roll3_mean": float(row["swh_est_roll3_mean"]),
            "current_risk_ratio": current_risk_ratio,
        }

        X = pd.DataFrame([feature_dict])[self.feature_columns]
        pred_code = int(self.model.predict(X)[0])
        proba = self.model.predict_proba(X)[0]
        risk_level = self.label_map[pred_code]

        probs = {self.label_map[i]: round(float(p) * 100.0, 1) for i, p in enumerate(proba)}
        confidence = max(probs.values())

        return {
            "boat_type": boat_code,
            "boat_name": boat_spec["name"],
            "limits": {
                "max_safe_wind_kmh": max_wind,
                "max_safe_wave_m": max_wave,
            },
            "location": {
                "input_lat": round(lat, 4),
                "input_lon": round(lon, 4),
                "nearest_harbour": nearest_harbour,
                "dist_to_harbour_km": round(dist_to_harbour_km, 2),
                "ocean_grid_lat": grid_lat,
                "ocean_grid_lon": grid_lon,
                "grid_distance_km": round(grid_dist_km, 2),
            },
            "timestamp": dt.isoformat(timespec="minutes"),
            "forecast_horizon": "Next 4 hours (t+4h)",
            "risk_code": pred_code,
            "risk_level": risk_level,
            "confidence_pct": round(confidence, 1),
            "probabilities": probs,
            "weather": {
                "wind_gust_kmh": round(wind_gust_kmh, 1),
                "swh_est_m": round(swh_est_m, 2),
                "hmax_m": round(float(row["hmax"]), 2),
                "wave_period_s": round(float(row["mpww"]), 1),
                "cloud_base_m": round(float(row["cbh"]), 0),
                "monsoon_season": season,
            },
            "model_info": {
                "model_name": self.bundle["model_name"],
                "accuracy": self.bundle["metrics"][self.bundle["model_name"]]["accuracy"],
                "macro_f1": self.bundle["best_macro_f1"],
            },
        }
