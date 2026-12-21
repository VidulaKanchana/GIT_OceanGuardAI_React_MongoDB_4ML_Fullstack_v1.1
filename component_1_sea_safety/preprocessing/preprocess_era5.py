"""
Component 1 — Sea Safety & Boat Risk Prediction (Vidula)
Preprocessing Pipeline for ERA5 Sri Lanka Marine Weather & Wave Data

Inputs (in component_1_sea_safety/data/raw/):
  - sri_lanka_era5_final_merged.csv
  - boat_thresholds.json
  - habour.json

Outputs (in component_1_sea_safety/data/processed/):
  - era5_ocean_clean.parquet       (clean ocean grid time-series with engineered features & t+4h targets)
  - era5_ocean_clean_sample.csv    (5,000-row CSV sample for quick visual inspection)
  - sea_safety_ml_ready.parquet    (boat-expanded dataset with Safe/Caution/Dangerous labels & risk score)
  - preprocessing_summary.json     (audit report: shapes, class distributions, zero-NaN check)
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
# Standard Rayleigh wave-height approximation: significant wave height Hs ≈ Hmax / 1.86
HMAX_TO_HS_FACTOR = 1.86
CAUTION_RATIO_THRESHOLD = 0.70
DANGEROUS_RATIO_THRESHOLD = 1.00


def haversine_km(lat1: np.ndarray, lon1: np.ndarray, lat2: float, lon2: float) -> np.ndarray:
    """Vectorized Haversine distance in kilometers."""
    lat1_r = np.radians(lat1)
    lon1_r = np.radians(lon1)
    lat2_r = np.radians(lat2)
    lon2_r = np.radians(lon2)
    dlat = lat2_r - lat1_r
    dlon = lon2_r - lon1_r
    a = np.sin(dlat / 2.0) ** 2 + np.cos(lat1_r) * np.cos(lat2_r) * np.sin(dlon / 2.0) ** 2
    c = 2.0 * np.arcsin(np.sqrt(np.clip(a, 0.0, 1.0)))
    return EARTH_RADIUS_KM * c


def assign_monsoon_season(month: pd.Series) -> pd.Series:
    """Map calendar month (1-12) to Sri Lanka's four monsoon seasons."""
    conditions = [
        month.isin([12, 1, 2]),
        month.isin([3, 4]),
        month.isin([5, 6, 7, 8, 9]),
        month.isin([10, 11]),
    ]
    labels = [
        "NE_Monsoon",
        "First_Inter_Monsoon",
        "SW_Monsoon",
        "Second_Inter_Monsoon",
    ]
    return pd.Series(np.select(conditions, labels, default="Unknown"), index=month.index)


def compute_nearest_harbour(df: pd.DataFrame, harbours: list[dict]) -> pd.DataFrame:
    """Assign nearest SLFHC harbour name and distance (km) to each unique grid point."""
    unique_pts = df[["latitude", "longitude"]].drop_duplicates().reset_index(drop=True)
    dists = np.column_stack([
        haversine_km(unique_pts["latitude"].to_numpy(), unique_pts["longitude"].to_numpy(), h["lat"], h["lon"])
        for h in harbours
    ])
    nearest_idx = np.argmin(dists, axis=1)
    unique_pts["nearest_harbour"] = [harbours[i]["name"] for i in nearest_idx]
    unique_pts["dist_to_nearest_harbour_km"] = np.round(dists[np.arange(len(unique_pts)), nearest_idx], 2)
    return df.merge(unique_pts, on=["latitude", "longitude"], how="left")


def circular_interpolate_degrees(series: pd.Series) -> tuple[pd.Series, pd.Series]:
    """Interpolate wave direction (degrees) smoothly via unit circle sin/cos components."""
    rad = np.radians(series)
    sin_s = np.sin(rad).interpolate(method="linear", limit_direction="both")
    cos_s = np.cos(rad).interpolate(method="linear", limit_direction="both")
    return sin_s, cos_s


