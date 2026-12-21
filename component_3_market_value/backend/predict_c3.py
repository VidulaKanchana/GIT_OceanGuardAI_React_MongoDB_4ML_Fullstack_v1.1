"""
Component 3 — Perishability-Aware Fish Market Value Forecasting (Navod)
Backend Prediction Service combining:
  - Model 3A: Wholesale Fish Price Forecasting (XGBoost Regression, LKR/kg)
  - Model 3B-1: Fish Freshness % (XGBoost Regression, 0–100%)
  - Model 3B-2: Quality Grade (LightGBM Classification, A/B/C/Spoiled)
  - Net Profit Ranking across 5 Sri Lankan Fish Markets
"""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd


ROOT_DIR = Path(__file__).resolve().parents[2]
C3_DIR = ROOT_DIR / "component_3_market_value"
PRICE_MODEL_PATH = C3_DIR / "saved_models" / "component3_price_model.joblib"
PERISH_MODEL_PATH = C3_DIR / "saved_models" / "component3_perishability_models.joblib"
PRICE_DATA_PATH = C3_DIR / "data" / "processed" / "market_prices_2023_2024_ml_ready.parquet"
PERISH_DATA_PATH = C3_DIR / "data" / "processed" / "fish_perishability_ml_ready.parquet"
HARBOURS_PATH = ROOT_DIR / "component_1_sea_safety" / "data" / "raw" / "habour.json"

MARKET_COORDS = {
    "MKT_PEL": {"lat": 6.9602, "lon": 79.8832},
    "MKT_NEG": {"lat": 7.2078, "lon": 79.8301},
    "MKT_BER": {"lat": 6.4716, "lon": 79.9822},
    "MKT_GAL": {"lat": 6.0294, "lon": 80.2289},
    "MKT_TRI": {"lat": 8.5731, "lon": 81.2335},
}

STORAGE_LABELS = {
    "Proper_Crushed_Ice_0C": {"en": "Proper Crushed Ice (0°C)", "si": "හොඳ අයිස් ගබඩාව (0°C)"},
    "Chilled_Storage_5C": {"en": "Chilled Storage (5°C)", "si": "සිසිල් ගබඩාව (5°C)"},
    "Poor_Icing_10C": {"en": "Light / Poor Icing (10°C)", "si": "අඩු අයිස් (10°C)"},
    "Warm_Display_15C": {"en": "Warm Display (15°C)", "si": "මඳ උණුසුම් (15°C)"},
    "Ambient_Shade_25C": {"en": "No Ice — Shade (25°C)", "si": "අයිස් නැතිව — සෙවණ (25°C)"},
    "Ambient_Tropical_30C": {"en": "No Ice — Heat (30°C)", "si": "අයිස් නැතිව — අව්ව (30°C)"},
}

EARTH_RADIUS_KM = 6371.0


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    lat1_r, lon1_r = np.radians(lat1), np.radians(lon1)
    lat2_r, lon2_r = np.radians(lat2), np.radians(lon2)
    dlat, dlon = lat2_r - lat1_r, lon2_r - lon1_r
    a = np.sin(dlat / 2.0) ** 2 + np.cos(lat1_r) * np.cos(lat2_r) * np.sin(dlon / 2.0) ** 2
    return float(EARTH_RADIUS_KM * 2.0 * np.arcsin(np.sqrt(np.clip(a, 0.0, 1.0))))


