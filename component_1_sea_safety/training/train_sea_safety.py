"""
Component 1 — Sea Safety & Boat Risk Prediction (Vidula)
Model Training & Evaluation Script (Multi-class Classification: Safe / Caution / Dangerous)

Usage (local):
    python component_1_sea_safety/training/train_sea_safety.py

Inputs:
    component_1_sea_safety/data/processed/sea_safety_ml_ready.parquet

Outputs:
    component_1_sea_safety/saved_models/component1_sea_safety_model.joblib
    component_1_sea_safety/saved_models/training_metrics.json
"""

from __future__ import annotations

import json
from pathlib import Path
import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, classification_report, confusion_matrix, f1_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

try:
    from xgboost import XGBClassifier
except ImportError:
    XGBClassifier = None

try:
    from lightgbm import LGBMClassifier
except ImportError:
    LGBMClassifier = None


BASE_DIR = Path(__file__).resolve().parent.parent
DATA_PATH = BASE_DIR / "data" / "processed" / "sea_safety_ml_ready.parquet"
MODEL_DIR = BASE_DIR / "saved_models"
MODEL_PATH = MODEL_DIR / "component1_sea_safety_model.joblib"
METRICS_PATH = MODEL_DIR / "training_metrics.json"

BOAT_CODE_MAP = {"IMUL": 0, "DAY-B": 1, "OFRP": 2, "MTRB": 3}
SEASON_MAP = {
    "NE_Monsoon": 0,
    "First_Inter_Monsoon": 1,
    "SW_Monsoon": 2,
    "Second_Inter_Monsoon": 3,
}
LABEL_MAP = {0: "Safe", 1: "Caution", 2: "Dangerous"}

FEATURE_COLS = [
    "latitude",
    "longitude",
    "dist_to_nearest_harbour_km",
    "boat_code_id",
    "max_safe_wind_kmh",
    "max_safe_wave_m",
    "month",
    "day_of_year",
    "hour",
    "is_daytime",
    "month_sin",
    "month_cos",
    "hour_sin",
    "hour_cos",
    "season_id",
    "fg10",
    "wind_gust_kmh",
    "hmax",
    "swh_est_m",
    "mpww",
    "shww_filled",
    "has_direct_shww",
    "mwd_sin",
    "mwd_cos",
    "cbh",
    "cbh_is_missing",
    "cp",
    "mntpr",
    "wind_gust_kmh_lag1",
    "hmax_lag1",
    "swh_est_lag1",
    "mpww_lag1",
    "cp_lag1",
    "wind_gust_kmh_diff1",
    "hmax_diff1",
    "swh_est_diff1",
    "wind_gust_kmh_roll3_mean",
    "hmax_roll3_mean",
    "swh_est_roll3_mean",
    "current_risk_ratio",
]


def main() -> None:
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Loading dataset: {DATA_PATH}")
    df = pd.read_parquet(DATA_PATH)
    df["valid_time"] = pd.to_datetime(df["valid_time"])
    df = df.sort_values(["valid_time", "latitude", "longitude", "boat_code"]).reset_index(drop=True)

    df["boat_code_id"] = df["boat_code"].map(BOAT_CODE_MAP).astype("int8")
    df["season_id"] = df["monsoon_season"].map(SEASON_MAP).fillna(0).astype("int8")

    # Strict 80 / 20 time-based split (zero future leakage)
    unique_times = np.sort(df["valid_time"].unique())
    split_time = unique_times[int(len(unique_times) * 0.80)]
    train_df = df[df["valid_time"] < split_time].copy()
    test_df = df[df["valid_time"] >= split_time].copy()

    X_train, y_train = train_df[FEATURE_COLS], train_df["target_risk_level"].astype("int8")
    X_test, y_test = test_df[FEATURE_COLS], test_df["target_risk_level"].astype("int8")

    print(f"Split timestamp : {split_time}")
    print(f"Train rows      : {len(X_train):,}")
    print(f"Test rows       : {len(X_test):,}")

    models: dict = {
        "LogisticRegression": Pipeline([
            ("scaler", StandardScaler()),
            ("clf", LogisticRegression(max_iter=500, n_jobs=-1, random_state=42)),
        ]),
        "RandomForest": RandomForestClassifier(
            n_estimators=150,
            max_depth=16,
            min_samples_leaf=5,
            n_jobs=-1,
            random_state=42,
        ),
    }

    if XGBClassifier is not None:
        models["XGBoost"] = XGBClassifier(
            n_estimators=300,
            max_depth=8,
            learning_rate=0.05,
            subsample=0.8,
            colsample_bytree=0.8,
            tree_method="hist",
            eval_metric="mlogloss",
            n_jobs=-1,
            random_state=42,
        )

    if LGBMClassifier is not None:
        models["LightGBM"] = LGBMClassifier(
            n_estimators=300,
            max_depth=10,
            num_leaves=63,
            learning_rate=0.05,
            subsample=0.8,
            colsample_bytree=0.8,
            n_jobs=-1,
            random_state=42,
            verbose=-1,
        )

    results = {}
    best_name = None
    best_f1 = -1.0
    best_model = None

    for name, model in models.items():
        print(f"\n--- Training {name} ---")
        model.fit(X_train, y_train)
        preds = model.predict(X_test)
        acc = float(accuracy_score(y_test, preds))
        macro_f1 = float(f1_score(y_test, preds, average="macro"))
        weighted_f1 = float(f1_score(y_test, preds, average="weighted"))
        results[name] = {
            "accuracy": round(acc, 4),
            "macro_f1": round(macro_f1, 4),
            "weighted_f1": round(weighted_f1, 4),
        }
        print(f"  Accuracy: {acc:.4f} | Macro F1: {macro_f1:.4f} | Weighted F1: {weighted_f1:.4f}")
        if macro_f1 > best_f1:
            best_f1 = macro_f1
            best_name = name
            best_model = model

    best_preds = best_model.predict(X_test)
    report = classification_report(
        y_test, best_preds, target_names=["Safe", "Caution", "Dangerous"], digits=4
    )
    cm = confusion_matrix(y_test, best_preds).tolist()

    print(f"\n=== BEST MODEL: {best_name} (Macro F1: {best_f1:.4f}) ===")
    print(report)

    bundle = {
        "model_name": best_name,
        "model": best_model,
        "feature_columns": FEATURE_COLS,
        "boat_code_map": BOAT_CODE_MAP,
        "season_map": SEASON_MAP,
        "label_map": LABEL_MAP,
        "split_time": str(split_time),
        "metrics": results,
        "best_macro_f1": round(best_f1, 4),
        "confusion_matrix": cm,
    }
    joblib.dump(bundle, MODEL_PATH, compress=3)

    summary = {
        "best_model": best_name,
        "split_time": str(split_time),
        "train_rows": int(len(X_train)),
        "test_rows": int(len(X_test)),
        "metrics": results,
        "confusion_matrix": cm,
    }
    with open(METRICS_PATH, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    print(f"Saved model bundle : {MODEL_PATH}")
    print(f"Saved metrics JSON : {METRICS_PATH}")


if __name__ == "__main__":
    main()
