"""
Component 1 — Live marine weather for the sea-safety model.

Only the raw variables the C1 model actually needs are fetched:

  Model input (ERA5 name)              Live source
  fg10   10 m wind gust                Open-Meteo Forecast API  wind_gusts_10m (m/s)
  hmax   max individual wave height    Open-Meteo Marine API    wave_height (Hs) x 1.86  *
  mpww   mean period of wind waves     Open-Meteo Marine API    wind_wave_period
  shww   sig. height of wind waves     Open-Meteo Marine API    wind_wave_height
  mwd    mean wave direction           Open-Meteo Marine API    wave_direction
  cp     convective precipitation      Open-Meteo Forecast API  showers (mm -> m)
  mntpr  mean total precip. rate       Open-Meteo Forecast API  precipitation (mm/h -> mm/s)
  cbh    cloud base height             NOAA aviationweather.gov METAR, nearest Sri Lankan airport

  * No public live feed publishes max individual wave height. The training labels
    themselves use Hs = hmax / 1.86 (Rayleigh), so the inverse keeps live inputs
    consistent with how the model was trained.

Training data is 4-hourly, so lag1 = value 4 h earlier and roll3 = mean(t, t-4h, t-8h).
Values a source cannot give are returned as None; the predictor fills them the same
way preprocessing did (ERA5 grid-cell median) and reports that as a fallback.
"""

from __future__ import annotations

import json
import math
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Any

MARINE_URL = "https://marine-api.open-meteo.com/v1/marine"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
METAR_URL = "https://aviationweather.gov/api/data/metar"

MARINE_VARS = "wave_height,wave_direction,wind_wave_height,wind_wave_period"
FORECAST_VARS = "wind_gusts_10m,precipitation,showers"
# lat0,lon0,lat1,lon1 — covers the whole ERA5 training grid around Sri Lanka
METAR_BBOX = "4.5,78.0,11.0,83.5"
CLEAR_SKY_CODES = {"CAVOK", "CLR", "SKC", "NSC", "NCD"}

HMAX_TO_HS_FACTOR = 1.86
STEP_HOURS = 4  # ERA5 training data spacing
CACHE_TTL_S = 10 * 60
HTTP_TIMEOUT_S = 8
FT_TO_M = 0.3048
EARTH_RADIUS_KM = 6371.0

SRC_MARINE = "Open-Meteo Marine"
SRC_FORECAST = "Open-Meteo Forecast"

_cache: dict[Any, tuple[float, Any]] = {}
_cache_lock = threading.Lock()


class LiveWeatherError(RuntimeError):
    pass


def _get_json(url: str, params: dict[str, Any], timeout: float = HTTP_TIMEOUT_S) -> Any:
    full = f"{url}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(full, headers={"User-Agent": "OceanGuardAI/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception as exc:  # network down, timeout, HTTP error, bad JSON
        raise LiveWeatherError(f"Request to {url} failed: {exc}") from exc


def _cached(key: Any, loader, force: bool = False) -> tuple[float, Any]:
    now = time.time()
    with _cache_lock:
        hit = _cache.get(key)
    if hit and not force and now - hit[0] < CACHE_TTL_S:
        return hit
    value = loader()
    entry = (now, value)
    with _cache_lock:
        _cache[key] = entry
    return entry


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return EARTH_RADIUS_KM * 2 * math.asin(math.sqrt(min(1.0, a)))


# --------------------------------------------------------------------------- #
# Open-Meteo (marine + atmosphere)
# --------------------------------------------------------------------------- #

def _fetch_open_meteo(lat: float, lon: float) -> dict:
    common = {
        "latitude": round(lat, 4),
        "longitude": round(lon, 4),
        "past_days": 1,
        "forecast_days": 2,
        "timezone": "GMT",
    }
    marine = _get_json(MARINE_URL, {**common, "hourly": MARINE_VARS})
    atmos = _get_json(FORECAST_URL, {**common, "hourly": FORECAST_VARS, "wind_speed_unit": "ms"})
    return {"marine": marine, "atmos": atmos}


