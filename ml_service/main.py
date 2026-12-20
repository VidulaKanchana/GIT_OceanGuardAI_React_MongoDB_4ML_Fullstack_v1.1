"""
OceanGuard AI — Unified Python FastAPI ML Service
Serves trained models for:
  - Component 1 (Sea Safety & Boat Risk Prediction) — LIVE
  - Component 2 (PFZ Fish Abundance) — ready to plug in next
  - Component 3 (Market Value & Perishability) — ready to plug in next
  - Component 4 (Fuel Consumption) — placeholder

Run:
    uvicorn ml_service.main:app --host 0.0.0.0 --port 8001 --reload
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from component_1_sea_safety.backend.predict_c1 import SeaSafetyPredictor
from component_2_fish_abundance.backend.predict_c2 import PFZPredictor


app = FastAPI(title="OceanGuard AI ML Service", version="2.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

c1_predictor: Optional[SeaSafetyPredictor] = None
c2_predictor: Optional[PFZPredictor] = None


@app.on_event("startup")
def load_models() -> None:
    global c1_predictor, c2_predictor
    c1_predictor = SeaSafetyPredictor()
    print("[ML Service] Component 1 SeaSafetyPredictor loaded cleanly.")
    try:
        c2_predictor = PFZPredictor()
        print("[ML Service] Component 2 PFZPredictor loaded cleanly.")
    except Exception as exc:
        print(f"[ML Service] WARN: Could not load Component 2 predictor: {exc}")


class C1PredictRequest(BaseModel):
    boat_type: str = Field(..., examples=["DAY-B"])
    lat: Optional[float] = Field(default=None, examples=[6.0316])
    lon: Optional[float] = Field(default=None, examples=[80.2300])
    harbour_name: Optional[str] = Field(default=None, examples=["Galle Fisheries Harbour"])
    timestamp: Optional[str] = Field(default=None, examples=["2026-12-20T08:00:00"])


@app.get("/health")
def health() -> dict:
    return {
        "status": "ok",
        "models_loaded": {
            "component_1_sea_safety": c1_predictor is not None,
            "component_2_fish_abundance": c2_predictor is not None,
        },
    }


class C2PredictRequest(BaseModel):
    boat_type: str = Field(..., examples=["DAY-B"])
    lat: Optional[float] = Field(default=None, examples=[6.0316])
    lon: Optional[float] = Field(default=None, examples=[80.2300])
    harbour_name: Optional[str] = Field(default=None, examples=["Galle Fisheries Harbour"])
    date: Optional[str] = Field(default=None, examples=["2026-12-20"])
    top_k: Optional[int] = Field(default=12, ge=1, le=30)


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
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"C2 prediction error: {exc}")


@app.get("/meta/c1")
def c1_metadata() -> dict:
    if c1_predictor is None:
        raise HTTPException(status_code=503, detail="Component 1 model not loaded.")
    return {
        "boat_types": c1_predictor.get_boat_types(),
        "harbours": c1_predictor.get_harbours(),
    }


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
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Prediction error: {exc}")
