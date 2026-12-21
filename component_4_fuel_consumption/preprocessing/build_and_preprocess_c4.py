"""
Component 4 — Journey Fuel Consumption Estimation (Shan)
Physics-Constrained Dataset Builder & Preprocessing Pipeline

Combines:
  - boat_fuel_specs.json — calibrated from REAL published data by calibrate_specs.py
    (BOBP Colombo sea trials, boat census, NARA survey; see real_fuel_references.json):
    service speed, burn rate, speed exponent, calm-water ratio, weather scale, fuel type
  - habour.json (16 SLFHC fisheries harbours)
  - Real 2026 Sri Lankan ocean currents (uo, vo) from Component 2
  - Real 2026 Sri Lankan wind gust (wind_gust_kmh) & wave height (swh_est_m) from Component 1

Outputs (in component_4_fuel_consumption/data/processed/):
  - fuel_trips_ml_ready.parquet   (48,000 physics-constrained trip samples, 0 NaNs)
  - fuel_trips_sample.csv         (5,000-row CSV preview)
  - preprocessing_summary.json
"""

from __future__ import annotations

import json
from pathlib import Path
import numpy as np
import pandas as pd


ROOT_DIR = Path(__file__).resolve().parents[2]
C4_DIR = ROOT_DIR / "component_4_fuel_consumption"
RAW_DIR = C4_DIR / "data" / "raw"
OUT_DIR = C4_DIR / "data" / "processed"

