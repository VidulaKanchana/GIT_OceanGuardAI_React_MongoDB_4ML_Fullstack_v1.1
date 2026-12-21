"""
Component 2 — Fish Abundance Location Mapping & PFZ (Pasan)
Backend prediction service: live ocean nowcast + XGBoost PFZ model.

How a prediction is built
  1. Copernicus history (training data source, 0.083° grid) gives the latest
     fine-scale SST / currents / chlorophyll for every ocean cell.
  2. Open-Meteo Marine (live, 0.5°) gives SST + currents for the past 8 days and
     the next 3 days. Its *change* since the last Copernicus day is added to the
     Copernicus field, so today's values are live but fronts keep their detail.
  3. Chlorophyll has no free live feed, so the latest Copernicus day is held
     (persistence) and clearly marked as such.
  4. The model predicts the PFZ class for the *next* day (t+1), so features of
     day D give the map for day D+1. Three frames: today, tomorrow, day after.

Also returns:
  - C1 sea-safety check of each recommended zone (live wind / wave grid)
  - per-zone explanation (XGBoost SHAP-style contributions, grouped)
  - model inputs + source for the best zone, and a daily trend
"""

from __future__ import annotations

import json
import math
import threading
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Optional

import joblib
import numpy as np
import pandas as pd
import pyarrow.parquet as pq
import xgboost as xgb

try:  # package import (ml_service) and direct script use
    from .live_ocean import LiveOceanError, get_live_ocean, interp_grid
except ImportError:  # pragma: no cover
    from live_ocean import LiveOceanError, get_live_ocean, interp_grid


ROOT_DIR = Path(__file__).resolve().parents[2]
C2_DIR = ROOT_DIR / "component_2_fish_abundance"
MODEL_PATH = C2_DIR / "saved_models" / "component2_pfz_model.joblib"
FULL_DATA_PATH = C2_DIR / "data" / "processed" / "pfz_ocean_ml_ready.parquet"
SAMPLE_DATA_PATH = C2_DIR / "data" / "processed" / "pfz_colab_ready.parquet"
RULES_PATH = C2_DIR / "data" / "processed" / "boat_zone_rules.json"
SUMMARY_PATH = C2_DIR / "data" / "processed" / "preprocessing_summary.json"
HARBOURS_PATH = C2_DIR / "data" / "raw" / "habour.json"

EARTH_RADIUS_KM = 6371.0
HISTORY_DAYS = 9  # lag1 + 7-day rolling mean need a week of history
STATE_TTL_S = 30 * 60

# Average cruising speeds (km/h) used for ETA
BOAT_SPEED_KMH = {"IMUL": 14.0, "DAY-B": 16.0, "OFRP": 22.0, "MTRB": 12.0}

HIST_COLUMNS = [
    "time", "latitude", "longitude", "thetao", "uo", "vo", "current_speed_ms", "deptho", "chl",
    "nearest_harbour", "dist_to_nearest_harbour_km", "depth_zone_id", "sst_gradient",
]

# Human-readable groups for explanations
FEATURE_GROUPS = {
    "chlorophyll": ["chl", "log_chl", "chl_lag1", "chl_diff1", "chl_roll7_mean"],
    "sst": ["thetao", "thetao_lag1", "thetao_diff1", "thetao_roll7_mean"],
    "front": ["sst_gradient", "sst_gradient_lag1", "sst_gradient_diff1", "sst_gradient_roll7_mean"],
    "current": [
        "uo", "vo", "current_speed_ms", "current_dir_sin", "current_dir_cos",
        "current_speed_ms_lag1", "current_speed_ms_diff1", "current_speed_ms_roll7_mean",
    ],
    "pfz_score": ["current_pfz_score"],
    "depth_location": ["latitude", "longitude", "deptho", "depth_zone_id", "dist_to_nearest_harbour_km"],
    "season": ["month", "day_of_year", "month_sin", "month_cos", "season_id"],
}

SEASON_BY_MONTH = {
    12: "NE_Monsoon", 1: "NE_Monsoon", 2: "NE_Monsoon",
    3: "First_Inter_Monsoon", 4: "First_Inter_Monsoon",
    5: "SW_Monsoon", 6: "SW_Monsoon", 7: "SW_Monsoon", 8: "SW_Monsoon", 9: "SW_Monsoon",
    10: "Second_Inter_Monsoon", 11: "Second_Inter_Monsoon",
}

COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]


def haversine_km(lat1: float, lon1: float, lat2: np.ndarray, lon2: np.ndarray) -> np.ndarray:
    lat1_r, lon1_r = np.radians(lat1), np.radians(lon1)
    lat2_r, lon2_r = np.radians(lat2), np.radians(lon2)
    dlat = lat2_r - lat1_r
    dlon = lon2_r - lon1_r
    a = np.sin(dlat / 2.0) ** 2 + np.cos(lat1_r) * np.cos(lat2_r) * np.sin(dlon / 2.0) ** 2
    return EARTH_RADIUS_KM * 2.0 * np.arcsin(np.sqrt(np.clip(a, 0.0, 1.0)))


def bearing(lat1: float, lon1: float, lat2: float, lon2: float) -> tuple[int, str]:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    deg = (math.degrees(math.atan2(y, x)) + 360) % 360
    return int(round(deg)) % 360, COMPASS[int(round(deg / 22.5)) % 16]


def compute_pfz_score(chl, sst, sst_grad, cur_speed, chl_p05, chl_p95, grad_p95):
    """Same scientific PFZ score as preprocessing (0–100)."""
    log_chl = np.log1p(np.clip(chl, 0.0, None))
    chl_norm = np.clip((log_chl - chl_p05) / max(chl_p95 - chl_p05, 1e-6), 0.0, 1.0)
    sst_opt = np.exp(-0.5 * ((sst - 28.5) / 1.6) ** 2)
    grad_norm = np.clip(sst_grad / max(grad_p95, 1e-6), 0.0, 1.0)
    cur_opt = np.exp(-0.5 * ((cur_speed - 0.40) / 0.35) ** 2)
    return np.clip(100.0 * (0.40 * chl_norm + 0.25 * sst_opt + 0.15 * grad_norm + 0.20 * cur_opt), 0.0, 100.0)


def _r(x: Any, nd: int = 2) -> Optional[float]:
    try:
        f = float(x)
    except (TypeError, ValueError):
        return None
    return round(f, nd) if math.isfinite(f) else None


