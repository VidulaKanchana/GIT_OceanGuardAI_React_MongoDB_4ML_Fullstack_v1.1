"""
Component 2 — Fish Abundance Location Mapping & PFZ (Pasan)
Model Training & Evaluation Script (Multi-class Classification: Low / Medium / High)

Usage (local):
    python component_2_fish_abundance/training/train_pfz.py

Inputs:
    component_2_fish_abundance/data/processed/pfz_colab_ready.parquet

Outputs:
    component_2_fish_abundance/saved_models/component2_pfz_model.joblib
    component_2_fish_abundance/saved_models/training_metrics.json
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
DATA_PATH = BASE_DIR / "data" / "processed" / "pfz_colab_ready.parquet"
MODEL_DIR = BASE_DIR / "saved_models"
MODEL_PATH = MODEL_DIR / "component2_pfz_model.joblib"
METRICS_PATH = MODEL_DIR / "training_metrics.json"

SEASON_MAP = {
    "NE_Monsoon": 0,
    "First_Inter_Monsoon": 1,
    "SW_Monsoon": 2,
    "Second_Inter_Monsoon": 3,
}
LABEL_MAP = {0: "Low", 1: "Medium", 2: "High"}

FEATURE_COLS = [
    "latitude",
    "longitude",
    "deptho",
    "depth_zone_id",
    "dist_to_nearest_harbour_km",
    "month",
    "day_of_year",
    "month_sin",
    "month_cos",
    "season_id",
    "thetao",
    "uo",
    "vo",
    "current_speed_ms",
    "current_dir_sin",
    "current_dir_cos",
    "chl",
    "log_chl",
    "sst_gradient",
    "thetao_lag1",
    "thetao_diff1",
    "thetao_roll7_mean",
    "chl_lag1",
    "chl_diff1",
    "chl_roll7_mean",
    "current_speed_ms_lag1",
    "current_speed_ms_diff1",
    "current_speed_ms_roll7_mean",
    "sst_gradient_lag1",
    "sst_gradient_diff1",
    "sst_gradient_roll7_mean",
    "current_pfz_score",
]


def main() -> None:
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Loading dataset: {DATA_PATH}")
    df = pd.read_parquet(DATA_PATH)
    df["time"] = pd.to_datetime(df["time"])
    df = df.sort_values(["time", "latitude", "longitude"]).reset_index(drop=True)
    df["season_id"] = df["monsoon_season"].map(SEASON_MAP).fillna(0).astype("int8")

    # Strict 80 / 20 time-based split (zero future leakage)
    unique_times = np.sort(df["time"].unique())
    split_time = unique_times[int(len(unique_times) * 0.80)]
    train_df = df[df["time"] < split_time].copy()
    test_df = df[df["time"] >= split_time].copy()

    X_train, y_train = train_df[FEATURE_COLS], train_df["target_pfz_level"].astype("int8")
    X_test, y_test = test_df[FEATURE_COLS], test_df["target_pfz_level"].astype("int8")

    print(f"Split date : {split_time}")
    print(f"Train rows : {len(X_train):,}")
    print(f"Test rows  : {len(X_test):,}")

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
    best_name, best_f1, best_model = None, -1.0, None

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
            best_f1, best_name, best_model = macro_f1, name, model

    best_preds = best_model.predict(X_test)
    print(f"\n=== BEST MODEL: {best_name} (Macro F1: {best_f1:.4f}) ===")
    print(classification_report(y_test, best_preds, target_names=["Low", "Medium", "High"], digits=4))

    bundle = {
        "model_name": best_name,
        "model": best_model,
        "feature_columns": FEATURE_COLS,
        "season_map": SEASON_MAP,
        "label_map": LABEL_MAP,
        "split_time": str(split_time),
        "metrics": results,
        "best_macro_f1": round(best_f1, 4),
        "confusion_matrix": confusion_matrix(y_test, best_preds).tolist(),
    }
    joblib.dump(bundle, MODEL_PATH, compress=3)

    summary = {
        "best_model": best_name,
        "split_time": str(split_time),
        "train_rows": int(len(X_train)),
        "test_rows": int(len(X_test)),
        "metrics": results,
        "confusion_matrix": bundle["confusion_matrix"],
    }
    with open(METRICS_PATH, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    print(f"Saved model bundle : {MODEL_PATH}")
    print(f"Saved metrics JSON : {METRICS_PATH}")


if __name__ == "__main__":
    main()