C1_OCEAN_PATH = ROOT_DIR / "component_1_sea_safety" / "data" / "processed" / "era5_ocean_clean.parquet"
C2_PFZ_PATH = ROOT_DIR / "component_2_fish_abundance" / "data" / "processed" / "pfz_colab_ready.parquet"


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    with open(RAW_DIR / "boat_fuel_specs.json", "r", encoding="utf-8") as f:
        boat_specs = json.load(f)
    with open(RAW_DIR / "habour.json", "r", encoding="utf-8") as f:
        harbours = json.load(f)

    print("1) Loading real 2026 ocean currents (C2) & wind/wave (C1)...")
    df_cur = pd.read_parquet(
        C2_PFZ_PATH,
        columns=["time", "latitude", "longitude", "uo", "vo", "current_speed_ms", "month", "monsoon_season"],
    )
    df_cur["time"] = pd.to_datetime(df_cur["time"])
    df_cur = df_cur[df_cur["time"] >= "2026-01-01"].copy()

    df_wind = pd.read_parquet(
        C1_OCEAN_PATH,
        columns=["valid_time", "latitude", "longitude", "wind_gust_kmh", "swh_est_m"],
    )
    df_wind["date"] = pd.to_datetime(df_wind["valid_time"]).dt.floor("D")
    df_wind["w_lat"] = (np.round(df_wind["latitude"] * 2.0) / 2.0).astype("float32")
    df_wind["w_lon"] = (np.round(df_wind["longitude"] * 2.0) / 2.0).astype("float32")
    wind_daily = df_wind.groupby(["date", "w_lat", "w_lon"], as_index=False)[
        ["wind_gust_kmh", "swh_est_m"]
    ].mean()

    df_cur["date"] = df_cur["time"].dt.floor("D")
    df_cur["w_lat"] = (np.round(df_cur["latitude"] * 2.0) / 2.0).astype("float32")
    df_cur["w_lon"] = (np.round(df_cur["longitude"] * 2.0) / 2.0).astype("float32")

    env = df_cur.merge(wind_daily, on=["date", "w_lat", "w_lon"], how="inner").drop(columns=["w_lat", "w_lon"])
    print(f"   Matched real 2026 marine environment rows: {len(env):,}")

    # Sample 12,000 real marine states across 2026 -> expand across 4 boat types = 48,000 trips
    rng = np.random.default_rng(42)
    env_sample = env.sample(n=12_000, random_state=42).sort_values("date").reset_index(drop=True)

    frames = []
    for boat_id, b in enumerate(boat_specs):
        sub = env_sample.copy()
        n = len(sub)

        sub["boat_code"] = b["code"]
        sub["boat_code_id"] = np.int8(boat_id)
        sub["base_speed_kmh"] = np.float32(b["avg_speed_kmh"])
        sub["base_burn_l_per_hr"] = np.float32(b["fuel_burn_l_per_hr"])
        sub["fuel_price_lkr_per_l"] = np.float32(b["estimated_price_lkr_per_l"])

        # Realistic trip parameters
        sub["harbour_idx"] = rng.integers(0, len(harbours), size=n, dtype=np.int8)
        sub["distance_km"] = np.round(rng.uniform(b["min_trip_km"], b["max_trip_km"], size=n), 2).astype("float32")
        sub["heading_deg"] = np.round(rng.uniform(0.0, 360.0, size=n), 1).astype("float32")
        # 0.6-1.2 x service speed covers the slower BOBP trial speeds used for validation
        sub["speed_factor"] = np.round(rng.uniform(0.60, 1.20, size=n), 3).astype("float32")
        sub["planned_speed_kmh"] = (sub["base_speed_kmh"] * sub["speed_factor"]).astype("float32")

        heading_rad = np.radians(sub["heading_deg"].to_numpy())
        hx, hy = np.sin(heading_rad), np.cos(heading_rad)

        # Projection of ocean current onto boat heading (+ = tail current, - = head current)
        along_cur_ms = sub["uo"].to_numpy() * hx + sub["vo"].to_numpy() * hy
        head_current_kmh = -along_cur_ms * 3.6  # positive means opposing current
        sub["head_current_kmh"] = head_current_kmh.astype("float32")

        # Effective speed over ground (bounded safely >= 4 km/h)
        eff_speed_kmh = np.maximum(4.0, sub["planned_speed_kmh"].to_numpy() - 0.65 * head_current_kmh)
        sub["effective_speed_kmh"] = eff_speed_kmh.astype("float32")

        # Trip duration (hours)
        trip_hours = sub["distance_km"].to_numpy() / eff_speed_kmh
        sub["trip_hours"] = trip_hours.astype("float32")

        # Physics multiplier, calibrated on real data (calibrate_specs.py):
        #   speed      : L/h ∝ (v / v_service)^k   (k fitted on BOBP sea trials / power curve)
        #   wind+waves : calm_ratio × (1 + weather_scale × drag)  -> equals the BOBP "service
        #                condition" burn at the median real 2026 sea state, calm water below it
        #   current    : opposing current adds load, following current saves a little
        speed_ratio = sub["planned_speed_kmh"].to_numpy() / b["avg_speed_kmh"]
        wind_drag = 0.0045 * np.maximum(0.0, sub["wind_gust_kmh"].to_numpy() - 12.0)
        wave_drag = 0.085 * np.maximum(0.0, sub["swh_est_m"].to_numpy() - 0.5)
        cur_drag = 0.03 * np.maximum(0.0, head_current_kmh) - 0.015 * np.maximum(0.0, -head_current_kmh)
        weather = b["calm_ratio"] * (1.0 + b["weather_scale"] * (wind_drag + wave_drag))
        burn_multiplier = np.clip((speed_ratio ** b["speed_exponent"]) * weather * (1.0 + cur_drag), 0.12, 3.5)

        # Small realistic engine/sea noise (±2.5%)
        noise = rng.normal(1.0, 0.025, size=n)
        fuel_liters = np.maximum(0.5, trip_hours * b["fuel_burn_l_per_hr"] * burn_multiplier * noise)
        baseline_liters = sub["distance_km"].to_numpy() * b["fuel_burn_l_per_km"]

        sub["weather_penalty_pct"] = np.round((fuel_liters / np.maximum(baseline_liters, 0.1) - 1.0) * 100.0, 2).astype("float32")
        sub["target_fuel_liters"] = np.round(fuel_liters, 3).astype("float32")
        sub["target_fuel_cost_lkr"] = np.round(fuel_liters * b["estimated_price_lkr_per_l"], 2).astype("float32")

        sub["heading_sin"] = np.sin(heading_rad).astype("float32")
        sub["heading_cos"] = np.cos(heading_rad).astype("float32")
        sub["month_sin"] = np.sin(2.0 * np.pi * sub["month"] / 12.0).astype("float32")
        sub["month_cos"] = np.cos(2.0 * np.pi * sub["month"] / 12.0).astype("float32")

        frames.append(sub)

    df_all = pd.concat(frames, ignore_index=True).sort_values(["date", "boat_code_id"]).reset_index(drop=True)

    ml_parquet = OUT_DIR / "fuel_trips_ml_ready.parquet"
    sample_csv = OUT_DIR / "fuel_trips_sample.csv"
    summary_json = OUT_DIR / "preprocessing_summary.json"

    df_all.to_parquet(ml_parquet, index=False)
    df_all.head(5000).to_csv(sample_csv, index=False)

    summary = {
        "component": "Component 4 - Journey Fuel Consumption Estimation (Shan)",
        "rows": int(len(df_all)),
        "columns_count": int(len(df_all.columns)),
        "columns": list(df_all.columns),
        "missing_values_total": int(df_all.isna().sum().sum()),
        "date_range": [str(df_all["date"].min()), str(df_all["date"].max())],
        "boat_types": [b["code"] for b in boat_specs],
        "mean_fuel_by_boat_liters": {
            code: round(float(df_all[df_all["boat_code"] == code]["target_fuel_liters"].mean()), 2)
            for code in [b["code"] for b in boat_specs]
        },
        "file_size_mb": round(ml_parquet.stat().st_size / (1024 * 1024), 2),
    }
    with open(summary_json, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    print("\n=== COMPONENT 4 PREPROCESSING COMPLETE ===")
    print(f"ML-ready parquet : {ml_parquet} ({summary['file_size_mb']} MB, {len(df_all):,} rows)")
    print(f"Total NaNs       : {summary['missing_values_total']}")
    print(f"Mean fuel (L)    : {summary['mean_fuel_by_boat_liters']}")


if __name__ == "__main__":
    main()
