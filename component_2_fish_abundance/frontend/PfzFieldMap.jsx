import React, { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Fish, Loader2, Navigation, Thermometer, Droplets, Waves } from "lucide-react";

/**
 * Component 2 — PFZ map tab.
 * Every 0.083° ocean cell (≈9 km) drawn as one image overlay:
 * PFZ class, chance of High, sea temperature or chlorophyll, plus
 * surface-current arrows, the boat's reach circle and the home harbour.
 */

const STEP = 1 / 12;
const LAT0 = 4.5;
const LON0 = 78.0;
const NLAT = 79; // 4.5 – 11.0
const NLON = 67; // 78.0 – 83.5
const PX = 8; // canvas pixels per cell

const LEVEL_RGB = [
  [220, 38, 38],
  [217, 119, 6],
  [22, 163, 74],
];

function ramp(stops, x) {
  if (x <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i += 1) {
    if (x <= stops[i][0]) {
      const [x0, c0] = stops[i - 1];
      const [x1, c1] = stops[i];
      const f = (x - x0) / (x1 - x0);
      return c0.map((c, k) => Math.round(c + f * (c1[k] - c)));
    }
  }
  return stops[stops.length - 1][1];
}

const SST_STOPS = [
  [26.5, [49, 54, 149]],
  [27.5, [69, 117, 180]],
  [28.3, [116, 173, 209]],
  [28.8, [171, 217, 233]],
  [29.2, [254, 224, 144]],
  [29.6, [253, 174, 97]],
  [30.0, [244, 109, 67]],
  [30.6, [215, 48, 39]],
];
const CHL_STOPS = [
  [-2.3, [30, 41, 110]],
  [-1.6, [33, 102, 172]],
  [-1.0, [53, 151, 143]],
  [-0.5, [90, 180, 90]],
  [0.0, [180, 210, 60]],
  [0.7, [250, 220, 50]],
];
const PROB_STOPS = [
  [0, [30, 58, 138]],
  [30, [56, 189, 248]],
  [55, [250, 204, 21]],
  [75, [34, 197, 94]],
  [90, [21, 128, 61]],
];

function cellIndex(lat, lon) {
  return [Math.round((lat - LAT0) / STEP), Math.round((lon - LON0) / STEP)];
}

function drawOverlay(field, frame, layer, showCurrents) {
  const canvas = document.createElement("canvas");
  canvas.width = NLON * PX;
  canvas.height = NLAT * PX;
  const ctx = canvas.getContext("2d");
  const n = field.lat.length;
  for (let k = 0; k < n; k += 1) {
    const [i, j] = cellIndex(field.lat[k], field.lon[k]);
    let rgb;
    let alpha = 0.78;
    if (layer === "pfz") {
      rgb = LEVEL_RGB[frame.level[k]];
      alpha = 0.45 + 0.4 * (Math.max(frame.prob_high[k], 34) / 100);
    } else if (layer === "prob") {
      rgb = ramp(PROB_STOPS, frame.prob_high[k]);
    } else if (layer === "sst") {
      if (frame.sst[k] == null) continue;
      rgb = ramp(SST_STOPS, frame.sst[k]);
    } else {
      if (frame.chl[k] == null) continue;
      rgb = ramp(CHL_STOPS, Math.log10(Math.max(frame.chl[k], 0.005)));
    }
    ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
    ctx.fillRect(j * PX, (NLAT - 1 - i) * PX, PX, PX);
  }

  if (showCurrents) {
    ctx.strokeStyle = "rgba(15,23,42,0.75)";
    ctx.fillStyle = "rgba(15,23,42,0.75)";
    ctx.lineWidth = 1.4;
    for (let k = 0; k < n; k += 1) {
      const [i, j] = cellIndex(field.lat[k], field.lon[k]);
      if (i % 3 !== 1 || j % 3 !== 1) continue;
      const u = frame.u[k];
      const v = frame.v[k];
      if (u == null || v == null) continue;
      const speed = Math.hypot(u, v);
      if (speed < 0.03) continue;
      const len = Math.min(3 * PX, 6 + speed * 22);
      const cx = j * PX + PX / 2;
      const cy = (NLAT - 1 - i) * PX + PX / 2;
      const ux = u / speed;
      const uy = -v / speed;
      const x1 = cx - (ux * len) / 2;
      const y1 = cy - (uy * len) / 2;
      const x2 = cx + (ux * len) / 2;
      const y2 = cy + (uy * len) / 2;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      const ah = 4;
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - ux * ah - uy * ah * 0.6, y2 - uy * ah + ux * ah * 0.6);
      ctx.lineTo(x2 - ux * ah + uy * ah * 0.6, y2 - uy * ah - ux * ah * 0.6);
      ctx.closePath();
      ctx.fill();
    }
  }
  return canvas.toDataURL();
}

