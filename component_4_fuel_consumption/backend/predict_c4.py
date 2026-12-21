"""
Component 4 — Journey Fuel Consumption Estimation (Shan)
Backend prediction service: physics-constrained model (v2) + live sea conditions.

A trip (harbour -> destination -> harbour) is split into short segments.
For every segment the model gets the conditions the boat will actually meet
when it passes there:
  - wind gusts + wave height  : live C1 sea grid (Open-Meteo, next 24 h, 3-hourly)
  - surface currents (u, v)   : live C2 ocean grid (Open-Meteo Marine, daily)
  - head current              : current projected on the segment heading
Fuel = Σ (predicted litres/km × segment km) + fishing-operation fuel
(ops L/h × fishing hours); the per-boat p10/p90 bands from training give the
uncertainty range. Price comes live from CEYPETCO.

The physics behind the model is calibrated on real published data
(BOBP Colombo sea trials, boat census — see real_fuel_references.json) and the
model is checked against independent field figures (real_validation.json).
Real trips logged by fishers (Fuel Log) adjust the estimate per boat type
once at least FUEL_LOG_MIN_N trips exist (shrunk towards 1 for small samples).

If the live sources are unreachable the old offline path is used: the latest
same-month conditions from the training data near the home harbour.
"""

from __future__ import annotations

import json
import math
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Optional

import joblib
import numpy as np
import pandas as pd

try:
    from .live_fuel_price import FuelPriceError, get_fuel_prices, match_price
except ImportError:  # pragma: no cover
    from live_fuel_price import FuelPriceError, get_fuel_prices, match_price


ROOT_DIR = Path(__file__).resolve().parents[2]
C4_DIR = ROOT_DIR / "component_4_fuel_consumption"
MODEL_PATH = C4_DIR / "saved_models" / "component4_fuel_model.joblib"
METRICS_PATH = C4_DIR / "saved_models" / "training_metrics.json"
DATA_PATH = C4_DIR / "data" / "processed" / "fuel_trips_ml_ready.parquet"
CALIBRATION_PATH = C4_DIR / "data" / "processed" / "calibration_report.json"
VALIDATION_PATH = C4_DIR / "saved_models" / "real_validation.json"
REFERENCES_PATH = C4_DIR / "data" / "raw" / "real_fuel_references.json"
SPECS_PATH = C4_DIR / "data" / "raw" / "boat_fuel_specs.json"
HARBOURS_PATH = C4_DIR / "data" / "raw" / "habour.json"

EARTH_RADIUS_KM = 6371.0
RESERVE_FACTOR = 1.15  # carry p90 + 15 % reserve
DEPARTURE_SLOTS_H = [0, 3, 6, 9, 12, 15, 18]
DEFAULT_FISHING_HOURS = {"IMUL": 12.0, "DAY-B": 6.0, "OFRP": 4.0, "MTRB": 3.0}
CALM = {"wind_gust_kmh": 10.0, "swh_est_m": 0.4, "current": 0.0}
FUEL_LOG_MIN_N = 3      # logged real trips needed before they adjust the estimate
FUEL_LOG_PRIOR_N = 5    # shrinkage: weight = n / (n + prior)


def _read_json(path: Path) -> dict:
    if path.exists():
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    return {}


def fuel_log_factor(ratio: Optional[float], n: Optional[int]) -> dict[str, Any]:
    """Median(actual / predicted) from the Fuel Log, shrunk towards 1 for small samples."""
    n = int(n or 0)
    if ratio is None or n < FUEL_LOG_MIN_N or not (ratio > 0):
        return {"applied": False, "factor": 1.0, "n": n, "median_ratio": ratio, "min_n": FUEL_LOG_MIN_N}
    w = n / (n + FUEL_LOG_PRIOR_N)
    factor = float(np.clip(1.0 + (float(ratio) - 1.0) * w, 0.5, 2.0))
    return {"applied": True, "factor": round(factor, 3), "n": n, "median_ratio": round(float(ratio), 3), "weight": round(w, 2), "min_n": FUEL_LOG_MIN_N}


