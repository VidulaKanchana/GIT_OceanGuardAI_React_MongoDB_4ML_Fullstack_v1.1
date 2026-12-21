"""
Component 3 — Perishability-Aware Fish Market Value Forecasting (Navod)
Exploratory Data Analysis (EDA) & Model Comparison Plots

Outputs (in component_3_market_value/eda/):
  - plots/01_avg_price_by_species.png
  - plots/02_monthly_price_trends.png
  - plots/03_spoilage_curves_by_storage.png
  - plots/04_model_comparison.png
  - eda_summary.json
"""

from __future__ import annotations

import json
from pathlib import Path
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd


BASE_DIR = Path(__file__).resolve().parent.parent
PRICE_PATH = BASE_DIR / "data" / "processed" / "market_prices_2023_2024_ml_ready.parquet"
PERISH_PATH = BASE_DIR / "data" / "processed" / "fish_perishability_ml_ready.parquet"
METRICS_PATH = BASE_DIR / "saved_models" / "training_metrics.json"
OUT_DIR = BASE_DIR / "eda"
PLOTS_DIR = OUT_DIR / "plots"


def plot_avg_price_by_species(df: pd.DataFrame) -> None:
    avg_p = df.groupby("species")["wholesale_price_lkr_per_kg"].mean().sort_values()
    fig, ax = plt.subplots(figsize=(9.5, 5.5))
    bars = ax.barh(avg_p.index, avg_p.values, color="#1f6fb2", edgecolor="white")
    ax.set_title("Component 3: Average Wholesale Price by Species (2023–2024)", fontsize=13, fontweight="bold", pad=12)
    ax.set_xlabel("Average Wholesale Price (LKR / kg)")
    ax.grid(axis="x", alpha=0.25)
    for bar in bars:
        w = bar.get_width()
        ax.text(w + 18, bar.get_y() + bar.get_height() / 2, f"Rs {w:.0f}", va="center", fontsize=8.5, fontweight="bold")
    plt.tight_layout()
    plt.savefig(PLOTS_DIR / "01_avg_price_by_species.png", dpi=150)
    plt.close()


def plot_monthly_trends(df: pd.DataFrame) -> None:
    top_sp = ["Thora", "Thalapath", "Kelawalla", "Balaya", "Salaya"]
    sub = df[df["species"].isin(top_sp)]
    monthly = sub.groupby(["month", "species"])["wholesale_price_lkr_per_kg"].mean().unstack()
    month_names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

    fig, ax = plt.subplots(figsize=(10.5, 5.2))
    for sp in top_sp:
        if sp in monthly.columns:
            ax.plot(monthly.index, monthly[sp], marker="o", linewidth=2.0, label=sp)
    ax.set_xticks(range(1, 13))
    ax.set_xticklabels(month_names, fontsize=9)
    ax.set_title("Monthly Wholesale Price Trends — Key Sri Lankan Species (2023–2024)", fontsize=13, fontweight="bold", pad=12)
    ax.set_ylabel("Wholesale Price (LKR / kg)")
    ax.grid(alpha=0.25)
    ax.legend(title="Species")
    plt.tight_layout()
    plt.savefig(PLOTS_DIR / "02_monthly_price_trends.png", dpi=150)
    plt.close()


def plot_spoilage_curves(df_p: pd.DataFrame) -> None:
    modes = ["Proper_Crushed_Ice_0C", "Chilled_Storage_5C", "Poor_Icing_10C", "Ambient_Tropical_30C"]
    sub = df_p[(df_p["species"] == "Kelawalla") & (df_p["storage_mode"].isin(modes))]
    fig, ax = plt.subplots(figsize=(9.5, 5.2))
    for m in modes:
        g = sub[sub["storage_mode"] == m].sort_values("hours_since_landing")
        ax.plot(g["hours_since_landing"], g["freshness_pct"], marker="o", markersize=3, linewidth=2.2, label=m.replace("_", " "))
    ax.axhline(80, color="#2e9f6b", linestyle="--", linewidth=1, alpha=0.7, label="Grade A threshold (80%)")
    ax.axhline(55, color="#f0a500", linestyle="--", linewidth=1, alpha=0.7, label="Grade B threshold (55%)")
    ax.set_title("FAO 348 Freshness Decay Curve — Kelawalla by Storage Mode", fontsize=13, fontweight="bold", pad=12)
    ax.set_xlabel("Hours Since Landing")
    ax.set_ylabel("Freshness (%)")
    ax.set_ylim(0, 105)
    ax.grid(alpha=0.25)
    ax.legend(fontsize=8.5)
    plt.tight_layout()
    plt.savefig(PLOTS_DIR / "03_spoilage_curves_by_storage.png", dpi=150)
    plt.close()


