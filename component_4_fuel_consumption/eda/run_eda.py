"""
Component 4 — Journey Fuel Consumption Estimation (Shan)
Exploratory Data Analysis (EDA) & Model Comparison Plots

Outputs (in component_4_fuel_consumption/eda/):
  - plots/01_fuel_burn_by_boat_type.png
  - plots/02_distance_vs_fuel_liters.png
  - plots/03_weather_current_impact.png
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
DATA_PATH = BASE_DIR / "data" / "processed" / "fuel_trips_ml_ready.parquet"
METRICS_PATH = BASE_DIR / "saved_models" / "training_metrics.json"
OUT_DIR = BASE_DIR / "eda"
PLOTS_DIR = OUT_DIR / "plots"


def plot_fuel_by_boat(df: pd.DataFrame) -> None:
    order = ["IMUL", "DAY-B", "OFRP", "MTRB"]
    means = df.groupby("boat_code")["target_fuel_liters"].mean().reindex(order)
    colors = ["#0b4f8c", "#1c7ed6", "#0ea5a4", "#2e9f6b"]
    fig, ax = plt.subplots(figsize=(8.8, 4.8))
    bars = ax.bar(means.index, means.values, color=colors, width=0.55)
    ax.set_title("Component 4: Average Trip Fuel Consumption by Boat Type", fontsize=13, fontweight="bold", pad=12)
    ax.set_ylabel("Mean Fuel Consumption (Liters)")
    ax.grid(axis="y", alpha=0.25)
    for bar in bars:
        h = bar.get_height()
        ax.text(bar.get_x() + bar.get_width() / 2, h + 2.0, f"{h:.1f} L", ha="center", va="bottom", fontsize=9, fontweight="bold")
    plt.tight_layout()
    plt.savefig(PLOTS_DIR / "01_fuel_burn_by_boat_type.png", dpi=150)
    plt.close()


def plot_distance_vs_fuel(df: pd.DataFrame) -> None:
    sample = df.sample(n=min(4000, len(df)), random_state=42)
    colors = {"IMUL": "#0b4f8c", "DAY-B": "#1c7ed6", "OFRP": "#0ea5a4", "MTRB": "#d97706"}
    fig, ax = plt.subplots(figsize=(9.5, 5.2))
    for code, col in colors.items():
        sub = sample[sample["boat_code"] == code]
        ax.scatter(sub["distance_km"], sub["target_fuel_liters"], s=10, alpha=0.45, label=code, color=col)
    ax.set_title("Trip Distance vs Fuel Burn Across Boat Types", fontsize=13, fontweight="bold", pad=12)
    ax.set_xlabel("Trip Distance (km)")
    ax.set_ylabel("Fuel Consumption (Liters)")
    ax.grid(alpha=0.25)
    ax.legend(title="Boat Type")
    plt.tight_layout()
    plt.savefig(PLOTS_DIR / "02_distance_vs_fuel_liters.png", dpi=150)
    plt.close()


def plot_weather_penalty(df: pd.DataFrame) -> None:
    fig, ax = plt.subplots(figsize=(9, 4.8))
    ax.hist(df["weather_penalty_pct"], bins=40, color="#1c7ed6", edgecolor="white", alpha=0.88)
    ax.axvline(0, color="#dc2626", linestyle="--", linewidth=1.6, label="Calm / Zero-Drag Baseline")
    ax.set_title("Distribution of Sea Current & Wind Fuel Penalty (%)", fontsize=13, fontweight="bold", pad=12)
    ax.set_xlabel("Fuel Change vs Calm Baseline (%)")
    ax.set_ylabel("Number of Trips")
    ax.grid(alpha=0.25)
    ax.legend()
    plt.tight_layout()
    plt.savefig(PLOTS_DIR / "03_weather_current_impact.png", dpi=150)
    plt.close()


def plot_model_comparison() -> dict | None:
    if not METRICS_PATH.exists():
        return None
    with open(METRICS_PATH, "r", encoding="utf-8") as f:
        metrics = json.load(f)
    m = metrics["metrics"]
    names = list(m.keys())
    rmses = [m[n]["rmse_liters"] for n in names]
    r2s = [m[n]["r2"] * 100 for n in names]

    fig, axes = plt.subplots(1, 2, figsize=(12, 4.8))
    b1 = axes[0].bar(names, rmses, color="#1c7ed6", width=0.55)
    axes[0].set_title(f"Fuel RMSE (Liters — Best: {metrics['best_model']})", fontsize=11.5, fontweight="bold")
    axes[0].set_ylabel("RMSE (Liters — lower is better)")
    axes[0].grid(axis="y", alpha=0.25)
    for bar in b1:
        h = bar.get_height()
        axes[0].text(bar.get_x() + bar.get_width() / 2, h + 0.3, f"{h:.2f} L", ha="center", va="bottom", fontsize=8.5, fontweight="bold")

    b2 = axes[1].bar(names, r2s, color="#2e9f6b", width=0.55)
    axes[1].set_title("Model R² Score (%)", fontsize=11.5, fontweight="bold")
    axes[1].set_ylabel("R² (%)")
    axes[1].set_ylim(70, 102)
    axes[1].grid(axis="y", alpha=0.25)
    for bar in b2:
        h = bar.get_height()
        axes[1].text(bar.get_x() + bar.get_width() / 2, h + 0.4, f"{h:.2f}%", ha="center", va="bottom", fontsize=8.5, fontweight="bold")

    plt.suptitle("Component 4: Fuel Prediction Model Comparison", fontsize=13, fontweight="bold", y=1.02)
    plt.tight_layout()
    plt.savefig(PLOTS_DIR / "04_model_comparison.png", dpi=150, bbox_inches="tight")
    plt.close()
    return metrics


def main() -> None:
    PLOTS_DIR.mkdir(parents=True, exist_ok=True)
    df = pd.read_parquet(DATA_PATH)
    plot_fuel_by_boat(df)
    plot_distance_vs_fuel(df)
    plot_weather_penalty(df)
    metrics = plot_model_comparison()

    summary = {
        "rows_analyzed": int(len(df)),
        "mean_fuel_liters": round(float(df["target_fuel_liters"].mean()), 2),
        "mean_cost_lkr": round(float(df["target_fuel_cost_lkr"].mean()), 2),
        "metrics": metrics,
    }
    with open(OUT_DIR / "eda_summary.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    print("COMPONENT 4 EDA COMPLETE! Generated plots in:", PLOTS_DIR)
    for p in sorted(PLOTS_DIR.glob("*.png")):
        print("  -", p.name)


if __name__ == "__main__":
    main()
