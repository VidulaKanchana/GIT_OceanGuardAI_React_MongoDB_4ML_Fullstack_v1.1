"""
Component 3 — live market inputs.

1. Real wholesale fish prices from HARTI (Hector Kobbekaduwa Agrarian Research and
   Training Institute), Weekly Food Commodities Bulletin, Table 09
   "Selected Markets: Wholesale Price of Fresh Fish" (Rs/kg, min–max per market).
   Source page: https://www.harti.gov.lk/weekly-price.php
2. Current air temperature / humidity / wind at each market from Open-Meteo
   (free, no key), used as the price model's weather inputs and to pick the
   no-ice storage temperature for the freshness timeline.

Parsed bulletins are cached on disk so the app still shows the last real prices
when HARTI or the internet is unreachable.
"""

from __future__ import annotations

import io
import json
import re
import threading
import time
import urllib.parse
import urllib.request
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

C3_DIR = Path(__file__).resolve().parents[1]
CACHE_DIR = C3_DIR / "data" / "live"
CACHE_FILE = CACHE_DIR / "harti_weekly_fish.json"

HARTI_BASE = "https://www.harti.gov.lk/"
HARTI_INDEX = HARTI_BASE + "weekly-price.php"
USER_AGENT = "Mozilla/5.0 (OceanGuardAI student project)"
N_WEEKS = 6
INDEX_TTL_S = 6 * 3600
WEATHER_TTL_S = 3600

# HARTI column name -> our species name
SPECIES_MAP = {
    "Salaya": "Salaya",
    "Hurulla": "Hurulla",
    "Balaya": "Balaya",
    "Kelawalla": "Kelawalla",
    "Thora": "Thora",
    "Paraw": "Paraw",
    "Mora": "Mora",
    "Thalapath": "Thalapath",
    "Shrimps": "Prawns",
}

# Our market -> HARTI locations to use, nearest first
MARKET_LOCATIONS = {
    "MKT_PEL": ["Colombo"],
    "MKT_NEG": ["Colombo", "Puttalam"],
    "MKT_BER": ["Kaluthara", "Colombo"],
    "MKT_GAL": ["Galle", "Matara"],
    "MKT_TRI": ["Trincomalee", "Batticaloa"],
}

MONTHS = {m: i for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}

_lock = threading.Lock()
_state: dict[str, Any] = {"weeks": None, "checked_at": 0.0, "error": None}
_weather: dict[str, Any] = {}


def _get(url: str, timeout: int = 40) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def _parse_range(text: str) -> list[float] | None:
    nums = re.findall(r"\d+(?:\.\d+)?", text.replace(",", ""))
    if len(nums) < 2:
        return None
    lo, hi = float(nums[0]), float(nums[1])
    if lo <= 0 or hi <= 0:
        return None
    return [min(lo, hi), max(lo, hi)]


def _parse_week_label(text: str) -> tuple[str | None, str | None, str | None]:
    """Week header -> (label, start_iso, end_iso). HARTI writes it several ways:
    'Week 48: 27 Nov - 03 Dec 2026', 'Week 47: 20 - 26 Nov 2026', 'Week 44: 30 Oct - Nov 05 2026'."""
    m = re.search(r"Week\s*(\d+)\s*:\s*([^\n]{3,40}?)(\d{4})", text)
    if not m:
        return None, None, None
    wk, body, yr = m.groups()
    days = [int(x) for x in re.findall(r"\b(\d{1,2})\b", body)][:2]
    months = [MONTHS[t[:3].lower()] for t in re.findall(r"[A-Za-z]{3,9}", body) if t[:3].lower() in MONTHS]
    if len(days) < 2 or not months:
        return f"Week {wk}", None, None
    mo1, mo2 = months[0], months[-1]
    y2 = int(yr)
    y1 = y2 - 1 if mo1 > mo2 else y2
    try:
        start, end = date(y1, mo1, days[0]), date(y2, mo2, days[1])
    except ValueError:
        return f"Week {wk}", None, None
    label = f"Week {wk}: {start.strftime('%d %b')} - {end.strftime('%d %b %Y')}"
    return label, start.isoformat(), end.isoformat()


def parse_bulletin(pdf_bytes: bytes) -> dict[str, Any] | None:
    import pdfplumber

    with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
        for page in pdf.pages:
            text = page.extract_text() or ""
            if "Table 09" not in text or "Fresh Fish" not in text:
                continue
            label, start, end = _parse_week_label(text)
            prices: dict[str, dict[str, list[float]]] = {}
            for tb in page.extract_tables():
                if len(tb) < 3 or not tb[0] or "Sea Fish" not in str(tb[0][1] or ""):
                    continue
                header = tb[1]
                locs = [s.strip() for s in str(tb[2][0] or "").split("\n") if s.strip()]
                for col, name in enumerate(header):
                    sp = SPECIES_MAP.get(str(name or "").strip())
                    if not sp:
                        continue
                    cells = str(tb[2][col] or "").split("\n")
                    for loc, cell in zip(locs, cells):
                        rng = _parse_range(cell)
                        if rng:
                            prices.setdefault(loc, {})[sp] = rng
            if prices:
                return {"label": label, "start": start, "end": end, "prices": prices}
    return None