def plot_model_comparison() -> dict | None:
    if not METRICS_PATH.exists():
        return None
    with open(METRICS_PATH, "r", encoding="utf-8") as f:
        metrics = json.load(f)

    p_m = metrics["model_3a_price_forecasting"]["metrics"]
    g_m = metrics["model_3b_perishability"]["grade_metrics"]

    fig, axes = plt.subplots(1, 2, figsize=(12.5, 4.8))

    p_names = list(p_m.keys())
    p_rmse = [p_m[n]["rmse"] for n in p_names]
    bars1 = axes[0].bar(p_names, p_rmse, color="#1f6fb2", width=0.55)
    axes[0].set_title(f"Model 3A: Price Forecasting RMSE (Best: {metrics['model_3a_price_forecasting']['best_model']})", fontsize=11, fontweight="bold")
    axes[0].set_ylabel("RMSE (LKR / kg — lower is better)")
    axes[0].grid(axis="y", alpha=0.25)
    for bar in bars1:
        h = bar.get_height()
        axes[0].text(bar.get_x() + bar.get_width() / 2, h + 1.0, f"{h:.1f}", ha="center", va="bottom", fontsize=8.5, fontweight="bold")

    g_names = list(g_m.keys())
    g_f1 = [g_m[n]["macro_f1"] * 100 for n in g_names]
    bars2 = axes[1].bar(g_names, g_f1, color="#2e9f6b", width=0.55)
    axes[1].set_title(f"Model 3B: Quality Grade Macro F1 (Best: {metrics['model_3b_perishability']['best_grade_model']})", fontsize=11, fontweight="bold")
    axes[1].set_ylabel("Macro F1 (%)")
    axes[1].set_ylim(70, 105)
    axes[1].grid(axis="y", alpha=0.25)
    for bar in bars2:
        h = bar.get_height()
        axes[1].text(bar.get_x() + bar.get_width() / 2, h + 0.5, f"{h:.1f}%", ha="center", va="bottom", fontsize=8.5, fontweight="bold")

    plt.suptitle("Component 3: Model Performance Comparison", fontsize=13, fontweight="bold", y=1.02)
    plt.tight_layout()
    plt.savefig(PLOTS_DIR / "04_model_comparison.png", dpi=150, bbox_inches="tight")
    plt.close()
    return metrics


def main() -> None:
    PLOTS_DIR.mkdir(parents=True, exist_ok=True)
    df_prices = pd.read_parquet(PRICE_PATH)
    df_perish = pd.read_parquet(PERISH_PATH)

    plot_avg_price_by_species(df_prices)
    plot_monthly_trends(df_prices)
    plot_spoilage_curves(df_perish)
    metrics = plot_model_comparison()

    summary = {
        "price_rows": int(len(df_prices)),
        "perishability_rows": int(len(df_perish)),
        "species_count": int(df_prices["species"].nunique()),
        "markets_count": int(df_prices["market_id"].nunique()),
        "metrics": metrics,
    }
    with open(OUT_DIR / "eda_summary.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    print("COMPONENT 3 EDA COMPLETE! Generated plots in:", PLOTS_DIR)
    for p in sorted(PLOTS_DIR.glob("*.png")):
        print("  -", p.name)


if __name__ == "__main__":
    main()
