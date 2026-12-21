"""
Component 3 — Perishability-Aware Fish Market Value Forecasting (Navod)
Backend Prediction Service combining:
  - Model 3A: Wholesale Fish Price Forecasting (XGBoost Regression, LKR/kg)
  - Model 3B-1: Fish Freshness % (XGBoost Regression, 0–100%)
  - Model 3B-2: Quality Grade (LightGBM Classification, A/B/C/Spoiled)
  - Net Profit Ranking across 5 Sri Lankan Fish Markets

Live inputs (live_market.py): real HARTI weekly wholesale fish prices set the
price level, and Open-Meteo current weather feeds the model's weather inputs.
The trained model supplies the day-to-day movement (seasonality, weekday,
momentum) as a ratio, which is applied to the live price level so forecasts are
not capped at the 2023–2024 training price range.
"""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd

from component_3_market_value.backend import live_market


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
TRUCK_SPEED_KMH = 40.0
FORECAST_DAYS = 7
MODEL_MAX_H = 72.0  # freshness model was trained on 0–72 h after landing
GRADE_SHORT = {"A_Good_Fresh": "A", "B_Neutral": "B", "C_Acceptable_Discount": "C", "Spoiled_Rejected": "Spoiled"}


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

    # ------------------------------------------------------------------
    # Helpers
    # ------------------------------------------------------------------
    def _harbour(self, harbour_name: str | None) -> dict[str, Any]:
        return next(
            (h for h in self.harbours if harbour_name and harbour_name.lower() in h["name"].lower()),
            self.harbours[0],
        )

    def _season_pool(self, species: str | None = None) -> pd.DataFrame:
        df = self.df_prices if species is None else self.df_prices[self.df_prices["species"] == species]
        month_df = df[df["month"] == datetime.now().month]
        return month_df if len(month_df) > 0 else df

    def _market_weather(self) -> dict[str, dict[str, float]]:
        return live_market.current_weather({m: (c["lat"], c["lon"]) for m, c in MARKET_COORDS.items()})

    def _forecast_ratios(self, grp: pd.DataFrame, species: str, mkt_id: str, weather: dict[str, float] | None) -> list[float]:
        """Model-driven price path for today..+7 days, as ratios to today's price.

        Runs the trained model day by day on the latest same-season history for this
        species/market (updating the lag features with each prediction), with today's
        calendar and live weather. Ratios are later applied to the live price level.
        """
        hist = grp.sort_values("date")
        prices = hist["wholesale_price_lkr_per_kg"].astype(float).tolist()[-7:]
        last = hist.iloc[-1]
        base = prices[-1]
        feat = {c: last[c] for c in self.price_features if c in last.index}
        feat["market_id_num"] = self.market_map[mkt_id]
        feat["species_id_num"] = self.species_price_map[species]
        if weather:
            feat["ambient_temp_c"] = weather["temp_c"]
            feat["humidity_pct"] = weather["humidity_pct"]
            feat["max_wind_speed_kmh"] = weather["max_wind_kmh"]

        ratios = [1.0]
        today = date.today()
        for d in range(FORECAST_DAYS):
            day = today + timedelta(days=d)
            dow = day.weekday()
            feat.update(
                month=day.month,
                day_of_week=dow,
                is_weekend=int(dow >= 5),
                month_sin=np.sin(2 * np.pi * day.month / 12),
                month_cos=np.cos(2 * np.pi * day.month / 12),
                dow_sin=np.sin(2 * np.pi * dow / 7),
                dow_cos=np.cos(2 * np.pi * dow / 7),
                wholesale_price_lkr_per_kg=prices[-1],
                price_lag1=prices[-2] if len(prices) > 1 else prices[-1],
                price_lag7=prices[-8] if len(prices) > 7 else prices[0],
                price_diff1=prices[-1] - (prices[-2] if len(prices) > 1 else prices[-1]),
                price_roll7_mean=float(np.mean(prices[-7:])),
                price_roll7_std=float(np.std(prices[-7:], ddof=1)) if len(prices) > 1 else 0.0,
            )
            X = pd.DataFrame([feat])[self.price_features]
            nxt = float(max(100.0, self.price_model.predict(X)[0]))
            prices.append(nxt)
            ratios.append(nxt / base)
        return ratios

    def _perish_batch(self, species: str, storage_mode: str, hours: np.ndarray) -> tuple[np.ndarray, np.ndarray, pd.Series]:
        sp_lookup = species if species in self.species_perish_map else "Kelawalla"
        if storage_mode not in self.storage_map:
            storage_mode = "Proper_Crushed_Ice_0C"
        ref = self.df_perish[(self.df_perish["species"] == sp_lookup) & (self.df_perish["storage_mode"] == storage_mode)].iloc[0]
        base = {
            "species_id": self.species_perish_map[sp_lookup],
            "fao_category_id": self.cat_map[ref["fao_category"]],
            "fat_type_id": self.fat_map[ref["fat_type"]],
            "storage_mode_id": self.storage_map[storage_mode],
            "storage_temp_c": float(ref["storage_temp_c"]),
            "rrs_tropical_eq6d": float(ref["rrs_tropical_eq6d"]),
            "rrs_sqrt_eq6c": float(ref["rrs_sqrt_eq6c"]),
            "max_shelf_life_days_at_temp": float(ref["max_shelf_life_days_at_temp"]),
            "max_shelf_life_hours_at_temp": float(ref["max_shelf_life_hours_at_temp"]),
        }
        X = pd.DataFrame([{**base, "hours_since_landing": float(h)} for h in hours])[self.perish_features]
        fresh = np.clip(self.fresh_model.predict(X), 0.0, 100.0)
        grades = np.asarray(self.grade_model.predict(X)).astype(int)
        return fresh, grades, ref

    def _grade_name(self, gid: int) -> str:
        return self.grade_map[int(gid)]

    # ------------------------------------------------------------------
    # Today's prices table (live HARTI where available)
    # ------------------------------------------------------------------
    def get_today_prices(self, harbour_name: str | None = None) -> dict[str, Any]:
        """Latest wholesale prices for all 12 species x 5 markets.
        Real HARTI weekly prices where HARTI reports that fish; otherwise the
        same-season value from the 2023–2024 Peliyagoda-based history."""
        pool = self._season_pool()
        latest = pool.sort_values("date").groupby(["species", "market_id"], as_index=False).tail(1)

        table = []
        live_cells = 0
        for sp in self.all_species:
            sub = latest[latest["species"] == sp]
            m_prices, sources, ranges = {}, {}, {}
            for _, r in sub.iterrows():
                mkt = str(r["market_id"])
                lp = live_market.live_price(sp, mkt)
                if lp:
                    m_prices[mkt] = lp["mid"]
                    sources[mkt] = "live"
                    ranges[mkt] = [lp["low"], lp["high"], lp["location"]]
                    live_cells += 1
                else:
                    m_prices[mkt] = round(float(r["wholesale_price_lkr_per_kg"]), 0)
                    sources[mkt] = "history"
            vals = list(m_prices.values())
            table.append({
                "species": sp,
                "prices": m_prices,
                "sources": sources,
                "live_ranges": ranges,
                "is_live": any(v == "live" for v in sources.values()),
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
                "harti_locations": live_market.MARKET_LOCATIONS.get(m_id, []),
            }
            for m_id in sorted(MARKET_COORDS.keys())
            if len(latest[latest["market_id"] == m_id]) > 0
        ]

        h_match = self._harbour(harbour_name)
        return {
            "reference_month": datetime.now().month,
            "origin_harbour": h_match["name"],
            "origin_coords": {"lat": float(h_match["lat"]), "lon": float(h_match["lon"])},
            "markets": markets_list,
            "rows": table,
            "live_cells": live_cells,
            "total_cells": sum(len(r["prices"]) for r in table),
            "data_source": live_market.status(),
        }

    # ------------------------------------------------------------------
    # Freshness
    # ------------------------------------------------------------------
    def _predict_perishability(self, species: str, storage_mode: str, hours_since_landing: float) -> dict[str, Any]:
        fresh, grades, ref = self._perish_batch(species, storage_mode, np.array([hours_since_landing]))
        grade = self._grade_name(grades[0])
        shelf = float(ref["max_shelf_life_hours_at_temp"])
        return {
            "freshness_pct": round(float(fresh[0]), 1),
            "quality_grade": grade,
            "price_multiplier": float(self.price_mult_map.get(grade, 0.5)),
            "storage_mode": ref["storage_mode"],
            "storage_temp_c": float(ref["storage_temp_c"]),
            "max_shelf_life_hours": round(shelf, 1),
            "hours_since_landing": round(float(hours_since_landing), 1),
            "remaining_safe_hours": round(max(0.0, shelf - float(hours_since_landing)), 1),
        }

    def _grade_changes(self, species: str, storage_mode: str) -> dict[str, Any]:
        """Hours after landing when the grade first drops to B, C and Spoiled."""
        _, _, ref = self._perish_batch(species, storage_mode, np.array([0.0]))
        shelf = float(ref["max_shelf_life_hours_at_temp"])
        hours = np.linspace(0.0, MODEL_MAX_H, 289)
        fresh, grades, _ = self._perish_batch(species, storage_mode, hours)
        out = {"A": None, "B": None, "C": None}
        for key, gid in (("A", 1), ("B", 2), ("C", 3)):
            idx = np.where(grades >= gid)[0]
            out[key] = round(float(hours[idx[0]]), 1) if len(idx) else None
        return {
            "storage_mode": storage_mode,
            **STORAGE_LABELS.get(storage_mode, {"en": storage_mode, "si": storage_mode}),
            "storage_temp_c": float(ref["storage_temp_c"]),
            "shelf_life_hours": round(shelf, 1),
            "a_until_h": out["A"],
            "b_until_h": out["B"],
            "c_until_h": out["C"],
        }

    def freshness_outlook(self, species: str, storage_mode: str, hours_since_landing: float, harbour_name: str | None = None) -> dict[str, Any]:
        _, _, ref = self._perish_batch(species, storage_mode, np.array([0.0]))
        shelf = float(ref["max_shelf_life_hours_at_temp"])
        horizon = min(MODEL_MAX_H, max(min(shelf * 1.2, MODEL_MAX_H), hours_since_landing + 6.0))
        hours = np.round(np.linspace(0.0, horizon, 37), 1)
        fresh, grades, _ = self._perish_batch(species, storage_mode, hours)
        timeline = [
            {"h": float(h), "freshness_pct": round(float(f), 1), "grade": GRADE_SHORT[self._grade_name(g)]}
            for h, f, g in zip(hours, fresh, grades)
        ]
        compare = [self._grade_changes(species, m) for m in sorted(self.storage_map, key=lambda m: self.df_perish[self.df_perish["storage_mode"] == m]["storage_temp_c"].iloc[0])]

        h = self._harbour(harbour_name)
        w = live_market.current_weather({"harbour": (float(h["lat"]), float(h["lon"]))}).get("harbour")
        ambient = None
        if w:
            no_ice = "Ambient_Tropical_30C" if w["temp_c"] >= 27.5 else "Ambient_Shade_25C"
            ambient = {
                "temp_c": w["temp_c"],
                "humidity_pct": w["humidity_pct"],
                "time": w["time"],
                "no_ice_mode": no_ice,
                "no_ice": next((c for c in compare if c["storage_mode"] == no_ice), None),
                "source": "Open-Meteo",
            }
        return {
            "species": species,
            "species_note": None if species in self.species_perish_map else "Kelawalla reference used (no FAO freshness data for this species)",
            "storage_mode": ref["storage_mode"],
            "hours_since_landing": round(float(hours_since_landing), 1),
            "timeline": timeline,
            "storage_compare": compare,
            "ambient": ambient,
            "horizon_h": float(horizon),
            "model_max_h": MODEL_MAX_H,
        }

    # ------------------------------------------------------------------
    # Main prediction
    # ------------------------------------------------------------------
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

        h_match = self._harbour(harbour_name)
        h_lat, h_lon = float(h_match["lat"]), float(h_match["lon"])

        perish = self._predict_perishability(species, storage_mode, hours_since_landing)
        weather = self._market_weather()
        pool = self._season_pool(species)

        markets_out = []
        paths: dict[str, dict[str, Any]] = {}
        for mkt_id, grp in pool.groupby("market_id"):
            latest = grp.sort_values("date").iloc[-1]
            hist_price = float(latest["wholesale_price_lkr_per_kg"])
            ratios = self._forecast_ratios(grp, species, mkt_id, weather.get(mkt_id))
            lp = live_market.live_price(species, mkt_id)
            level = float(lp["mid"]) if lp else hist_price
            path = [level * r for r in ratios]  # today, +1 .. +7 days
            paths[mkt_id] = {"path": path, "live": lp, "level": level}

            predicted_price = path[1]
            effective_price = predicted_price * perish["price_multiplier"]

            m_coord = MARKET_COORDS.get(mkt_id, {"lat": 6.9602, "lon": 79.8832})
            road_km = haversine_km(h_lat, h_lon, m_coord["lat"], m_coord["lon"]) * 1.25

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
                "travel_hours": round(road_km / TRUCK_SPEED_KMH, 1),
                "latest_price_lkr_per_kg": round(level, 0),
                "price_source": "live" if lp else "history",
                "live_price": lp,
                "predicted_price_lkr_per_kg": round(predicted_price, 0),
                "effective_price_lkr_per_kg": round(effective_price, 0),
                "gross_value_lkr": round(gross_value, 0),
                "market_fee_lkr": round(market_fee_total, 0),
                "market_fee_per_kg": float(latest["market_fee_lkr_per_kg"]),
                "transport_cost_lkr": round(transport_cost, 0),
                "net_profit_lkr": round(net_profit, 0),
                "is_profitable": bool(net_profit >= 0),
                "weather": weather.get(mkt_id),
            })

        markets_out.sort(key=lambda m: m["net_profit_lkr"], reverse=True)
        best_market = markets_out[0] if markets_out else None

        outlook = self._price_outlook(species, best_market, paths) if best_market else None
        decision = self._sell_decision(species, storage_mode, hours_since_landing, catch_weight_kg, best_market, paths) if best_market else None

        return {
            "species": species,
            "catch_weight_kg": round(float(catch_weight_kg), 1),
            "origin_harbour": h_match["name"],
            "origin_coords": {"lat": h_lat, "lon": h_lon},
            "perishability": perish,
            "best_market": best_market,
            "markets_ranked": markets_out,
            "price_outlook": outlook,
            "sell_decision": decision,
            "freshness": self.freshness_outlook(species, storage_mode, hours_since_landing, harbour_name),
            "data_source": live_market.status(),
            "has_live_price": any(m["price_source"] == "live" for m in markets_out),
            "model_info": {
                "price_model": self.price_bundle["model_name"],
                "freshness_model": self.perish_bundle["freshness_model_name"],
                "grade_model": self.perish_bundle["grade_model_name"],
            },
        }

    def _price_outlook(self, species: str, market: dict[str, Any], paths: dict[str, dict[str, Any]]) -> dict[str, Any]:
        mkt = market["market_id"]
        p = paths[mkt]
        today = date.today()
        lp = p["live"]
        half_band = ((lp["high"] - lp["low"]) / 2.0) if lp else p["level"] * 0.06
        forecast = [
            {
                "date": (today + timedelta(days=d)).isoformat(),
                "price": round(v, 0),
                "low": round(max(0.0, v - half_band), 0),
                "high": round(v + half_band, 0),
            }
            for d, v in enumerate(p["path"])
        ]
        history = live_market.price_history(species, mkt)
        change_7d = (p["path"][-1] - p["path"][0]) / p["path"][0] * 100.0 if p["path"][0] else 0.0
        best_day = int(np.argmax(p["path"]))
        return {
            "market_id": mkt,
            "market_name": market["market_name"],
            "history": history,
            "forecast": forecast,
            "change_7d_pct": round(change_7d, 1),
            "peak_day": best_day,
            "peak_date": forecast[best_day]["date"],
            "peak_price": forecast[best_day]["price"],
            "level_source": "live" if lp else "history",
        }

    def _sell_decision(
        self,
        species: str,
        storage_mode: str,
        hours_since_landing: float,
        kg: float,
        market: dict[str, Any],
        paths: dict[str, dict[str, Any]],
    ) -> dict[str, Any]:
        """Sell today, tomorrow or the day after? Price forecast vs freshness loss."""
        path = paths[market["market_id"]]["path"]
        travel = market["travel_hours"]
        hours = np.array([hours_since_landing + travel + 24.0 * d for d in range(3)])
        fresh, grades, _ = self._perish_batch(species, storage_mode, hours)
        options = []
        for d in range(3):
            grade = self._grade_name(grades[d])
            mult = float(self.price_mult_map.get(grade, 0.5))
            gross = path[d] * mult * kg
            net = gross - market["market_fee_per_kg"] * kg - market["transport_cost_lkr"]
            options.append({
                "day": d,
                "date": (date.today() + timedelta(days=d)).isoformat(),
                "price_lkr_per_kg": round(path[d], 0),
                "hours_at_sale": round(float(hours[d]), 1),
                "freshness_pct": round(float(fresh[d]), 1),
                "grade": GRADE_SHORT[grade],
                "price_multiplier": mult,
                "net_lkr": round(net, 0),
            })
        best = max(options, key=lambda o: o["net_lkr"])
        today_net = options[0]["net_lkr"]
        return {
            "market_id": market["market_id"],
            "market_name": market["market_name"],
            "options": options,
            "best_day": best["day"],
            "gain_vs_today_lkr": round(best["net_lkr"] - today_net, 0),
        }
