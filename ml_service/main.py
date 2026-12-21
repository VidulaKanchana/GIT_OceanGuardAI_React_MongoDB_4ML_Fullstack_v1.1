"""
OceanGuard AI — Unified Python FastAPI ML Service
Serves trained models for:
  - Component 1 (Sea Safety & Boat Risk Prediction) — LIVE
  - Component 2 (PFZ Fish Abundance) — ready to plug in next
  - Component 3 (Market Value & Perishability) — ready to plug in next
  - Component 4 (Fuel Consumption) — LIVE (route wind/wave/currents + CEYPETCO price)

Run:
    uvicorn ml_service.main:app --host 0.0.0.0 --port 8001 --reload
"""

from __future__ import annotations

import sys
import threading
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from component_1_sea_safety.backend.predict_c1 import SeaSafetyPredictor
from component_1_sea_safety.backend.live_field import get_sea_field
from component_1_sea_safety.backend.live_weather import LiveWeatherError
from component_2_fish_abundance.backend.predict_c2 import PFZPredictor
from component_2_fish_abundance.backend.live_ocean import get_live_ocean, interp_grid
from component_3_market_value.backend.predict_c3 import MarketValuePredictor
from component_4_fuel_consumption.backend.predict_c4 import FuelPredictor


app = FastAPI(title="OceanGuard AI ML Service", version="4.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

c1_predictor: Optional[SeaSafetyPredictor] = None
c2_predictor: Optional[PFZPredictor] = None
c3_predictor: Optional[MarketValuePredictor] = None
c4_predictor: Optional[FuelPredictor] = None


@app.on_event("startup")
def load_models() -> None:
    global c1_predictor, c2_predictor, c3_predictor, c4_predictor
    c1_predictor = SeaSafetyPredictor()
    print("[ML Service] Component 1 SeaSafetyPredictor loaded cleanly.")

    # Warm the live sea-map cache in the background (multi-location fetch can take ~30 s)
    def _prefetch_field() -> None:
        try:
            get_sea_field()
            print("[ML Service] Live sea map cache warmed.")
        except Exception as exc:  # network issues must not block startup
            print(f"[ML Service] WARN: sea map prefetch failed: {exc}")

    threading.Thread(target=_prefetch_field, daemon=True).start()
    try:
        c2_predictor = PFZPredictor()
        print("[ML Service] Component 2 PFZPredictor loaded cleanly.")

        def _prefetch_ocean() -> None:
            try:
                c2_predictor.warm()
                print("[ML Service] Live ocean (C2) cache warmed.")
            except Exception as exc:
                print(f"[ML Service] WARN: C2 live ocean prefetch failed: {exc}")

        threading.Thread(target=_prefetch_ocean, daemon=True).start()
    except Exception as exc:
        print(f"[ML Service] WARN: Could not load Component 2 predictor: {exc}")
    try:
        c3_predictor = MarketValuePredictor()
        print("[ML Service] Component 3 MarketValuePredictor loaded cleanly.")

        def _prefetch_market() -> None:
            try:
                from component_3_market_value.backend import live_market

                weeks = live_market.get_weeks()
                print(f"[ML Service] HARTI fish prices cached ({len(weeks)} weekly bulletins).")
            except Exception as exc:
                print(f"[ML Service] WARN: HARTI price prefetch failed: {exc}")

        threading.Thread(target=_prefetch_market, daemon=True).start()
    except Exception as exc:
        print(f"[ML Service] WARN: Could not load Component 3 predictor: {exc}")
    try:
        c4_predictor = FuelPredictor()
        print("[ML Service] Component 4 FuelPredictor loaded cleanly.")
    except Exception as exc:
        print(f"[ML Service] WARN: Could not load Component 4 predictor: {exc}")


class C1PredictRequest(BaseModel):
    boat_type: str = Field(..., examples=["DAY-B"])
    lat: Optional[float] = Field(default=None, examples=[6.0316])
    lon: Optional[float] = Field(default=None, examples=[80.2300])
    harbour_name: Optional[str] = Field(default=None, examples=["Galle Fisheries Harbour"])
    timestamp: Optional[str] = Field(default=None, examples=["2026-12-20T08:00:00"])
    use_live: bool = Field(default=True, description="Use live Open-Meteo weather (falls back to offline ERA5).")
    force_refresh: bool = Field(default=False, description="Bypass the 10-minute live-weather cache.")


@app.get("/health")
def health() -> dict:
    return {
        "status": "ok",
        "models_loaded": {
            "component_1_sea_safety": c1_predictor is not None,
            "component_2_fish_abundance": c2_predictor is not None,
            "component_3_market_value": c3_predictor is not None,
            "component_4_fuel_consumption": c4_predictor is not None,
        },
    }


class C4PredictRequest(BaseModel):
    boat_type: str = Field(..., examples=["DAY-B"])
    distance_km: Optional[float] = Field(default=None, gt=0, le=500, examples=[35])
    heading_deg: float = Field(default=180.0, ge=0, le=360)
    round_trip: bool = Field(default=True)
    planned_speed_kmh: Optional[float] = Field(default=None, gt=0, le=60)
    harbour_name: Optional[str] = Field(default=None, examples=["Galle Fisheries Harbour"])
    destination_mode: str = Field(default="manual", description="manual (distance + heading) | point (dest_lat/lon) | pfz (best C2 zone)")
    dest_lat: Optional[float] = Field(default=None, ge=3, le=13)
    dest_lon: Optional[float] = Field(default=None, ge=76, le=86)
    fishing_hours: Optional[float] = Field(default=None, ge=0, le=72)
    departure_offset_h: float = Field(default=0.0, ge=0, le=24)
    force_refresh: bool = Field(default=False)
    fuel_log_ratio: Optional[float] = Field(default=None, gt=0, le=10, description="Median actual/predicted litres from logged real trips")
    fuel_log_n: Optional[int] = Field(default=None, ge=0)


@app.post("/predict/c4")
def predict_c4(req: C4PredictRequest) -> dict:
    if c4_predictor is None:
        raise HTTPException(status_code=503, detail="Component 4 model not loaded.")
    errors: dict[str, str] = {}

    # Live sea conditions along the route (C1 wind/wave grid, C2 currents grid)
    weather = None
    try:
        weather = get_sea_field(force_refresh=req.force_refresh)
    except Exception as exc:
        errors["weather"] = str(exc)
    ocean = None
    try:
        ocean = get_live_ocean(force_refresh=req.force_refresh)
    except Exception as exc:
        errors["currents"] = str(exc)

    dest_lat, dest_lon = req.dest_lat, req.dest_lon
    dest_info: dict = {}
    mode = req.destination_mode
    if mode == "pfz":
        if c2_predictor is None:
            raise HTTPException(status_code=503, detail="Component 2 model not loaded (needed for the best fishing zone).")
        zones = c2_predictor.predict_zones(
            boat_type=req.boat_type, harbour_name=req.harbour_name, top_k=5, safety_provider=_c1_safety_provider
        )
        best = zones.get("best_zone") or (zones.get("top_zones") or [None])[0]
        if not best:
            raise HTTPException(status_code=404, detail="No reachable fishing zone found for this boat.")
        dest_lat, dest_lon = best["lat"], best["lon"]
        dest_info = {
            "pfz_level": best["pfz_level"],
            "prob_high": best["prob_high"],
            "safety": (best.get("safety") or {}).get("level"),
        }
    elif mode == "point" and (dest_lat is None or dest_lon is None):
        raise HTTPException(status_code=400, detail="dest_lat and dest_lon are required for destination_mode=point.")
    elif mode == "manual":
        dest_lat = dest_lon = None

    try:
        return c4_predictor.predict(
            boat_type=req.boat_type,
            distance_km=req.distance_km,
            heading_deg=req.heading_deg,
            round_trip=req.round_trip,
            planned_speed_kmh=req.planned_speed_kmh,
            harbour_name=req.harbour_name,
            dest_lat=dest_lat,
            dest_lon=dest_lon,
            destination_source=mode,
            destination_info=dest_info,
            fishing_hours=req.fishing_hours,
            departure_offset_h=req.departure_offset_h,
            weather=weather,
            ocean=ocean,
            ocean_interp=interp_grid,
            live_errors=errors,
            force_refresh=req.force_refresh,
            fuel_log_ratio=req.fuel_log_ratio,
            fuel_log_n=req.fuel_log_n,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"C4 prediction error: {exc}")


@app.get("/meta/c4")
def c4_metadata(boat_type: str = "DAY-B") -> dict:
    """Training metrics (v1 vs v2) and physics response curves for the model tab."""
    if c4_predictor is None:
        raise HTTPException(status_code=503, detail="Component 4 model not loaded.")
    return c4_predictor.model_report(boat_type)


@app.get("/meta/c3")
def c3_metadata() -> dict:
    if c3_predictor is None:
        raise HTTPException(status_code=503, detail="Component 3 models not loaded.")
    return c3_predictor.get_metadata()


@app.get("/prices/c3")
def c3_today_prices(harbour_name: Optional[str] = None) -> dict:
    if c3_predictor is None:
        raise HTTPException(status_code=503, detail="Component 3 models not loaded.")
    return c3_predictor.get_today_prices(harbour_name=harbour_name)


class C3PredictRequest(BaseModel):
    species: str = Field(..., examples=["Kelawalla"])
    catch_weight_kg: float = Field(..., gt=0, examples=[120])
    storage_mode: str = Field(default="Proper_Crushed_Ice_0C")
    hours_since_landing: float = Field(default=6.0, ge=0, le=300)
    harbour_name: Optional[str] = Field(default=None, examples=["Galle Fisheries Harbour"])


@app.post("/predict/c3")
def predict_c3(req: C3PredictRequest) -> dict:
    if c3_predictor is None:
        raise HTTPException(status_code=503, detail="Component 3 models not loaded.")
    try:
        return c3_predictor.predict(
            species=req.species,
            catch_weight_kg=req.catch_weight_kg,
            storage_mode=req.storage_mode,
            hours_since_landing=req.hours_since_landing,
            harbour_name=req.harbour_name,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"C3 prediction error: {exc}")


class C2PredictRequest(BaseModel):
    boat_type: str = Field(..., examples=["DAY-B"])
    lat: Optional[float] = Field(default=None, examples=[6.0316])
    lon: Optional[float] = Field(default=None, examples=[80.2300])
    harbour_name: Optional[str] = Field(default=None, examples=["Galle Fisheries Harbour"])
    date: Optional[str] = Field(default=None, examples=["2026-12-20"])
    top_k: Optional[int] = Field(default=12, ge=1, le=30)
    day_index: Optional[int] = Field(default=None, ge=0, le=2, description="0 = today, 1 = tomorrow, 2 = day after")
    force_refresh: bool = Field(default=False, description="Bypass the 30-minute live ocean cache.")


def _c1_safety_provider(boat_code: str):
    """Live C1 wind/wave grid + this boat's safe limits (used to check PFZ routes)."""
    if c1_predictor is None:
        return None, None
    limits = c1_predictor.boat_thresholds.get(boat_code)
    return get_sea_field(), limits


@app.post("/predict/c2")
def predict_c2(req: C2PredictRequest) -> dict:
    if c2_predictor is None:
        raise HTTPException(status_code=503, detail="Component 2 model not loaded.")
    try:
        return c2_predictor.predict_zones(
            boat_type=req.boat_type,
            lat=req.lat,
            lon=req.lon,
            harbour_name=req.harbour_name,
            date_str=req.date,
            top_k=req.top_k or 12,
            day_index=req.day_index,
            force_refresh=req.force_refresh,
            safety_provider=_c1_safety_provider,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"C2 prediction error: {exc}")


@app.get("/field/c2")
def field_c2(force_refresh: bool = False) -> dict:
    """PFZ probability, SST, chlorophyll and currents for every ocean cell (3 days)."""
    if c2_predictor is None:
        raise HTTPException(status_code=503, detail="Component 2 model not loaded.")
    try:
        return c2_predictor.get_field(force_refresh=force_refresh)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"C2 field error: {exc}")


@app.get("/meta/c1")
def c1_metadata() -> dict:
    if c1_predictor is None:
        raise HTTPException(status_code=503, detail="Component 1 model not loaded.")
    return {
        "boat_types": c1_predictor.get_boat_types(),
        "harbours": c1_predictor.get_harbours(),
    }


@app.get("/field/c1")
def c1_sea_field(force_refresh: bool = False) -> dict:
    """Live wind & wave grid around Sri Lanka (next 24 h, every 3 h) for the Map View tab."""
    try:
        return get_sea_field(force_refresh=force_refresh)
    except LiveWeatherError as exc:
        raise HTTPException(status_code=503, detail=f"Live sea field unavailable: {exc}")


@app.post("/predict/c1")
def predict_c1(req: C1PredictRequest) -> dict:
    if c1_predictor is None:
        raise HTTPException(status_code=503, detail="Component 1 model not loaded.")
    try:
        return c1_predictor.predict(
            boat_type=req.boat_type,
            lat=req.lat,
            lon=req.lon,
            harbour_name=req.harbour_name,
            timestamp=req.timestamp,
            use_live=req.use_live,
            force_refresh=req.force_refresh,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Prediction error: {exc}")