def haversine_km(lat1: float, lon1: float, lat2, lon2):
    lat1_r, lon1_r = np.radians(lat1), np.radians(lon1)
    lat2_r, lon2_r = np.radians(lat2), np.radians(lon2)
    dlat, dlon = lat2_r - lat1_r, lon2_r - lon1_r
    a = np.sin(dlat / 2.0) ** 2 + np.cos(lat1_r) * np.cos(lat2_r) * np.sin(dlon / 2.0) ** 2
    return EARTH_RADIUS_KM * 2.0 * np.arcsin(np.sqrt(np.clip(a, 0.0, 1.0)))


def bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360.0) % 360.0


def destination_point(lat: float, lon: float, bearing: float, dist_km: float) -> tuple[float, float]:
    d = dist_km / EARTH_RADIUS_KM
    b = math.radians(bearing)
    p1, l1 = math.radians(lat), math.radians(lon)
    p2 = math.asin(math.sin(p1) * math.cos(d) + math.cos(p1) * math.sin(d) * math.cos(b))
    l2 = l1 + math.atan2(math.sin(b) * math.sin(d) * math.cos(p1), math.cos(d) - math.sin(p1) * math.sin(p2))
    return math.degrees(p2), (math.degrees(l2) + 540.0) % 360.0 - 180.0


def _r(x: Any, nd: int = 2) -> Optional[float]:
    try:
        f = float(x)
    except (TypeError, ValueError):
        return None
    return round(f, nd) if math.isfinite(f) else None


def _sample_c1(field: dict, frame: dict, var: str, lat: float, lon: float) -> Optional[float]:
    """Bilinear sample of the C1 0.5° live sea grid (None outside / on land)."""
    g = field["grid"]
    fi = (lat - g["lat0"]) / g["dlat"]
    fj = (lon - g["lon0"]) / g["dlon"]
    if fi < -0.5 or fj < -0.5 or fi > g["nlat"] - 0.5 or fj > g["nlon"] - 0.5:
        return None
    arr = frame[var]
    i0, j0 = int(math.floor(fi)), int(math.floor(fj))
    num = den = 0.0
    for di in (0, 1):
        for dj in (0, 1):
            i = min(max(i0 + di, 0), g["nlat"] - 1)
            j = min(max(j0 + dj, 0), g["nlon"] - 1)
            w = max(0.0, 1 - abs(fi - (i0 + di))) * max(0.0, 1 - abs(fj - (j0 + dj)))
            val = arr[i * g["nlon"] + j]
            if val is not None and w > 0:
                num += w * val
                den += w
    return num / den if den > 1e-9 else None