def build_clean_ocean_dataset() -> tuple[pd.DataFrame, list[dict], list[dict], dict]:
    raw_csv = RAW_DIR / "sri_lanka_era5_final_merged.csv"
    thresholds_path = RAW_DIR / "boat_thresholds.json"
    harbours_path = RAW_DIR / "habour.json"

    with open(thresholds_path, "r", encoding="utf-8") as f:
        boat_thresholds = json.load(f)
    with open(harbours_path, "r", encoding="utf-8") as f:
        harbours = json.load(f)

    print(f"Loading raw CSV: {raw_csv}")
    df = pd.read_csv(
        raw_csv,
        usecols=["valid_time", "latitude", "longitude", "cp", "cbh", "fg10", "mntpr", "hmax", "mpww", "mwd", "shww"],
    )
    raw_rows = len(df)
    print(f"  Raw shape: {df.shape}")

    # Parse timestamps and filter to valid ocean observations where core weather & wave exist
    df["valid_time"] = pd.to_datetime(df["valid_time"])
    df = df.dropna(subset=["fg10", "hmax", "mpww"]).copy()
    ocean_rows_before_dedup = len(df)

    # Deduplicate (keep mean if duplicate timestamps/grid cells ever exist)
    dup_count = int(df.duplicated(subset=["latitude", "longitude", "valid_time"]).sum())
    if dup_count > 0:
        df = df.groupby(["latitude", "longitude", "valid_time"], as_index=False).mean()

    df = df.sort_values(["latitude", "longitude", "valid_time"]).reset_index(drop=True)
    print(f"  Valid ocean rows (fg10 + hmax + mpww): {len(df):,} (duplicates resolved: {dup_count})")

    # Unit conversion to match boat_thresholds.json (km/h)
    df["wind_gust_kmh"] = df["fg10"] * 3.6
    # Estimated Significant Wave Height (Hs ≈ Hmax / 1.86) to match boat safety limits
    df["swh_est_m"] = df["hmax"] / HMAX_TO_HS_FACTOR

    # Cloud base height imputation (missing usually means clear sky)
    df["cbh_is_missing"] = df["cbh"].isna().astype("int8")
    df["cbh"] = df.groupby(["latitude", "longitude"])["cbh"].transform(lambda s: s.fillna(s.median()))
    df["cbh"] = df["cbh"].fillna(df["cbh"].median())

    # Preserve direct wave-direction/wind-wave availability flag, then interpolate per grid cell
    df["has_direct_shww"] = df["shww"].notna().astype("int8")
    df["shww_filled"] = df.groupby(["latitude", "longitude"])["shww"].transform(
        lambda s: s.interpolate(method="linear", limit_direction="both")
    )
    df["shww_filled"] = df["shww_filled"].fillna(df["shww_filled"].median())

    # Circular wave direction features (sin/cos) per grid point
    mwd_sin_list = []
    mwd_cos_list = []
    for _, grp in df.groupby(["latitude", "longitude"], sort=False):
        s_sin, s_cos = circular_interpolate_degrees(grp["mwd"])
        mwd_sin_list.append(s_sin)
        mwd_cos_list.append(s_cos)
    df["mwd_sin"] = pd.concat(mwd_sin_list).reindex(df.index).fillna(0.0)
    df["mwd_cos"] = pd.concat(mwd_cos_list).reindex(df.index).fillna(0.0)

    # Drop raw nullable columns now that clean versions exist
    df = df.drop(columns=["mwd", "shww"])

    # Temporal & cyclic features
    df["month"] = df["valid_time"].dt.month.astype("int8")
    df["day_of_year"] = df["valid_time"].dt.dayofyear.astype("int16")
    df["hour"] = df["valid_time"].dt.hour.astype("int8")
    df["is_daytime"] = df["hour"].between(6, 17).astype("int8")
    df["month_sin"] = np.sin(2.0 * np.pi * df["month"] / 12.0)
    df["month_cos"] = np.cos(2.0 * np.pi * df["month"] / 12.0)
    df["hour_sin"] = np.sin(2.0 * np.pi * df["hour"] / 24.0)
    df["hour_cos"] = np.cos(2.0 * np.pi * df["hour"] / 24.0)
    df["monsoon_season"] = assign_monsoon_season(df["month"])

    # Spatial features relative to the 16 Sri Lankan fisheries harbours
    df = compute_nearest_harbour(df, harbours)

    # Time-series lags, trends & t+4h forecasting targets (strictly per grid cell)
    grp = df.groupby(["latitude", "longitude"], sort=False)

    df["prev_time"] = grp["valid_time"].shift(1)
    df["next_time"] = grp["valid_time"].shift(-1)
    df["hours_from_prev"] = (df["valid_time"] - df["prev_time"]).dt.total_seconds() / 3600.0
    df["hours_to_next"] = (df["next_time"] - df["valid_time"]).dt.total_seconds() / 3600.0

    # Lag-1 features (previous observation)
    df["wind_gust_kmh_lag1"] = grp["wind_gust_kmh"].shift(1)
    df["hmax_lag1"] = grp["hmax"].shift(1)
    df["swh_est_lag1"] = grp["swh_est_m"].shift(1)
    df["mpww_lag1"] = grp["mpww"].shift(1)
    df["cp_lag1"] = grp["cp"].shift(1)

    # Rate of change (worsening vs calming)
    df["wind_gust_kmh_diff1"] = df["wind_gust_kmh"] - df["wind_gust_kmh_lag1"]
    df["hmax_diff1"] = df["hmax"] - df["hmax_lag1"]
    df["swh_est_diff1"] = df["swh_est_m"] - df["swh_est_lag1"]

    # Rolling 3-step averages (strictly past/current)
    df["wind_gust_kmh_roll3_mean"] = grp["wind_gust_kmh"].transform(
        lambda s: s.rolling(window=3, min_periods=1).mean()
    )
    df["hmax_roll3_mean"] = grp["hmax"].transform(
        lambda s: s.rolling(window=3, min_periods=1).mean()
    )
    df["swh_est_roll3_mean"] = grp["swh_est_m"].transform(
        lambda s: s.rolling(window=3, min_periods=1).mean()
    )

    # Future target (t + 4h) — genuinely predictive, zero target leakage!
    df["target_next_4h_wind_kmh"] = grp["wind_gust_kmh"].shift(-1)
    df["target_next_4h_hmax_m"] = grp["hmax"].shift(-1)
    df["target_next_4h_swh_m"] = df["target_next_4h_hmax_m"] / HMAX_TO_HS_FACTOR

    # Keep only strict 4h-ahead forecast transitions with valid lag-1 history
    before_transition_filter = len(df)
    df = df[
        (df["hours_to_next"] == 4.0)
        & (df["wind_gust_kmh_lag1"].notna())
        & (df["target_next_4h_wind_kmh"].notna())
        & (df["target_next_4h_hmax_m"].notna())
    ].copy()
    df = df.drop(columns=["prev_time", "next_time", "hours_from_prev", "hours_to_next"])
    df = df.reset_index(drop=True)

    print(f"  Rows with strict t+4h target & lag1 history: {len(df):,} (dropped {before_transition_filter - len(df):,})")

    # Float32 downcast for memory efficiency
    float_cols = df.select_dtypes(include=["float64"]).columns
    for c in float_cols:
        if c not in ["latitude", "longitude"]:
            df[c] = df[c].astype("float32")

    stats = {
        "raw_rows": raw_rows,
        "ocean_rows_before_dedup": ocean_rows_before_dedup,
        "duplicates_resolved": dup_count,
        "clean_4h_forecast_rows": len(df),
        "date_min": str(df["valid_time"].min()),
        "date_max": str(df["valid_time"].max()),
        "unique_timestamps": int(df["valid_time"].nunique()),
        "unique_latitudes": int(df["latitude"].nunique()),
        "unique_longitudes": int(df["longitude"].nunique()),
        "unique_grid_points": int(df[["latitude", "longitude"]].drop_duplicates().shape[0]),
        "missing_values_total": int(df.isna().sum().sum()),
    }
    return df, boat_thresholds, harbours, stats


