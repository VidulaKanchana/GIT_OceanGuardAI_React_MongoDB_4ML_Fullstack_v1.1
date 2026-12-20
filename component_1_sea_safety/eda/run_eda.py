"""
Component 1 — Sea Safety & Boat Risk Prediction (Vidula)
Exploratory Data Analysis (EDA) & Model Comparison Plots

Outputs (in component_1_sea_safety/eda/):
  - plots/01_risk_distribution_by_boat.png
  - plots/02_monthly_wind_wave_trends.png
  - plots/03_correlation_heatmap.png
  - plots/04_model_comparison.png
  - eda_summary.json
"""

from __future__ import annotations

import json
from pathlib import Path
import joblib
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd


BASE_DIR = Path(__file__).resolve().parent.parent
OCEAN_PATH = BASE_DIR / "data" / "processed" / "era5_ocean_clean.parquet"
ML_PATH = BASE_DIR / "data" / "processed" / "sea_safety_ml_ready.parquet"
MODEL_PATH = BASE_DIR / "saved_models" / "component1_sea_safety_model.joblib"
OUT_DIR = BASE_DIR / "eda"
PLOTS_DIR = OUT_DIR / "plots"


def plot_risk_by_boat(df_ml: pd.DataFrame) -> None:
    order = ["IMUL", "DAY-B", "OFRP", "MTRB"]
    ct = (
        pd.crosstab(df_ml["boat_code"], df_ml["target_risk_label"], normalize="index") * 100
    ).reindex(order)[["Safe", "Caution", "Dangerous"]]

    colors = ["#2e9f6b", "#f0a500", "#d64545"]
    ax = ct.plot(kind="bar", stacked=True, figsize=(9, 5.2), color=colors, edgecolor="white", width=0.62)
    plt.title("Component 1: t+4h Sea Safety Risk Distribution by Boat Type", fontsize=13, fontweight="bold", pad=12)
    plt.xlabel("Boat Type", fontsize=11)
    plt.ylabel("Percentage of Observations (%)", fontsize=11)
    plt.xticks(rotation=0, fontsize=10)
    plt.ylim(0, 105)
    plt.legend(title="Risk Level", loc="upper right", frameon=True)

    for i, boat in enumerate(order):
        cum = 0.0
        for col in ["Safe", "Caution", "Dangerous"]:
            val = ct.loc[boat, col]
            if val >= 6.0:
                ax.text(i, cum + val / 2.0, f"{val:.1f}%", ha="center", va="center", color="white", fontsize=9, fontweight="bold")
            cum += val

    plt.tight_layout()
    plt.savefig(PLOTS_DIR / "01_risk_distribution_by_boat.png", dpi=150)
    plt.close()


def plot_monthly_trends(df_ocean: pd.DataFrame) -> None:
    monthly = df_ocean.groupby("month").agg(
        wind_mean=("wind_gust_kmh", "mean"),
        wind_p95=("wind_gust_kmh", lambda s: np.percentile(s, 95)),
        swh_mean=("swh_est_m", "mean"),
        swh_p95=("swh_est_m", lambda s: np.percentile(s, 95)),
    ).reset_index()

    month_names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    fig, axes = plt.subplots(1, 2, figsize=(13, 4.8))

    axes[0].plot(monthly["month"], monthly["wind_mean"], marker="o", linewidth=2.2, label="Mean", color="#1f6fb2")
    axes[0].plot(monthly["month"], monthly["wind_p95"], marker="s", linewidth=2.0, linestyle="--", label="95th Percentile", color="#d64545")
    axes[0].fill_between(monthly["month"], monthly["wind_mean"], monthly["wind_p95"], alpha=0.12, color="#1f6fb2")
    axes[0].set_title("Monthly Wind Gust (km/h) — 2026", fontsize=12, fontweight="bold")
    axes[0].set_xticks(range(1, 13))
    axes[0].set_xticklabels(month_names, fontsize=9)
    axes[0].set_ylabel("Wind Gust (km/h)")
    axes[0].grid(alpha=0.25)
    axes[0].legend()

    axes[1].plot(monthly["month"], monthly["swh_mean"], marker="o", linewidth=2.2, label="Mean Hs", color="#2e9f6b")
    axes[1].plot(monthly["month"], monthly["swh_p95"], marker="s", linewidth=2.0, linestyle="--", label="95th Percentile Hs", color="#f0a500")
    axes[1].fill_between(monthly["month"], monthly["swh_mean"], monthly["swh_p95"], alpha=0.12, color="#2e9f6b")
    axes[1].set_title("Monthly Est. Significant Wave Height (Hs, m) — 2026", fontsize=12, fontweight="bold")
    axes[1].set_xticks(range(1, 13))
    axes[1].set_xticklabels(month_names, fontsize=9)
    axes[1].set_ylabel("Significant Wave Height (m)")
    axes[1].grid(alpha=0.25)
    axes[1].legend()

    plt.suptitle("Sri Lanka Offshore Monsoon Patterns (ERA5 Ocean Grid)", fontsize=13, fontweight="bold", y=1.02)
    plt.tight_layout()
    plt.savefig(PLOTS_DIR / "02_monthly_wind_wave_trends.png", dpi=150, bbox_inches="tight")
    plt.close()


