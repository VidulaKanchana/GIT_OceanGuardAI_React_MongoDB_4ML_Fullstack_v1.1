"""
Component 3 — Perishability-Aware Fish Market Value Forecasting (Navod)
Model Training & Evaluation Script

Trains 3 ML tasks:
  1) Model 3A (Regression)     : Next-day wholesale fish price (LKR/kg) — strict 80/20 time-based split
  2) Model 3B-1 (Regression)   : Fish freshness % (0–100) from FAO 348 perishability data
  3) Model 3B-2 (Classification): Fish quality grade (A / B / C / Spoiled)

Outputs (in component_3_market_value/saved_models/):
  - component3_price_model.joblib
  - component3_perishability_models.joblib
  - training_metrics.json
"""

from __future__ import annotations

import json
from pathlib import Path
import joblib
import numpy as np
import pandas as pd
from lightgbm import LGBMClassifier, LGBMRegressor
from sklearn.ensemble import RandomForestClassifier, RandomForestRegressor
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.metrics import (
    accuracy_score,
    classification_report,
    f1_score,
    mean_absolute_error,
    mean_squared_error,
    r2_score,
)
from sklearn.model_selection import train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
from xgboost import XGBClassifier, XGBRegressor


BASE_DIR = Path(__file__).resolve().parent.parent
PRICE_DATA = BASE_DIR / "data" / "processed" / "market_prices_2023_2024_ml_ready.parquet"
PERISH_DATA = BASE_DIR / "data" / "processed" / "fish_perishability_ml_ready.parquet"
MODEL_DIR = BASE_DIR / "saved_models"

PRICE_FEATURES = [
    "year", "month", "day_of_week", "is_weekend", "season_id",
    "month_sin", "month_cos", "dow_sin", "dow_cos",
    "market_id_num", "species_id_num",
    "market_fee_lkr_per_kg", "transport_cost_lkr_per_km",
    "ambient_temp_c", "max_wind_speed_kmh", "humidity_pct",
    "wholesale_price_lkr_per_kg", "price_lag1", "price_lag7",
    "price_diff1", "price_roll7_mean", "price_roll7_std",
]

PERISH_FEATURES = [
    "species_id", "fao_category_id", "fat_type_id", "storage_mode_id",
    "storage_temp_c", "rrs_tropical_eq6d", "rrs_sqrt_eq6c",
    "max_shelf_life_days_at_temp", "max_shelf_life_hours_at_temp",
    "hours_since_landing",
]