def build_boat_expanded_ml_dataset(df_ocean: pd.DataFrame, boat_thresholds: list[dict]) -> tuple[pd.DataFrame, dict]:
    """Expand ocean dataset across all 4 boat types and assign Safe / Caution / Dangerous targets."""
    frames = []
    class_distributions = {}

    for boat in boat_thresholds:
        code = boat["code"]
        max_wind = float(boat["max_safe_wind_kmh"])
        max_wave = float(boat["max_safe_wave_m"])

        sub = df_ocean.copy()
        sub["boat_code"] = code
        sub["max_safe_wind_kmh"] = np.float32(max_wind)
        sub["max_safe_wave_m"] = np.float32(max_wave)

        # Future risk ratio relative to this boat's safety limits (using Hs ≈ Hmax / 1.86)
        wind_ratio = sub["target_next_4h_wind_kmh"] / max_wind
        wave_ratio = sub["target_next_4h_swh_m"] / max_wave
        risk_ratio = np.maximum(wind_ratio, wave_ratio)

        # Current risk ratio (for baseline comparison / feature signal)
        curr_wind_ratio = sub["wind_gust_kmh"] / max_wind
        curr_wave_ratio = sub["swh_est_m"] / max_wave
        sub["current_risk_ratio"] = np.maximum(curr_wind_ratio, curr_wave_ratio).astype("float32")

        sub["target_risk_level"] = np.where(
            risk_ratio >= DANGEROUS_RATIO_THRESHOLD,
            2,
            np.where(risk_ratio >= CAUTION_RATIO_THRESHOLD, 1, 0),
        ).astype("int8")

        label_map = {0: "Safe", 1: "Caution", 2: "Dangerous"}
        sub["target_risk_label"] = sub["target_risk_level"].map(label_map)
        sub["target_risk_score"] = np.clip(risk_ratio * 75.0, 0.0, 100.0).astype("float32")

        counts = sub["target_risk_label"].value_counts().to_dict()
        pcts = (sub["target_risk_label"].value_counts(normalize=True) * 100).round(2).to_dict()
        class_distributions[code] = {
            "max_safe_wind_kmh": max_wind,
            "max_safe_wave_m": max_wave,
            "counts": {k: int(v) for k, v in counts.items()},
            "percentages": {k: float(v) for k, v in pcts.items()},
        }
        frames.append(sub)

    df_ml = pd.concat(frames, ignore_index=True)
    return df_ml, class_distributions


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    df_ocean, boat_thresholds, harbours, base_stats = build_clean_ocean_dataset()
    df_ml, class_distributions = build_boat_expanded_ml_dataset(df_ocean, boat_thresholds)

    ocean_parquet = OUT_DIR / "era5_ocean_clean.parquet"
    sample_csv = OUT_DIR / "era5_ocean_clean_sample.csv"
    ml_parquet = OUT_DIR / "sea_safety_ml_ready.parquet"
    summary_json = OUT_DIR / "preprocessing_summary.json"

    df_ocean.to_parquet(ocean_parquet, index=False)
    df_ocean.head(5000).to_csv(sample_csv, index=False)
    df_ml.to_parquet(ml_parquet, index=False)

    summary = {
        "component": "Component 1 - Sea Safety & Boat Risk Prediction (Vidula)",
        "sources": {
            "era5_csv": "data/raw/sri_lanka_era5_final_merged.csv",
            "boat_thresholds": "data/raw/boat_thresholds.json",
            "harbours": "data/raw/habour.json",
        },
        "base_ocean_dataset": {
            **base_stats,
            "columns": list(df_ocean.columns),
            "file": str(ocean_parquet.relative_to(BASE_DIR)).replace("\\", "/"),
            "file_size_mb": round(ocean_parquet.stat().st_size / (1024 * 1024), 2),
        },
        "ml_ready_dataset": {
            "rows": len(df_ml),
            "columns_count": len(df_ml.columns),
            "missing_values_total": int(df_ml.isna().sum().sum()),
            "boat_types": [b["code"] for b in boat_thresholds],
            "harbours_count": len(harbours),
            "risk_labeling_rule": {
                "wave_height_proxy": f"Hs (swh_est_m) = hmax / {HMAX_TO_HS_FACTOR} (Rayleigh significant wave height approximation)",
                "Safe (0)": f"max(wind_ratio, wave_ratio) < {CAUTION_RATIO_THRESHOLD}",
                "Caution (1)": f"{CAUTION_RATIO_THRESHOLD} <= max(wind_ratio, wave_ratio) < {DANGEROUS_RATIO_THRESHOLD}",
                "Dangerous (2)": f"max(wind_ratio, wave_ratio) >= {DANGEROUS_RATIO_THRESHOLD}",
                "target_horizon": "t + 4 hours (strictly future, zero leakage)",
            },
            "class_distributions_by_boat": class_distributions,
            "file": str(ml_parquet.relative_to(BASE_DIR)).replace("\\", "/"),
            "file_size_mb": round(ml_parquet.stat().st_size / (1024 * 1024), 2),
        },
    }

    with open(summary_json, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    print("\n=== PREPROCESSING COMPLETE ===")
    print(f"Ocean clean parquet : {ocean_parquet} ({summary['base_ocean_dataset']['file_size_mb']} MB, {len(df_ocean):,} rows)")
    print(f"Sample CSV          : {sample_csv} (5,000 rows)")
    print(f"ML-ready parquet    : {ml_parquet} ({summary['ml_ready_dataset']['file_size_mb']} MB, {len(df_ml):,} rows)")
    print(f"Summary JSON        : {summary_json}")
    print(f"Total NaNs (ML df)  : {summary['ml_ready_dataset']['missing_values_total']}")
    print("\nClass distribution by boat type (t+4h risk label):")
    for code, info in class_distributions.items():
        print(f"  {code:5s}: {info['percentages']}")


if __name__ == "__main__":
    main()