# --------------------------------------------------------------------------- #
# METAR cloud base (observed, nearest airport)
# --------------------------------------------------------------------------- #

def _fetch_metars() -> list[dict]:
    data = _get_json(METAR_URL, {"bbox": METAR_BBOX, "format": "json", "hours": 3})
    if not isinstance(data, list):
        raise LiveWeatherError("Unexpected METAR response.")
    latest: dict[str, dict] = {}
    for m in data:
        sid = m.get("icaoId")
        if not sid or m.get("lat") is None or m.get("lon") is None:
            continue
        if sid not in latest or (m.get("obsTime") or 0) > (latest[sid].get("obsTime") or 0):
            latest[sid] = m
    return list(latest.values())


def _metar_cloud_base(lat: float, lon: float, force: bool = False) -> dict | None:
    """Lowest observed cloud base at the nearest airport that reports usable sky data."""
    try:
        _, metars = _cached(("metar",), _fetch_metars, force)
    except LiveWeatherError:
        return None

    candidates = []
    for m in metars:
        clouds = [c for c in (m.get("clouds") or []) if isinstance(c.get("base"), (int, float))]
        cover = (m.get("cover") or "").upper()
        if clouds:
            base_m = min(c["base"] for c in clouds) * FT_TO_M
            clear = False
        elif cover in CLEAR_SKY_CODES:
            base_m, clear = None, True
        else:
            continue  # sky not reported (e.g. "//////")
        dist = _haversine_km(lat, lon, float(m["lat"]), float(m["lon"]))
        candidates.append(
            {
                "station": m["icaoId"],
                "station_name": m.get("name"),
                "distance_km": round(dist, 1),
                "report_time": m.get("reportTime"),
                "raw": m.get("rawOb"),
                "cloud_base_m": round(base_m, 0) if base_m is not None else None,
                "clear_sky": clear,
            }
        )
    if not candidates:
        return None
    return min(candidates, key=lambda c: c["distance_km"])


# --------------------------------------------------------------------------- #
# Feature construction
# --------------------------------------------------------------------------- #

def _series(block: dict, key: str) -> list:
    return block.get("hourly", {}).get(key) or []


def _val(seq: list, i: int) -> float | None:
    if 0 <= i < len(seq) and seq[i] is not None:
        return float(seq[i])
    return None