def plot_correlation_heatmap(df_ocean: pd.DataFrame) -> None:
    cols = [
        "wind_gust_kmh", "hmax", "swh_est_m", "mpww",
        "shww_filled", "cbh", "cp", "dist_to_nearest_harbour_km",
        "target_next_4h_wind_kmh", "target_next_4h_swh_m",
    ]
    labels = [
        "Wind Gust", "Hmax", "Hs (est)", "Wave Period",
        "SHWW", "Cloud Base", "Precip (cp)", "Harbour Dist",
        "Next 4h Wind", "Next 4h Hs",
    ]
    corr = df_ocean[cols].corr()

    fig, ax = plt.subplots(figsize=(9.5, 7.5))
    im = ax.imshow(corr.values, cmap="coolwarm", vmin=-1, vmax=1)
    ax.set_xticks(range(len(labels)))
    ax.set_yticks(range(len(labels)))
    ax.set_xticklabels(labels, rotation=35, ha="right", fontsize=9)
    ax.set_yticklabels(labels, fontsize=9)

    for i in range(len(labels)):
        for j in range(len(labels)):
            val = corr.values[i, j]
            ax.text(j, i, f"{val:.2f}", ha="center", va="center", fontsize=8, color="black" if abs(val) < 0.65 else "white")

    plt.colorbar(im, ax=ax, fraction=0.046, pad=0.04, label="Pearson Correlation")
    ax.set_title("Component 1: Feature Correlation Matrix (ERA5 Ocean Data)", fontsize=13, fontweight="bold", pad=12)
    plt.tight_layout()
    plt.savefig(PLOTS_DIR / "03_correlation_heatmap.png", dpi=150)
    plt.close()


def plot_model_comparison() -> dict | None:
    if not MODEL_PATH.exists():
        return None
    bundle = joblib.load(MODEL_PATH)
    metrics = bundle["metrics"]
    names = list(metrics.keys())
    accs = [metrics[n]["accuracy"] * 100 for n in names]
    f1s = [metrics[n]["macro_f1"] * 100 for n in names]

    x = np.arange(len(names))
    w = 0.34
    fig, ax = plt.subplots(figsize=(9, 5))
    b1 = ax.bar(x - w / 2, accs, w, label="Accuracy (%)", color="#1f6fb2")
    b2 = ax.bar(x + w / 2, f1s, w, label="Macro F1 (%)", color="#2e9f6b")

    ax.set_xticks(x)
    ax.set_xticklabels(names, fontsize=10)
    ax.set_ylim(75, 100)
    ax.set_ylabel("Score (%)")
    ax.set_title(f"Component 1: Model Comparison (Best: {bundle['model_name']})", fontsize=13, fontweight="bold", pad=12)
    ax.legend()
    ax.grid(axis="y", alpha=0.25)

    for bars in (b1, b2):
        for bar in bars:
            h = bar.get_height()
            ax.text(bar.get_x() + bar.get_width() / 2, h + 0.4, f"{h:.2f}%", ha="center", va="bottom", fontsize=8.5, fontweight="bold")

    plt.tight_layout()
    plt.savefig(PLOTS_DIR / "04_model_comparison.png", dpi=150)
    plt.close()
    return metrics


def main() -> None:
    PLOTS_DIR.mkdir(parents=True, exist_ok=True)
    df_ocean = pd.read_parquet(OCEAN_PATH)
    df_ml = pd.read_parquet(ML_PATH, columns=["boat_code", "target_risk_label"])

    plot_risk_by_boat(df_ml)
    plot_monthly_trends(df_ocean)
    plot_correlation_heatmap(df_ocean)
    model_metrics = plot_model_comparison()

    summary = {
        "ocean_rows": int(len(df_ocean)),
        "ml_expanded_rows": int(len(df_ml)),
        "date_range": [str(df_ocean["valid_time"].min()), str(df_ocean["valid_time"].max())],
        "key_stats": {
            "wind_gust_kmh": {
                "mean": round(float(df_ocean["wind_gust_kmh"].mean()), 2),
                "median": round(float(df_ocean["wind_gust_kmh"].median()), 2),
                "max": round(float(df_ocean["wind_gust_kmh"].max()), 2),
            },
            "hmax_m": {
                "mean": round(float(df_ocean["hmax"].mean()), 2),
                "median": round(float(df_ocean["hmax"].median()), 2),
                "max": round(float(df_ocean["hmax"].max()), 2),
            },
            "swh_est_m": {
                "mean": round(float(df_ocean["swh_est_m"].mean()), 2),
                "median": round(float(df_ocean["swh_est_m"].median()), 2),
                "max": round(float(df_ocean["swh_est_m"].max()), 2),
            },
        },
        "model_metrics": model_metrics,
    }
    with open(OUT_DIR / "eda_summary.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    print("EDA COMPLETE! Generated plots in:", PLOTS_DIR)
    for p in sorted(PLOTS_DIR.glob("*.png")):
        print("  -", p.name)


if __name__ == "__main__":
    main()