class MarketValuePredictor:
    def __init__(self) -> None:
        self.price_bundle = joblib.load(PRICE_MODEL_PATH)
        self.perish_bundle = joblib.load(PERISH_MODEL_PATH)

        self.price_model = self.price_bundle["model"]
        self.price_features: list[str] = self.price_bundle["feature_columns"]
        self.market_map: dict[str, int] = self.price_bundle["market_map"]
        self.species_price_map: dict[str, int] = self.price_bundle["species_map"]

        self.fresh_model = self.perish_bundle["freshness_model"]
        self.grade_model = self.perish_bundle["grade_model"]
        self.perish_features: list[str] = self.perish_bundle["feature_columns"]
        self.species_perish_map: dict[str, int] = self.perish_bundle["species_map"]
        self.cat_map: dict[str, int] = self.perish_bundle["fao_category_map"]
        self.fat_map: dict[str, int] = self.perish_bundle["fat_type_map"]
        self.storage_map: dict[str, int] = self.perish_bundle["storage_mode_map"]
        self.grade_map: dict[int, str] = {int(k): v for k, v in self.perish_bundle["grade_map"].items()}
        self.price_mult_map: dict[str, float] = self.perish_bundle["price_multiplier_by_grade"]

        self.df_prices = pd.read_parquet(PRICE_DATA_PATH)
        self.df_prices["date"] = pd.to_datetime(self.df_prices["date"])
        self.df_perish = pd.read_parquet(PERISH_DATA_PATH)

        with open(HARBOURS_PATH, "r", encoding="utf-8") as f:
            self.harbours = json.load(f)

        self.all_species = sorted(self.df_prices["species"].unique().tolist())
        self.storage_modes = sorted(self.storage_map.keys())

    def get_metadata(self) -> dict[str, Any]:
        return {
            "species": self.all_species,
            "storage_modes": [
                {"code": m, **STORAGE_LABELS.get(m, {"en": m, "si": m})}
                for m in self.storage_modes
            ],
            "harbours": [h["name"] for h in self.harbours],
        }

    def get_today_prices(self, harbour_name: str | None = None) -> dict[str, Any]:
        """Return latest wholesale prices across all 12 species x 5 markets."""
        current_month = datetime.now().month
        month_df = self.df_prices[self.df_prices["month"] == current_month]
        pool = month_df if len(month_df) > 0 else self.df_prices

        latest = (
            pool.sort_values("date")
            .groupby(["species", "market_id"], as_index=False)
            .tail(1)
        )

        # Build matrix: list of {species, markets: {MKT_PEL: price, ...}, avg_price}
        table = []
        for sp in self.all_species:
            sub = latest[latest["species"] == sp]
            m_prices = {
                str(r["market_id"]): round(float(r["wholesale_price_lkr_per_kg"]), 0)
                for _, r in sub.iterrows()
            }
            vals = list(m_prices.values())
            table.append({
                "species": sp,
                "prices": m_prices,
                "avg_price": round(float(np.mean(vals)), 0) if vals else 0,
                "min_price": round(float(np.min(vals)), 0) if vals else 0,
                "max_price": round(float(np.max(vals)), 0) if vals else 0,
            })

        markets_list = [
            {
                "market_id": m_id,
                "market_name": str(latest[latest["market_id"] == m_id]["market_name"].iloc[0]),
                "district": str(latest[latest["market_id"] == m_id]["district"].iloc[0]),
                "lat": MARKET_COORDS[m_id]["lat"],
                "lon": MARKET_COORDS[m_id]["lon"],
            }
            for m_id in sorted(MARKET_COORDS.keys())
            if len(latest[latest["market_id"] == m_id]) > 0
        ]

        h_match = next(
            (h for h in self.harbours if harbour_name and harbour_name.lower() in h["name"].lower()),
            self.harbours[0],
        )
        return {
            "reference_month": current_month,
            "origin_harbour": h_match["name"],
            "origin_coords": {"lat": float(h_match["lat"]), "lon": float(h_match["lon"])},
            "markets": markets_list,
            "rows": table,
        }

    def _predict_perishability(
        self, species: str, storage_mode: str, hours_since_landing: float
    ) -> dict[str, Any]:
        # Fallback to closest pelagic reference if species isn't in the 9-species FAO table (e.g. Thora/Kumbala/Prawns)
        sp_lookup = species if species in self.species_perish_map else "Kelawalla"
        if storage_mode not in self.storage_map:
            storage_mode = "Proper_Crushed_Ice_0C"

        ref_rows = self.df_perish[
            (self.df_perish["species"] == sp_lookup)
            & (self.df_perish["storage_mode"] == storage_mode)
        ]
        ref = ref_rows.iloc[0]

        feat = {
            "species_id": self.species_perish_map[sp_lookup],
            "fao_category_id": self.cat_map[ref["fao_category"]],
            "fat_type_id": self.fat_map[ref["fat_type"]],
            "storage_mode_id": self.storage_map[storage_mode],
            "storage_temp_c": float(ref["storage_temp_c"]),
            "rrs_tropical_eq6d": float(ref["rrs_tropical_eq6d"]),
            "rrs_sqrt_eq6c": float(ref["rrs_sqrt_eq6c"]),
            "max_shelf_life_days_at_temp": float(ref["max_shelf_life_days_at_temp"]),
            "max_shelf_life_hours_at_temp": float(ref["max_shelf_life_hours_at_temp"]),
            "hours_since_landing": float(hours_since_landing),
        }
        X = pd.DataFrame([feat])[self.perish_features]
        freshness_pct = float(np.clip(self.fresh_model.predict(X)[0], 0.0, 100.0))
        grade_id = int(self.grade_model.predict(X)[0])
        grade = self.grade_map[grade_id]
        multiplier = float(self.price_mult_map.get(grade, 0.5))

        return {
            "freshness_pct": round(freshness_pct, 1),
            "quality_grade": grade,
            "price_multiplier": multiplier,
            "storage_mode": storage_mode,
            "storage_temp_c": float(ref["storage_temp_c"]),
            "max_shelf_life_hours": round(float(ref["max_shelf_life_hours_at_temp"]), 1),
            "hours_since_landing": round(float(hours_since_landing), 1),
            "remaining_safe_hours": round(max(0.0, float(ref["max_shelf_life_hours_at_temp"]) - float(hours_since_landing)), 1),
        }

    def predict(
        self,
        species: str,
        catch_weight_kg: float,
        storage_mode: str = "Proper_Crushed_Ice_0C",
        hours_since_landing: float = 6.0,
        harbour_name: str | None = None,
    ) -> dict[str, Any]:
        if species not in self.species_price_map:
            raise ValueError(f"Unsupported species '{species}'. Available: {self.all_species}")
        if catch_weight_kg <= 0:
            raise ValueError("catch_weight_kg must be > 0.")

        # Resolve harbour coordinates for transport distance calculation
        h_match = next(
            (h for h in self.harbours if harbour_name and harbour_name.lower() in h["name"].lower()),
            self.harbours[0],
        )
        h_lat, h_lon = float(h_match["lat"]), float(h_match["lon"])

        perish = self._predict_perishability(species, storage_mode, hours_since_landing)

        # Latest seasonal price row per market for this species
        current_month = datetime.now().month
        sp_df = self.df_prices[self.df_prices["species"] == species]
        month_df = sp_df[sp_df["month"] == current_month]
        pool = month_df if len(month_df) > 0 else sp_df

        markets_out = []
        for mkt_id, grp in pool.groupby("market_id"):
            latest = grp.sort_values("date").iloc[-1]
            feat = {c: latest[c] for c in self.price_features if c in latest.index}
            feat["market_id_num"] = self.market_map[mkt_id]
            feat["species_id_num"] = self.species_price_map[species]

            X = pd.DataFrame([feat])[self.price_features]
            predicted_price = float(max(100.0, self.price_model.predict(X)[0]))
            effective_price = predicted_price * perish["price_multiplier"]

            m_coord = MARKET_COORDS.get(mkt_id, {"lat": 6.9602, "lon": 79.8832})
            dist_km = haversine_km(h_lat, h_lon, m_coord["lat"], m_coord["lon"])
            # Realistic road factor (1.25x straight-line)
            road_km = dist_km * 1.25

            gross_value = effective_price * catch_weight_kg
            market_fee_total = float(latest["market_fee_lkr_per_kg"]) * catch_weight_kg
            transport_cost = road_km * float(latest["transport_cost_lkr_per_km"])
            net_profit = gross_value - market_fee_total - transport_cost

            markets_out.append({
                "market_id": mkt_id,
                "market_name": str(latest["market_name"]),
                "district": str(latest["district"]),
                "lat": m_coord["lat"],
                "lon": m_coord["lon"],
                "distance_km": round(road_km, 1),
                "predicted_price_lkr_per_kg": round(predicted_price, 0),
                "effective_price_lkr_per_kg": round(effective_price, 0),
                "gross_value_lkr": round(gross_value, 0),
                "market_fee_lkr": round(market_fee_total, 0),
                "transport_cost_lkr": round(transport_cost, 0),
                "net_profit_lkr": round(net_profit, 0),
                "is_profitable": bool(net_profit >= 0),
            })

        markets_out.sort(key=lambda m: m["net_profit_lkr"], reverse=True)
        best_market = markets_out[0] if markets_out else None

        return {
            "species": species,
            "catch_weight_kg": round(float(catch_weight_kg), 1),
            "origin_harbour": h_match["name"],
            "origin_coords": {"lat": h_lat, "lon": h_lon},
            "perishability": perish,
            "best_market": best_market,
            "markets_ranked": markets_out,
            "model_info": {
                "price_model": self.price_bundle["model_name"],
                "freshness_model": self.perish_bundle["freshness_model_name"],
                "grade_model": self.perish_bundle["grade_model_name"],
            },
        }
