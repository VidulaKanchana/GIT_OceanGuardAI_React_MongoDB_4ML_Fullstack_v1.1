"""
Component 4 — Calibrate the boat fuel specs from REAL published data.

Reads data/raw/real_fuel_references.json (records with role = "calibration")
and the real 2026 ERA5 sea states, then writes:
  - data/raw/boat_fuel_specs.json          (calibrated specs + sources + derivation)
  - data/processed/calibration_report.json (every fitted number and how it was derived)

What is derived from real data
  1. Speed -> fuel exponent k (L/h ∝ v^k)
       outboard boats  : log-log fit on the BOBP Colombo sea trials (18 ft FRP, SRL-17 outrigger)
       inboard diesels : log-log fit on the BOBP power-speed curve (8 m, 3.5 t boat)
  2. Service-speed fuel burn per boat type
       OFRP  : measured 18 ft FRP + 12 hp kerosene outboard at 9 kn (0.73 L/n mile)
       MTRB  : measured SRL-17 outrigger canoe + 7 hp kerosene outboard at 6 kn (0.39 L/n mile)
       DAY-B : BOBP 28 ft boat (3.2 t, 30 hp) — power curve × the measured 38-40 % inefficiency
       IMUL  : census engine power (45-74 hp) × BOBP diesel SFC 0.25 L/hp/h × 60 % service load
     plus the BOBP "service condition" wind/wave addition on top of the calm-water trials.
  3. Weather sensitivity
       calm_ratio = calm-water burn / service burn (BOBP), and the wind/wave drag scale is set so the
       MEDIAN real 2026 Sri Lankan sea state (ERA5) gives exactly the BOBP service-condition burn.
  4. Fuel type: small outboard boats run on kerosene (BOBP trials; 2025 fuel-tracking report).

Assumptions that are NOT from data are listed under "assumptions" in the report
(fishing-operation fuel, IMUL service load) — the Fuel Log collects real trips to replace them.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT_DIR = Path(__file__).resolve().parents[2]
C4_DIR = ROOT_DIR / "component_4_fuel_consumption"
RAW_DIR = C4_DIR / "data" / "raw"
OUT_DIR = C4_DIR / "data" / "processed"
REFS_PATH = RAW_DIR / "real_fuel_references.json"
SPECS_PATH = RAW_DIR / "boat_fuel_specs.json"
C1_OCEAN_PATH = ROOT_DIR / "component_1_sea_safety" / "data" / "processed" / "era5_ocean_clean.parquet"

KN = 1.852  # km/h per knot

# Same drag shape as the dataset builder (the scale is calibrated below)
WIND_COEF, WIND_FREE_KMH = 0.0045, 12.0
WAVE_COEF, WAVE_FREE_M = 0.085, 0.5

# Not in any published source -> explicit assumptions (replaced by Fuel Log calibration later)
OPS_FRACTION = {"IMUL": 0.35, "DAY-B": 0.20, "OFRP": 0.15, "MTRB": 0.10}
IMUL_SERVICE_LOAD = 0.60  # BOBP guideline: install <= 5 hp/t, operate at ~3 hp/t  ->  ~60 % load


def drag_term(gust_kmh, swh_m):
    return WIND_COEF * np.maximum(0.0, gust_kmh - WIND_FREE_KMH) + WAVE_COEF * np.maximum(0.0, swh_m - WAVE_FREE_M)


def fit_exponent(points: list[tuple[str, float, float]]) -> tuple[float, float]:
    """log(L/h) = a_group + k·log(v). Returns (k, R²)."""
    df = pd.DataFrame(points, columns=["g", "v", "lph"])
    X = [np.log(df["v"].to_numpy())]
    groups = sorted(df["g"].unique())
    for g in groups:
        X.append((df["g"] == g).astype(float).to_numpy())
    X = np.column_stack(X)
    y = np.log(df["lph"].to_numpy())
    coef, *_ = np.linalg.lstsq(X, y, rcond=None)
    pred = X @ coef
    r2 = 1 - np.sum((y - pred) ** 2) / max(np.sum((y - y.mean()) ** 2), 1e-12)
    return float(coef[0]), float(r2)


def live_prices() -> dict:
    sys.path.insert(0, str(C4_DIR / "backend"))
    try:
        from live_fuel_price import get_fuel_prices, match_price  # type: ignore

        prices = get_fuel_prices(force_refresh=True)
        out = {}
        for ft in ["Auto Diesel", "Kerosene", "Petrol 92"]:
            m = match_price(prices, ft)
            if m:
                out[ft] = {"price": float(m["price_lkr_per_l"]), "date": m.get("effective_date"), "product": m["product"]}
        return out
    except Exception as exc:  # offline -> keep the stored fallback prices
        print(f"   (live CEYPETCO prices unavailable: {exc})")
        return {}


def main() -> None:
    refs = json.load(open(REFS_PATH, encoding="utf-8"))
    old_specs = {b["code"]: b for b in json.load(open(SPECS_PATH, encoding="utf-8"))}
    sfc = refs["specific_fuel_consumption"]
    sfc_diesel = sfc["inboard_diesel_l_per_hp_h"]
    sfc_ob = float(np.mean(sfc["outboard_petrol_kerosene_l_per_hp_h"]))

    # ---- 1. speed exponents ------------------------------------------------
    trials = {r["id"]: r for r in refs["engine_trials"]["records"]}
    ob_pts = []
    for r in trials.values():
        lph = r.get("l_per_h") or r["l_per_nmile"] * r["speed_kn"]
        r["l_per_h_calc"] = lph
        ob_pts.append(("18ft" if r["maps_to"] == "OFRP" else "SRL17", r["speed_kn"], lph))
    k_out, r2_out = fit_exponent(ob_pts)

    curve = refs["displacement_power_curve"]["points"]
    k_disp, r2_disp = fit_exponent([("8m", p["speed_kn"], p["l_per_h"]) for p in curve])

    add = refs["service_condition_addition"]["points"]
    add_fit = np.polyfit([p["speed_kn"] for p in add], [p["add_hp_per_t"] for p in add], 1)

    def add_hp_t(kn: float) -> float:
        return float(np.polyval(add_fit, kn))

    print(f"1) Speed exponent  outboard k={k_out:.2f} (R²={r2_out:.3f})   inboard diesel k={k_disp:.2f} (R²={r2_disp:.3f})")

    # ---- 2. service burn per boat -----------------------------------------
    derived = {}

    t3 = trials["T3"]
    kn = t3["speed_kn"]
    calm = t3["l_per_h_calc"]
    add_l = add_hp_t(kn) * t3["displacement_loaded_t"] * sfc_ob
    derived["OFRP"] = dict(
        speed_kn=kn, calm_lph=calm, service_lph=calm + add_l, sources=["BOBP_WP27", "ECONOMYNEXT_FUEL_TRACKING"],
        steps=[
            f"Measured 18 ft FRP + 12 hp kerosene outboard: {t3['l_per_nmile']} L/n mile at {kn} kn = {calm:.2f} L/h (calm water, T3)",
            f"Wind/wave service addition: {add_hp_t(kn):.2f} hp/t × {t3['displacement_loaded_t']} t × {sfc_ob:.2f} L/hp/h = {add_l:.2f} L/h",
            f"Service burn = {calm + add_l:.2f} L/h at {kn * KN:.1f} km/h",
        ],
    )

    t4 = trials["T4"]
    kn = t4["speed_kn"]
    calm = t4["l_per_h_calc"]
    add_l = add_hp_t(kn) * t4["displacement_loaded_t"] * sfc_ob
    derived["MTRB"] = dict(
        speed_kn=kn, calm_lph=calm, service_lph=calm + add_l, sources=["BOBP_WP27", "ECONOMYNEXT_FUEL_TRACKING"],
        steps=[
            f"Measured SRL-17 outrigger canoe + 7 hp kerosene outboard: {t4['l_per_nmile']} L/n mile at {kn} kn = {calm:.2f} L/h (calm, T4)",
            f"Wind/wave service addition: {add_hp_t(kn):.2f} hp/t × {t4['displacement_loaded_t']} t × {sfc_ob:.2f} L/hp/h = {add_l:.2f} L/h",
            f"Service burn = {calm + add_l:.2f} L/h at {kn * KN:.1f} km/h",
        ],
    )

    b28 = refs["inboard_28ft_vs_new_designs"]["facts"]
    kn = 7.0
    hp_t = float(np.interp(kn, [p["speed_kn"] for p in curve], [p["hp_per_t"] for p in curve]))
    ineff = 1.0 / (1.0 - np.mean(b28["new_design_saving_at_6_5kn_pct"]) / 100.0)
    service = hp_t * b28["displacement_loaded_t"] * sfc_diesel * ineff
    add_l = add_hp_t(kn) * b28["displacement_loaded_t"] * sfc_diesel * ineff
    derived["DAY-B"] = dict(
        speed_kn=kn, calm_lph=service - add_l, service_lph=service, sources=["BOBP_WP27", "NARA_2016_SUBSIDY"],
        steps=[
            f"Power-speed curve: {hp_t:.1f} hp/t at {kn} kn (service) × {b28['displacement_loaded_t']} t × {sfc_diesel} L/hp/h",
            f"Measured: the standard 28 ft/30 hp boat burns 38-40 % more than the efficient designs -> × {ineff:.2f}",
            f"Service burn = {service:.2f} L/h at {kn * KN:.1f} km/h; calm water = {service - add_l:.2f} L/h",
        ],
    )

    hp_lo, hp_hi = next(f for f in refs["fleet_facts"] if f["id"] == "F1")["engine_hp_range"]
    hp_mid = (hp_lo + hp_hi) / 2.0
    kn = 7.0
    service = hp_mid * IMUL_SERVICE_LOAD * sfc_diesel
    calm_ratio_dayb = derived["DAY-B"]["calm_lph"] / derived["DAY-B"]["service_lph"]
    derived["IMUL"] = dict(
        speed_kn=kn, calm_lph=service * calm_ratio_dayb, service_lph=service, sources=["CENSUS_2007", "BOBP_WP27", "IOTC_2023_SL"],
        steps=[
            f"Census: most multi-day boats have {hp_lo}-{hp_hi} hp engines -> {hp_mid:.1f} hp",
            f"× {IMUL_SERVICE_LOAD:.0%} service load (BOBP ~3 of 5 hp/t) × {sfc_diesel} L/hp/h = {service:.2f} L/h",
            f"Displacement hull at {kn} kn ({kn * KN:.1f} km/h): same calm/service ratio as the 28 ft inboard ({calm_ratio_dayb:.2f})",
        ],
    )

    # ---- 3. weather scale from the real 2026 sea states --------------------
    sea = pd.read_parquet(C1_OCEAN_PATH, columns=["valid_time", "wind_gust_kmh", "swh_est_m"])
    sea = sea[pd.to_datetime(sea["valid_time"]) >= "2026-01-01"]
    d_med = float(np.median(drag_term(sea["wind_gust_kmh"].to_numpy(), sea["swh_est_m"].to_numpy())))
    print(f"2) Median real 2026 sea state: gust {sea['wind_gust_kmh'].median():.1f} km/h, wave {sea['swh_est_m'].median():.2f} m, drag term {d_med:.3f}")

    # ---- 4. write specs ----------------------------------------------------
    prices = live_prices()
    new_specs = []
    report_boats = {}
    for code in ["IMUL", "DAY-B", "OFRP", "MTRB"]:
        old = old_specs[code]
        d = derived[code]
        speed_kmh = round(d["speed_kn"] * KN, 1)
        burn = round(d["service_lph"], 2)
        calm_ratio = round(d["calm_lph"] / d["service_lph"], 3)
        weather_scale = round((1.0 / calm_ratio - 1.0) / d_med, 3)
        fuel_type = "Kerosene" if code in ("OFRP", "MTRB") else "Auto Diesel"
        price = prices.get(fuel_type, {}).get("price", old["estimated_price_lkr_per_l"])
        spec = {
            "code": code,
            "name": old["name"],
            "fuel_type": fuel_type,
            "start_fuel": "Petrol 92" if fuel_type == "Kerosene" else None,
            "avg_speed_kmh": speed_kmh,
            "fuel_burn_l_per_hr": burn,
            "fuel_burn_l_per_km": round(burn / speed_kmh, 3),
            "estimated_price_lkr_per_l": price,
            "min_trip_km": old["min_trip_km"],
            "max_trip_km": old["max_trip_km"],
            "speed_exponent": round(k_out if code in ("OFRP", "MTRB") else k_disp, 3),
            "calm_ratio": calm_ratio,
            "weather_scale": weather_scale,
            "ops_l_per_hr": round(OPS_FRACTION[code] * burn, 2),
            "sources": d["sources"],
            "derivation": d["steps"],
            "previous_uncited": {
                "fuel_type": old["fuel_type"],
                "avg_speed_kmh": old["avg_speed_kmh"],
                "fuel_burn_l_per_hr": old["fuel_burn_l_per_hr"],
                "fuel_burn_l_per_km": old["fuel_burn_l_per_km"],
            },
        }
        new_specs.append(spec)
        report_boats[code] = {k: spec[k] for k in ["avg_speed_kmh", "fuel_burn_l_per_hr", "fuel_burn_l_per_km", "speed_exponent", "calm_ratio", "weather_scale", "ops_l_per_hr", "fuel_type"]}
        report_boats[code]["calm_l_per_hr"] = round(d["calm_lph"], 2)
        report_boats[code]["previous"] = spec["previous_uncited"]
        print(f"   {code:6s} {speed_kmh:5.1f} km/h  {burn:5.2f} L/h  {spec['fuel_burn_l_per_km']:.3f} L/km  calm×{calm_ratio:.2f}  wx×{weather_scale:.2f}  {fuel_type} Rs.{price}"
              f"   (was {old['avg_speed_kmh']} km/h, {old['fuel_burn_l_per_hr']} L/h, {old['fuel_type']})")

    with open(SPECS_PATH, "w", encoding="utf-8") as f:
        json.dump(new_specs, f, indent=2, ensure_ascii=False)

    report = {
        "generated_from": str(REFS_PATH.relative_to(ROOT_DIR)).replace("\\", "/"),
        "speed_exponent": {
            "outboard": {"k": round(k_out, 3), "r2": round(r2_out, 3), "points": [{"group": g, "speed_kn": v, "l_per_h": round(l, 3)} for g, v, l in ob_pts]},
            "inboard_diesel": {"k": round(k_disp, 3), "r2": round(r2_disp, 3)},
        },
        "service_addition_fit_hp_per_t": {"slope_per_kn": round(float(add_fit[0]), 4), "intercept": round(float(add_fit[1]), 4)},
        "sfc_l_per_hp_h": {"diesel": sfc_diesel, "outboard": sfc_ob},
        "median_2026_sea_state": {
            "wind_gust_kmh": round(float(sea["wind_gust_kmh"].median()), 2),
            "swh_m": round(float(sea["swh_est_m"].median()), 2),
            "drag_term": round(d_med, 4),
            "rows": int(len(sea)),
        },
        "boats": report_boats,
        "fuel_prices": prices,
        "assumptions": [
            f"Fishing-operation fuel (engine use while fishing/manoeuvring) = {OPS_FRACTION} × service burn per fishing hour - no published Sri Lankan figure; to be replaced by Fuel Log data.",
            f"IMUL service load {IMUL_SERVICE_LOAD:.0%} of installed power (BOBP operating guideline).",
            "Wind and wave drag keep the original shape (gust above 12 km/h, waves above 0.5 m); only their scale is calibrated.",
        ],
    }
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    with open(OUT_DIR / "calibration_report.json", "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, ensure_ascii=False)
    print(f"\nWrote {SPECS_PATH.name} and calibration_report.json")


if __name__ == "__main__":
    main()