class FuelPredictor:
    def __init__(self) -> None:
        self.bundle = joblib.load(MODEL_PATH)
        self.model = self.bundle["model"]
        self.feature_columns: list[str] = self.bundle["feature_columns"]
        self.version = int(self.bundle.get("version", 1))
        self.bands = self.bundle.get("interval_bands", {})

        with open(SPECS_PATH, "r", encoding="utf-8") as f:
            raw_specs = json.load(f)
        self.boat_specs = {b["code"]: (idx, b) for idx, b in enumerate(raw_specs)}
        with open(HARBOURS_PATH, "r", encoding="utf-8") as f:
            self.harbours = json.load(f)
        self.metrics = {}
        if METRICS_PATH.exists():
            with open(METRICS_PATH, "r", encoding="utf-8") as f:
                self.metrics = json.load(f)

        # Offline fallback environment (training data conditions)
        self.df_env = pd.read_parquet(
            DATA_PATH,
            columns=["date", "latitude", "longitude", "uo", "vo", "current_speed_ms", "wind_gust_kmh", "swh_est_m", "month"],
        )
        self.df_env["date"] = pd.to_datetime(self.df_env["date"])
        self.grid_pts = self.df_env[["latitude", "longitude"]].drop_duplicates().reset_index(drop=True)

    # ------------------------------------------------------------------
    # Model
    # ------------------------------------------------------------------
    def _lpkm(self, rows: pd.DataFrame) -> np.ndarray:
        """Predicted litres per km for feature rows (v2 bundle)."""
        return np.maximum(0.005, self.model.predict(rows[self.feature_columns]))

    def _row(self, boat_id: int, spec: dict, speed: float, head_cur: float, cur_speed: float, gust: float, wave: float) -> dict:
        return {
            "boat_code_id": boat_id,
            "base_speed_kmh": float(spec["avg_speed_kmh"]),
            "base_burn_l_per_hr": float(spec["fuel_burn_l_per_hr"]),
            "planned_speed_kmh": float(speed),
            "head_current_kmh": float(head_cur),
            "current_speed_ms": float(cur_speed),
            "wind_gust_kmh": float(gust),
            "swh_est_m": float(wave),
        }

    # ------------------------------------------------------------------
    # Environment along the route
    # ------------------------------------------------------------------
    def _offline_env(self, lat: float, lon: float) -> dict:
        d = haversine_km(lat, lon, self.grid_pts["latitude"].to_numpy(), self.grid_pts["longitude"].to_numpy())
        near = self.grid_pts.iloc[int(np.argmin(d))]
        sub = self.df_env[(self.df_env["latitude"] == near["latitude"]) & (self.df_env["longitude"] == near["longitude"])]
        m_sub = sub[sub["month"] == datetime.now().month]
        row = (m_sub if len(m_sub) else sub).sort_values("date").iloc[-1]
        return {
            "gust": float(row["wind_gust_kmh"]),
            "wave": float(row["swh_est_m"]),
            "u": float(row["uo"]),
            "v": float(row["vo"]),
        }

    def _env_lookup(self, weather: Optional[dict], ocean: Optional[dict], interp: Optional[Callable], origin):
        """Returns env(lat, lon, hours_from_now) -> dict and a description of the sources."""
        offline = self._offline_env(*origin)
        now = datetime.now(timezone.utc)
        frames = (weather or {}).get("frames") or []
        ocean_days = {d: k for k, d in enumerate((ocean or {}).get("days", []))}

        def env(lat: float, lon: float, h: float) -> dict:
            out = {"gust": None, "wave": None, "u": None, "v": None, "beyond": False, "src_w": "offline", "src_c": "offline"}
            if frames:
                fr = min(frames, key=lambda f: abs(f["offset_h"] - h))
                out["beyond"] = h > frames[-1]["offset_h"] + 1.5
                out["gust"] = _sample_c1(weather, fr, "gust_kmh", lat, lon)
                out["wave"] = _sample_c1(weather, fr, "wave_m", lat, lon)
                if out["gust"] is not None:
                    out["src_w"] = "live"
            if ocean and interp and ocean_days:
                day = (now + timedelta(hours=h)).strftime("%Y-%m-%d")
                k = ocean_days.get(day, max(ocean_days.values()))
                la, lo = np.array([lat]), np.array([lon])
                u = float(interp(ocean["u"][k], la, lo)[0])
                v = float(interp(ocean["v"][k], la, lo)[0])
                if math.isfinite(u) and math.isfinite(v):
                    out["u"], out["v"], out["src_c"] = u, v, "live"
            # Fill gaps (land / outside grid / source down) from the offline env
            if out["gust"] is None:
                out["gust"] = offline["gust"]
            if out["wave"] is None:
                out["wave"] = offline["wave"]
            if out["u"] is None:
                out["u"], out["v"] = offline["u"], offline["v"]
            return out

        return env

    # ------------------------------------------------------------------
    # Trip simulation
    # ------------------------------------------------------------------
    def _simulate(self, boat_id, spec, speed, origin, dest, depart_h, fishing_h, round_trip, env) -> dict:
        dist = float(haversine_km(origin[0], origin[1], dest[0], dest[1]))
        n = int(min(12, max(4, math.ceil(dist / 8.0))))
        legs_def = [("out", origin, dest)]
        if round_trip:
            legs_def.append(("return", dest, origin))

        legs = []
        rows, calm_rows, seg_refs = [], [], []
        t = depart_h
        for leg_name, a, b in legs_def:
            hd = bearing_deg(a[0], a[1], b[0], b[1])
            hx, hy = math.sin(math.radians(hd)), math.cos(math.radians(hd))
            seg_km = dist / n
            segs = []
            for s in range(n):
                f = (s + 0.5) / n
                la = a[0] + (b[0] - a[0]) * f
                lo = a[1] + (b[1] - a[1]) * f
                e = env(la, lo, t)
                along = e["u"] * hx + e["v"] * hy
                head_cur = -along * 3.6
                cur_speed = math.hypot(e["u"], e["v"])
                eff = max(4.0, speed - 0.65 * head_cur)
                hours = seg_km / eff
                rows.append(self._row(boat_id, spec, speed, head_cur, cur_speed, e["gust"], e["wave"]))
                calm_rows.append(self._row(boat_id, spec, speed, 0.0, 0.0, CALM["wind_gust_kmh"], CALM["swh_est_m"]))
                segs.append(
                    {
                        "lat": round(la, 4),
                        "lon": round(lo, 4),
                        "at_h": round(t, 2),
                        "km": round(seg_km, 2),
                        "hours": round(hours, 3),
                        "gust_kmh": _r(e["gust"], 1),
                        "wave_m": _r(e["wave"], 2),
                        "head_current_kmh": _r(head_cur, 2),
                        "current_ms": _r(cur_speed, 2),
                        "beyond_forecast": e["beyond"],
                        "weather_source": e["src_w"],
                        "current_source": e["src_c"],
                    }
                )
                seg_refs.append(segs[-1])
                t += hours
            legs.append({"leg": leg_name, "heading_deg": round(hd, 1), "segments": segs})
            if leg_name == "out":
                t += fishing_h

        lpkm = self._lpkm(pd.DataFrame(rows))
        calm_lpkm = self._lpkm(pd.DataFrame(calm_rows))
        for seg, l in zip(seg_refs, lpkm):
            seg["liters"] = round(float(l * seg["km"]), 3)
        totals = {}
        for leg in legs:
            totals[leg["leg"]] = sum(sg["liters"] for sg in leg["segments"])
            leg["liters"] = round(totals[leg["leg"]], 2)
            leg["hours"] = round(sum(sg["hours"] for sg in leg["segments"]), 2)
        total = float(sum(totals.values()))
        calm = float(np.sum(calm_lpkm * np.array([sg["km"] for sg in seg_refs])))
        return {
            "distance_km": dist,
            "legs": legs,
            "total": total,
            "calm": calm,
            "end_h": t,
            "segments": seg_refs,
        }

    # ------------------------------------------------------------------
    # Public API
    # ------------------------------------------------------------------
    def predict(
        self,
        boat_type: str,
        distance_km: float | None = None,
        heading_deg: float = 180.0,
        round_trip: bool = True,
        planned_speed_kmh: float | None = None,
        harbour_name: str | None = None,
        dest_lat: float | None = None,
        dest_lon: float | None = None,
        destination_source: str = "manual",
        destination_info: Optional[dict] = None,
        fishing_hours: float | None = None,
        departure_offset_h: float = 0.0,
        weather: Optional[dict] = None,
        ocean: Optional[dict] = None,
        ocean_interp: Optional[Callable] = None,
        live_errors: Optional[dict] = None,
        force_refresh: bool = False,
        fuel_log_ratio: Optional[float] = None,
        fuel_log_n: Optional[int] = None,
    ) -> dict[str, Any]:
        boat_code = boat_type.upper()
        if boat_code not in self.boat_specs:
            raise ValueError(f"Unsupported boat_type '{boat_type}'. Must be one of {list(self.boat_specs.keys())}.")
        boat_id, spec = self.boat_specs[boat_code]
        speed = float(planned_speed_kmh) if planned_speed_kmh and planned_speed_kmh > 0 else float(spec["avg_speed_kmh"])
        fishing_h = float(fishing_hours) if fishing_hours is not None else DEFAULT_FISHING_HOURS.get(boat_code, 6.0)

        harbour = next(
            (h for h in self.harbours if harbour_name and harbour_name.lower() in h["name"].lower()),
            self.harbours[0],
        )
        origin = (float(harbour["lat"]), float(harbour["lon"]))
        if dest_lat is not None and dest_lon is not None:
            dest = (float(dest_lat), float(dest_lon))
        else:
            if not distance_km or distance_km <= 0:
                raise ValueError("Give a destination (lat/lon) or distance_km > 0.")
            dest = destination_point(origin[0], origin[1], float(heading_deg), float(distance_km))
            destination_source = "manual"

        env = self._env_lookup(weather, ocean, ocean_interp, origin)
        live_weather = bool(weather and weather.get("frames"))
        live_ocean = bool(ocean)

        trip = self._simulate(boat_id, spec, speed, origin, dest, float(departure_offset_h), fishing_h, round_trip, env)
        ops_l = float(spec.get("ops_l_per_hr", 0.0)) * fishing_h if round_trip else 0.0
        cal = fuel_log_factor(fuel_log_ratio, fuel_log_n)
        k = cal["factor"]

        # Departure planner: same trip, different start times
        plan = []
        for h in DEPARTURE_SLOTS_H:
            sim = trip if abs(h - departure_offset_h) < 1e-6 else self._simulate(
                boat_id, spec, speed, origin, dest, float(h), fishing_h, round_trip, env
            )
            gusts = [s["gust_kmh"] for s in sim["segments"] if s["gust_kmh"] is not None]
            waves = [s["wave_m"] for s in sim["segments"] if s["wave_m"] is not None]
            plan.append(
                {
                    "offset_h": h,
                    "total_liters": round((sim["total"] + ops_l) * k, 2),
                    "max_gust_kmh": _r(max(gusts) if gusts else None, 1),
                    "max_wave_m": _r(max(waves) if waves else None, 2),
                    "beyond_forecast_pct": round(100.0 * np.mean([s["beyond_forecast"] for s in sim["segments"]]), 0),
                }
            )
        best_slot = min(plan, key=lambda p: (p["beyond_forecast_pct"] > 50, p["total_liters"]))

        # Price (live CEYPETCO, fallback to spec)
        price_info = {"source": "fallback", "price_lkr_per_l": float(spec["estimated_price_lkr_per_l"]), "effective_date": None, "product": spec["fuel_type"]}
        all_prices = None
        price_error = None
        try:
            prices = get_fuel_prices(force_refresh=force_refresh)
            all_prices = prices
            m = match_price(prices, spec["fuel_type"])
            if m:
                price_info = {
                    "source": "live",
                    "price_lkr_per_l": m["price_lkr_per_l"],
                    "effective_date": m["effective_date"],
                    "product": m["product"],
                    "fetched_at": prices["fetched_at"],
                    "provider": prices["provider"],
                }
        except FuelPriceError as exc:
            price_error = str(exc)

        band = self.bands.get(boat_code, {"p10": 1.0, "p90": 1.0})
        transit = trip["total"]
        total = (transit + ops_l) * k
        low, high = total * band["p10"], total * band["p90"]
        step = 5.0 if high * RESERVE_FACTOR > 60 else 1.0
        carry = math.ceil(high * RESERVE_FACTOR / step) * step
        price = price_info["price_lkr_per_l"]
        now = datetime.now(timezone.utc)
        out_leg = trip["legs"][0]
        ret_leg = trip["legs"][1] if round_trip else None
        one_way = trip["distance_km"]
        total_km = one_way * (2 if round_trip else 1)
        baseline_l = total_km * float(spec["fuel_burn_l_per_km"])

        for p in plan:
            p["cost_lkr"] = round(p["total_liters"] * price, 0)
            p["departure_time"] = (now + timedelta(hours=p["offset_h"])).isoformat()

        weather_mode = "live" if live_weather else "offline"
        return {
            "boat_type": boat_code,
            "boat_name": spec["name"],
            "fuel_type": spec["fuel_type"],
            "start_fuel": spec.get("start_fuel"),
            "harbour": harbour["name"],
            "origin": {"lat": origin[0], "lon": origin[1]},
            "destination": {
                "lat": round(dest[0], 4),
                "lon": round(dest[1], 4),
                "source": destination_source,
                **(destination_info or {}),
            },
            "round_trip": round_trip,
            "one_way_distance_km": round(one_way, 1),
            "total_distance_km": round(total_km, 1),
            "heading_deg": out_leg["heading_deg"],
            "planned_speed_kmh": round(speed, 1),
            "fishing_hours": fishing_h,
            "departure_offset_h": departure_offset_h,
            "departure_time": (now + timedelta(hours=departure_offset_h)).isoformat(),
            "fuel": {
                "total_liters": round(total, 2),
                "low_liters": round(low, 2),
                "high_liters": round(high, 2),
                "carry_liters": carry,
                "outbound_liters": round(out_leg["liters"] * k, 2),
                "return_liters": round(ret_leg["liters"] * k, 2) if ret_leg else 0.0,
                "model_liters": round(transit + ops_l, 2),  # before Fuel Log calibration (logged for the ratio)
                "transit_liters": round(transit * k, 2),
                "fishing_ops_liters": round(ops_l * k, 2),
                "fishing_ops_l_per_hr": spec.get("ops_l_per_hr", 0.0),
                "calm_sea_liters": round((trip["calm"] + ops_l) * k, 2),
                "weather_effect_pct": round((transit / max(trip["calm"], 0.1) - 1.0) * 100.0, 1),
                "spec_baseline_liters": round(baseline_l + ops_l, 2),
                "fuel_log_calibration": cal,
            },
            "cost": {
                "price_lkr_per_l": price,
                "total_lkr": round(total * price, 0),
                "low_lkr": round(low * price, 0),
                "high_lkr": round(high * price, 0),
                "carry_lkr": round(carry * price, 0),
                "price": price_info,
            },
            "time": {
                "out_hours": out_leg["hours"],
                "return_hours": ret_leg["hours"] if ret_leg else 0.0,
                "total_sea_hours": round(trip["end_h"] - departure_offset_h, 2),
                "back_at": (now + timedelta(hours=trip["end_h"])).isoformat() if round_trip else None,
            },
            "legs": trip["legs"],
            "departure_plan": plan,
            "best_departure": best_slot,
            "fuel_prices": [
                p for p in (all_prices or {}).get("items", []) if p.get("type") == "fuel"
            ],
            "data_source": {
                "weather": weather_mode,
                "weather_fetched_at": (weather or {}).get("fetched_at"),
                "currents": "live" if live_ocean else "offline",
                "currents_fetched_at": (ocean or {}).get("fetched_at"),
                "price": price_info["source"],
                "price_fetched_at": price_info.get("fetched_at"),
                "errors": {**(live_errors or {}), **({"price": price_error} if price_error else {})},
            },
            # Kept for the older UI fields
            "total_fuel_liters": round(total, 2),
            "total_cost_lkr": round(total * price, 0),
            "price_per_liter_lkr": price,
            "estimated_hours": round(trip["end_h"] - departure_offset_h - (fishing_h if round_trip else 0), 2),
            "weather_penalty_pct": round((transit / max(baseline_l, 0.1) - 1.0) * 100.0, 1),
            "model_info": self.model_info(),
        }

    def model_info(self) -> dict[str, Any]:
        m = self.metrics
        best = m.get("best_model", self.bundle.get("model_name"))
        return {
            "version": self.version,
            "model_name": best,
            "target": m.get("target"),
            "mape_pct": (m.get("metrics", {}).get(best) or {}).get("mape_pct"),
            "rmse_liters": self.bundle.get("best_rmse_liters"),
            "r2": (m.get("metrics", {}).get(best) or {}).get("r2"),
        }

    def model_report(self, boat_type: str = "DAY-B") -> dict[str, Any]:
        """Training metrics + physics response curves for the model tab."""
        boat_code = boat_type.upper() if boat_type and boat_type.upper() in self.boat_specs else "DAY-B"
        boat_id, spec = self.boat_specs[boat_code]
        speed = float(spec["avg_speed_kmh"])
        base = dict(gust=20.0, wave=1.0, head=0.0, cur=0.3)

        def curve(var: str, values: list[float]) -> list[dict]:
            rows = []
            for v in values:
                p = dict(base)
                p[var] = v
                rows.append(self._row(boat_id, spec, speed, p["head"], p["cur"], p["gust"], p["wave"]))
            lpkm = self._lpkm(pd.DataFrame(rows))
            return [{"x": round(x, 2), "liters_per_10km": round(float(l) * 10, 3)} for x, l in zip(values, lpkm)]

        validation = _read_json(VALIDATION_PATH)
        calibration = _read_json(CALIBRATION_PATH)
        refs = _read_json(REFERENCES_PATH)
        specs = [
            {k: b.get(k) for k in (
                "code", "name", "fuel_type", "start_fuel", "avg_speed_kmh", "fuel_burn_l_per_hr", "fuel_burn_l_per_km",
                "speed_exponent", "calm_ratio", "weather_scale", "ops_l_per_hr", "sources", "derivation", "previous_uncited",
            )}
            for _, b in sorted(self.boat_specs.values(), key=lambda x: x[0])
        ]
        return {
            "boat_type": boat_code,
            "metrics": self.metrics,
            "real_validation": validation,
            "calibration": calibration,
            "specs": specs,
            "sources": refs.get("sources", {}),
            "curves": {
                "wind_gust_kmh": curve("gust", list(np.linspace(5, 60, 12))),
                "swh_est_m": curve("wave", list(np.linspace(0.2, 3.2, 12))),
                "head_current_kmh": curve("head", list(np.linspace(-4, 4, 12))),
            },
            "curve_base": {"planned_speed_kmh": speed, **base},
        }
