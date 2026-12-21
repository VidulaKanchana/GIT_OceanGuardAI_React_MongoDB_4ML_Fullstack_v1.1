"""
Component 4 — Journey Fuel Consumption Estimation (Shan)
Model Training & Evaluation Script (Regression: target_fuel_liters)

Usage:
    python component_4_fuel_consumption/training/train_fuel.py

Outputs (in component_4_fuel_consumption/saved_models/):
    - component4_fuel_model.joblib
    - training_metrics.json
"""

from __future__ import annotations

import json
from pathlib import Path
import joblib
import numpy as np
import pandas as pd
from lightgbm import LGBMRegressor
from sklearn.ensemble import RandomForestRegressor
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
from xgboost import XGBRegressor


BASE_DIR = Path(__file__).resolve().parent.parent
DATA_PATH = BASE_DIR / "data" / "processed" / "fuel_trips_ml_ready.parquet"
MODEL_DIR = BASE_DIR / "saved_models"
MODEL_PATH = MODEL_DIR / "component4_fuel_model.joblib"
METRICS_PATH = MODEL_DIR / "training_metrics.json"

SEASON_MAP = {
    "NE_Monsoon": 0,
    "First_Inter_Monsoon": 1,
    "SW_Monsoon": 2,
    "Second_Inter_Monsoon": 3,
}

FEATURE_COLS = [
    "boat_code_id",
    "base_speed_kmh",
    "base_burn_l_per_hr",
    "planned_speed_kmh",
    "distance_km",
    "heading_sin",
    "heading_cos",
    "latitude",
    "longitude",
    "uo",
    "vo",
    "current_speed_ms",
    "head_current_kmh",
    "wind_gust_kmh",
    "swh_est_m",
    "month",
    "month_sin",
    "month_cos",
    "season_id",
]


def main() -> None:
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Loading dataset: {DATA_PATH}")
    df = pd.read_parquet(DATA_PATH)
    df["date"] = pd.to_datetime(df["date"])
    df = df.sort_values(["date", "boat_code_id"]).reset_index(drop=True)
    df["season_id"] = df["monsoon_season"].map(SEASON_MAP).fillna(0).astype("int8")

    # Strict 80 / 20 time-based split
    unique_dates = np.sort(df["date"].unique())
    split_date = unique_dates[int(len(unique_dates) * 0.80)]
    train_df = df[df["date"] < split_date].copy()
    test_df = df[df["date"] >= split_date].copy()

    X_train = train_df[FEATURE_COLS]
    y_train = train_df["target_fuel_liters"]
    X_test = test_df[FEATURE_COLS]
    y_test = test_df["target_fuel_liters"]

    print(f"Split date: {str(split_date)[:10]} | Train: {len(X_train):,} | Test: {len(X_test):,}")

    models = {
        "Ridge": Pipeline([("scaler", StandardScaler()), ("reg", Ridge(alpha=1.0))]),
        "RandomForest": RandomForestRegressor(n_estimators=150, max_depth=16, min_samples_leaf=3, n_jobs=-1, random_state=42),
        "XGBoost": XGBRegressor(n_estimators=350, max_depth=7, learning_rate=0.05, subsample=0.85, colsample_bytree=0.85, n_jobs=-1, random_state=42),
        "LightGBM": LGBMRegressor(n_estimators=350, max_depth=9, num_leaves=63, learning_rate=0.05, subsample=0.85, colsample_bytree=0.85, n_jobs=-1, random_state=42, verbose=-1),
    }

    results = {}
    best_name, best_rmse, best_model = None, float("inf"), None

    for name, model in models.items():
        model.fit(X_train, y_train)
        preds = np.maximum(0.5, model.predict(X_test))
        mae = float(mean_absolute_error(y_test, preds))
        rmse = float(np.sqrt(mean_squared_error(y_test, preds)))
        r2 = float(r2_score(y_test, preds))
        results[name] = {"mae_liters": round(mae, 2), "rmse_liters": round(rmse, 2), "r2": round(r2, 4)}
        print(f"  {name:14s} -> MAE: {mae:.2f} L | RMSE: {rmse:.2f} L | R2: {r2:.4f}")
        if rmse < best_rmse:
            best_rmse, best_name, best_model = rmse, name, model

    print(f"\n=== BEST FUEL MODEL: {best_name} (RMSE: {best_rmse:.2f} L) ===")

    bundle = {
        "model_name": best_name,
        "model": best_model,
        "feature_columns": FEATURE_COLS,
        "season_map": SEASON_MAP,
        "split_date": str(split_date)[:10],
        "metrics": results,
        "best_rmse_liters": round(best_rmse, 2),
    }
    joblib.dump(bundle, MODEL_PATH, compress=3)

    summary = {
        "component": "Component 4 - Journey Fuel Consumption Estimation (Shan)",
        "best_model": best_name,
        "split_date": str(split_date)[:10],
        "train_rows": int(len(X_train)),
        "test_rows": int(len(X_test)),
        "metrics": results,
    }
    with open(METRICS_PATH, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    print(f"Saved model   : {MODEL_PATH}")
    print(f"Saved metrics : {METRICS_PATH}")


if __name__ == "__main__":
    main()
