"""
Component 4 — live retail fuel prices from Ceylon Petroleum Corporation (CEYPETCO).

The ceypetco.gov.lk website loads its price table from a public JSON endpoint
(the same one its own fuel-price page uses). No key needed. Cached for 6 hours;
on failure the caller falls back to the prices in boat_fuel_specs.json.
"""

from __future__ import annotations

import json
import threading
import time
import urllib.request
from datetime import datetime, timezone
from typing import Any

PRICES_URL = "https://api.ceypetco.gov.lk/api/admin/fuel-prices/active?limit=100"
PROVIDER = "Ceylon Petroleum Corporation (ceypetco.gov.lk)"
CACHE_TTL_S = 6 * 3600
TIMEOUT_S = 12

# boat_fuel_specs.json fuel_type -> words that must appear in the CEYPETCO product name
FUEL_MATCH = {
    "Auto Diesel": ["auto diesel"],
    "Super Diesel": ["super diesel"],
    "Petrol 92": ["petrol", "92"],
    "Petrol 95": ["petrol", "95"],
    "Kerosene": ["kerosene"],
}

_lock = threading.Lock()
_cache: dict[str, Any] = {}


class FuelPriceError(RuntimeError):
    pass


def _fetch() -> dict[str, Any]:
    req = urllib.request.Request(
        PRICES_URL,
        headers={"Accept": "application/json", "User-Agent": "OceanGuardAI/1.0 (fisheries research app)"},
    )
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        raise FuelPriceError(f"CEYPETCO price request failed: {exc}") from exc
    if not payload.get("success") or not isinstance(payload.get("data"), list):
        raise FuelPriceError("CEYPETCO price response had an unexpected format")

    items = []
    for row in payload["data"]:
        try:
            price = float(row.get("price"))
        except (TypeError, ValueError):
            continue
        items.append(
            {
                "product": str(row.get("product", "")).strip(),
                "category": row.get("category"),
                "type": row.get("type"),
                "price_lkr_per_l": price,
                "effective_date": (row.get("effectiveDate") or "")[:10] or None,
            }
        )
    if not items:
        raise FuelPriceError("CEYPETCO returned no prices")
    return {
        "provider": PROVIDER,
        "fetched_at": datetime.now(timezone.utc).isoformat(),
        "items": items,
    }


def get_fuel_prices(force_refresh: bool = False) -> dict[str, Any]:
    with _lock:
        hit = _cache.get("prices")
        if hit and not force_refresh and time.time() - hit[0] < CACHE_TTL_S:
            return hit[1]
    data = _fetch()
    with _lock:
        _cache["prices"] = (time.time(), data)
    return data


def match_price(prices: dict[str, Any], fuel_type: str) -> dict[str, Any] | None:
    words = FUEL_MATCH.get(fuel_type, [fuel_type.lower()])
    # "Kerosene" must not match "Industrial Kerosene" (and similar qualified products)
    banned = [w for w in ("industrial",) if w not in fuel_type.lower()]
    for item in prices["items"]:
        name = item["product"].lower()
        if all(w in name for w in words) and not any(b in name for b in banned):
            return item
    return None
