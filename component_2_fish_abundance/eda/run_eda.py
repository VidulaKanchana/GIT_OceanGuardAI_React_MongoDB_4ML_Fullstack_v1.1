"""
Component 2 — Fish Abundance Location Mapping & PFZ (Pasan)
Exploratory Data Analysis (EDA) & Model Comparison Plots

Outputs (in component_2_fish_abundance/eda/):
  - plots/01_pfz_class_distribution.png
  - plots/02_monthly_sst_chl_trends.png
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
DATA_PATH = BASE_DIR / "data" / "processed" / "pfz_colab_ready.parquet"
MODEL_PATH = BASE_DIR / "saved_models" / "component2_pfz_model.joblib"
OUT_DIR = BASE_DIR / "eda"
PLOTS_DIR = OUT_DIR / "plots"


def plot_pfz_distribution(df: pd.DataFrame) -> None:
    depth_map = {0: "Coastal (<200m)", 1: "Shelf/Slope (200-1000m)", 2: "Deep Sea (>1000m)"}
    df = df.copy()
    df["depth_zone"] = df["depth_zone_id"].map(depth_map)
    order = ["Coastal (<200m)", "Shelf/Slope (200-1000m)", "Deep Sea (>1000m)"]

    ct = (
        pd.crosstab(df["depth_zone"], df["target_pfz_label"], normalize="index") * 100
    ).reindex(order)[["Low", "Medium", "High"]]

    colors = ["#c4514b", "#f0a500", "#2e9f6b"]
    ax = ct.plot(kind="bar", stacked=True, figsize=(9.2, 5.2), color=colors, edgecolor="white", width=0.58)
    plt.title("Component 2: t+1 Day PFZ Abundance Distribution by Depth Zone", fontsize=13, fontweight="bold", pad=12)
    plt.xlabel("Ocean Depth Zone", fontsize=11)
    plt.ylabel("Percentage of Observations (%)", fontsize=11)
    plt.xticks(rotation=0, fontsize=10)
    plt.ylim(0, 105)
    plt.legend(title="PFZ Class", loc="upper right", frameon=True)

    for i, zone in enumerate(order):
        cum = 0.0
        for col in ["Low", "Medium", "High"]:
            val = ct.loc[zone, col]
            if val >= 6.0:
                ax.text(i, cum + val / 2.0, f"{val:.1f}%", ha="center", va="center", color="white", fontsize=9, fontweight="bold")
            cum += val

    plt.tight_layout()
    plt.savefig(PLOTS_DIR / "01_pfz_class_distribution.png", dpi=150)
    plt.close()


def plot_monthly_trends(df: pd.DataFrame) -> None:
    monthly = df.groupby("month").agg(
        sst_mean=("thetao", "mean"),
        chl_mean=("chl", "mean"),
        chl_p90=("chl", lambda s: np.percentile(s, 90)),
        pfz_mean=("target_pfz_score", "mean"),
    ).reset_index()

    month_names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    fig, axes = plt.subplots(1, 2, figsize=(13, 4.8))

    axes[0].plot(monthly["month"], monthly["chl_mean"], marker="o", linewidth=2.2, label="Mean Chl-a", color="#2e9f6b")
    axes[0].plot(monthly["month"], monthly["chl_p90"], marker="s", linewidth=2.0, linestyle="--", label="90th Percentile Chl-a", color="#1f6fb2")
    axes[0].fill_between(monthly["month"], monthly["chl_mean"], monthly["chl_p90"], alpha=0.12, color="#2e9f6b")
    axes[0].set_title("Monthly Chlorophyll-a (mg/m³) — 2025–2026", fontsize=12, fontweight="bold")
    axes[0].set_xticks(range(1, 13))
    axes[0].set_xticklabels(month_names, fontsize=9)
    axes[0].set_ylabel("Chlorophyll-a (mg/m³)")
    axes[0].grid(alpha=0.25)
    axes[0].legend()

    axes[1].plot(monthly["month"], monthly["sst_mean"], marker="o", linewidth=2.2, label="Mean SST (°C)", color="#d64545")
    axes[1].axhspan(27.5, 29.5, alpha=0.14, color="#2e9f6b", label="Optimal Pelagic Band (27.5–29.5°C)")
    axes[1].set_title("Monthly Sea Surface Temperature (°C) — 2025–2026", fontsize=12, fontweight="bold")
    axes[1].set_xticks(range(1, 13))
    axes[1].set_xticklabels(month_names, fontsize=9)
    axes[1].set_ylabel("SST (°C)")
    axes[1].grid(alpha=0.25)
    axes[1].legend()

    plt.suptitle("Sri Lanka Marine Productivity Patterns (Copernicus 2025–2026)", fontsize=13, fontweight="bold", y=1.02)
    plt.tight_layout()
    plt.savefig(PLOTS_DIR / "02_monthly_sst_chl_trends.png", dpi=150, bbox_inches="tight")
    plt.close()


def plot_correlation_heatmap(df: pd.DataFrame) -> None:
    cols = [
        "chl", "log_chl", "thetao", "sst_gradient",
        "current_speed_ms", "deptho", "dist_to_nearest_harbour_km",
        "current_pfz_score", "target_pfz_score",
    ]
    labels = [
        "Chl-a", "log(Chl-a)", "SST", "SST Gradient",
        "Current Spd", "Depth (m)", "Harbour Dist",
        "Current PFZ", "Next-Day PFZ",
    ]
    corr = df[cols].corr()

    fig, ax = plt.subplots(figsize=(9.2, 7.2))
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
    ax.set_title("Component 2: PFZ Feature Correlation Matrix", fontsize=13, fontweight="bold", pad=12)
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
    ax.set_ylim(75, 90)
    ax.set_ylabel("Score (%)")
    ax.set_title(f"Component 2: Model Comparison (Best: {bundle['model_name']})", fontsize=13, fontweight="bold", pad=12)
    ax.legend()
    ax.grid(axis="y", alpha=0.25)

    for bars in (b1, b2):
        for bar in bars:
            h = bar.get_height()
            ax.text(bar.get_x() + bar.get_width() / 2, h + 0.25, f"{h:.2f}%", ha="center", va="bottom", fontsize=8.5, fontweight="bold")

    plt.tight_layout()
    plt.savefig(PLOTS_DIR / "04_model_comparison.png", dpi=150)
    plt.close()
    return metrics


def main() -> None:
    PLOTS_DIR.mkdir(parents=True, exist_ok=True)
    df = pd.read_parquet(DATA_PATH)

    plot_pfz_distribution(df)
    plot_monthly_trends(df)
    plot_correlation_heatmap(df)
    model_metrics = plot_model_comparison()

    summary = {
        "rows_analyzed": int(len(df)),
        "date_range": [str(df["time"].min()), str(df["time"].max())],
        "key_stats": {
            "chl_mg_m3": {
                "mean": round(float(df["chl"].mean()), 3),
                "median": round(float(df["chl"].median()), 3),
                "max": round(float(df["chl"].max()), 3),
            },
            "sst_celsius": {
                "mean": round(float(df["thetao"].mean()), 2),
                "median": round(float(df["thetao"].median()), 2),
                "min": round(float(df["thetao"].min()), 2),
                "max": round(float(df["thetao"].max()), 2),
            },
            "current_speed_ms": {
                "mean": round(float(df["current_speed_ms"].mean()), 3),
                "max": round(float(df["current_speed_ms"].max()), 3),
            },
            "deptho_m": {
                "mean": round(float(df["deptho"].mean()), 1),
                "max": round(float(df["deptho"].max()), 1),
            },
        },
        "model_metrics": model_metrics,
    }
    with open(OUT_DIR / "eda_summary.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    print("COMPONENT 2 EDA COMPLETE! Generated plots in:", PLOTS_DIR)
    for p in sorted(PLOTS_DIR.glob("*.png")):
        print("  -", p.name)


if __name__ == "__main__":
    main()