def train_price_model() -> tuple[dict, dict]:
    print("=== MODEL 3A: WHOLESALE FISH PRICE FORECASTING (REGRESSION) ===")
    df = pd.read_parquet(PRICE_DATA)
    df["date"] = pd.to_datetime(df["date"])
    df = df.sort_values(["date", "market_id", "species"]).reset_index(drop=True)

    market_map = {m: i for i, m in enumerate(sorted(df["market_id"].unique()))}
    species_map = {s: i for i, s in enumerate(sorted(df["species"].unique()))}
    season_map = {"NE_Monsoon": 0, "Inter_Monsoon": 1, "SW_Monsoon": 2}

    df["market_id_num"] = df["market_id"].map(market_map).astype("int8")
    df["species_id_num"] = df["species"].map(species_map).astype("int8")

    # Strict 80 / 20 time-based split (zero future leakage)
    unique_dates = np.sort(df["date"].unique())
    split_date = unique_dates[int(len(unique_dates) * 0.80)]
    train_df = df[df["date"] < split_date].copy()
    test_df = df[df["date"] >= split_date].copy()

    X_train = train_df[PRICE_FEATURES]
    y_train = train_df["target_next_day_price_lkr_per_kg"]
    X_test = test_df[PRICE_FEATURES]
    y_test = test_df["target_next_day_price_lkr_per_kg"]

    print(f"Split date: {str(split_date)[:10]} | Train: {len(X_train):,} | Test: {len(X_test):,}")

    models = {
        "Ridge": Pipeline([("scaler", StandardScaler()), ("reg", Ridge(alpha=1.0))]),
        "RandomForest": RandomForestRegressor(n_estimators=150, max_depth=14, min_samples_leaf=4, n_jobs=-1, random_state=42),
        "XGBoost": XGBRegressor(n_estimators=300, max_depth=6, learning_rate=0.05, subsample=0.8, colsample_bytree=0.8, n_jobs=-1, random_state=42),
        "LightGBM": LGBMRegressor(n_estimators=300, max_depth=8, learning_rate=0.05, subsample=0.8, colsample_bytree=0.8, n_jobs=-1, random_state=42, verbose=-1),
    }

    results = {}
    best_name, best_rmse, best_model = None, float("inf"), None

    for name, model in models.items():
        model.fit(X_train, y_train)
        preds = model.predict(X_test)
        mae = float(mean_absolute_error(y_test, preds))
        rmse = float(np.sqrt(mean_squared_error(y_test, preds)))
        r2 = float(r2_score(y_test, preds))
        results[name] = {"mae": round(mae, 2), "rmse": round(rmse, 2), "r2": round(r2, 4)}
        print(f"  {name:14s} -> MAE: {mae:.2f} LKR | RMSE: {rmse:.2f} LKR | R2: {r2:.4f}")
        if rmse < best_rmse:
            best_rmse, best_name, best_model = rmse, name, model

    print(f"Best Price Model: {best_name} (RMSE: {best_rmse:.2f} LKR)")

    bundle = {
        "model_name": best_name,
        "model": best_model,
        "feature_columns": PRICE_FEATURES,
        "market_map": market_map,
        "species_map": species_map,
        "season_map": season_map,
        "split_date": str(split_date)[:10],
        "metrics": results,
    }
    joblib.dump(bundle, MODEL_DIR / "component3_price_model.joblib", compress=3)
    return bundle, {"split_date": str(split_date)[:10], "train_rows": len(X_train), "test_rows": len(X_test), "best_model": best_name, "metrics": results}


