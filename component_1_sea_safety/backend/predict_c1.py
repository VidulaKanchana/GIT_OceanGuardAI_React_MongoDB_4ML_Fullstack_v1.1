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
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd

try:  # package import (ml_service) or direct script import
    from .live_weather import LiveWeatherError, get_live_features
except ImportError:  # pragma: no cover
    from live_weather import LiveWeatherError, get_live_features


ROOT_DIR = Path(__file__).resolve().parents[2]
C1_DIR = ROOT_DIR / "component_1_sea_safety"
MODEL_PATH = C1_DIR / "saved_models" / "component1_sea_safety_model.joblib"
OCEAN_DATA_PATH = C1_DIR / "data" / "processed" / "era5_ocean_clean.parquet"
THRESHOLDS_PATH = C1_DIR / "data" / "raw" / "boat_thresholds.json"
HARBOURS_PATH = C1_DIR / "data" / "raw" / "habour.json"

EARTH_RADIUS_KM = 6371.0

# Where each of the 40 model inputs comes from (used for the Live Data tab)
STATIC_INPUTS = {
    "latitude": "Nearest ERA5 ocean grid cell to GPS / harbour",
    "longitude": "Nearest ERA5 ocean grid cell to GPS / harbour",
    "dist_to_nearest_harbour_km": "GPS / harbour vs habour.json",
    "boat_code_id": "User boat type",
    "max_safe_wind_kmh": "boat_thresholds.json",
    "max_safe_wave_m": "boat_thresholds.json",
}
CLOCK_INPUTS = {
    "month", "day_of_year", "hour", "is_daytime",
    "month_sin", "month_cos", "hour_sin", "hour_cos", "season_id",
}
DERIVED_INPUTS = {
    "hmax", "wind_gust_kmh_diff1", "hmax_diff1", "swh_est_diff1",
    "wind_gust_kmh_roll3_mean", "hmax_roll3_mean", "swh_est_roll3_mean",
}
# Live values a source may not provide -> ERA5 grid-cell median (same as preprocessing)
MEDIAN_FILL_COLS = ["cbh", "shww_filled", "mpww", "cp", "mntpr"]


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

        # Per-grid-cell medians of *observed* values, for gaps in live data
        obs = self.df_ocean.copy()
        obs.loc[obs["cbh_is_missing"] == 1, "cbh"] = np.nan
        obs.loc[obs["has_direct_shww"] == 0, "shww_filled"] = np.nan
        self.grid_medians = obs.groupby(["latitude", "longitude"])[MEDIAN_FILL_COLS].median()
        self.global_medians = obs[MEDIAN_FILL_COLS].median()

    @staticmethod
    def _input_source(name: str, is_live: bool, live_sources: dict) -> dict[str, str]:
        if name in STATIC_INPUTS:
            return {"kind": "static", "source": STATIC_INPUTS[name]}
        if name in CLOCK_INPUTS:
            return {"kind": "clock", "source": "Current date & time (UTC)"}
        if name == "current_risk_ratio":
            return {"kind": "derived", "source": "max(gust / boat limit, wave / boat limit)"}
        if is_live and name in live_sources:
            return live_sources[name]
        return {"kind": "offline", "source": "ERA5 history (same month & hour)"}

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
        use_live: bool = True,
        force_refresh: bool = False,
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

        dt = datetime.fromisoformat(timestamp.replace("Z", "+00:00")) if timestamp else datetime.now(timezone.utc)
        if dt.tzinfo is None:
            dt = dt.astimezone()  # treat naive timestamps as server-local time
        dt = dt.astimezone(timezone.utc)  # ERA5 training features are in UTC
        grid_lat, grid_lon, grid_dist_km = self._find_nearest_ocean_point(lat, lon)

        # 1) Live weather (Open-Meteo) -> 2) offline ERA5 seasonal lookup fallback
        live = None
        live_error = None
        if use_live:
            try:
                # Weather at the ERA5 grid cell the model uses (consistent with training,
                # avoids coastline artefacts); cloud base from the airport nearest the user.
                live = get_live_features(
                    grid_lat, grid_lon, dt, fallback_point=(lat, lon), metar_point=(lat, lon),
                    force_refresh=force_refresh,
                )
            except LiveWeatherError as exc:
                live_error = str(exc)
        input_sources: dict[str, dict[str, str]] = {}
        if live is not None:
            feats = dict(live["features"])
            for name, src in live["sources"].items():
                input_sources[name] = {"kind": "derived" if name in DERIVED_INPUTS else "live", "source": src}
            fill_map = {"cbh": "cbh", "shww_filled": "shww_filled", "mpww": "mpww", "mpww_lag1": "mpww",
                        "cp": "cp", "cp_lag1": "cp", "mntpr": "mntpr"}
            for name, col in fill_map.items():
                if feats.get(name) is not None:
                    continue
                med = self.grid_medians.loc[(grid_lat, grid_lon), col] if (grid_lat, grid_lon) in self.grid_medians.index else np.nan
                if pd.isna(med):
                    med = self.global_medians[col]
                feats[name] = float(med)
                clear_sky = name == "cbh" and feats.get("cbh_is_missing") == 1 and "clear sky" in input_sources[name]["source"]
                input_sources[name] = {
                    # Clear sky is a real live observation; ERA5 training filled it the same way
                    "kind": "live" if clear_sky else "fallback",
                    "source": f"{input_sources[name]['source']} -> ERA5 grid-cell median (same as training)",
                }
            for name in ("mwd_sin", "mwd_cos"):
                if feats.get(name) is None:
                    feats[name] = 0.0
                    input_sources[name] = {"kind": "fallback", "source": "No wave direction -> 0 (same as training)"}
            row = pd.Series(feats)
        else:
            row = self._find_matching_row(grid_lat, grid_lon, dt.replace(tzinfo=None))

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

        # Same live weather, every boat type (one batched model call) for the Boat Limits tab
        all_rows = []
        for code, spec in self.boat_thresholds.items():
            w_lim, h_lim = float(spec["max_safe_wind_kmh"]), float(spec["max_safe_wave_m"])
            all_rows.append({
                **feature_dict,
                "boat_code_id": self.boat_code_map[code],
                "max_safe_wind_kmh": w_lim,
                "max_safe_wave_m": h_lim,
                "current_risk_ratio": max(wind_gust_kmh / w_lim, swh_est_m / h_lim),
            })
        X_all = pd.DataFrame(all_rows)[self.feature_columns]
        all_codes = self.model.predict(X_all)
        all_proba = self.model.predict_proba(X_all)
        all_boats = []
        for (code, spec), c, pr in zip(self.boat_thresholds.items(), all_codes, all_proba):
            all_boats.append({
                "code": code,
                "name": spec["name"],
                "length_ft": spec.get("length_ft"),
                "range": spec.get("range"),
                "max_safe_wind_kmh": float(spec["max_safe_wind_kmh"]),
                "max_safe_wave_m": float(spec["max_safe_wave_m"]),
                "wind_ratio": round(wind_gust_kmh / float(spec["max_safe_wind_kmh"]), 3),
                "wave_ratio": round(swh_est_m / float(spec["max_safe_wave_m"]), 3),
                "risk_code": int(c),
                "risk_level": self.label_map[int(c)],
                "confidence_pct": round(float(max(pr)) * 100.0, 1),
            })

        return {
            "boat_type": boat_code,
            "boat_name": boat_spec["name"],
            "all_boats": all_boats,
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
            "data_source": (
                {
                    "mode": "live",
                    "provider": live["provider"],
                    "observed_at": live["observed_utc"],
                    "fetched_at": live["fetched_at"],
                    "next_refresh_at": live["next_refresh_at"],
                    "query_lat": live["query_lat"],
                    "query_lon": live["query_lon"],
                    "trend": live.get("trend", []),
                    "metar": live.get("metar"),
                }
                if live is not None
                else {
                    "mode": "era5_offline",
                    "provider": "ERA5 historical (same month & hour)",
                    "observed_at": pd.Timestamp(row["valid_time"]).isoformat() + "Z" if "valid_time" in row else None,
                    "fetched_at": None,
                    "live_error": live_error,
                }
            ),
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
                **(live["display"] if live is not None else {}),
            },
            "model_inputs": [
                {
                    "name": k,
                    "value": round(float(v), 4),
                    **self._input_source(k, live is not None, input_sources),
                }
                for k, v in feature_dict.items()
            ],
            "model_info": {
                "model_name": self.bundle["model_name"],
                "accuracy": self.bundle["metrics"][self.bundle["model_name"]]["accuracy"],
                "macro_f1": self.bundle["best_macro_f1"],
            },
        }
