"""
Component 2 — Fish Abundance Location Mapping & PFZ (Pasan)
Preprocessing & Feature Engineering Pipeline

Inputs (in component_2_fish_abundance/data/raw/):
  - sri_lanka_ocean_sst_currents_2025_2026.csv   (2.96M rows, 0.0833 deg, daily 2025-2026)
  - sri_lanka_chl_2025_2026.csv                  (343K rows, 0.25 deg, daily 2025-2026)
  - sri_lanka_bathymetry.csv                     (4,127 rows, 0.0833 deg, static deptho)
  - habour.json                                  (16 SLFHC fisheries harbours)

Outputs (in component_2_fish_abundance/data/processed/):
  - pfz_ocean_ml_ready.parquet     (merged, zero-NaN, t+1 day PFZ target ready for Colab/ML)
  - pfz_sample.csv                 (5,000-row CSV sample for quick visual inspection)
  - boat_zone_rules.json           (boat reachability & depth constraints for map filtering)
  - preprocessing_summary.json     (audit report: shapes, thresholds, class balance, zero-NaN check)
"""

from __future__ import annotations

import json
from pathlib import Path
import numpy as np
import pandas as pd


BASE_DIR = Path(__file__).resolve().parent.parent
RAW_DIR = BASE_DIR / "data" / "raw"
OUT_DIR = BASE_DIR / "data" / "processed"

EARTH_RADIUS_KM = 6371.0

# Sri Lankan vessel reachability & operating depth guidelines (for map recommendation filtering)
BOAT_ZONE_RULES = [
    {"code": "IMUL", "name": "Inboard Multi-Day Boat", "max_range_km": 350, "min_depth_m": 50, "max_depth_m": 5000},
    {"code": "DAY-B", "name": "One-Day Boat", "max_range_km": 120, "min_depth_m": 20, "max_depth_m": 2500},
    {"code": "OFRP", "name": "Outboard FRP Coastal Boat", "max_range_km": 45, "min_depth_m": 5, "max_depth_m": 500},
    {"code": "MTRB", "name": "Mechanized Traditional Boat", "max_range_km": 20, "min_depth_m": 5, "max_depth_m": 150},
]


def haversine_km(lat1: np.ndarray, lon1: np.ndarray, lat2: float, lon2: float) -> np.ndarray:
    """Vectorized Haversine distance in kilometers."""
    lat1_r = np.radians(lat1)
    lon1_r = np.radians(lon1)
    lat2_r = np.radians(lat2)
    lon2_r = np.radians(lon2)
    dlat = lat2_r - lat1_r
    dlon = lon2_r - lon1_r
    a = np.sin(dlat / 2.0) ** 2 + np.cos(lat1_r) * np.cos(lat2_r) * np.sin(dlon / 2.0) ** 2
    return EARTH_RADIUS_KM * 2.0 * np.arcsin(np.sqrt(np.clip(a, 0.0, 1.0)))


def assign_monsoon_season(month: pd.Series) -> pd.Series:
    conditions = [
        month.isin([12, 1, 2]),
        month.isin([3, 4]),
        month.isin([5, 6, 7, 8, 9]),
        month.isin([10, 11]),
    ]
    labels = ["NE_Monsoon", "First_Inter_Monsoon", "SW_Monsoon", "Second_Inter_Monsoon"]
    return pd.Series(np.select(conditions, labels, default="Unknown"), index=month.index)