def train_perishability_models() -> dict:
    print("\n=== MODEL 3B: FISH PERISHABILITY & QUALITY (FRESHNESS + GRADE) ===")
    df = pd.read_parquet(PERISH_DATA).copy()

    species_map = {s: i for i, s in enumerate(sorted(df["species"].unique()))}
    cat_map = {c: i for i, c in enumerate(sorted(df["fao_category"].unique()))}
    fat_map = {f: i for i, f in enumerate(sorted(df["fat_type"].unique()))}
    storage_map = {m: i for i, m in enumerate(sorted(df["storage_mode"].unique()))}
    grade_order = ["A_Good_Fresh", "B_Neutral", "C_Acceptable_Discount", "Spoiled_Rejected"]
    grade_map = {g: i for i, g in enumerate(grade_order)}
    inv_grade_map = {i: g for g, i in grade_map.items()}

    df["species_id"] = df["species"].map(species_map).astype("int8")
    df["fao_category_id"] = df["fao_category"].map(cat_map).astype("int8")
    df["fat_type_id"] = df["fat_type"].map(fat_map).astype("int8")
    df["storage_mode_id"] = df["storage_mode"].map(storage_map).astype("int8")
    df["grade_id"] = df["quality_grade"].map(grade_map).astype("int8")

    X = df[PERISH_FEATURES]
    y_fresh = df["freshness_pct"]
    y_grade = df["grade_id"]

    X_tr, X_te, yf_tr, yf_te, yg_tr, yg_te = train_test_split(
        X, y_fresh, y_grade, test_size=0.20, random_state=42, stratify=y_grade
    )

    # 3B-1: Freshness % Regression
    reg_models = {
        "Ridge": Pipeline([("scaler", StandardScaler()), ("reg", Ridge(alpha=1.0))]),
        "RandomForest": RandomForestRegressor(n_estimators=200, max_depth=14, random_state=42, n_jobs=-1),
        "XGBoost": XGBRegressor(n_estimators=250, max_depth=6, learning_rate=0.05, random_state=42, n_jobs=-1),
        "LightGBM": LGBMRegressor(n_estimators=250, max_depth=8, learning_rate=0.05, random_state=42, n_jobs=-1, verbose=-1),
    }
    fresh_metrics = {}
    best_reg_name, best_reg_rmse, best_reg_model = None, float("inf"), None
    for name, model in reg_models.items():
        model.fit(X_tr, yf_tr)
        preds = np.clip(model.predict(X_te), 0.0, 100.0)
        mae = float(mean_absolute_error(yf_te, preds))
        rmse = float(np.sqrt(mean_squared_error(yf_te, preds)))
        r2 = float(r2_score(yf_te, preds))
        fresh_metrics[name] = {"mae": round(mae, 2), "rmse": round(rmse, 2), "r2": round(r2, 4)}
        print(f"  [Freshness %] {name:14s} -> MAE: {mae:.2f}% | RMSE: {rmse:.2f}% | R2: {r2:.4f}")
        if rmse < best_reg_rmse:
            best_reg_rmse, best_reg_name, best_reg_model = rmse, name, model

    # 3B-2: Quality Grade Classification
    clf_models = {
        "LogisticRegression": Pipeline([("scaler", StandardScaler()), ("clf", LogisticRegression(max_iter=500, random_state=42))]),
        "RandomForest": RandomForestClassifier(n_estimators=200, max_depth=14, random_state=42, n_jobs=-1),
        "XGBoost": XGBClassifier(n_estimators=250, max_depth=6, learning_rate=0.05, eval_metric="mlogloss", random_state=42, n_jobs=-1),
        "LightGBM": LGBMClassifier(n_estimators=250, max_depth=8, learning_rate=0.05, random_state=42, n_jobs=-1, verbose=-1),
    }
    grade_metrics = {}
    best_clf_name, best_clf_f1, best_clf_model = None, -1.0, None
    for name, model in clf_models.items():
        model.fit(X_tr, yg_tr)
        preds = model.predict(X_te)
        acc = float(accuracy_score(yg_te, preds))
        macro_f1 = float(f1_score(yg_te, preds, average="macro"))
        grade_metrics[name] = {"accuracy": round(acc, 4), "macro_f1": round(macro_f1, 4)}
        print(f"  [Grade Clf ] {name:18s} -> Acc: {acc:.4f} | Macro F1: {macro_f1:.4f}")
        if macro_f1 > best_clf_f1:
            best_clf_f1, best_clf_name, best_clf_model = macro_f1, name, model

    best_clf_preds = best_clf_model.predict(X_te)
    print(f"\nBest Freshness Model: {best_reg_name} (RMSE: {best_reg_rmse:.2f}%)")
    print(f"Best Grade Model    : {best_clf_name} (Macro F1: {best_clf_f1:.4f})")
    print(classification_report(yg_te, best_clf_preds, target_names=grade_order, digits=4))

    bundle = {
        "freshness_model_name": best_reg_name,
        "freshness_model": best_reg_model,
        "grade_model_name": best_clf_name,
        "grade_model": best_clf_model,
        "feature_columns": PERISH_FEATURES,
        "species_map": species_map,
        "fao_category_map": cat_map,
        "fat_type_map": fat_map,
        "storage_mode_map": storage_map,
        "grade_map": inv_grade_map,
        "price_multiplier_by_grade": {
            "A_Good_Fresh": 1.00,
            "B_Neutral": 0.78,
            "C_Acceptable_Discount": 0.50,
            "Spoiled_Rejected": 0.00,
        },
        "metrics": {"freshness": fresh_metrics, "grade": grade_metrics},
    }
    joblib.dump(bundle, MODEL_DIR / "component3_perishability_models.joblib", compress=3)
    return {
        "train_rows": len(X_tr),
        "test_rows": len(X_te),
        "best_freshness_model": best_reg_name,
        "freshness_metrics": fresh_metrics,
        "best_grade_model": best_clf_name,
        "grade_metrics": grade_metrics,
    }


def main() -> None:
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    _, price_summary = train_price_model()
    perish_summary = train_perishability_models()

    summary = {
        "component": "Component 3 - Perishability-Aware Fish Market Value Forecasting (Navod)",
        "model_3a_price_forecasting": price_summary,
        "model_3b_perishability": perish_summary,
    }
    metrics_path = MODEL_DIR / "training_metrics.json"
    with open(metrics_path, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    print(f"\nSaved metrics JSON -> {metrics_path}")
    print("ALL COMPONENT 3 MODELS SAVED CLEANLY!")


if __name__ == "__main__":
    main()