def _build_features(raw: dict, target_utc: datetime, metar: dict | None) -> dict[str, Any]:
    marine, atmos = raw["marine"], raw["atmos"]
    m_times = _series(marine, "time")
    a_times = _series(atmos, "time")
    key = target_utc.strftime("%Y-%m-%dT%H:00")
    if key not in m_times or key not in a_times:
        raise LiveWeatherError(f"Requested hour {key} UTC is outside the live forecast window.")
    mi, ai = m_times.index(key), a_times.index(key)

    hs = _series(marine, "wave_height")
    wwp = _series(marine, "wind_wave_period")
    gust = _series(atmos, "wind_gusts_10m")
    showers = _series(atmos, "showers")
    precip = _series(atmos, "precipitation")

    if _val(hs, mi) is None:
        raise LiveWeatherError("No wave data at this point (probably on land).")
    if _val(gust, ai) is None:
        raise LiveWeatherError("No wind gust data at this point.")

    def m_at(seq, back):  # value `back` 4-hour steps earlier (marine)
        return _val(seq, mi - back * STEP_HOURS)

    def a_at(seq, back):  # value `back` 4-hour steps earlier (atmosphere)
        return _val(seq, ai - back * STEP_HOURS)

    def gust_kmh(back):
        v = a_at(gust, back)
        return None if v is None else v * 3.6

    def hmax(back):
        v = m_at(hs, back)
        return None if v is None else v * HMAX_TO_HS_FACTOR

    def with_lag(fn):
        """(value now, value 4 h ago, rolling mean of 3 steps) — lag falls back to now."""
        now = fn(0)
        lag = fn(1)
        lag = now if lag is None else lag
        roll = [v for v in (fn(0), fn(1), fn(2)) if v is not None]
        return now, lag, sum(roll) / len(roll)

    g_now, g_lag, g_roll = with_lag(gust_kmh)
    h_now, h_lag, h_roll = with_lag(hmax)
    mpww_now = m_at(wwp, 0)
    mpww_lag = m_at(wwp, 1)
    cp_now = a_at(showers, 0)
    cp_lag = a_at(showers, 1)
    shww = _val(_series(marine, "wind_wave_height"), mi)
    mwd = _val(_series(marine, "wave_direction"), mi)
    pr = _val(precip, ai)

    lag_src_m = f"{SRC_MARINE} (4 h earlier)"
    lag_src_a = f"{SRC_FORECAST} (4 h earlier)"

    features: dict[str, Any] = {
        "fg10": _val(gust, ai),
        "wind_gust_kmh": g_now,
        "hmax": h_now,
        "swh_est_m": h_now / HMAX_TO_HS_FACTOR,
        "mpww": mpww_now,
        "shww_filled": shww,
        "has_direct_shww": 1 if shww is not None else 0,
        "mwd_sin": math.sin(math.radians(mwd)) if mwd is not None else None,
        "mwd_cos": math.cos(math.radians(mwd)) if mwd is not None else None,
        "cp": cp_now / 1000.0 if cp_now is not None else None,
        "mntpr": pr / 3600.0 if pr is not None else None,
        "wind_gust_kmh_lag1": g_lag,
        "hmax_lag1": h_lag,
        "swh_est_lag1": h_lag / HMAX_TO_HS_FACTOR,
        "mpww_lag1": mpww_lag if mpww_lag is not None else mpww_now,
        "cp_lag1": cp_lag / 1000.0 if cp_lag is not None else None,
        "wind_gust_kmh_diff1": g_now - g_lag,
        "hmax_diff1": h_now - h_lag,
        "swh_est_diff1": (h_now - h_lag) / HMAX_TO_HS_FACTOR,
        "wind_gust_kmh_roll3_mean": g_roll,
        "hmax_roll3_mean": h_roll,
        "swh_est_roll3_mean": h_roll / HMAX_TO_HS_FACTOR,
    }
    sources: dict[str, str] = {
        "fg10": f"{SRC_FORECAST}: wind_gusts_10m",
        "wind_gust_kmh": f"{SRC_FORECAST}: wind_gusts_10m x 3.6",
        "hmax": f"{SRC_MARINE}: wave_height x 1.86",
        "swh_est_m": f"{SRC_MARINE}: wave_height",
        "mpww": f"{SRC_MARINE}: wind_wave_period",
        "shww_filled": f"{SRC_MARINE}: wind_wave_height",
        "has_direct_shww": f"{SRC_MARINE}: wind_wave_height present?",
        "mwd_sin": f"{SRC_MARINE}: wave_direction",
        "mwd_cos": f"{SRC_MARINE}: wave_direction",
        "cp": f"{SRC_FORECAST}: showers",
        "mntpr": f"{SRC_FORECAST}: precipitation",
        "wind_gust_kmh_lag1": lag_src_a,
        "hmax_lag1": lag_src_m,
        "swh_est_lag1": lag_src_m,
        "mpww_lag1": lag_src_m,
        "cp_lag1": lag_src_a,
        "wind_gust_kmh_diff1": f"{SRC_FORECAST}: now - 4 h earlier",
        "hmax_diff1": f"{SRC_MARINE}: now - 4 h earlier",
        "swh_est_diff1": f"{SRC_MARINE}: now - 4 h earlier",
        "wind_gust_kmh_roll3_mean": f"{SRC_FORECAST}: mean of now, -4 h, -8 h",
        "hmax_roll3_mean": f"{SRC_MARINE}: mean of now, -4 h, -8 h",
        "swh_est_roll3_mean": f"{SRC_MARINE}: mean of now, -4 h, -8 h",
    }

    # Cloud base: observed METAR at the nearest airport
    if metar is not None and not metar["clear_sky"]:
        features["cbh"] = metar["cloud_base_m"]
        features["cbh_is_missing"] = 0
        sources["cbh"] = f"METAR {metar['station']} ({metar['distance_km']} km): lowest cloud layer"
        sources["cbh_is_missing"] = f"METAR {metar['station']}: clouds reported"
    elif metar is not None:
        features["cbh"] = None  # clear sky -> predictor fills grid median, same as preprocessing
        features["cbh_is_missing"] = 1
        sources["cbh"] = f"METAR {metar['station']}: clear sky"
        sources["cbh_is_missing"] = f"METAR {metar['station']}: no cloud layer"
    else:
        features["cbh"] = None
        features["cbh_is_missing"] = 1
        sources["cbh"] = "METAR unavailable"
        sources["cbh_is_missing"] = "METAR unavailable"

    # Hourly trend (t-8h .. t+12h every 2 h) for the Live Data tab
    trend = []
    for off in range(-8, 13, 2):
        if not (0 <= mi + off < len(m_times)) or not (0 <= ai + off < len(a_times)):
            continue
        g = _val(gust, ai + off)
        h = _val(hs, mi + off)
        p = _val(wwp, mi + off)
        r = _val(precip, ai + off)
        trend.append(
            {
                "time": m_times[mi + off] + "Z",
                "offset_h": off,
                "wind_gust_kmh": round(g * 3.6, 1) if g is not None else None,
                "wave_height_m": round(h, 2) if h is not None else None,
                "wave_period_s": round(p, 1) if p is not None else None,
                "precipitation_mm": round(r, 1) if r is not None else None,
            }
        )

    display = {
        "wave_height_m": round(_val(hs, mi), 2),
        "wave_direction_deg": round(mwd) if mwd is not None else None,
        "precipitation_mm": round(pr, 1) if pr is not None else None,
    }
    return {
        "features": features,
        "sources": sources,
        "display": display,
        "trend": trend,
        "metar": metar,
        "observed_utc": key + "Z",
    }