def compute_pfz_score(
    chl: np.ndarray,
    sst: np.ndarray,
    sst_grad: np.ndarray,
    cur_speed: np.ndarray,
    chl_p05: float,
    chl_p95: float,
    grad_p95: float,
) -> np.ndarray:
    """
    Scientific Potential Fishing Zone (PFZ) Suitability Score (0–100):
      - 40%: Chlorophyll-a food availability (log-scaled between 5th and 95th percentile)
      - 25%: Optimal tropical pelagic SST (Gaussian centered at 28.5 C, sigma = 1.6 C)
      - 15%: Thermal front intensity (SST spatial gradient, normalized to 95th percentile)
      - 20%: Moderate current speed (Gaussian centered at 0.40 m/s, sigma = 0.35 m/s)
    """
    log_chl = np.log1p(np.clip(chl, 0.0, None))
    chl_norm = np.clip((log_chl - chl_p05) / max(chl_p95 - chl_p05, 1e-6), 0.0, 1.0)
    sst_opt = np.exp(-0.5 * ((sst - 28.5) / 1.6) ** 2)
    grad_norm = np.clip(sst_grad / max(grad_p95, 1e-6), 0.0, 1.0)
    cur_opt = np.exp(-0.5 * ((cur_speed - 0.40) / 0.35) ** 2)

    score = 100.0 * (0.40 * chl_norm + 0.25 * sst_opt + 0.15 * grad_norm + 0.20 * cur_opt)
    return np.clip(score, 0.0, 100.0)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    sst_path = RAW_DIR / "sri_lanka_ocean_sst_currents_2025_2026.csv"
    chl_path = RAW_DIR / "sri_lanka_chl_2025_2026.csv"
    bath_path = RAW_DIR / "sri_lanka_bathymetry.csv"
    harbours_path = RAW_DIR / "habour.json"

    with open(harbours_path, "r", encoding="utf-8") as f:
        harbours = json.load(f)

    print("1) Loading SST + Currents CSV...")
    df = pd.read_csv(
        sst_path,
        dtype={
            "latitude": "float32",
            "longitude": "float32",
            "thetao": "float32",
            "uo": "float32",
            "vo": "float32",
            "current_speed_ms": "float32",
        },
    )
    raw_sst_rows = len(df)
    df["time"] = pd.to_datetime(df["time"])
    print(f"   Shape: {df.shape}")

    print("2) Merging Bathymetry (exact 0.0833 deg grid)...")
    bath = pd.read_csv(bath_path, dtype={"latitude": "float32", "longitude": "float32", "deptho": "float32"})
    df = df.merge(bath, on=["latitude", "longitude"], how="inner")
    print(f"   After bathymetry merge: {df.shape}")

    print("3) Aligning & merging Chlorophyll-a (0.25 deg -> nearest 0.0833 deg cell)...")
    chl = pd.read_csv(chl_path, dtype={"latitude": "float32", "longitude": "float32", "chl": "float32"})
    chl["time"] = pd.to_datetime(chl["time"])
    chl["chl_lat"] = (np.round(chl["latitude"] * 4.0) / 4.0).astype("float32")
    chl["chl_lon"] = (np.round(chl["longitude"] * 4.0) / 4.0).astype("float32")
    chl_agg = chl.groupby(["time", "chl_lat", "chl_lon"], as_index=False)["chl"].mean()

    df["chl_lat"] = (np.round(df["latitude"] * 4.0) / 4.0).astype("float32")
    df["chl_lon"] = (np.round(df["longitude"] * 4.0) / 4.0).astype("float32")
    df = df.merge(chl_agg, on=["time", "chl_lat", "chl_lon"], how="left")
    df = df.drop(columns=["chl_lat", "chl_lon"])

    # Fill rare coastal edge misses using same-day median, then global median
    chl_na_before = int(df["chl"].isna().sum())
    if chl_na_before > 0:
        day_med = df.groupby("time")["chl"].transform("median")
        df["chl"] = df["chl"].fillna(day_med).fillna(df["chl"].median())
    print(f"   Chl coastal edge NaNs imputed: {chl_na_before:,}")

    # Spatial features relative to 16 SLFHC harbours
    print("4) Computing nearest harbour distance & depth zones...")
    unique_pts = df[["latitude", "longitude"]].drop_duplicates().reset_index(drop=True)
    dists = np.column_stack([
        haversine_km(unique_pts["latitude"].to_numpy(), unique_pts["longitude"].to_numpy(), h["lat"], h["lon"])
        for h in harbours
    ])
    nearest_idx = np.argmin(dists, axis=1)
    unique_pts["nearest_harbour"] = [harbours[i]["name"] for i in nearest_idx]
    unique_pts["dist_to_nearest_harbour_km"] = dists[np.arange(len(unique_pts)), nearest_idx].astype("float32")
    df = df.merge(unique_pts, on=["latitude", "longitude"], how="left")

    df["depth_zone_id"] = np.where(df["deptho"] < 200.0, 0, np.where(df["deptho"] <= 1000.0, 1, 2)).astype("int8")
    df["log_chl"] = np.log1p(df["chl"]).astype("float32")

    # Circular current direction
    cur_angle = np.arctan2(df["vo"], df["uo"])
    df["current_dir_sin"] = np.sin(cur_angle).astype("float32")
    df["current_dir_cos"] = np.cos(cur_angle).astype("float32")

    # SST spatial thermal gradient (front detection per day)
    print("5) Computing SST thermal gradient (fronts)...")
    df = df.sort_values(["time", "latitude", "longitude"]).reset_index(drop=True)
    d_lon = df.groupby(["time", "latitude"], sort=False)["thetao"].diff().abs().fillna(0.0)
    df = df.sort_values(["time", "longitude", "latitude"]).reset_index(drop=True)
    d_lat = df.groupby(["time", "longitude"], sort=False)["thetao"].diff().abs().fillna(0.0)
    df["sst_gradient"] = np.sqrt(d_lon.reindex(df.index).fillna(0.0) ** 2 + d_lat ** 2).astype("float32")

    # Temporal features
    df["month"] = df["time"].dt.month.astype("int8")
    df["day_of_year"] = df["time"].dt.dayofyear.astype("int16")
    df["month_sin"] = np.sin(2.0 * np.pi * df["month"] / 12.0).astype("float32")
    df["month_cos"] = np.cos(2.0 * np.pi * df["month"] / 12.0).astype("float32")
    df["monsoon_season"] = assign_monsoon_season(df["month"])

    # Time-series lags & t+1 day forecasting target (strictly per grid cell)
    print("6) Computing lag-1, 7-day rolling means, and t+1 day PFZ targets...")
    df = df.sort_values(["latitude", "longitude", "time"]).reset_index(drop=True)
    grp = df.groupby(["latitude", "longitude"], sort=False)

    df["next_time"] = grp["time"].shift(-1)
    df["days_to_next"] = (df["next_time"] - df["time"]).dt.total_seconds() / 86400.0

    for col in ["thetao", "chl", "current_speed_ms", "sst_gradient"]:
        df[f"{col}_lag1"] = grp[col].shift(1).astype("float32")
        df[f"{col}_diff1"] = (df[col] - df[f"{col}_lag1"]).astype("float32")
        df[f"{col}_roll7_mean"] = grp[col].transform(
            lambda s: s.rolling(window=7, min_periods=1).mean()
        ).astype("float32")

    # Future t+1 day marine state (zero target leakage!)
    df["target_next_chl"] = grp["chl"].shift(-1).astype("float32")
    df["target_next_sst"] = grp["thetao"].shift(-1).astype("float32")
    df["target_next_sst_grad"] = grp["sst_gradient"].shift(-1).astype("float32")
    df["target_next_cur_speed"] = grp["current_speed_ms"].shift(-1).astype("float32")

    df = df[
        (df["days_to_next"] == 1.0)
        & (df["thetao_lag1"].notna())
        & (df["target_next_chl"].notna())
    ].copy()
    df = df.drop(columns=["next_time", "days_to_next"]).reset_index(drop=True)

    # Compute normalization quantiles on training year (2025) to avoid any future distribution leakage
    ref_2025 = df[df["time"] < "2026-01-01"]
    chl_p05 = float(np.percentile(np.log1p(ref_2025["chl"]), 5))
    chl_p95 = float(np.percentile(np.log1p(ref_2025["chl"]), 95))
    grad_p95 = float(np.percentile(ref_2025["sst_gradient"], 95))

    df["current_pfz_score"] = compute_pfz_score(
        df["chl"].to_numpy(),
        df["thetao"].to_numpy(),
        df["sst_gradient"].to_numpy(),
        df["current_speed_ms"].to_numpy(),
        chl_p05, chl_p95, grad_p95,
    ).astype("float32")

    df["target_pfz_score"] = compute_pfz_score(
        df["target_next_chl"].to_numpy(),
        df["target_next_sst"].to_numpy(),
        df["target_next_sst_grad"].to_numpy(),
        df["target_next_cur_speed"].to_numpy(),
        chl_p05, chl_p95, grad_p95,
    ).astype("float32")

    # Quantile thresholds computed strictly on 2025 training year
    q33 = float(np.percentile(compute_pfz_score(
        ref_2025["target_next_chl"].to_numpy(),
        ref_2025["target_next_sst"].to_numpy(),
        ref_2025["target_next_sst_grad"].to_numpy(),
        ref_2025["target_next_cur_speed"].to_numpy(),
        chl_p05, chl_p95, grad_p95,
    ), 33.33))
    q67 = float(np.percentile(compute_pfz_score(
        ref_2025["target_next_chl"].to_numpy(),
        ref_2025["target_next_sst"].to_numpy(),
        ref_2025["target_next_sst_grad"].to_numpy(),
        ref_2025["target_next_cur_speed"].to_numpy(),
        chl_p05, chl_p95, grad_p95,
    ), 66.67))

    df["target_pfz_level"] = np.where(
        df["target_pfz_score"] >= q67, 2, np.where(df["target_pfz_score"] >= q33, 1, 0)
    ).astype("int8")
    df["target_pfz_label"] = df["target_pfz_level"].map({0: "Low", 1: "Medium", 2: "High"})

    # Keep a clean 1-day-stride or sampled spatial? Wait: check parquet size first (zstd compresses brilliantly)
    ml_parquet = OUT_DIR / "pfz_ocean_ml_ready.parquet"
    sample_csv = OUT_DIR / "pfz_sample.csv"
    rules_json = OUT_DIR / "boat_zone_rules.json"
    summary_json = OUT_DIR / "preprocessing_summary.json"

    df.to_parquet(ml_parquet, index=False, compression="zstd")
    df.head(5000).to_csv(sample_csv, index=False)

    with open(rules_json, "w", encoding="utf-8") as f:
        json.dump(BOAT_ZONE_RULES, f, indent=2)

    counts = df["target_pfz_label"].value_counts().to_dict()
    pcts = (df["target_pfz_label"].value_counts(normalize=True) * 100).round(2).to_dict()

    summary = {
        "component": "Component 2 - Fish Abundance Location Mapping & PFZ (Pasan)",
        "raw_sst_currents_rows": raw_sst_rows,
        "chl_coastal_edge_imputed": chl_na_before,
        "ml_ready_rows": int(len(df)),
        "columns_count": int(len(df.columns)),
        "columns": list(df.columns),
        "missing_values_total": int(df.isna().sum().sum()),
        "date_min": str(df["time"].min()),
        "date_max": str(df["time"].max()),
        "unique_grid_points": int(df[["latitude", "longitude"]].drop_duplicates().shape[0]),
        "pfz_scoring_weights": {
            "chlorophyll_a_log_norm": 0.40,
            "optimal_sst_gaussian_28.5C": 0.25,
            "sst_thermal_gradient": 0.15,
            "moderate_current_gaussian_0.40ms": 0.20,
        },
        "normalization_ref_2025": {
            "log_chl_p05": round(chl_p05, 4),
            "log_chl_p95": round(chl_p95, 4),
            "sst_grad_p95": round(grad_p95, 4),
            "pfz_q33_Low_Medium_cutoff": round(q33, 2),
            "pfz_q67_Medium_High_cutoff": round(q67, 2),
        },
        "class_distribution": {
            "counts": {k: int(v) for k, v in counts.items()},
            "percentages": {k: float(v) for k, v in pcts.items()},
        },
        "file_size_mb": round(ml_parquet.stat().st_size / (1024 * 1024), 2),
    }

    with open(summary_json, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    print("\n=== COMPONENT 2 PREPROCESSING COMPLETE ===")
    print(f"ML-ready parquet : {ml_parquet} ({summary['file_size_mb']} MB, {len(df):,} rows)")
    print(f"Sample CSV       : {sample_csv} (5,000 rows)")
    print(f"Boat rules JSON  : {rules_json}")
    print(f"Summary JSON     : {summary_json}")
    print(f"Total NaNs       : {summary['missing_values_total']}")
    print(f"PFZ Class %      : {pcts}")


if __name__ == "__main__":
    main()
