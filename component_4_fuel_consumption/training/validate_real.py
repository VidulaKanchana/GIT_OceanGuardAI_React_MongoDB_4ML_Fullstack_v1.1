"""
Component 4 — Validate the trained fuel model against REAL published data.

Two levels (data/raw/real_fuel_references.json):

A. Engine level  (BOBP Colombo sea trials, calm water)
   Model litres/km at the measured speed vs the measured litres/km.
   These trials were used to calibrate the specs, so this is an in-sample
   calibration check (does the ML model reproduce the real measurements?).

B. Trip level  (independent Sri Lankan field figures: NARA 2016, CEPA 2022,
   FAO 2024, SLIIT, 2025 fuel allowance, fisher reports)
   Never used for fitting. A realistic trip range is simulated with the model
   (typical distances from the sources, the median real 2026 sea state) and the
   real figure must fall inside / overlap that range.

Output: saved_models/real_validation.json  (shown in the app's Model tab)
"""

from __future__ import annotations

import json
import sys
import warnings
from pathlib import Path

import numpy as np
import pandas as pd

warnings.filterwarnings("ignore")

ROOT_DIR = Path(__file__).resolve().parents[2]
C4_DIR = ROOT_DIR / "component_4_fuel_consumption"
sys.path.insert(0, str(C4_DIR / "backend"))
from predict_c4 import FuelPredictor  # noqa: E402

REFS_PATH = C4_DIR / "data" / "raw" / "real_fuel_references.json"
CAL_PATH = C4_DIR / "data" / "processed" / "calibration_report.json"
OUT_PATH = C4_DIR / "saved_models" / "real_validation.json"
KN = 1.852

# Typical trips for each boat class (from the sources where they exist)
SCENARIOS = {
    "OFRP": {"one_way_km": [5.0, 18.5], "fishing_h": 4.0, "basis": "BOBP: 18 ft FRP boats gillnet within 10 n miles (18.5 km) of shore"},
    "MTRB": {"one_way_km": [2.0, 10.0], "fishing_h": 3.0, "basis": "near-shore traditional craft (assumed 2-10 km)"},
    "DAY-B": {"one_way_km": [20.0, 55.6], "fishing_h": 6.0, "basis": "BOBP: 28 ft inboard boats fish up to 30 n miles (55.6 km) from shore"},
}


def lpkm(pred: FuelPredictor, code: str, speed: float, gust: float, wave: float, head: float = 0.0, cur: float = 0.0) -> float:
    boat_id, spec = pred.boat_specs[code]
    row = pred._row(boat_id, spec, speed, head, cur, gust, wave)
    return float(pred._lpkm(pd.DataFrame([row]))[0])


def verdict(lo: float, hi: float, real_lo: float, real_hi: float) -> str:
    if real_lo >= lo and real_hi <= hi:
        return "within"
    if real_hi < lo or real_lo > hi:
        return "outside"
    return "overlap"


