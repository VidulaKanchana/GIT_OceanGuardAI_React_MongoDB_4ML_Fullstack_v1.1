import React, { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { ChevronRight, Layers, Loader2, Pause, Play, Waves, Wind } from "lucide-react";

/**
 * Component 1 — Live sea map (Map View tab).
 * Animated wind particles + smooth wave-height / boat-risk heatmap from the
 * live Open-Meteo grid served by /api/c1/field. No extra map libraries.
 */

const RISK_RGB = { safe: [22, 163, 74], caution: [217, 119, 6], dangerous: [220, 38, 38] };
// Wave height colour ramp (metres)
const WAVE_STOPS = [
  [0.0, [37, 99, 235]],
  [0.5, [14, 165, 233]],
  [1.0, [20, 184, 166]],
  [1.5, [132, 204, 22]],
  [2.0, [234, 179, 8]],
  [2.5, [249, 115, 22]],
  [3.5, [220, 38, 38]],
  [5.0, [147, 51, 234]],
];
const UPSCALE = 10; // heatmap pixels per grid cell
const PARTICLE_FADE = 0.92;
const PARTICLE_SPEED = 0.03; // px per frame per km/h at zoom 7

function waveColor(v) {
  if (v <= WAVE_STOPS[0][0]) return WAVE_STOPS[0][1];
  for (let i = 1; i < WAVE_STOPS.length; i += 1) {
    const [x1, c1] = WAVE_STOPS[i];
    if (v <= x1) {
      const [x0, c0] = WAVE_STOPS[i - 1];
      const f = (v - x0) / (x1 - x0);
      return c0.map((c, k) => Math.round(c + (c1[k] - c) * f));
    }
  }
  return WAVE_STOPS[WAVE_STOPS.length - 1][1];
}

function riskOf(ratio) {
  if (ratio >= 1) return "dangerous";
  if (ratio >= 0.7) return "caution";
  return "safe";
}

/** Null-aware bilinear sample of a row-major grid array at (lat, lon). */
function sampleGrid(grid, arr, lat, lon) {
  const fi = (lat - grid.lat0) / grid.dlat;
  const fj = (lon - grid.lon0) / grid.dlon;
  if (fi < 0 || fj < 0 || fi > grid.nlat - 1 || fj > grid.nlon - 1) return null;
  const i0 = Math.floor(fi);
  const j0 = Math.floor(fj);
  const i1 = Math.min(i0 + 1, grid.nlat - 1);
  const j1 = Math.min(j0 + 1, grid.nlon - 1);
  const di = fi - i0;
  const dj = fj - j0;
  const pts = [
    [arr[i0 * grid.nlon + j0], (1 - di) * (1 - dj)],
    [arr[i0 * grid.nlon + j1], (1 - di) * dj],
    [arr[i1 * grid.nlon + j0], di * (1 - dj)],
    [arr[i1 * grid.nlon + j1], di * dj],
  ];
  let sum = 0;
  let wsum = 0;
  for (const [v, w] of pts) {
    if (v != null) {
      sum += v * w;
      wsum += w;
    }
  }
  return wsum > 0.25 ? sum / wsum : null;
}

function fieldBounds(grid) {
  return L.latLngBounds(
    [grid.lat0 - grid.dlat / 2, grid.lon0 - grid.dlon / 2],
    [grid.lat0 + (grid.nlat - 0.5) * grid.dlat, grid.lon0 + (grid.nlon - 0.5) * grid.dlon]
  );
}

/** Render the wave layer for one frame into a data URL for L.imageOverlay. */
function renderWaveImage(grid, frame, mode, limits) {
  const W = grid.nlon * UPSCALE;
  const H = grid.nlat * UPSCALE;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  const img = ctx.createImageData(W, H);
  const b = fieldBounds(grid);
  const south = b.getSouth();
  const west = b.getWest();
  const latSpan = b.getNorth() - south;
  const lonSpan = b.getEast() - west;

  for (let y = 0; y < H; y += 1) {
    const lat = south + (1 - (y + 0.5) / H) * latSpan;
    for (let x = 0; x < W; x += 1) {
      const lon = west + ((x + 0.5) / W) * lonSpan;
      const wave = sampleGrid(grid, frame.wave_m, lat, lon);
      const idx = (y * W + x) * 4;
      if (wave == null) {
        img.data[idx + 3] = 0;
        continue;
      }
      let rgb;
      if (mode === "risk" && limits) {
        const gust = sampleGrid(grid, frame.gust_kmh, lat, lon) ?? 0;
        rgb = RISK_RGB[riskOf(Math.max(gust / limits.max_safe_wind_kmh, wave / limits.max_safe_wave_m))];
      } else {
        rgb = waveColor(wave);
      }
      img.data[idx] = rgb[0];
      img.data[idx + 1] = rgb[1];
      img.data[idx + 2] = rgb[2];
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL();
}

export default function SeaFieldMap({ lang, fetchSeaField, refreshKey, limits, boatType, location, preview = false, onOpen }) {
  const si = lang === "si";
  const [field, setField] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [frameIdx, setFrameIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [showWind, setShowWind] = useState(true);
  const [waveMode, setWaveMode] = useState("height"); // height | risk | off

  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const waveLayerRef = useRef(null);
  const markerRef = useRef(null);
  const canvasRef = useRef(null);
  const frameRef = useRef(null);
  const showWindRef = useRef(showWind);
  const limitsRef = useRef(limits);

  showWindRef.current = showWind;
  limitsRef.current = limits;
  const frame = field?.frames?.[frameIdx] || null;
  frameRef.current = field && frame ? { grid: field.grid, frame } : null;

  // Fetch the live field (force on header "Check Now")
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    fetchSeaField(refreshKey > 0)
      .then((data) => {
        if (!cancelled) {
          setField(data);
          setFrameIdx(0);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err?.response?.data?.error || (si ? "සජීවී සිතියම් දත්ත ලබාගත නොහැක" : "Live map data unavailable"));
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  // Map + particle animation (created once)
  useEffect(() => {
    const map = preview
      ? L.map(containerRef.current, {
          center: [7.8, 80.8],
          zoom: 6,
          zoomControl: false,
          attributionControl: false,
          dragging: false,
          scrollWheelZoom: false,
          doubleClickZoom: false,
          touchZoom: false,
          boxZoom: false,
          keyboard: false,
        })
      : L.map(containerRef.current, { center: [7.6, 80.7], zoom: 7, minZoom: 6, maxZoom: 11, zoomControl: true });
    // Same keyless OpenStreetMap tiles as the rest of the app, darkened with CSS
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      className: "og-dark-tiles",
    }).addTo(map);
    mapRef.current = map;

    const canvas = document.createElement("canvas");
    Object.assign(canvas.style, { position: "absolute", top: 0, left: 0, pointerEvents: "none", zIndex: 450 });
    map.getContainer().appendChild(canvas);
    canvasRef.current = canvas;
    const ctx = canvas.getContext("2d");
    const dpr = window.devicePixelRatio || 1;

    let particles = [];
    let moving = false;
    let raf = 0;

    const resize = () => {
      const size = map.getSize();
      canvas.width = size.x * dpr;
      canvas.height = size.y * dpr;
      canvas.style.width = `${size.x}px`;
      canvas.style.height = `${size.y}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.max(300, Math.min(2200, Math.round((size.x * size.y) / 500)));
      particles = Array.from({ length: count }, () => spawn(size));
    };
    const spawn = (size = map.getSize()) => ({
      x: Math.random() * size.x,
      y: Math.random() * size.y,
      age: Math.floor(Math.random() * 60),
      max: 40 + Math.floor(Math.random() * 60),
    });

    const tick = () => {
      raf = requestAnimationFrame(tick);
      const size = map.getSize();
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillStyle = `rgba(0,0,0,${PARTICLE_FADE})`;
      ctx.fillRect(0, 0, size.x, size.y);
      ctx.globalCompositeOperation = "source-over";
      const data = frameRef.current;
      if (moving || !showWindRef.current || !data) {
        if (!showWindRef.current) ctx.clearRect(0, 0, size.x, size.y);
        return;
      }
      const { grid, frame: fr } = data;
      const lim = limitsRef.current;
      const speedScale = PARTICLE_SPEED * Math.pow(2, map.getZoom() - 7);
      const buckets = { safe: [], caution: [], dangerous: [] };

      for (let k = 0; k < particles.length; k += 1) {
        const p = particles[k];
        const ll = map.containerPointToLatLng([p.x, p.y]);
        const u = sampleGrid(grid, fr.wind_u, ll.lat, ll.lng);
        const v = sampleGrid(grid, fr.wind_v, ll.lat, ll.lng);
        if (u == null || v == null || p.age > p.max) {
          particles[k] = spawn(size);
          continue;
        }
        const nx = p.x + u * speedScale;
        const ny = p.y - v * speedScale;
        let level = "safe";
        if (lim) {
          const gust = sampleGrid(grid, fr.gust_kmh, ll.lat, ll.lng) ?? 0;
          level = riskOf(gust / lim.max_safe_wind_kmh);
        }
        buckets[level].push(p.x, p.y, nx, ny);
        p.x = nx;
        p.y = ny;
        p.age += 1;
      }
      ctx.lineWidth = 1.3;
      const colors = { safe: "rgba(255,255,255,0.85)", caution: "rgba(251,191,36,0.95)", dangerous: "rgba(248,113,113,0.95)" };
      for (const level of Object.keys(buckets)) {
        const segs = buckets[level];
        if (!segs.length) continue;
        ctx.strokeStyle = colors[level];
        ctx.beginPath();
        for (let i = 0; i < segs.length; i += 4) {
          ctx.moveTo(segs[i], segs[i + 1]);
          ctx.lineTo(segs[i + 2], segs[i + 3]);
        }
        ctx.stroke();
      }
    };

    const onMoveStart = () => {
      moving = true;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
    const onMoveEnd = () => {
      moving = false;
      resize();
    };
    map.on("movestart zoomstart", onMoveStart);
    map.on("moveend zoomend resize", onMoveEnd);
    resize();
    tick();

    return () => {
      cancelAnimationFrame(raf);
      map.off();
      canvas.remove();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Wave / risk heatmap for the current frame
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (waveLayerRef.current) {
      waveLayerRef.current.remove();
      waveLayerRef.current = null;
    }
    if (!field || !frame || waveMode === "off") return;
    const url = renderWaveImage(field.grid, frame, waveMode, limits);
    waveLayerRef.current = L.imageOverlay(url, fieldBounds(field.grid), { opacity: 0.55, interactive: false }).addTo(map);
  }, [field, frame, waveMode, limits]);

  // Vessel marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !location) return;
    if (markerRef.current) markerRef.current.remove();
    const icon = L.divIcon({
      className: "og-ship-marker",
      html: `<div style="width:16px;height:16px;border-radius:50%;background:#38bdf8;border:3px solid #fff;box-shadow:0 0 0 6px rgba(56,189,248,0.35);"></div>`,
      iconSize: [16, 16],
      iconAnchor: [8, 8],
    });
    markerRef.current = L.marker([location.input_lat, location.input_lon], { icon, zIndexOffset: 1000 })
      .bindTooltip(location.nearest_harbour.replace(" Fisheries Harbour", ""), { direction: "top", offset: [0, -8] })
      .addTo(map);
  }, [location]);

  // Click → values at that point
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return undefined;
    const onClick = (e) => {
      if (preview) return;
      const data = frameRef.current;
      if (!data) return;
      const { grid, frame: fr } = data;
      const { lat, lng } = e.latlng;
      const s = (arr) => sampleGrid(grid, arr, lat, lng);
      const wind = s(fr.wind_kmh);
      if (wind == null) return;
      const gust = s(fr.gust_kmh);
      const wave = s(fr.wave_m);
      const period = s(fr.wave_period);
      const u = s(fr.wind_u);
      const v = s(fr.wind_v);
      const fromDeg = (Math.round((Math.atan2(-u, -v) * 180) / Math.PI) + 360) % 360;
      const lim = limitsRef.current;
      let riskHtml = "";
      if (lim && gust != null) {
        const ratio = Math.max(gust / lim.max_safe_wind_kmh, wave != null ? wave / lim.max_safe_wave_m : 0);
        const lvl = riskOf(ratio);
        const label = { safe: si ? "ආරක්ෂිතයි" : "Safe", caution: si ? "සැලකිලිමත් වන්න" : "Caution", dangerous: si ? "අනතුරුදායකයි" : "Dangerous" }[lvl];
        riskHtml = `<div style="margin-top:4px;font-weight:800;color:rgb(${RISK_RGB[lvl].join(",")})">${boatType}: ${label} (${Math.round(ratio * 100)}%)</div>`;
      }
      L.popup()
        .setLatLng(e.latlng)
        .setContent(
          `<div style="font-size:12px;line-height:1.5">
            <b>${lat.toFixed(2)}°N, ${lng.toFixed(2)}°E</b><br/>
            ${si ? "සුළං" : "Wind"}: <b>${wind.toFixed(0)} km/h</b> ${si ? "දිශාවෙන්" : "from"} ${fromDeg}°<br/>
            ${si ? "සුළං වේග උපරිම" : "Gusts"}: <b>${gust != null ? gust.toFixed(0) : "--"} km/h</b><br/>
            ${si ? "රළ උස" : "Waves"}: <b>${wave != null ? wave.toFixed(2) + " m" : si ? "ගොඩබිම" : "land"}</b>${period != null ? ` · ${period.toFixed(1)} s` : ""}
            ${riskHtml}
          </div>`
        )
        .openOn(map);
    };
    map.on("click", onClick);
    return () => map.off("click", onClick);
  }, [si, boatType]);

  // Play through the 24 h forecast
  useEffect(() => {
    if (!playing || !field) return undefined;
    const id = setInterval(() => setFrameIdx((i) => (i + 1) % field.frames.length), 1600);
    return () => clearInterval(id);
  }, [playing, field]);

  const frameLabel = (f) => {
    if (!f) return "--";
    const time = new Date(f.time).toLocaleTimeString(si ? "si-LK" : "en-GB", { hour: "2-digit", minute: "2-digit" });
    const day = new Date(f.time).toLocaleDateString(si ? "si-LK" : "en-GB", { weekday: "short" });
    return f.offset_h === 0 ? `${si ? "දැන්" : "Now"} · ${time}` : `+${f.offset_h}h · ${day} ${time}`;
  };

  const chip = (active) => ({
    border: "none",
    borderRadius: 99,
    padding: "6px 11px",
    fontSize: 12,
    fontWeight: 700,
    cursor: "pointer",
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    background: active ? "#0e6bb3" : "rgba(255,255,255,0.92)",
    color: active ? "#fff" : "#0f172a",
    boxShadow: "0 2px 8px rgba(0,0,0,0.25)",
  });

  if (preview) {
    const open = () => onOpen && onOpen();
    return (
      <div
        className="c1-field-map-wrap c1-field-preview"
        role="button"
        tabIndex={0}
        onClick={open}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && open()}
        aria-label={si ? "සජීවී මුහුදු සිතියම විවෘත කරන්න" : "Open the live sea map"}
      >
        <div ref={containerRef} className="c1-field-map c1-field-map-preview" />
        <div className="c1-field-preview-tag">
          <span className="og-live-dot" /> {si ? "සජීවී සිතියම" : "Live map"}
          {frame ? ` · ${frameLabel(frame)}` : ""}
        </div>
        <div className="c1-field-preview-cta">
          {si ? "සම්පූර්ණ සිතියම විවෘත කරන්න" : "Open full map"} <ChevronRight size={14} />
        </div>
        {(loading || error) && (
          <div className="c1-field-preview-overlay">
            {loading ? (
              <>
                <Loader2 size={15} className="spin" /> {si ? "සිතියම පූරණය වෙමින්..." : "Loading map..."}
              </>
            ) : (
              error
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="card" style={{ padding: 12 }}>
      <div className="c1-field-map-wrap">
        <div ref={containerRef} className="c1-field-map" />

        {/* Layer controls */}
        <div style={{ position: "absolute", top: 10, left: 54, right: 10, zIndex: 1000, display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button type="button" style={chip(showWind)} onClick={() => setShowWind((s) => !s)}>
            <Wind size={14} /> {si ? "සුළං" : "Wind"}
          </button>
          <button type="button" style={chip(waveMode === "height")} onClick={() => setWaveMode(waveMode === "height" ? "off" : "height")}>
            <Waves size={14} /> {si ? "රළ උස" : "Wave height"}
          </button>
          <button type="button" style={chip(waveMode === "risk")} onClick={() => setWaveMode(waveMode === "risk" ? "off" : "risk")}>
            <Layers size={14} /> {si ? `${boatType} අවදානම` : `${boatType} risk`}
          </button>
        </div>

        {/* Legend */}
        {waveMode !== "off" && (
          <div className="c1-field-legend" style={{ position: "absolute", right: 10, bottom: 74, zIndex: 1000, background: "rgba(15,23,42,0.82)", color: "#e2e8f0", borderRadius: 10, padding: "8px 10px", fontSize: 11, fontWeight: 600 }}>
            {waveMode === "height" ? (
              <>
                <div style={{ marginBottom: 4 }}>{si ? "රළ උස (m)" : "Wave height (m)"}</div>
                <div style={{ width: 150, height: 9, borderRadius: 99, background: `linear-gradient(90deg, ${WAVE_STOPS.map(([x, c]) => `rgb(${c.join(",")}) ${(x / 5) * 100}%`).join(", ")})` }} />
                <div style={{ display: "flex", justifyContent: "space-between", marginTop: 2 }}>
                  <span>0</span><span>1</span><span>2</span><span>3</span><span>5+</span>
                </div>
              </>
            ) : (
              <>
                <div style={{ marginBottom: 4 }}>{si ? `${boatType} බෝට්ටුවට` : `For ${boatType} boats`}</div>
                {[
                  ["safe", si ? "ආරක්ෂිතයි < 70%" : "Safe < 70%"],
                  ["caution", si ? "සැලකිලිමත් 70–100%" : "Caution 70–100%"],
                  ["dangerous", si ? "අනතුරුදායකයි ≥ 100%" : "Dangerous ≥ 100%"],
                ].map(([k, label]) => (
                  <div key={k} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ width: 10, height: 10, borderRadius: 3, background: `rgb(${RISK_RGB[k].join(",")})` }} />
                    {label}
                  </div>
                ))}
              </>
            )}
            {showWind && (
              <div className="c1-field-legend-note" style={{ marginTop: 6, borderTop: "1px solid rgba(255,255,255,0.15)", paddingTop: 5 }}>
                {si ? "සුළං රේඛා: සුදු = හොඳයි, කහ/රතු = සීමාවට ළඟ" : "Wind lines: white ok · amber/red near limit"}
              </div>
            )}
          </div>
        )}

        {/* Time slider */}
        {field && (
          <div style={{ position: "absolute", left: 10, right: 10, bottom: 10, zIndex: 1000, background: "rgba(15,23,42,0.85)", borderRadius: 12, padding: "8px 12px", display: "flex", alignItems: "center", gap: 10, color: "#fff" }}>
            <button
              type="button"
              onClick={() => setPlaying((p) => !p)}
              style={{ border: "none", background: "#0e6bb3", color: "#fff", width: 32, height: 32, borderRadius: 99, display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer", flexShrink: 0 }}
              aria-label={playing ? "Pause" : "Play"}
            >
              {playing ? <Pause size={15} /> : <Play size={15} />}
            </button>
            <input
              type="range"
              min={0}
              max={field.frames.length - 1}
              value={frameIdx}
              onChange={(e) => {
                setPlaying(false);
                setFrameIdx(Number(e.target.value));
              }}
              style={{ flex: 1, accentColor: "#38bdf8" }}
            />
            <span style={{ fontSize: 12, fontWeight: 800, minWidth: 118, textAlign: "right" }}>{frameLabel(frame)}</span>
          </div>
        )}

        {(loading || error) && (
          <div style={{ position: "absolute", inset: 0, zIndex: 1100, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(15,23,42,0.55)", color: "#fff", fontSize: 13, fontWeight: 700, borderRadius: 14, textAlign: "center", padding: 20 }}>
            {loading ? (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <Loader2 size={18} className="spin" />
                {si ? "සජීවී මුහුදු සිතියම පූරණය වෙමින්... (තත්පර 30ක් දක්වා)" : "Loading live sea map... (up to 30 s)"}
              </span>
            ) : (
              error
            )}
          </div>
        )}
      </div>

      {field && (
        <div style={{ fontSize: 11.5, color: "#52637a", marginTop: 8, display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
          <span>
            {si ? "සිතියම් දත්ත ලබාගත්තේ" : "Map data fetched"}:{" "}
            <b>{new Date(field.fetched_at).toLocaleString(si ? "si-LK" : "en-GB", { hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" })}</b>
            {" · "}
            {field.provider}
          </span>
          <span>{si ? "සිතියම මත ඔබා එම ස්ථානයේ අගයන් බලන්න" : "Tap the map to see values at any point"}</span>
        </div>
      )}
    </div>
  );
}