def get_live_features(
    lat: float,
    lon: float,
    target_utc: datetime,
    fallback_point: tuple[float, float] | None = None,
    metar_point: tuple[float, float] | None = None,
    force_refresh: bool = False,
) -> dict[str, Any]:
    """Return live model features at (lat, lon) for the hour of target_utc.

    The predictor passes the ERA5 grid cell the model uses as (lat, lon), so live
    values describe the same sea area the model was trained on; fallback_point is
    tried if that cell has no data. The METAR station is chosen nearest to
    metar_point (the user's GPS / harbour), defaulting to (lat, lon).
    """
    target_utc = target_utc.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0, tzinfo=None)
    points = [(lat, lon)]
    if fallback_point is not None:
        points.append(fallback_point)

    metar = _metar_cloud_base(*(metar_point or (lat, lon)), force=force_refresh)

    last_err: Exception | None = None
    for p_lat, p_lon in points:
        try:
            fetched_at, raw = _cached(
                ("open-meteo", round(p_lat, 2), round(p_lon, 2)),
                lambda: _fetch_open_meteo(p_lat, p_lon),
                force_refresh,
            )
            built = _build_features(raw, target_utc, metar)
        except LiveWeatherError as exc:
            last_err = exc
            continue
        fetched_dt = datetime.fromtimestamp(fetched_at, tz=timezone.utc)
        built.update(
            {
                "provider": "Open-Meteo Marine + Forecast API, NOAA METAR",
                "query_lat": round(p_lat, 4),
                "query_lon": round(p_lon, 4),
                "fetched_at": fetched_dt.isoformat(timespec="seconds"),
                "next_refresh_at": (fetched_dt + timedelta(seconds=CACHE_TTL_S)).isoformat(timespec="seconds"),
            }
        )
        return built
    raise LiveWeatherError(str(last_err) if last_err else "Live weather unavailable.")
