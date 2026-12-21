"""
Component 2 — live ocean state (SST + surface currents) from Open-Meteo Marine.

One multi-location request covers a regular 0.5° grid over the Sri Lankan EEZ
(same lat/lon box as the Copernicus training data). Hourly values are averaged
to daily means (UTC) for the past 8 days and the next 3 days. No API key needed.

The 0.5° live field is only used as a *change signal* on top of the latest
0.083° Copernicus snapshot (see predict_c2.py), so fine-scale fronts from the
training data are kept while the values move to today.
"""

from __future__ import annotations

import json
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from typing import Any

import numpy as np

MARINE_URL = "https://marine-api.open-meteo.com/v1/marine"
PROVIDER = "Open-Meteo Marine (SST + ocean currents)"

LAT0, LON0, STEP = 4.5, 78.0, 0.5
NLAT, NLON = 14, 12  # 4.5–11.0 N, 78.0–83.5 E
CACHE_TTL_S = 30 * 60  # ocean state changes slowly
TIMEOUT_S = 60

_lock = threading.Lock()
_cache: dict[str, Any] = {}


class LiveOceanError(RuntimeError):
    pass


def _grid_points() -> tuple[list[float], list[float]]:
    lats, lons = [], []
    for i in range(NLAT):
        for j in range(NLON):
            lats.append(round(LAT0 + i * STEP, 2))
            lons.append(round(LON0 + j * STEP, 2))
    return lats, lons


def _fetch() -> dict[str, Any]:
    lats, lons = _grid_points()
    params = {
        "latitude": ",".join(map(str, lats)),
        "longitude": ",".join(map(str, lons)),
        "hourly": "sea_surface_temperature,ocean_current_velocity,ocean_current_direction",
        "past_days": 8,
        "forecast_days": 3,
        "timezone": "GMT",
        "cell_selection": "sea",
    }
    url = MARINE_URL + "?" + urllib.parse.urlencode(params)
    try:
        with urllib.request.urlopen(url, timeout=TIMEOUT_S) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except Exception as exc:  # network / HTTP problems
        raise LiveOceanError(f"Open-Meteo Marine request failed: {exc}") from exc
    if isinstance(data, dict):
        data = [data]
    if len(data) != len(lats):
        raise LiveOceanError("Open-Meteo Marine returned an unexpected number of grid points")

    times = data[0]["hourly"]["time"]
    days = sorted({t[:10] for t in times})
    day_idx = {d: [k for k, t in enumerate(times) if t.startswith(d)] for d in days}

    shape = (len(days), NLAT, NLON)
    sst = np.full(shape, np.nan, dtype="float64")
    u = np.full(shape, np.nan, dtype="float64")
    v = np.full(shape, np.nan, dtype="float64")

    for p, point in enumerate(data):
        i, j = divmod(p, NLON)
        h = point.get("hourly", {})
        s = np.array([np.nan if x is None else x for x in h.get("sea_surface_temperature", [])], dtype="float64")
        spd = np.array([np.nan if x is None else x for x in h.get("ocean_current_velocity", [])], dtype="float64") / 3.6
        ang = np.radians(np.array([np.nan if x is None else x for x in h.get("ocean_current_direction", [])], dtype="float64"))
        # Oceanographic convention: direction the current flows *towards*
        uu = spd * np.sin(ang)
        vv = spd * np.cos(ang)
        for d, day in enumerate(days):
            idx = day_idx[day]
            with np.errstate(all="ignore"):
                if len(s):
                    sst[d, i, j] = np.nanmean(s[idx]) if np.isfinite(s[idx]).any() else np.nan
                if len(uu):
                    u[d, i, j] = np.nanmean(uu[idx]) if np.isfinite(uu[idx]).any() else np.nan
                    v[d, i, j] = np.nanmean(vv[idx]) if np.isfinite(vv[idx]).any() else np.nan

    now = datetime.now(timezone.utc)
    return {
        "provider": PROVIDER,
        "fetched_at": now.isoformat(),
        "days": days,
        "sst": sst,
        "u": u,
        "v": v,
        "today": now.strftime("%Y-%m-%d"),
    }


def get_live_ocean(force_refresh: bool = False) -> dict[str, Any]:
    """Cached live ocean grid (30 min)."""
    with _lock:
        hit = _cache.get("ocean")
        if hit and not force_refresh and time.time() - hit[0] < CACHE_TTL_S:
            return hit[1]
    data = _fetch()
    with _lock:
        _cache["ocean"] = (time.time(), data)
    return data


def interp_grid(field2d: np.ndarray, lats: np.ndarray, lons: np.ndarray) -> np.ndarray:
    """NaN-aware bilinear interpolation of a 0.5° field onto arbitrary points."""
    fi = np.clip((lats - LAT0) / STEP, 0, NLAT - 1 - 1e-9)
    fj = np.clip((lons - LON0) / STEP, 0, NLON - 1 - 1e-9)
    i0 = np.floor(fi).astype(int)
    j0 = np.floor(fj).astype(int)
    di = fi - i0
    dj = fj - j0
    out = np.zeros_like(fi)
    wsum = np.zeros_like(fi)
    for oi, oj, w in ((0, 0, (1 - di) * (1 - dj)), (1, 0, di * (1 - dj)), (0, 1, (1 - di) * dj), (1, 1, di * dj)):
        vals = field2d[np.minimum(i0 + oi, NLAT - 1), np.minimum(j0 + oj, NLON - 1)]
        ok = np.isfinite(vals)
        out += np.where(ok, vals * w, 0.0)
        wsum += np.where(ok, w, 0.0)
    with np.errstate(invalid="ignore", divide="ignore"):
        res = np.where(wsum > 1e-6, out / np.maximum(wsum, 1e-12), np.nan)
    # Coastal cells with no sea neighbours: nearest valid live grid value
    miss = ~np.isfinite(res)
    if miss.any():
        gi, gj = np.where(np.isfinite(field2d))
        if len(gi):
            glat = LAT0 + gi * STEP
            glon = LON0 + gj * STEP
            for k in np.where(miss)[0]:
                n = int(np.argmin((glat - lats[k]) ** 2 + (glon - lons[k]) ** 2))
                res[k] = field2d[gi[n], gj[n]]
    return res
