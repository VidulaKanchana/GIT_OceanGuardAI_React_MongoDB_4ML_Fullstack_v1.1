"""
Component 1 — Live wind & wave field around Sri Lanka for the Map View tab.

One multi-location request each to the Open-Meteo Forecast and Marine APIs returns
hourly data for a regular 0.5° grid (same spacing as the ERA5 training grid).
Frames are sampled every 3 hours for the next 24 hours.

Response layout (all arrays row-major, latitude ascending, then longitude ascending):
  grid:   lat0, lon0, dlat, dlon, nlat, nlon
  frames: [{time, wind_u, wind_v, wind_kmh, gust_kmh, wave_m, wave_dir, wave_period}]
          wind_u / wind_v are km/h components the wind blows TOWARDS (east / north).
          Wave values are null over land.
"""

from __future__ import annotations

import math
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Any

try:  # package import (ml_service) or direct script import
    from .live_weather import FORECAST_URL, MARINE_URL, LiveWeatherError, _cached, _get_json, CACHE_TTL_S
except ImportError:  # pragma: no cover
    from live_weather import FORECAST_URL, MARINE_URL, LiveWeatherError, _cached, _get_json, CACHE_TTL_S

LAT0, LON0 = 5.0, 78.5
DLAT = DLON = 0.5
NLAT, NLON = 12, 10  # 5.0..10.5 N, 78.5..83.0 E
HOURS = 25
FRAME_STEP_H = 3
FIELD_TIMEOUT_S = 30  # multi-location requests are much slower than single-point ones


def _grid_points() -> tuple[list[float], list[float]]:
    lats, lons = [], []
    for i in range(NLAT):
        for j in range(NLON):
            lats.append(round(LAT0 + i * DLAT, 3))
            lons.append(round(LON0 + j * DLON, 3))
    return lats, lons


def _fetch_field() -> dict:
    lats, lons = _grid_points()
    common = {
        "latitude": ",".join(map(str, lats)),
        "longitude": ",".join(map(str, lons)),
        "forecast_hours": HOURS,
        "timezone": "GMT",
    }
    with ThreadPoolExecutor(max_workers=2) as pool:
        f_atmos = pool.submit(
            _get_json, FORECAST_URL,
            {**common, "hourly": "wind_speed_10m,wind_direction_10m,wind_gusts_10m"}, FIELD_TIMEOUT_S,
        )
        f_marine = pool.submit(
            _get_json, MARINE_URL,
            {**common, "hourly": "wave_height,wave_direction,wave_period"}, FIELD_TIMEOUT_S,
        )
        atmos, marine = f_atmos.result(), f_marine.result()
    if not isinstance(atmos, list) or not isinstance(marine, list) or len(atmos) != len(lats) or len(marine) != len(lats):
        raise LiveWeatherError("Unexpected multi-location response from Open-Meteo.")
    return {"atmos": atmos, "marine": marine}


def _r(v: Any, nd: int = 1) -> float | None:
    return None if v is None else round(float(v), nd)


def get_sea_field(force_refresh: bool = False) -> dict[str, Any]:
    fetched_at, raw = _cached(("sea-field",), _fetch_field, force_refresh)
    atmos, marine = raw["atmos"], raw["marine"]
    times = atmos[0]["hourly"]["time"]

    frames = []
    for h in range(0, len(times), FRAME_STEP_H):
        u, v, spd, gust, wh, wd, wp = [], [], [], [], [], [], []
        for a, m in zip(atmos, marine):
            ah, mh = a["hourly"], m["hourly"]
            s = ah["wind_speed_10m"][h]
            d = ah["wind_direction_10m"][h]
            if s is None or d is None:
                u.append(None)
                v.append(None)
            else:
                # Meteorological direction = where wind comes FROM; components point where it blows TO
                rad = math.radians(d)
                u.append(round(-s * math.sin(rad), 2))
                v.append(round(-s * math.cos(rad), 2))
            spd.append(_r(s))
            gust.append(_r(ah["wind_gusts_10m"][h]))
            wh.append(_r(mh["wave_height"][h], 2))
            wd.append(_r(mh["wave_direction"][h], 0))
            wp.append(_r(mh["wave_period"][h]))
        frames.append(
            {
                "time": times[h] + "Z",
                "offset_h": h,
                "wind_u": u,
                "wind_v": v,
                "wind_kmh": spd,
                "gust_kmh": gust,
                "wave_m": wh,
                "wave_dir": wd,
                "wave_period": wp,
            }
        )

    fetched_dt = datetime.fromtimestamp(fetched_at, tz=timezone.utc)
    return {
        "provider": "Open-Meteo Forecast + Marine API",
        "fetched_at": fetched_dt.isoformat(timespec="seconds"),
        "next_refresh_at": (fetched_dt + timedelta(seconds=CACHE_TTL_S)).isoformat(timespec="seconds"),
        "grid": {"lat0": LAT0, "lon0": LON0, "dlat": DLAT, "dlon": DLON, "nlat": NLAT, "nlon": NLON},
        "frames": frames,
    }
