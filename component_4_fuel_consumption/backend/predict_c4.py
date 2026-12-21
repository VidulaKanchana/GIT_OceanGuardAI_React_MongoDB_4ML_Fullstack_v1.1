"""
Component 4 — Journey Fuel Consumption Estimation (Shan)
Backend Prediction Service (LightGBM .joblib + real Sri Lankan marine currents/wind)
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
C4_DIR = ROOT_DIR / "component_4_fuel_consumption"
MODEL_PATH = C4_DIR / "saved_models" / "component4_fuel_model.joblib"
DATA_PATH = C4_DIR / "data" / "processed" / "fuel_trips_ml_ready.parquet"
SPECS_PATH = C4_DIR / "data" / "raw" / "boat_fuel_specs.json"
HARBOURS_PATH = C4_DIR / "data" / "raw" / "habour.json"

EARTH_RADIUS_KM = 6371.0


def haversine_km(lat1: float, lon1: float, lat2: np.ndarray, lon2: np.ndarray) -> np.ndarray:
    lat1_r, lon1_r = np.radians(lat1), np.radians(lon1)
    lat2_r, lon2_r = np.radians(lat2), np.radians(lon2)
    dlat, dlon = lat2_r - lat1_r, lon2_r - lon1_r
    a = np.sin(dlat / 2.0) ** 2 + np.cos(lat1_r) * np.cos(lat2_r) * np.sin(dlon / 2.0) ** 2
    return EARTH_RADIUS_KM * 2.0 * np.arcsin(np.sqrt(np.clip(a, 0.0, 1.0)))


class FuelPredictor:
    def __init__(self) -> None:
        self.bundle = joblib.load(MODEL_PATH)
        self.model = self.bundle["model"]
        self.feature_columns: list[str] = self.bundle["feature_columns"]
        self.season_map: dict[str, int] = self.bundle["season_map"]

        with open(SPECS_PATH, "r", encoding="utf-8") as f:
            raw_specs = json.load(f)
        self.boat_specs = {b["code"]: (idx, b) for idx, b in enumerate(raw_specs)}

        with open(HARBOURS_PATH, "r", encoding="utf-8") as f:
            self.harbours = json.load(f)

        self.df_env = pd.read_parquet(
            DATA_PATH,
            columns=[
                "date", "latitude", "longitude", "uo", "vo", "current_speed_ms",
                "wind_gust_kmh", "swh_est_m", "month", "monsoon_season",
            ],
        )
        self.df_env["date"] = pd.to_datetime(self.df_env["date"])
        self.grid_pts = self.df_env[["latitude", "longitude"]].drop_duplicates().reset_index(drop=True)

    def _find_env_for_harbour(self, lat: float, lon: float, month: int) -> pd.Series:
        dists = haversine_km(lat, lon, self.grid_pts["latitude"].to_numpy(), self.grid_pts["longitude"].to_numpy())
        nearest = self.grid_pts.iloc[int(np.argmin(dists))]
        sub = self.df_env[
            (self.df_env["latitude"] == nearest["latitude"])
            & (self.df_env["longitude"] == nearest["longitude"])
        ]
        m_sub = sub[sub["month"] == month]
        pool = m_sub if len(m_sub) > 0 else sub
        return pool.sort_values("date").iloc[-1]

    def _predict_leg(
        self,
        boat_id: int,
        spec: dict,
        env_row: pd.Series,
        distance_km: float,
        heading_deg: float,
        planned_speed_kmh: float,
        month: int,
    ) -> float:
        heading_rad = np.radians(heading_deg)
        hx, hy = float(np.sin(heading_rad)), float(np.cos(heading_rad))
        along_cur_ms = float(env_row["uo"]) * hx + float(env_row["vo"]) * hy
        head_current_kmh = -along_cur_ms * 3.6
        season = str(env_row["monsoon_season"])

        feat = {
            "boat_code_id": boat_id,
            "base_speed_kmh": float(spec["avg_speed_kmh"]),
            "base_burn_l_per_hr": float(spec["fuel_burn_l_per_hr"]),
            "planned_speed_kmh": float(planned_speed_kmh),
            "distance_km": float(distance_km),
            "heading_sin": hx,
            "heading_cos": hy,
            "latitude": float(env_row["latitude"]),
            "longitude": float(env_row["longitude"]),
            "uo": float(env_row["uo"]),
            "vo": float(env_row["vo"]),
            "current_speed_ms": float(env_row["current_speed_ms"]),
            "head_current_kmh": head_current_kmh,
            "wind_gust_kmh": float(env_row["wind_gust_kmh"]),
            "swh_est_m": float(env_row["swh_est_m"]),
            "month": month,
            "month_sin": float(np.sin(2.0 * np.pi * month / 12.0)),
            "month_cos": float(np.cos(2.0 * np.pi * month / 12.0)),
            "season_id": self.season_map.get(season, 0),
        }
        X = pd.DataFrame([feat])[self.feature_columns]
        return float(max(0.5, self.model.predict(X)[0]))

    def predict(
        self,
        boat_type: str,
        distance_km: float,
        heading_deg: float = 180.0,
        round_trip: bool = True,
        planned_speed_kmh: float | None = None,
        harbour_name: str | None = None,
    ) -> dict[str, Any]:
        boat_code = boat_type.upper()
        if boat_code not in self.boat_specs:
            raise ValueError(f"Unsupported boat_type '{boat_type}'. Must be one of {list(self.boat_specs.keys())}.")
        if distance_km <= 0:
            raise ValueError("distance_km must be > 0.")

        boat_id, spec = self.boat_specs[boat_code]
        speed = float(planned_speed_kmh) if planned_speed_kmh and planned_speed_kmh > 0 else float(spec["avg_speed_kmh"])

        h_match = next(
            (h for h in self.harbours if harbour_name and harbour_name.lower() in h["name"].lower()),
            self.harbours[0],
        )
        month = datetime.now().month
        env_row = self._find_env_for_harbour(float(h_match["lat"]), float(h_match["lon"]), month)

        outbound_liters = self._predict_leg(boat_id, spec, env_row, distance_km, heading_deg, speed, month)
        return_liters = (
            self._predict_leg(boat_id, spec, env_row, distance_km, (heading_deg + 180.0) % 360.0, speed, month)
            if round_trip
            else 0.0
        )

        total_liters = outbound_liters + return_liters
        total_distance = distance_km * (2.0 if round_trip else 1.0)
        baseline_liters = total_distance * float(spec["fuel_burn_l_per_km"])
        weather_penalty_pct = ((total_liters / max(baseline_liters, 0.1)) - 1.0) * 100.0

        price_per_l = float(spec["estimated_price_lkr_per_l"])
        total_cost_lkr = total_liters * price_per_l
        est_hours = total_distance / max(speed, 4.0)

        heading_rad = np.radians(heading_deg)
        along_cur = float(env_row["uo"]) * float(np.sin(heading_rad)) + float(env_row["vo"]) * float(np.cos(heading_rad))

        return {
            "boat_type": boat_code,
            "boat_name": spec["name"],
            "harbour": h_match["name"],
            "round_trip": round_trip,
            "one_way_distance_km": round(float(distance_km), 1),
            "total_distance_km": round(float(total_distance), 1),
            "planned_speed_kmh": round(speed, 1),
            "estimated_hours": round(est_hours, 2),
            "fuel_type": spec["fuel_type"],
            "price_per_liter_lkr": price_per_l,
            "outbound_liters": round(outbound_liters, 2),
            "return_liters": round(return_liters, 2),
            "total_fuel_liters": round(total_liters, 2),
            "baseline_liters": round(baseline_liters, 2),
            "weather_penalty_pct": round(weather_penalty_pct, 1),
            "total_cost_lkr": round(total_cost_lkr, 0),
            "sea_conditions": {
                "wind_gust_kmh": round(float(env_row["wind_gust_kmh"]), 1),
                "swh_est_m": round(float(env_row["swh_est_m"]), 2),
                "current_speed_ms": round(float(env_row["current_speed_ms"]), 2),
                "head_current_kmh": round(-along_cur * 3.6, 2),
                "monsoon_season": str(env_row["monsoon_season"]),
            },
            "model_info": {
                "model_name": self.bundle["model_name"],
                "rmse_liters": self.bundle["best_rmse_liters"],
                "r2": self.bundle["metrics"][self.bundle["model_name"]]["r2"],
            },
        }