def _load_cache() -> dict[str, Any]:
    try:
        return json.loads(CACHE_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {"bulletins": {}}


def _save_cache(cache: dict[str, Any]) -> None:
    try:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        CACHE_FILE.write_text(json.dumps(cache, indent=1), encoding="utf-8")
    except Exception:
        pass


def _refresh() -> None:
    cache = _load_cache()
    bulletins: dict[str, Any] = cache.get("bulletins", {})
    error = None
    try:
        html = _get(HARTI_INDEX).decode("utf-8", "ignore")
        links = re.findall(r'href="(assets/pdf/food_price/weekly/eng/[^"]+\.pdf)"', html, flags=re.I)
        seen: list[str] = []
        for link in links:
            if link not in seen:
                seen.append(link)
        for link in seen[:N_WEEKS]:
            if link in bulletins and bulletins[link].get("prices"):
                continue
            try:
                url = HARTI_BASE + urllib.parse.quote(link)
                parsed = parse_bulletin(_get(url, timeout=60))
                if parsed:
                    parsed["url"] = url
                    bulletins[link] = parsed
            except Exception as exc:  # one bad PDF should not block the rest
                error = f"{type(exc).__name__}: {exc}"
        cache["bulletins"] = bulletins
        cache["fetched_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        _save_cache(cache)
    except Exception as exc:
        error = f"{type(exc).__name__}: {exc}"

    weeks = sorted((b for b in bulletins.values() if b.get("end")), key=lambda b: b["end"], reverse=True)[:N_WEEKS]
    _state.update(
        weeks=weeks,
        checked_at=time.time(),
        error=error,
        fetched_at=cache.get("fetched_at"),
    )


def get_weeks(force: bool = False) -> list[dict[str, Any]]:
    with _lock:
        if force or _state["weeks"] is None or time.time() - _state["checked_at"] > INDEX_TTL_S:
            _refresh()
        return _state["weeks"] or []


def status() -> dict[str, Any]:
    weeks = _state.get("weeks") or []
    return {
        "provider": "HARTI Weekly Food Commodities Bulletin (Table 09, wholesale fresh fish)",
        "source_url": HARTI_INDEX,
        "latest_week": weeks[0]["label"] if weeks else None,
        "latest_week_end": weeks[0]["end"] if weeks else None,
        "weeks_available": len(weeks),
        "fetched_at": _state.get("fetched_at"),
        "error": _state.get("error"),
        "mode": "live" if weeks and not _state.get("error") else ("cached" if weeks else "unavailable"),
    }


def _pick(week: dict[str, Any], species: str, market_id: str) -> tuple[list[float], str] | None:
    for loc in MARKET_LOCATIONS.get(market_id, ["Colombo"]):
        rng = week["prices"].get(loc, {}).get(species)
        if rng:
            return rng, loc
    return None


def live_price(species: str, market_id: str) -> dict[str, Any] | None:
    """Latest real HARTI wholesale price for this species near this market."""
    for week in get_weeks():
        hit = _pick(week, species, market_id)
        if hit:
            (lo, hi), loc = hit
            return {
                "mid": round((lo + hi) / 2.0, 0),
                "low": lo,
                "high": hi,
                "location": loc,
                "week": week["label"],
                "week_end": week["end"],
            }
    return None


def price_history(species: str, market_id: str) -> list[dict[str, Any]]:
    out = []
    for week in get_weeks():
        hit = _pick(week, species, market_id)
        if hit:
            (lo, hi), loc = hit
            out.append({"date": week["end"], "week": week["label"], "mid": round((lo + hi) / 2.0, 0), "low": lo, "high": hi, "location": loc})
    return sorted(out, key=lambda r: r["date"])


def current_weather(points: dict[str, tuple[float, float]]) -> dict[str, dict[str, float]]:
    """Current temperature (°C), humidity (%) and today's max wind (km/h) per point id."""
    key = tuple(sorted(points))
    hit = _weather.get(key)
    if hit and time.time() - hit[0] < WEATHER_TTL_S:
        return hit[1]
    ids = list(points)
    params = {
        "latitude": ",".join(f"{points[i][0]:.4f}" for i in ids),
        "longitude": ",".join(f"{points[i][1]:.4f}" for i in ids),
        "current": "temperature_2m,relative_humidity_2m",
        "daily": "wind_speed_10m_max",
        "forecast_days": 1,
        "timezone": "Asia/Colombo",
    }
    try:
        data = json.loads(_get("https://api.open-meteo.com/v1/forecast?" + urllib.parse.urlencode(params), timeout=20))
        if isinstance(data, dict):
            data = [data]
        out = {}
        for pid, d in zip(ids, data):
            out[pid] = {
                "temp_c": float(d["current"]["temperature_2m"]),
                "humidity_pct": float(d["current"]["relative_humidity_2m"]),
                "max_wind_kmh": float(d["daily"]["wind_speed_10m_max"][0]),
                "time": d["current"]["time"],
            }
        _weather[key] = (time.time(), out)
        return out
    except Exception:
        return hit[1] if hit else {}