const OVERLAY_BOUNDS = [
  [LAT0 - STEP / 2, LON0 - STEP / 2],
  [LAT0 + (NLAT - 1) * STEP + STEP / 2, LON0 + (NLON - 1) * STEP + STEP / 2],
];

export default function PfzFieldMap({ lang, fetchPfzField, refreshKey, dayIndex, onDayChange, data, activeZone, onZoneSelect }) {
  const si = lang === "si";
  const [field, setField] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [layer, setLayer] = useState("pfz"); // pfz | prob | sst | chl
  const [showCurrents, setShowCurrents] = useState(true);

  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const overlayRef = useRef(null);
  const marksRef = useRef(null);
  const fieldRef = useRef(null);
  const dayRef = useRef(dayIndex);
  fieldRef.current = field;
  dayRef.current = dayIndex;

  const index = useMemo(() => {
    if (!field) return null;
    const m = new Map();
    field.lat.forEach((la, k) => {
      const [i, j] = cellIndex(la, field.lon[k]);
      m.set(i * 1000 + j, k);
    });
    return m;
  }, [field]);
  const indexRef = useRef(index);
  indexRef.current = index;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    fetchPfzField(refreshKey > 0)
      .then((d) => !cancelled && setField(d))
      .catch((err) => !cancelled && setError(err?.response?.data?.error || (si ? "PFZ සිතියම් දත්ත ලබාගත නොහැක" : "PFZ map data unavailable")))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  // Map (once)
  useEffect(() => {
    const map = L.map(containerRef.current, { center: [7.7, 80.7], zoom: 7, minZoom: 6, maxZoom: 11 });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "&copy; OpenStreetMap" }).addTo(map);
    marksRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    map.on("click", (e) => {
      const f = fieldRef.current;
      const idx = indexRef.current;
      if (!f || !idx) return;
      const [i, j] = cellIndex(e.latlng.lat, e.latlng.lng);
      const k = idx.get(i * 1000 + j);
      if (k == null) return;
      const fr = f.frames[dayRef.current] || f.frames[0];
      const lvl = ["Low", "Medium", "High"][fr.level[k]];
      const lvlSi = { Low: "අඩු", Medium: "මධ්‍යම", High: "වැඩි" }[lvl];
      const spd = fr.u[k] != null ? Math.hypot(fr.u[k], fr.v[k]).toFixed(2) : "--";
      L.popup()
        .setLatLng([f.lat[k], f.lon[k]])
        .setContent(
          `<div style="font-size:12px;line-height:1.55">
            <b>${f.lat[k].toFixed(3)}°N, ${f.lon[k].toFixed(3)}°E</b><br/>
            PFZ: <b style="color:rgb(${LEVEL_RGB[fr.level[k]].join(",")})">${si ? lvlSi : lvl}</b> · ${si ? "ඉහළ සම්භාවිතාව" : "High chance"} <b>${fr.prob_high[k]}%</b><br/>
            ${si ? "උෂ්ණත්වය" : "SST"}: <b>${fr.sst[k] ?? "--"}°C</b> · Chl: <b>${fr.chl[k] ?? "--"}</b> mg/m³<br/>
            ${si ? "ධාරාව" : "Current"}: <b>${spd} m/s</b> · ${si ? "ගැඹුර" : "Depth"}: <b>${f.depth[k] ?? "--"} m</b>
          </div>`
        )
        .openOn(map);
    });

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Overlay image
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (overlayRef.current) {
      overlayRef.current.remove();
      overlayRef.current = null;
    }
    if (!field) return;
    const frame = field.frames[dayIndex] || field.frames[0];
    const url = drawOverlay(field, frame, layer, showCurrents);
    overlayRef.current = L.imageOverlay(url, OVERLAY_BOUNDS, { opacity: 0.85, interactive: false, className: "c2-pfz-overlay" }).addTo(map);
  }, [field, dayIndex, layer, showCurrents]);

  // Harbour, reach circle, recommended zones, selected route
  useEffect(() => {
    const map = mapRef.current;
    const g = marksRef.current;
    if (!map || !g) return;
    g.clearLayers();
    if (!data) return;
    const { lat, lon, harbour } = data.origin;
    L.circle([lat, lon], {
      radius: data.limits.max_range_km * 1000,
      color: "#0b4f8c",
      weight: 2,
      dashArray: "6 6",
      fill: false,
    }).addTo(g);
    L.circleMarker([lat, lon], { radius: 8, fillColor: "#0b4f8c", color: "#fff", weight: 3, fillOpacity: 1 })
      .bindTooltip(harbour.replace(" Fisheries Harbour", ""), { direction: "top" })
      .addTo(g);
    (data.top_zones || []).slice(0, 8).forEach((z, n) => {
      const sel = activeZone && activeZone.cell === z.cell;
      L.marker([z.lat, z.lon], {
        icon: L.divIcon({
          className: "c2-zone-pin",
          html: `<div style="width:${sel ? 28 : 22}px;height:${sel ? 28 : 22}px;border-radius:50%;background:${sel ? "#0e6bb3" : "#fff"};color:${sel ? "#fff" : "#0b4f8c"};border:2px solid #0b4f8c;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:12px;box-shadow:0 2px 8px rgba(0,0,0,.35)">${n + 1}</div>`,
          iconSize: [sel ? 28 : 22, sel ? 28 : 22],
          iconAnchor: [sel ? 14 : 11, sel ? 14 : 11],
        }),
        zIndexOffset: sel ? 1000 : 500,
      })
        .on("click", () => onZoneSelect?.(z))
        .addTo(g);
    });
    if (activeZone) {
      L.polyline([[lat, lon], [activeZone.lat, activeZone.lon]], { color: "#0b4f8c", weight: 3, dashArray: "8 6" }).addTo(g);
    }
  }, [data, activeZone, onZoneSelect]);

  const frames = field?.frames || [];
  const dayLabel = (k) => {
    const f = frames[k];
    const d = f ? new Date(`${f.target_date}T00:00:00`) : null;
    const base = [si ? "අද" : "Today", si ? "හෙට" : "Tomorrow", si ? "අනිද්දා" : "Day after"][k];
    return d ? `${base} · ${d.toLocaleDateString(si ? "si-LK" : "en-GB", { day: "numeric", month: "short" })}` : base;
  };

  const chip = (active) => `c2-map-chip${active ? " active" : ""}`;

  return (
    <div className="card" style={{ padding: 12 }}>
      <div className="c1-field-map-wrap">
        <div ref={containerRef} className="c1-field-map c2-pfz-map" />

        <div className="c2-map-controls">
          <button type="button" className={chip(layer === "pfz")} onClick={() => setLayer("pfz")}>
            <Fish size={14} /> PFZ
          </button>
          <button type="button" className={chip(layer === "prob")} onClick={() => setLayer("prob")}>
            <Fish size={14} /> {si ? "ඉහළ %" : "High %"}
          </button>
          <button type="button" className={chip(layer === "sst")} onClick={() => setLayer("sst")}>
            <Thermometer size={14} /> {si ? "උෂ්ණත්වය" : "SST"}
          </button>
          <button type="button" className={chip(layer === "chl")} onClick={() => setLayer("chl")}>
            <Droplets size={14} /> Chl
          </button>
          <button type="button" className={chip(showCurrents)} onClick={() => setShowCurrents((s) => !s)}>
            <Navigation size={14} /> {si ? "ධාරා" : "Currents"}
          </button>
        </div>

        <div className="c2-map-legend">
          {layer === "pfz" && (
            <>
              <div className="c2-legend-title">{si ? "මාළු බහුලතාව (PFZ)" : "Fish abundance (PFZ)"}</div>
              {[
                [2, si ? "වැඩි" : "High"],
                [1, si ? "මධ්‍යම" : "Medium"],
                [0, si ? "අඩු" : "Low"],
              ].map(([k, label]) => (
                <div key={k} className="c2-legend-row">
                  <span style={{ background: `rgb(${LEVEL_RGB[k].join(",")})` }} /> {label}
                </div>
              ))}
            </>
          )}
          {layer !== "pfz" && (
            <>
              <div className="c2-legend-title">
                {layer === "prob" ? (si ? "ඉහළ PFZ සම්භාවිතාව" : "Chance of High PFZ") : layer === "sst" ? (si ? "මුහුදු උෂ්ණත්වය °C" : "Sea temperature °C") : (si ? "ක්ලෝරෝෆිල් mg/m³" : "Chlorophyll mg/m³")}
              </div>
              <div
                className="c2-legend-bar"
                style={{
                  background: `linear-gradient(90deg, ${(layer === "prob" ? PROB_STOPS : layer === "sst" ? SST_STOPS : CHL_STOPS)
                    .map(([, c]) => `rgb(${c.join(",")})`)
                    .join(", ")})`,
                }}
              />
              <div className="c2-legend-scale">
                {layer === "prob" ? (
                  <><span>0%</span><span>50%</span><span>90%+</span></>
                ) : layer === "sst" ? (
                  <><span>26.5</span><span>28.8</span><span>30.6</span></>
                ) : (
                  <><span>0.005</span><span>0.1</span><span>5</span></>
                )}
              </div>
            </>
          )}
          {showCurrents && (
            <div className="c2-legend-note">
              <Waves size={11} /> {si ? "ඊතල: සාගර ධාරා ගලන දිශාව" : "Arrows: current flow direction"}
            </div>
          )}
        </div>

        {frames.length > 0 && (
          <div className="c2-day-bar">
            {frames.map((f, k) => (
              <button key={f.target_date} type="button" className={`c2-day-btn${k === dayIndex ? " active" : ""}`} onClick={() => onDayChange(k)}>
                {dayLabel(k)}
              </button>
            ))}
          </div>
        )}

        {(loading || error) && (
          <div className="c1-field-preview-overlay" style={{ borderRadius: 14 }}>
            {loading ? (
              <>
                <Loader2 size={16} className="spin" /> {si ? "PFZ සිතියම පූරණය වෙමින්..." : "Loading PFZ map..."}
              </>
            ) : (
              error
            )}
          </div>
        )}
      </div>
      <div className="c2-map-foot">
        <span>
          {si ? "සෑම කොටුවක්ම ≈ 9 km · ඕනෑම තැනක් ඔබා අගයන් බලන්න" : "Each square ≈ 9 km · tap anywhere to see values"}
        </span>
        {field?.frames?.[dayIndex] && (
          <span>
            {si ? "මාදිලි ආදාන දිනය" : "Model inputs from"} {field.frames[dayIndex].feature_date} → PFZ {field.frames[dayIndex].target_date}
          </span>
        )}
      </div>
    </div>
  );
}