def main() -> None:
    refs = json.load(open(REFS_PATH, encoding="utf-8"))
    cal = json.load(open(CAL_PATH, encoding="utf-8"))
    pred = FuelPredictor()
    med = cal["median_2026_sea_state"]
    g_med, w_med = med["wind_gust_kmh"], med["swh_m"]
    CALM_G, CALM_W = 10.0, 0.4

    # ---- A. engine level ---------------------------------------------------
    engine_rows = []
    for r in refs["engine_trials"]["records"]:
        code = r["maps_to"]
        _, spec = pred.boat_specs[code]
        speed = r["speed_kn"] * KN
        lph = r.get("l_per_h") or r["l_per_nmile"] * r["speed_kn"]
        real_lpkm = lph / speed
        ratio = speed / spec["avg_speed_kmh"]
        in_range = 0.6 <= ratio <= 1.2
        model = lpkm(pred, code, speed, CALM_G, CALM_W)
        engine_rows.append(
            {
                "id": r["id"],
                "boat": r["boat"],
                "maps_to": code,
                "speed_kmh": round(speed, 1),
                "real_l_per_km": round(real_lpkm, 3),
                "model_l_per_km": round(model, 3),
                "error_pct": round((model / real_lpkm - 1) * 100, 1),
                "in_model_speed_range": in_range,
                "source": r["source"],
            }
        )
    used = [e for e in engine_rows if e["in_model_speed_range"]]
    engine_mape = float(np.mean([abs(e["error_pct"]) for e in used])) if used else None

    # ---- B. trip level -----------------------------------------------------
    trip_rows = []
    for v in refs["field_observations"]["records"]:
        code = v["maps_to"]
        _, spec = pred.boat_specs[code]
        sp = spec["avg_speed_kmh"]
        real_lo, real_hi = (v["range"] if "range" in v else (v["value"], v["value"]))
        if code == "IMUL":
            # Per sea-day: real per-trip figure / IOTC trip length (10-60 days) vs
            # model day = 24 h between "only fishing operations" and "steaming all day".
            days = (10, 60)
            real_lo_d, real_hi_d = real_lo / days[1], real_hi / days[0]
            steam = lpkm(pred, code, sp, g_med, w_med) * sp * 24.0
            ops = spec["ops_l_per_hr"] * 24.0
            lo, hi = ops, steam
            trip_rows.append(
                {
                    "id": v["id"], "maps_to": code, "source": v["source"], "unit": "litres_per_sea_day",
                    "real": [round(real_lo_d), round(real_hi_d)], "model": [round(lo), round(hi)],
                    "verdict": verdict(lo, hi, real_lo_d, real_hi_d),
                    "basis": f"{v['reported']} ÷ IOTC trip length 10-60 days; model 24 h from fishing-only to full steaming",
                }
            )
            continue
        sc = SCENARIOS[code]
        l_med = lpkm(pred, code, sp, g_med, w_med)
        l_lo = lpkm(pred, code, sp, 15.0, 0.8)   # calm-ish day (10th pct of 2026)
        l_hi = lpkm(pred, code, sp, 47.0, 2.26)  # rough day (90th pct of 2026)
        d_lo, d_hi = sc["one_way_km"]
        ops = spec["ops_l_per_hr"] * sc["fishing_h"]
        lo = 2 * d_lo * l_lo + ops
        hi = 2 * d_hi * l_hi + ops
        mid = 2 * (d_lo + d_hi) / 2 * l_med + ops
        real_mid = (real_lo + real_hi) / 2
        trip_rows.append(
            {
                "id": v["id"], "maps_to": code, "source": v["source"], "unit": v["unit"],
                "real": [real_lo, real_hi] if real_lo != real_hi else real_lo,
                "model": [round(lo, 1), round(hi, 1)],
                "model_typical": round(mid, 1),
                "error_typical_pct": round((mid / real_mid - 1) * 100, 1),
                "verdict": verdict(lo, hi, real_lo, real_hi),
                "basis": f"{sc['basis']}; {sc['fishing_h']} h fishing; calm (10th pct) to rough (90th pct) 2026 sea",
            }
        )

    counts = {k: sum(1 for t in trip_rows if t["verdict"] == k) for k in ("within", "overlap", "outside")}
    out = {
        "engine_level": {
            "description": "BOBP Colombo sea trials (calm water) - used for calibration, so this is an in-sample check",
            "mape_pct": round(engine_mape, 2) if engine_mape is not None else None,
            "rows": engine_rows,
        },
        "trip_level": {
            "description": "Independent Sri Lankan field figures (never used for fitting)",
            "summary": counts,
            "consistent": counts["within"] + counts["overlap"],
            "total": len(trip_rows),
            "rows": trip_rows,
        },
        "median_sea_state_2026": med,
        "sources": refs["sources"],
    }
    OUT_PATH.write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")

    print("A. Engine level (BOBP trials, calm):")
    for e in engine_rows:
        flag = "" if e["in_model_speed_range"] else "  (outside model speed range)"
        print(f"   {e['id']} {e['maps_to']:5s} {e['speed_kmh']:5.1f} km/h  real {e['real_l_per_km']:.3f}  model {e['model_l_per_km']:.3f}  err {e['error_pct']:+.1f}%{flag}")
    print(f"   MAPE (in range): {out['engine_level']['mape_pct']}%")
    print("B. Trip level (independent field data):")
    for t in trip_rows:
        print(f"   {t['id']} {t['maps_to']:5s} {t['unit']:20s} real {t['real']}  model {t['model']}  -> {t['verdict']}")
    print(f"   consistent {out['trip_level']['consistent']}/{out['trip_level']['total']}  {counts}")
    print(f"Saved {OUT_PATH}")


if __name__ == "__main__":
    main()