class PFZPredictor:
    def __init__(self) -> None:
        self.bundle = joblib.load(MODEL_PATH)
        self.model = self.bundle["model"]
        self.booster = self.model.get_booster()
        self.feature_columns: list[str] = self.bundle["feature_columns"]
        self.season_map: dict[str, int] = self.bundle["season_map"]
        self.label_map: dict[int, str] = {int(k): v for k, v in self.bundle["label_map"].items()}

        with open(RULES_PATH, "r", encoding="utf-8") as f:
            self.boat_rules = {r["code"]: r for r in json.load(f)}
        with open(HARBOURS_PATH, "r", encoding="utf-8") as f:
            self.harbours = json.load(f)
        with open(SUMMARY_PATH, "r", encoding="utf-8") as f:
            norm = json.load(f)["normalization_ref_2025"]
        self.chl_p05 = float(norm["log_chl_p05"])
        self.chl_p95 = float(norm["log_chl_p95"])
        self.grad_p95 = float(norm["sst_grad_p95"])

        self._load_history()
        self._global_importance = self._grouped_importance()
        self._lock = threading.Lock()
        self._state: Optional[tuple[float, dict[str, Any]]] = None

    # ------------------------------------------------------------------
    # Copernicus history (latest days, every ocean cell)
    # ------------------------------------------------------------------
    def _load_history(self) -> None:
        path = FULL_DATA_PATH if FULL_DATA_PATH.exists() else SAMPLE_DATA_PATH
        self.history_file = path.name
        times = pq.read_table(path, columns=["time"]).column("time").to_pandas()
        last = pd.Timestamp(times.max())
        start = last - pd.Timedelta(days=HISTORY_DAYS + 1)
        hist = pq.read_table(path, columns=HIST_COLUMNS, filters=[("time", ">=", start.to_pydatetime())]).to_pandas()
        hist["time"] = pd.to_datetime(hist["time"])
        self.base_date: date = last.date()

        cells = (
            hist[hist["time"] == last][["latitude", "longitude"]]
            .drop_duplicates()
            .sort_values(["latitude", "longitude"])
            .reset_index(drop=True)
        )
        static = (
            hist.sort_values("time")
            .groupby(["latitude", "longitude"], as_index=False)
            .tail(1)[["latitude", "longitude", "deptho", "nearest_harbour", "dist_to_nearest_harbour_km", "depth_zone_id"]]
        )
        cells = cells.merge(static, on=["latitude", "longitude"], how="left")
        self.cells = cells
        self.cell_lat = cells["latitude"].to_numpy(dtype="float64")
        self.cell_lon = cells["longitude"].to_numpy(dtype="float64")
        self.cell_key = {(round(a, 4), round(b, 4)): i for i, (a, b) in enumerate(zip(self.cell_lat, self.cell_lon))}

        # day -> {var: array aligned with cells}
        self.cop_days: dict[date, dict[str, np.ndarray]] = {}
        key = cells[["latitude", "longitude"]]
        for t, g in hist.groupby("time"):
            m = key.merge(g, on=["latitude", "longitude"], how="left")
            self.cop_days[pd.Timestamp(t).date()] = {
                "sst": m["thetao"].to_numpy(dtype="float64"),
                "u": m["uo"].to_numpy(dtype="float64"),
                "v": m["vo"].to_numpy(dtype="float64"),
                "cur": m["current_speed_ms"].to_numpy(dtype="float64"),
                "chl": m["chl"].to_numpy(dtype="float64"),
                "grad": m["sst_gradient"].to_numpy(dtype="float64"),
            }

    def _grouped_importance(self) -> list[dict[str, Any]]:
        imp = dict(zip(self.feature_columns, self.model.feature_importances_.astype(float)))
        total = sum(imp.values()) or 1.0
        out = [
            {"group": g, "pct": round(float(100.0 * sum(imp.get(c, 0.0) for c in cols) / total), 1)}
            for g, cols in FEATURE_GROUPS.items()
        ]
        return sorted(out, key=lambda r: -r["pct"])

    # ------------------------------------------------------------------
    # Daily fields: Copernicus history + live-adjusted days
    # ------------------------------------------------------------------
    def _gradient(self, sst: np.ndarray) -> np.ndarray:
        """SST front strength, exactly as preprocessing (neighbour diffs per row/column)."""
        df = pd.DataFrame({"lat": self.cell_lat, "lon": self.cell_lon, "sst": sst})
        d_lon = df.sort_values(["lat", "lon"]).groupby("lat", sort=False)["sst"].diff().abs()
        d_lat = df.sort_values(["lon", "lat"]).groupby("lon", sort=False)["sst"].diff().abs()
        g = np.sqrt(d_lon.reindex(df.index).fillna(0.0) ** 2 + d_lat.reindex(df.index).fillna(0.0) ** 2)
        return g.to_numpy(dtype="float64")

    def _build_state(self, force_refresh: bool) -> dict[str, Any]:
        today = datetime.now(timezone.utc).date()
        base = self.base_date
        cop_b = self.cop_days[base]

        live = None
        live_error = None
        try:
            live = get_live_ocean(force_refresh=force_refresh)
        except LiveOceanError as exc:
            live_error = str(exc)

        live_days: dict[date, int] = {}
        anchor = None
        if live:
            live_days = {date.fromisoformat(d): k for k, d in enumerate(live["days"])}
            anchor = base if base in live_days else min(live_days)

        def live_field(var: str, d: date) -> np.ndarray:
            return interp_grid(live[var][live_days[d]], self.cell_lat, self.cell_lon)

        anchor_fields = {}
        if live and anchor is not None:
            anchor_fields = {k: live_field(k, anchor) for k in ("sst", "u", "v")}
        # Front strength recomputed on the base day, so live days only add the *change*
        base_grad_recomputed = self._gradient(cop_b["sst"])

        last_day = today + timedelta(days=1)  # features up to tomorrow → map up to day after
        first_day = min(self.cop_days)
        days: dict[date, dict[str, Any]] = {}
        d = first_day
        while d <= last_day:
            if d in self.cop_days:
                f = dict(self.cop_days[d])
                f["source"] = "copernicus"
            elif d > base and live and d in live_days:
                sst = cop_b["sst"] + (live_field("sst", d) - anchor_fields["sst"])
                u = cop_b["u"] + (live_field("u", d) - anchor_fields["u"])
                v = cop_b["v"] + (live_field("v", d) - anchor_fields["v"])
                sst = np.where(np.isfinite(sst), sst, cop_b["sst"])
                u = np.where(np.isfinite(u), u, cop_b["u"])
                v = np.where(np.isfinite(v), v, cop_b["v"])
                f = {"sst": sst, "u": u, "v": v, "cur": np.sqrt(u ** 2 + v ** 2), "chl": cop_b["chl"].copy()}
                f["grad"] = np.clip(cop_b["grad"] + (self._gradient(sst) - base_grad_recomputed), 0.0, None)
                f["source"] = "live" if d <= today else "live_forecast"
            elif d > base:
                f = {k: cop_b[k].copy() for k in ("sst", "u", "v", "cur", "chl", "grad")}
                f["source"] = "persistence"
            else:
                d += timedelta(days=1)
                continue
            days[d] = f
            d += timedelta(days=1)

        frames = []
        for offset in range(3):
            target = today + timedelta(days=offset)
            feat_day = target - timedelta(days=1)
            if feat_day not in days:
                feat_day = max(k for k in days if k <= feat_day) if any(k <= feat_day for k in days) else max(days)
            X = self._features(days, feat_day)
            proba = self.model.predict_proba(X[self.feature_columns])
            frames.append(
                {
                    "target_date": target,
                    "feature_date": feat_day,
                    "source": days[feat_day]["source"],
                    "X": X,
                    "proba": proba,
                    "pred": np.argmax(proba, axis=1),
                }
            )

        return {
            "built_at": datetime.now(timezone.utc).isoformat(),
            "today": today,
            "days": days,
            "frames": frames,
            "live": live,
            "live_error": live_error,
            "anchor": anchor,
        }

    def _features(self, days: dict[date, dict[str, Any]], d: date) -> pd.DataFrame:
        cur = days[d]
        prev = days.get(d - timedelta(days=1), cur)
        window = [days[k] for k in days if d - timedelta(days=6) <= k <= d]

        def roll(var: str) -> np.ndarray:
            with np.errstate(all="ignore"):
                return np.nanmean(np.vstack([w[var] for w in window]), axis=0)

        month = d.month
        doy = d.timetuple().tm_yday
        X = pd.DataFrame(
            {
                "latitude": self.cell_lat,
                "longitude": self.cell_lon,
                "deptho": self.cells["deptho"].to_numpy(dtype="float64"),
                "depth_zone_id": self.cells["depth_zone_id"].to_numpy(dtype="float64"),
                "dist_to_nearest_harbour_km": self.cells["dist_to_nearest_harbour_km"].to_numpy(dtype="float64"),
                "month": month,
                "day_of_year": doy,
                "month_sin": math.sin(2 * math.pi * month / 12.0),
                "month_cos": math.cos(2 * math.pi * month / 12.0),
                "season_id": self.season_map.get(SEASON_BY_MONTH[month], 0),
                "thetao": cur["sst"],
                "uo": cur["u"],
                "vo": cur["v"],
                "current_speed_ms": cur["cur"],
                "chl": cur["chl"],
                "sst_gradient": cur["grad"],
            }
        )
        ang = np.arctan2(cur["v"], cur["u"])
        X["current_dir_sin"] = np.sin(ang)
        X["current_dir_cos"] = np.cos(ang)
        X["log_chl"] = np.log1p(np.clip(cur["chl"], 0, None))
        for col, var in (("thetao", "sst"), ("chl", "chl"), ("current_speed_ms", "cur"), ("sst_gradient", "grad")):
            X[f"{col}_lag1"] = prev[var]
            X[f"{col}_diff1"] = cur[var] - prev[var]
            X[f"{col}_roll7_mean"] = roll(var)
        X["current_pfz_score"] = compute_pfz_score(
            cur["chl"], cur["sst"], cur["grad"], cur["cur"], self.chl_p05, self.chl_p95, self.grad_p95
        )
        return X.astype({c: "float32" for c in X.columns})

    def _get_state(self, force_refresh: bool = False) -> dict[str, Any]:
        with self._lock:
            if self._state and not force_refresh and time.time() - self._state[0] < STATE_TTL_S:
                today = datetime.now(timezone.utc).date()
                if self._state[1]["today"] == today:
                    return self._state[1]
            state = self._build_state(force_refresh)
            self._state = (time.time(), state)
            return state

    def warm(self) -> None:
        self._get_state()

    # ------------------------------------------------------------------
    # Public API
    # ------------------------------------------------------------------
    def _data_source(self, state: dict[str, Any], frame: dict[str, Any]) -> dict[str, Any]:
        live = state["live"]
        return {
            "mode": "live" if live else "offline",
            "provider": live["provider"] if live else None,
            "fetched_at": live["fetched_at"] if live else None,
            "built_at": state["built_at"],
            "copernicus_date": self.base_date.isoformat(),
            "history_file": self.history_file,
            "anchor_date": state["anchor"].isoformat() if state["anchor"] else None,
            "feature_date": frame["feature_date"].isoformat(),
            "feature_source": frame["source"],
            "chl_source": f"Copernicus {self.base_date.isoformat()} (latest available, held constant)",
            "live_error": state["live_error"],
        }

    def _frame_meta(self, state: dict[str, Any]) -> list[dict[str, Any]]:
        return [
            {
                "index": k,
                "target_date": f["target_date"].isoformat(),
                "feature_date": f["feature_date"].isoformat(),
                "source": f["source"],
            }
            for k, f in enumerate(state["frames"])
        ]

    def _pick_frame(self, state: dict[str, Any], date_str: Optional[str], day_index: Optional[int]) -> int:
        n = len(state["frames"])
        if day_index is not None:
            return max(0, min(n - 1, int(day_index)))
        if date_str:
            try:
                want = date.fromisoformat(date_str[:10])
                diff = (want - state["today"]).days
                return max(0, min(n - 1, diff))
            except ValueError:
                pass
        return 0

    def _resolve_origin(self, lat, lon, harbour_name):
        resolved = None
        if (lat is None or lon is None) and harbour_name:
            match = next((h for h in self.harbours if h["name"].lower() == harbour_name.lower()), None)
            if match is None:
                match = next((h for h in self.harbours if harbour_name.lower() in h["name"].lower()), self.harbours[0])
            lat, lon = float(match["lat"]), float(match["lon"])
            resolved = match["name"]
        elif lat is None or lon is None:
            lat, lon = float(self.harbours[0]["lat"]), float(self.harbours[0]["lon"])
            resolved = self.harbours[0]["name"]
        if not resolved:
            h_lats = np.array([h["lat"] for h in self.harbours])
            h_lons = np.array([h["lon"] for h in self.harbours])
            resolved = self.harbours[int(np.argmin(haversine_km(lat, lon, h_lats, h_lons)))]["name"]
        return float(lat), float(lon), resolved

    @staticmethod
    def _sample_c1(field: dict[str, Any], frame: dict[str, Any], var: str, lat: float, lon: float) -> Optional[float]:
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
                w = (1 - abs(fi - (i0 + di))) * (1 - abs(fj - (j0 + dj)))
                val = arr[i * g["nlon"] + j]
                if val is not None and w > 0:
                    num += w * val
                    den += w
        return num / den if den > 1e-9 else None

    def _safety(self, provider, boat_code: str, day_idx: int, origin, zones: pd.DataFrame) -> dict[int, dict]:
        """Live C1 wind/wave check along the route (harbour → midpoint → zone)."""
        if provider is None or day_idx > 1:
            return {}
        try:
            field, limits = provider(boat_code)
        except Exception:
            return {}
        if not field or not limits:
            return {}
        lo, hi = (0, 12) if day_idx == 0 else (12, 24)
        frames = [f for f in field["frames"] if lo <= f["offset_h"] <= hi]
        if not frames:
            return {}
        max_w = float(limits["max_safe_wind_kmh"])
        max_h = float(limits["max_safe_wave_m"])
        out = {}
        for idx, z in zones.iterrows():
            pts = [
                ((origin[0] + z["latitude"]) / 2, (origin[1] + z["longitude"]) / 2),
                (z["latitude"], z["longitude"]),
            ]
            gust = wave = 0.0
            seen = False
            for fr in frames:
                for la, lo_ in pts:
                    g_ = self._sample_c1(field, fr, "gust_kmh", la, lo_)
                    w_ = self._sample_c1(field, fr, "wave_m", la, lo_)
                    if g_ is not None:
                        gust = max(gust, g_)
                        seen = True
                    if w_ is not None:
                        wave = max(wave, w_)
            if not seen:
                continue
            ratio = max(gust / max_w, wave / max_h)
            level = "safe" if ratio < 0.7 else "caution" if ratio < 1.0 else "dangerous"
            out[idx] = {
                "level": level,
                "ratio": round(ratio, 2),
                "max_gust_kmh": round(gust, 1),
                "max_wave_m": round(wave, 2),
                "window": "next 12 h" if day_idx == 0 else "12–24 h",
            }
        return out

    def _explain(self, X_rows: pd.DataFrame) -> list[dict[str, Any]]:
        dm = xgb.DMatrix(X_rows[self.feature_columns], feature_names=self.feature_columns)
        contribs = self.booster.predict(dm, pred_contribs=True)  # (n, classes, F+1)
        res = []
        for r in range(len(X_rows)):
            high = contribs[r, 2, :-1]
            by_feat = dict(zip(self.feature_columns, high.astype(float)))
            groups = [
                {"group": g, "value": round(float(sum(by_feat.get(c, 0.0) for c in cols)), 3)}
                for g, cols in FEATURE_GROUPS.items()
            ]
            groups.sort(key=lambda x: -abs(x["value"]))
            top_feats = sorted(by_feat.items(), key=lambda kv: -abs(kv[1]))[:6]
            res.append(
                {
                    "groups": groups,
                    "bias": round(float(contribs[r, 2, -1]), 3),
                    "top_features": [{"name": k, "value": round(float(v), 3)} for k, v in top_feats],
                }
            )
        return res

    def _model_inputs(self, row: pd.Series, source: str, feat_date: date) -> list[dict[str, Any]]:
        live_vars = {"thetao", "uo", "vo", "current_speed_ms", "current_dir_sin", "current_dir_cos"}
        static_vars = {"latitude", "longitude", "deptho", "depth_zone_id", "dist_to_nearest_harbour_km"}
        clock_vars = {"month", "day_of_year", "month_sin", "month_cos", "season_id"}
        out = []
        for c in self.feature_columns:
            if c in static_vars:
                kind, src = "static", "Copernicus bathymetry / harbour list"
            elif c in clock_vars:
                kind, src = "clock", f"date {feat_date.isoformat()}"
            elif c in live_vars:
                if source in ("live", "live_forecast"):
                    kind, src = "live", "Open-Meteo Marine change applied to Copernicus field"
                elif source == "copernicus":
                    kind, src = "copernicus", f"Copernicus {feat_date.isoformat()}"
                else:
                    kind, src = "persistence", f"Copernicus {self.base_date.isoformat()} (held)"
            elif c.startswith("chl") or c == "log_chl":
                kind, src = ("copernicus", f"Copernicus {feat_date.isoformat()}") if source == "copernicus" else (
                    "recent", f"Copernicus {self.base_date.isoformat()} (latest available)")
            else:
                kind, src = "derived", "computed from the fields above"
            out.append({"name": c, "value": _r(row[c], 4), "kind": kind, "source": src})
        return out

    def predict_zones(
        self,
        boat_type: str,
        lat: float | None = None,
        lon: float | None = None,
        harbour_name: str | None = None,
        date_str: str | None = None,
        top_k: int = 12,
        day_index: int | None = None,
        force_refresh: bool = False,
        safety_provider: Optional[Callable[[str], tuple]] = None,
    ) -> dict[str, Any]:
        boat_code = boat_type.upper()
        if boat_code not in self.boat_rules:
            raise ValueError(f"Unsupported boat_type '{boat_type}'. Must be one of {list(self.boat_rules.keys())}.")
        rule = self.boat_rules[boat_code]
        lat, lon, harbour = self._resolve_origin(lat, lon, harbour_name)

        state = self._get_state(force_refresh)
        fidx = self._pick_frame(state, date_str, day_index)
        frame = state["frames"][fidx]
        X = frame["X"]
        proba = frame["proba"]

        df = pd.DataFrame(
            {
                "cell": np.arange(len(X)),
                "latitude": self.cell_lat,
                "longitude": self.cell_lon,
                "deptho": X["deptho"].to_numpy(),
                "distance_km": haversine_km(lat, lon, self.cell_lat, self.cell_lon),
                "prob_low": np.round(proba[:, 0] * 100, 1),
                "prob_medium": np.round(proba[:, 1] * 100, 1),
                "prob_high": np.round(proba[:, 2] * 100, 1),
                "pred_id": frame["pred"],
            }
        )
        df["pfz_level"] = df["pred_id"].map(self.label_map)
        df["confidence_pct"] = np.round(np.max(proba, axis=1) * 100, 1)

        reachable = df[
            (df["distance_km"] <= rule["max_range_km"])
            & (df["deptho"] >= rule["min_depth_m"])
            & (df["deptho"] <= rule["max_depth_m"])
        ].copy()
        range_relaxed = False
        if len(reachable) < 5:
            reachable = df.sort_values("distance_km").head(25).copy()
            range_relaxed = True

        reachable["rank_score"] = reachable["prob_high"] + 0.35 * reachable["prob_medium"] - 0.04 * reachable["distance_km"]
        reachable = reachable.sort_values("rank_score", ascending=False)

        # Sea-safety check (C1 live wind/wave) for the best candidates
        candidates = reachable.head(40)
        safety = self._safety(safety_provider, boat_code, fidx, (lat, lon), candidates)
        penalty = {"safe": 0.0, "caution": 15.0, "dangerous": 1000.0}
        candidates = candidates.assign(
            final_score=[
                r["rank_score"] - penalty.get(safety.get(i, {}).get("level"), 0.0) for i, r in candidates.iterrows()
            ]
        ).sort_values("final_score", ascending=False)

        speed = BOAT_SPEED_KMH.get(boat_code, 15.0)

        def zone(i: int, r: pd.Series) -> dict[str, Any]:
            c = int(r["cell"])
            xr = X.iloc[c]
            deg, comp = bearing(lat, lon, r["latitude"], r["longitude"])
            return {
                "cell": c,
                "lat": round(float(r["latitude"]), 4),
                "lon": round(float(r["longitude"]), 4),
                "distance_km": round(float(r["distance_km"]), 1),
                "bearing_deg": deg,
                "bearing_dir": comp,
                "eta_h": round(float(r["distance_km"]) / speed, 2),
                "depth_m": round(float(r["deptho"]), 0),
                "sst_c": _r(xr["thetao"], 2),
                "chl_mg_m3": _r(xr["chl"], 3),
                "current_speed_ms": _r(xr["current_speed_ms"], 2),
                "current_to_deg": int(round((math.degrees(math.atan2(float(xr["uo"]), float(xr["vo"]))) + 360) % 360)),
                "sst_gradient": _r(xr["sst_gradient"], 3),
                "pfz_score": _r(xr["current_pfz_score"], 1),
                "pfz_level": str(r["pfz_level"]),
                "confidence_pct": float(r["confidence_pct"]),
                "prob_high": round(float(r["prob_high"]), 1),
                "prob_medium": round(float(r["prob_medium"]), 1),
                "prob_low": round(float(r["prob_low"]), 1),
                "safety": safety.get(i),
            }

        top = [zone(i, r) for i, r in candidates.head(top_k).iterrows()]
        explains = self._explain(X.iloc[[z["cell"] for z in top[:5]]]) if top else []
        for z, e in zip(top, explains):
            z["explain"] = e
        best = next((z for z in top if not z["safety"] or z["safety"]["level"] != "dangerous"), None)

        counts = reachable["pfz_level"].value_counts().to_dict()
        map_sample = reachable if len(reachable) <= 120 else reachable.sample(n=120, random_state=42)
        map_zones = [zone(i, r) for i, r in map_sample.iterrows()]

        # Live ocean readings + daily trend at the best zone (or harbour cell)
        focus_cell = best["cell"] if best else int(df.sort_values("distance_km").iloc[0]["cell"])
        trend = []
        for d in sorted(state["days"]):
            f = state["days"][d]
            trend.append(
                {
                    "date": d.isoformat(),
                    "source": f["source"],
                    "sst_c": _r(f["sst"][focus_cell], 2),
                    "current_ms": _r(f["cur"][focus_cell], 2),
                    "chl_mg_m3": _r(f["chl"][focus_cell], 3),
                    "sst_gradient": _r(f["grad"][focus_cell], 3),
                }
            )
        xr = X.iloc[focus_cell]
        u_, v_ = float(xr["uo"]), float(xr["vo"])
        live_point = {
            "lat": round(float(self.cell_lat[focus_cell]), 4),
            "lon": round(float(self.cell_lon[focus_cell]), 4),
            "sst_c": _r(xr["thetao"], 2),
            "sst_change_c": _r(xr["thetao_diff1"], 2),
            "current_speed_ms": _r(xr["current_speed_ms"], 2),
            "current_to_deg": int(round((math.degrees(math.atan2(u_, v_)) + 360) % 360)),
            "chl_mg_m3": _r(xr["chl"], 3),
            "sst_gradient": _r(xr["sst_gradient"], 3),
            "pfz_score": _r(xr["current_pfz_score"], 1),
            "depth_m": _r(xr["deptho"], 0),
        }

        return {
            "boat_type": boat_code,
            "boat_name": rule["name"],
            "limits": {
                "max_range_km": rule["max_range_km"],
                "min_depth_m": rule["min_depth_m"],
                "max_depth_m": rule["max_depth_m"],
                "speed_kmh": speed,
            },
            "origin": {"lat": round(lat, 4), "lon": round(lon, 4), "harbour": harbour},
            "target_date": frame["target_date"].isoformat(),
            "day_index": fidx,
            "frames": self._frame_meta(state),
            "range_relaxed": range_relaxed,
            "summary": {
                "total_zones": int(len(reachable)),
                "high_zones": int(counts.get("High", 0)),
                "medium_zones": int(counts.get("Medium", 0)),
                "low_zones": int(counts.get("Low", 0)),
            },
            "best_zone": best,
            "top_zones": top,
            "map_zones": map_zones,
            "safety_checked": bool(safety),
            "live_point": live_point,
            "trend": trend,
            "model_inputs": self._model_inputs(xr, frame["source"], frame["feature_date"]),
            "global_importance": self._global_importance,
            "data_source": self._data_source(state, frame),
            "harbours": self.harbours,
            "model_info": {
                "model_name": self.bundle["model_name"],
                "accuracy": self.bundle["metrics"][self.bundle["model_name"]]["accuracy"],
                "macro_f1": self.bundle["best_macro_f1"],
                "horizon": "t+1 day",
            },
        }

    def get_field(self, force_refresh: bool = False) -> dict[str, Any]:
        """Every ocean cell for all frames (for the PFZ map)."""
        state = self._get_state(force_refresh)
        frames = []
        for f in state["frames"]:
            X = f["X"]
            frames.append(
                {
                    "target_date": f["target_date"].isoformat(),
                    "feature_date": f["feature_date"].isoformat(),
                    "source": f["source"],
                    "level": f["pred"].astype(int).tolist(),
                    "prob_high": np.round(f["proba"][:, 2] * 100).astype(int).tolist(),
                    "sst": [_r(x, 2) for x in X["thetao"].to_numpy()],
                    "chl": [_r(x, 3) for x in X["chl"].to_numpy()],
                    "u": [_r(x, 2) for x in X["uo"].to_numpy()],
                    "v": [_r(x, 2) for x in X["vo"].to_numpy()],
                    "grad": [_r(x, 3) for x in X["sst_gradient"].to_numpy()],
                    "score": [_r(x, 1) for x in X["current_pfz_score"].to_numpy()],
                }
            )
        return {
            "cell_step_deg": round(1 / 12, 5),
            "lat": [round(float(x), 4) for x in self.cell_lat],
            "lon": [round(float(x), 4) for x in self.cell_lon],
            "depth": [_r(x, 0) for x in self.cells["deptho"].to_numpy()],
            "frames": frames,
            "data_source": self._data_source(state, state["frames"][0]),
            "grad_p95": self.grad_p95,
        }
