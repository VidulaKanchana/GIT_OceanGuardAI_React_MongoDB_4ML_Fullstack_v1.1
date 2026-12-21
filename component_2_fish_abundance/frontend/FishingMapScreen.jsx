import React, { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Clock,
  Compass,
  Droplets,
  ExternalLink,
  Fish,
  Lightbulb,
  Map as MapIcon,
  MapPin,
  Navigation,
  RefreshCw,
  ShieldCheck,
  Target,
  Thermometer,
  Waves,
} from "lucide-react";
import PfzFieldMap from "./PfzFieldMap";

/**
 * Component 2 — Fish Abundance Location Mapping & PFZ (Pasan)
 * Tabs: Where to go today · Live ocean data · PFZ map · Why this zone?
 */

const LEVEL_COLOR = { High: "#16a34a", Medium: "#d97706", Low: "#dc2626" };
const SAFETY_COLOR = { safe: "#16a34a", caution: "#d97706", dangerous: "#dc2626" };
const DIR_SI = ["උතුර", "ඊසාන", "නැගෙනහිර", "ගිනිකොන", "දකුණ", "නිරිත", "බටහිර", "වයඹ"];
const DIR_EN = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

const GROUP_LABEL = {
  chlorophyll: { si: "ක්ලෝරෝෆිල් (මාළු ආහාර)", en: "Chlorophyll (fish food)", icon: Droplets },
  sst: { si: "මුහුදු උෂ්ණත්වය", en: "Sea temperature", icon: Thermometer },
  front: { si: "උෂ්ණත්ව ඉදිරිය (front)", en: "Thermal front", icon: Waves },
  current: { si: "සාගර ධාරා", en: "Ocean current", icon: Navigation },
  pfz_score: { si: "PFZ විද්‍යාත්මක ලකුණ", en: "PFZ science score", icon: Fish },
  depth_location: { si: "ගැඹුර සහ ස්ථානය", en: "Depth & location", icon: MapPin },
  season: { si: "මෝසම් කාලය", en: "Monsoon season", icon: Clock },
};

const KIND_STYLE = {
  live: { bg: "#dcfce7", fg: "#166534", en: "Live", si: "සජීවී" },
  copernicus: { bg: "#e0f2fe", fg: "#075985", en: "Copernicus", si: "Copernicus" },
  recent: { bg: "#fef3c7", fg: "#92400e", en: "Latest Copernicus", si: "අවසන් Copernicus" },
  persistence: { bg: "#ffedd5", fg: "#9a3412", en: "Held", si: "පෙර අගය" },
  derived: { bg: "#ede9fe", fg: "#5b21b6", en: "Computed", si: "ගණනය කළ" },
  static: { bg: "#f1f5f9", fg: "#334155", en: "Location", si: "ස්ථානය" },
  clock: { bg: "#fce7f3", fg: "#9d174d", en: "Date", si: "දිනය" },
};

const SOURCE_LABEL = {
  copernicus: { si: "Copernicus", en: "Copernicus" },
  live: { si: "සජීවී", en: "Live" },
  live_forecast: { si: "අනාවැකිය", en: "Forecast" },
  persistence: { si: "පෙර අගය", en: "Held" },
};

const cardTitle = { fontSize: 16, fontWeight: 800, color: "#071e35", display: "flex", alignItems: "center", gap: 8 };
const cardSub = { fontSize: 12, color: "#52637a", marginTop: 2, marginBottom: 12 };

function dirText(deg, si) {
  const k = Math.round(deg / 45) % 8;
  return si ? DIR_SI[k] : DIR_EN[k];
}

function formatEta(hours, si) {
  const h = Math.floor(hours);
  const m = Math.round((hours - h) * 60);
  if (si) return h === 0 ? `මිනිත්තු ${m}` : `පැය ${h} මි. ${m}`;
  return h === 0 ? `${m} min` : `${h}h ${m}m`;
}

function levelText(level, t) {
  return level === "High" ? t.pfzHigh : level === "Medium" ? t.pfzMedium : t.pfzLow;
}

function safetyText(level, si) {
  if (level === "safe") return si ? "ආරක්ෂිතයි" : "Safe";
  if (level === "caution") return si ? "සැලකිලිමත් වන්න" : "Caution";
  return si ? "අනතුරුදායකයි" : "Dangerous";
}

function formatClock(iso, lang) {
  if (!iso) return "--";
  return new Date(iso).toLocaleString(lang === "si" ? "si-LK" : "en-GB", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function formatAgo(iso, nowMs, si) {
  if (!iso) return "";
  const min = Math.max(0, Math.round((nowMs - new Date(iso).getTime()) / 60000));
  if (min < 1) return si ? "දැන්" : "just now";
  if (min < 60) return si ? `මිනිත්තු ${min}කට පෙර` : `${min} min ago`;
  const h = Math.round(min / 60);
  return si ? `පැය ${h}කට පෙර` : `${h} h ago`;
}

function dayName(k, si) {
  return [si ? "අද" : "Today", si ? "හෙට" : "Tomorrow", si ? "අනිද්දා" : "Day after"][k];
}

export default function FishingMapScreen({ user, lang, t, fetchFishingZones, fetchPfzField, sidebarOpen = false, onSidebarClose }) {
  const si = lang === "si";
  const [subTab, setSubTab] = useState("decision"); // decision | live | map | explain
  const [dayIndex, setDayIndex] = useState(0);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [activeZone, setActiveZone] = useState(null);
  const [fieldRefreshKey, setFieldRefreshKey] = useState(0);
  const [nowMs, setNowMs] = useState(Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);

  const load = useCallback(
    async (day = dayIndex, force = false) => {
      setLoading(true);
      setError("");
      try {
        const res = await fetchFishingZones({
          boatType: user.boatType,
          harbourName: user.homeHarbour,
          dayIndex: day,
          topK: 10,
          forceRefresh: force,
        });
        setData(res);
        setActiveZone(res.best_zone || res.top_zones?.[0] || null);
      } catch (err) {
        setError(err.response?.data?.error || (si ? "මාළු බිම් දත්ත ලබා ගැනීමට නොහැකි විය." : "Could not load fishing zones."));
      } finally {
        setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [user.boatType, user.homeHarbour, si]
  );

  useEffect(() => {
    load(dayIndex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.boatType, user.homeHarbour]);

  const changeDay = (k) => {
    setDayIndex(k);
    load(k);
  };

  const checkNow = () => {
    load(dayIndex, true);
    if (subTab === "map") setFieldRefreshKey((k) => k + 1);
  };

  const openExplain = (z) => {
    setActiveZone(z);
    setSubTab("explain");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const tabs = [
    { key: "decision", icon: Target, si: "අද කොහෙද යන්නේ?", en: "Where To Go?" },
    { key: "live", icon: Thermometer, si: "සජීවී සාගර දත්ත", en: "Live Ocean Data" },
    { key: "map", icon: MapIcon, si: "PFZ සිතියම", en: "PFZ Map" },
    { key: "explain", icon: Lightbulb, si: "මේ කලාපය ඇයි?", en: "Why This Zone?" },
  ];

  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
      <div className="c3-layout">
        <aside className={`c3-sidebar c1-sidebar ${sidebarOpen ? "open" : ""}`}>
          <div className="drawer-head">{t.navFishing}</div>
          {tabs.map(({ key, icon: Icon, si: s, en }) => (
            <button
              key={key}
              type="button"
              className={`c3-tab-btn ${subTab === key ? "active" : ""}`}
              onClick={() => {
                setSubTab(key);
                onSidebarClose?.();
              }}
            >
              <Icon size={17} />
              <span>{si ? s : en}</span>
            </button>
          ))}
        </aside>

        <div className="c3-main">
          <div className="c1-header">
            <div>
              <div style={{ fontSize: 12, color: "#52637a", fontWeight: 600 }}>
                {user.homeHarbour.replace(" Fisheries Harbour", "")} · {user.boatType}
              </div>
              <h2 className="c1-page-title">{t.pfzTitle}</h2>
            </div>
            <div className="c1-header-actions">
              <div className="c2-day-seg" role="tablist">
                {[0, 1, 2].map((k) => (
                  <button key={k} type="button" className={dayIndex === k ? "active" : ""} onClick={() => changeDay(k)} disabled={loading}>
                    {dayName(k, si)}
                  </button>
                ))}
              </div>
              <button className="btn-primary c1-check-btn" onClick={checkNow} disabled={loading} style={{ fontSize: 13 }}>
                <RefreshCw size={14} className={loading ? "spin" : ""} />
                <span className="c1-check-full">{si ? "දැන් පරීක්ෂා කරන්න" : "Check Now"}</span>
                <span className="c1-check-short">{si ? "පරීක්ෂා" : "Check"}</span>
              </button>
            </div>
          </div>

          {data && <LiveStamp data={data} si={si} lang={lang} nowMs={nowMs} />}
          {error && <div className="error-box">{error}</div>}

          {subTab === "decision" && (
            <DecisionTab data={data} loading={loading} si={si} t={t} dayIndex={dayIndex} activeZone={activeZone} setActiveZone={setActiveZone} openExplain={openExplain} />
          )}
          {subTab === "live" && <LiveTab data={data} loading={loading} si={si} t={t} />}
          {subTab === "map" && fetchPfzField && (
            <PfzFieldMap
              lang={lang}
              fetchPfzField={fetchPfzField}
              refreshKey={fieldRefreshKey}
              dayIndex={dayIndex}
              onDayChange={changeDay}
              data={data}
              activeZone={activeZone}
              onZoneSelect={setActiveZone}
            />
          )}
          {subTab === "explain" && <ExplainTab data={data} loading={loading} si={si} t={t} activeZone={activeZone} setActiveZone={setActiveZone} />}
        </div>
      </div>
    </motion.div>
  );
}

/* ------------------------------------------------------------------ */
/* Live stamp                                                          */
/* ------------------------------------------------------------------ */

function LiveStamp({ data, si, lang, nowMs }) {
  const src = data.data_source || {};
  const live = src.mode === "live";
  const iso = src.fetched_at || src.built_at;
  return (
    <div
      className="c1-live-stamp"
      style={{
        background: live ? "#ecfdf5" : "#fff7ed",
        border: `1px solid ${live ? "#a7f3d0" : "#fed7aa"}`,
        color: live ? "#065f46" : "#9a3412",
      }}
    >
      <span className={live ? "og-live-dot" : ""} style={{ width: 9, height: 9, borderRadius: 99, background: live ? "#16a34a" : "#f97316", flexShrink: 0 }} />
      <div className="c1-live-stamp-track">
        <span className="c1-live-stamp-text">
          {si ? "සජීවී සාගර දත්ත ලබාගත්තේ" : "Live ocean data fetched"}: <b>{formatClock(iso, lang)}</b> ({formatAgo(iso, nowMs, si)})
          <span style={{ fontWeight: 500 }}>
            {" · "}
            {si ? `ක්ලෝරෝෆිල්: Copernicus ${src.copernicus_date}` : `Chlorophyll: Copernicus ${src.copernicus_date}`}
            {!live && (si ? " · සජීවී මූලාශ්‍රය නොලැබුණි, පෙර අගයන් භාවිතා කළා" : " · live source unreachable, holding last values")}
          </span>
        </span>
      </div>
    </div>
  );
}

function EmptyCard({ loading, si, t }) {
  return (
    <div className="card" style={{ fontSize: 13, color: "#52637a" }}>
      {loading ? (si ? "සාගර දත්ත ලබාගනිමින්... (තත්පර 20ක් දක්වා)" : "Loading ocean data... (up to 20 s)") : t.checking}
    </div>
  );
}

function SafetyBadge({ safety, si, small }) {
  if (!safety) {
    return (
      <span className="c2-badge" style={{ background: "#e2e8f0", color: "#334155", fontSize: small ? 10.5 : 12 }}>
        {si ? "ආරක්ෂාව: දත්ත නැත" : "Safety: no data"}
      </span>
    );
  }
  return (
    <span className="c2-badge" style={{ background: SAFETY_COLOR[safety.level], color: "#fff", fontSize: small ? 10.5 : 12 }}>
      <ShieldCheck size={small ? 11 : 13} /> {safetyText(safety.level, si)}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* TAB 1 — Where to go today                                           */
/* ------------------------------------------------------------------ */

function DecisionTab({ data, loading, si, t, dayIndex, activeZone, setActiveZone, openExplain }) {
  const mapEl = useRef(null);
  const mapRef = useRef(null);
  const groupRef = useRef(null);

  useEffect(() => {
    if (!mapEl.current) return undefined;
    const map = L.map(mapEl.current, { center: [6.8, 80.5], zoom: 7 });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "&copy; OpenStreetMap", maxZoom: 14, minZoom: 6 }).addTo(map);
    groupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, [!!data]);

  useEffect(() => {
    const map = mapRef.current;
    const g = groupRef.current;
    if (!map || !g || !data) return;
    g.clearLayers();
    const { lat, lon, harbour } = data.origin;
    L.circle([lat, lon], { radius: data.limits.max_range_km * 1000, color: "#0e6bb3", weight: 1.5, dashArray: "6 6", fillColor: "#38bdf8", fillOpacity: 0.06 }).addTo(g);
    L.circleMarker([lat, lon], { radius: 8, fillColor: "#0b4f8c", color: "#fff", weight: 3, fillOpacity: 1 }).bindTooltip(harbour.replace(" Fisheries Harbour", "")).addTo(g);
    (data.top_zones || []).forEach((z, n) => {
      const sel = activeZone && activeZone.cell === z.cell;
      const ring = z.safety ? SAFETY_COLOR[z.safety.level] : "#ffffff";
      L.marker([z.lat, z.lon], {
        icon: L.divIcon({
          className: "c2-zone-pin",
          html: `<div style="width:${sel ? 30 : 24}px;height:${sel ? 30 : 24}px;border-radius:50%;background:${LEVEL_COLOR[z.pfz_level]};color:#fff;border:3px solid ${ring};display:flex;align-items:center;justify-content:center;font-weight:800;font-size:12px;box-shadow:0 2px 8px rgba(0,0,0,.35)">${n + 1}</div>`,
          iconSize: [sel ? 30 : 24, sel ? 30 : 24],
          iconAnchor: [sel ? 15 : 12, sel ? 15 : 12],
        }),
        zIndexOffset: sel ? 1000 : 0,
      })
        .on("click", () => setActiveZone(z))
        .addTo(g);
    });
    if (activeZone) {
      const pts = [[lat, lon], [activeZone.lat, activeZone.lon]];
      L.polyline(pts, { color: "#0b4f8c", weight: 5, opacity: 0.3 }).addTo(g);
      L.polyline(pts, { color: "#0e6bb3", weight: 3, dashArray: "10 8" }).addTo(g);
      map.fitBounds(pts, { padding: [50, 50], maxZoom: 10 });
    }
  }, [data, activeZone, setActiveZone]);

  if (!data) return <EmptyCard loading={loading} si={si} t={t} />;

  const best = data.best_zone;
  const z = activeZone || best;
  const allDangerous = data.safety_checked && !best;
  const isBest = z && best && z.cell === best.cell;

  return (
    <>
      <div className="c1-dashboard-grid">
        <div className="c1-col-left">
          {allDangerous && (
            <div className="card" style={{ background: "#fef2f2", borderColor: "#fecaca", color: "#991b1b", fontWeight: 700, fontSize: 14, display: "flex", gap: 8 }}>
              <AlertTriangle size={18} />
              {si ? "ඔබේ බෝට්ටුවට ආරක්ෂිතව යා හැකි මාළු කලාපයක් අද නැත. මුහුදු තත්ත්වය පරීක්ෂා කරන්න." : "No fishing zone is safe for your boat right now. Check the sea conditions."}
            </div>
          )}
          {z && (
            <div className="card c2-hero">
              <div className="c2-hero-top">
                <span className="c2-hero-kicker">
                  <Fish size={14} /> {isBest ? (si ? `${dayName(dayIndex, si)} හොඳම මාළු කලාපය` : `Best zone · ${dayName(dayIndex, si)}`) : si ? "තෝරාගත් කලාපය" : "Selected zone"}
                </span>
                <span className="c2-badge" style={{ background: LEVEL_COLOR[z.pfz_level], color: "#fff" }}>
                  {si ? "මාළු" : "Fish"}: {levelText(z.pfz_level, t)}
                </span>
              </div>
              <div className="c2-hero-main">
                <div>
                  <div className="c2-hero-big">{z.distance_km} km</div>
                  <div className="c2-hero-sub">
                    <Compass size={14} /> {dirText(z.bearing_deg, si)} ({z.bearing_deg}°) · <Clock size={13} /> {formatEta(z.eta_h, si)}
                  </div>
                </div>
                <div className="c2-hero-prob">
                  <div className="c2-hero-prob-val" style={{ color: LEVEL_COLOR.High }}>{Math.round(z.prob_high)}%</div>
                  <div className="c2-hero-prob-lbl">{si ? "ඉහළ මාළු සම්භාවිතාව" : "chance of High"}</div>
                </div>
              </div>

              <div className="c2-hero-safety" style={{ borderColor: z.safety ? SAFETY_COLOR[z.safety.level] : "#e2e8f0" }}>
                <SafetyBadge safety={z.safety} si={si} />
                <span>
                  {z.safety
                    ? si
                      ? `මාර්ගයේ සුළං ${z.safety.max_gust_kmh} km/h · රළ ${z.safety.max_wave_m} m (${z.safety.window === "next 12 h" ? "ඊළඟ පැය 12" : "පැය 12–24"})`
                      : `Route gusts ${z.safety.max_gust_kmh} km/h · waves ${z.safety.max_wave_m} m (${z.safety.window})`
                    : dayIndex === 2
                    ? si
                      ? "අනිද්දාට සුළං/රළ අනාවැකිය තවම නැත"
                      : "No wind/wave forecast that far ahead yet"
                    : si
                    ? "මුහුදු ආරක්ෂණ දත්ත ලබාගත නොහැකි විය"
                    : "Sea safety data unavailable"}
                </span>
              </div>

              <div className="c2-hero-stats">
                <div><Thermometer size={13} /> <b>{z.sst_c}°C</b><span>{si ? "උෂ්ණත්වය" : "SST"}</span></div>
                <div><Droplets size={13} /> <b>{z.chl_mg_m3}</b><span>Chl mg/m³</span></div>
                <div><Navigation size={13} /> <b>{z.current_speed_ms} m/s</b><span>{si ? "ධාරාව" : "Current"}</span></div>
                <div><Waves size={13} /> <b>{z.depth_m} m</b><span>{si ? "ගැඹුර" : "Depth"}</span></div>
              </div>

              <div className="c2-hero-actions">
                <a
                  className="btn-primary"
                  href={`https://www.google.com/maps/dir/?api=1&origin=${data.origin.lat},${data.origin.lon}&destination=${z.lat},${z.lon}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink size={14} /> Google Maps
                </a>
                {z.explain && (
                  <button type="button" className="btn-secondary" onClick={() => openExplain(z)}>
                    <Lightbulb size={14} /> {si ? "ඇයි මේ කලාපය?" : "Why this zone?"}
                  </button>
                )}
              </div>
              <div className="c2-hero-foot">
                {z.lat.toFixed(3)}°N, {z.lon.toFixed(3)}°E · {data.boat_type} {si ? "වේගය" : "speed"} {data.limits.speed_kmh} km/h ({si ? "ඇස්තමේන්තු" : "estimate"})
              </div>
            </div>
          )}
        </div>

        <div className="c1-col-right">
          <div className="card c1-map-card" style={{ padding: 12 }}>
            <div ref={mapEl} style={{ width: "100%", height: 420, borderRadius: 14, overflow: "hidden" }} />
            <div style={{ fontSize: 11.5, color: "#52637a", marginTop: 8, display: "flex", gap: 12, flexWrap: "wrap" }}>
              <span>● {si ? "වර්ණය = මාළු මට්ටම" : "fill = fish level"}</span>
              <span>◯ {si ? "වටය = මුහුදු ආරක්ෂාව" : "ring = sea safety"}</span>
              <span>--- {si ? `පරාසය ${data.limits.max_range_km} km` : `range ${data.limits.max_range_km} km`}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="c2-summary-grid c2-summary-row">
        <div className="metric-tile"><span>{t.pfzTotal}</span><b>{data.summary.total_zones}</b></div>
        <div className="metric-tile" style={{ background: "#dcfce7", borderColor: "#86efac", color: "#15803d" }}><span>{t.pfzHigh}</span><b>{data.summary.high_zones}</b></div>
        <div className="metric-tile" style={{ background: "#fef3c7", borderColor: "#fcd34d", color: "#b45309" }}><span>{t.pfzMedium}</span><b>{data.summary.medium_zones}</b></div>
        <div className="metric-tile" style={{ background: "#fee2e2", borderColor: "#fca5a5", color: "#b91c1c" }}><span>{t.pfzLow}</span><b>{data.summary.low_zones}</b></div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <h3 style={cardTitle}>
          <Fish size={17} color="#0e6bb3" /> {t.pfzTopZones}
        </h3>
        <div style={cardSub}>
          {si ? "මාළු සම්භාවිතාව + දුර + මුහුදු ආරක්ෂාව අනුව පෙළගස්වා ඇත" : "Ranked by fish chance, distance and sea safety"}
        </div>
        <div className="c1-boat-compare-grid">
          {(data.top_zones || []).map((zz, n) => {
            const sel = activeZone && activeZone.cell === zz.cell;
            return (
              <button
                key={zz.cell}
                type="button"
                className={`c1-boat-compare-item${sel ? " previewing" : ""}`}
                onClick={() => setActiveZone(zz)}
                style={{ borderColor: sel ? "#0e6bb3" : "#e2e8f0", background: sel ? "#f0f7ff" : "#fff" }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <b style={{ fontSize: 14, color: "#07345e" }}>
                    #{n + 1} · {zz.distance_km} km {dirText(zz.bearing_deg, si)}
                  </b>
                  <span className="c2-badge" style={{ background: LEVEL_COLOR[zz.pfz_level], color: "#fff", fontSize: 11 }}>
                    {levelText(zz.pfz_level, t)} {Math.round(zz.prob_high)}%
                  </span>
                </div>
                <div style={{ display: "flex", gap: 10, fontSize: 11.5, color: "#52637a", marginTop: 6, flexWrap: "wrap", alignItems: "center" }}>
                  <span><Clock size={11} /> {formatEta(zz.eta_h, si)}</span>
                  <span>{zz.depth_m} m</span>
                  <span>{zz.sst_c}°C</span>
                  <span>Chl {zz.chl_mg_m3}</span>
                  <SafetyBadge safety={zz.safety} si={si} small />
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* TAB 2 — Live ocean data                                             */
/* ------------------------------------------------------------------ */

function Reading({ icon: Icon, color, label, value, unit, note, iconStyle }) {
  return (
    <div className="metric-tile c1-reading">
      <div className="c1-reading-label">
        <Icon size={13} color={color} style={iconStyle} /> {label}
      </div>
      <div className="c1-reading-value" style={{ color: "#071e35" }}>
        {value ?? "--"} {value != null && unit && <span>{unit}</span>}
      </div>
      {note && <div className="c1-reading-note">{note}</div>}
    </div>
  );
}

function LiveTab({ data, loading, si, t }) {
  const [showInputs, setShowInputs] = useState(false);
  if (!data) return <EmptyCard loading={loading} si={si} t={t} />;
  const p = data.live_point;
  const src = data.data_source || {};
  const inputs = data.model_inputs || [];
  const counts = inputs.reduce((a, i) => ({ ...a, [i.kind]: (a[i.kind] || 0) + 1 }), {});
  const front = p.sst_gradient != null ? (p.sst_gradient >= 0.3 ? (si ? "ශක්තිමත්" : "strong") : p.sst_gradient >= 0.12 ? (si ? "මධ්‍යම" : "moderate") : si ? "දුර්වල" : "weak") : null;

  return (
    <>
      <div className="c1-dashboard-grid">
        <div className="c1-col-left">
          <div className="card">
            <h3 style={cardTitle}>
              <Thermometer size={17} color="#ef4444" /> {si ? "හොඳම කලාපයේ සාගර තත්ත්වය" : "Ocean At The Best Zone"}
            </h3>
            <div style={cardSub}>
              {p.lat.toFixed(3)}°N, {p.lon.toFixed(3)}°E · {si ? "ආදාන දිනය" : "inputs for"} {src.feature_date}
            </div>
            <div className="c1-metric-grid c1-reading-grid">
              <Reading icon={Thermometer} color="#ef4444" label={si ? "මුහුදු උෂ්ණත්වය" : "Sea Temperature"} value={p.sst_c} unit="°C" note={si ? "මාළු සඳහා හොඳම: ~28.5°C" : "best for pelagic fish ~28.5°C"} />
              <Reading
                icon={Thermometer}
                color="#f97316"
                label={si ? "දිනකින් වෙනස" : "Change in 1 day"}
                value={p.sst_change_c != null ? `${p.sst_change_c > 0 ? "+" : ""}${p.sst_change_c}` : null}
                unit="°C"
              />
              <Reading
                icon={Navigation}
                color="#6366f1"
                iconStyle={{ transform: `rotate(${p.current_to_deg - 45}deg)` }}
                label={si ? "සාගර ධාරාව" : "Ocean Current"}
                value={p.current_speed_ms}
                unit="m/s"
                note={`${si ? "ගලන දිශාව" : "flowing"} ${dirText(p.current_to_deg, si)} (${p.current_to_deg}°)`}
              />
              <Reading icon={Droplets} color="#16a34a" label={si ? "ක්ලෝරෝෆිල්" : "Chlorophyll"} value={p.chl_mg_m3} unit="mg/m³" note={`Copernicus ${src.copernicus_date}`} />
              <Reading icon={Waves} color="#0ea5e9" label={si ? "උෂ්ණත්ව ඉදිරිය" : "Thermal Front"} value={p.sst_gradient} unit="°C" note={front} />
              <Reading icon={Fish} color="#0e6bb3" label={si ? "PFZ ලකුණ" : "PFZ Score"} value={p.pfz_score} unit="/100" />
              <Reading icon={MapPin} color="#64748b" label={si ? "ගැඹුර" : "Depth"} value={p.depth_m} unit="m" />
              <Reading icon={Clock} color="#9333ea" label={si ? "අනාවැකි දිනය" : "PFZ for"} value={data.target_date} />
            </div>
          </div>
        </div>

        <div className="c1-col-right">
          <div className="card">
            <h3 style={cardTitle}>
              <Clock size={17} color="#0e6bb3" /> {si ? "දින 10ක ප්‍රවණතාව" : "10-Day Trend"}
            </h3>
            <div style={cardSub}>
              {si ? "Copernicus ඉතිහාසය → සජීවී → අනාවැකිය (එම කලාපයේ)" : "Copernicus history → live → forecast (same zone)"}
            </div>
            <div style={{ overflowX: "auto" }}>
              <table className="c2-trend-table">
                <thead>
                  <tr>
                    <th style={{ textAlign: "left" }}>{si ? "දිනය" : "Date"}</th>
                    <th>{si ? "උෂ්ණ." : "SST"} °C</th>
                    <th>{si ? "ධාරා" : "Curr."} m/s</th>
                    <th>Chl</th>
                    <th>{si ? "ඉදිරිය" : "Front"}</th>
                  </tr>
                </thead>
                <tbody>
                  {(data.trend || []).slice(-10).map((r) => (
                    <tr key={r.date} className={`src-${r.source}`}>
                      <td style={{ textAlign: "left", whiteSpace: "nowrap" }}>
                        {r.date.slice(5)}{" "}
                        <span className="c2-src-tag">{(SOURCE_LABEL[r.source] || {})[si ? "si" : "en"] || r.source}</span>
                      </td>
                      <td>{r.sst_c ?? "--"}</td>
                      <td>{r.current_ms ?? "--"}</td>
                      <td>{r.chl_mg_m3 ?? "--"}</td>
                      <td>{r.sst_gradient ?? "--"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <button type="button" className="c2-collapse" onClick={() => setShowInputs((s) => !s)}>
          <span style={cardTitle}>
            <Fish size={17} color="#0e6bb3" /> {si ? `AI ආදාන ${inputs.length} සහ මූලාශ්‍ර` : `All ${inputs.length} AI inputs & sources`}
          </span>
          {showInputs ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
        </button>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
          {Object.entries(counts).map(([k, n]) => (
            <span key={k} className="c2-badge" style={{ background: KIND_STYLE[k]?.bg, color: KIND_STYLE[k]?.fg, fontSize: 11 }}>
              {KIND_STYLE[k]?.[si ? "si" : "en"] || k} · {n}
            </span>
          ))}
        </div>
        {showInputs && (
          <div style={{ overflowX: "auto", marginTop: 10 }}>
            <table className="c2-trend-table">
              <thead>
                <tr>
                  <th style={{ textAlign: "left" }}>{si ? "ආදානය" : "Input"}</th>
                  <th>{si ? "අගය" : "Value"}</th>
                  <th style={{ textAlign: "left" }}>{si ? "වර්ගය" : "Kind"}</th>
                  <th style={{ textAlign: "left" }}>{si ? "මූලාශ්‍රය" : "Source"}</th>
                </tr>
              </thead>
              <tbody>
                {inputs.map((i) => (
                  <tr key={i.name}>
                    <td style={{ textAlign: "left", fontFamily: "monospace", fontSize: 11.5 }}>{i.name}</td>
                    <td>{i.value ?? "--"}</td>
                    <td style={{ textAlign: "left" }}>
                      <span className="c2-badge" style={{ background: KIND_STYLE[i.kind]?.bg, color: KIND_STYLE[i.kind]?.fg, fontSize: 10.5 }}>
                        {KIND_STYLE[i.kind]?.[si ? "si" : "en"] || i.kind}
                      </span>
                    </td>
                    <td style={{ textAlign: "left", fontSize: 11.5, color: "#52637a" }}>{i.source}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div style={{ fontSize: 11.5, color: "#52637a", marginTop: 10, lineHeight: 1.5 }}>
          {si
            ? `SST සහ ධාරා: ${src.provider || "--"} (සජීවී වෙනස Copernicus ${src.copernicus_date} සිතියමට එකතු කර ඇත). ක්ලෝරෝෆිල් සඳහා නොමිලේ සජීවී මූලාශ්‍රයක් නැති නිසා අවසන් Copernicus අගය භාවිතා වේ.`
            : `SST & currents: ${src.provider || "--"} (live change added to the Copernicus ${src.copernicus_date} field). Chlorophyll has no free live feed, so the latest Copernicus value is held.`}
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* TAB 4 — Why this zone?                                              */
/* ------------------------------------------------------------------ */

function ExplainTab({ data, loading, si, t, activeZone, setActiveZone }) {
  if (!data) return <EmptyCard loading={loading} si={si} t={t} />;
  const explained = (data.top_zones || []).filter((z) => z.explain);
  const z = explained.find((x) => activeZone && x.cell === activeZone.cell) || explained[0];
  if (!z) return <EmptyCard loading={false} si={si} t={t} />;

  const groups = z.explain.groups;
  const maxAbs = Math.max(0.01, ...groups.map((g) => Math.abs(g.value)));
  const pos = groups.filter((g) => g.value > 0.05).slice(0, 2);
  const neg = groups.filter((g) => g.value < -0.05).slice(0, 1);
  const name = (g) => GROUP_LABEL[g.group]?.[si ? "si" : "en"] || g.group;

  const summary = si
    ? `මෙම කලාපය "${levelText(z.pfz_level, t)}" ලෙස AI තීරණය කළේ ප්‍රධාන වශයෙන් ${pos.map(name).join(" සහ ") || "සාමාන්‍ය තත්ත්ව"} නිසායි.${neg.length ? ` ${name(neg[0])} සම්භාවිතාව ටිකක් අඩු කළා.` : ""}`
    : `The AI rated this zone "${levelText(z.pfz_level, t)}" mainly because of ${pos.map(name).join(" and ") || "average conditions"}.${neg.length ? ` ${name(neg[0])} pulled it down a little.` : ""}`;

  const facts = [
    {
      icon: Droplets,
      label: si ? "ක්ලෝරෝෆිල්" : "Chlorophyll",
      value: `${z.chl_mg_m3} mg/m³`,
      hint: z.chl_mg_m3 >= 0.4 ? (si ? "සාමාන්‍යයට වඩා ඉහළ ආහාර" : "above-average food") : si ? "සාමාන්‍ය / අඩු" : "average / low",
      good: z.chl_mg_m3 >= 0.4,
    },
    {
      icon: Thermometer,
      label: si ? "උෂ්ණත්වය" : "Temperature",
      value: `${z.sst_c}°C`,
      hint: Math.abs(z.sst_c - 28.5) <= 1 ? (si ? "හොඳම පරාසයේ (27.5–29.5)" : "in the best range (27.5–29.5)") : si ? "හොඳම පරාසයෙන් පිට" : "outside best range",
      good: Math.abs(z.sst_c - 28.5) <= 1,
    },
    {
      icon: Waves,
      label: si ? "උෂ්ණත්ව ඉදිරිය" : "Thermal front",
      value: `${z.sst_gradient}°C`,
      hint: z.sst_gradient >= 0.12 ? (si ? "ඉදිරියක් ඇත, මාළු එකතු වේ" : "front present, fish gather") : si ? "දුර්වල ඉදිරිය" : "weak front",
      good: z.sst_gradient >= 0.12,
    },
    {
      icon: Navigation,
      label: si ? "ධාරාව" : "Current",
      value: `${z.current_speed_ms} m/s`,
      hint: Math.abs(z.current_speed_ms - 0.4) <= 0.3 ? (si ? "මධ්‍යස්ථ, හොඳයි" : "moderate, good") : si ? "ඉතා දුර්වල / ප්‍රබල" : "too weak / strong",
      good: Math.abs(z.current_speed_ms - 0.4) <= 0.3,
    },
  ];

  return (
    <>
      <div className="card">
        <div className="c2-zone-chips">
          {explained.map((x, n) => (
            <button key={x.cell} type="button" className={`c2-zone-chip${x.cell === z.cell ? " active" : ""}`} onClick={() => setActiveZone(x)}>
              #{n + 1} · {x.distance_km} km
              <span style={{ background: LEVEL_COLOR[x.pfz_level] }} />
            </button>
          ))}
        </div>
        <div className="c2-explain-summary">
          <Lightbulb size={20} color="#d97706" style={{ flexShrink: 0 }} />
          <span>{summary}</span>
        </div>
      </div>

      <div className="c1-dashboard-grid" style={{ marginTop: 14 }}>
        <div className="c1-col-left">
          <div className="card">
            <h3 style={cardTitle}>
              <Lightbulb size={17} color="#d97706" /> {si ? "AI තීරණයට බලපෑ දේ" : "What Drove The AI Decision"}
            </h3>
            <div style={cardSub}>
              {si ? "කොළ = 'වැඩි' සම්භාවිතාව ඉහළ දැමුවා · රතු = අඩු කළා (XGBoost SHAP)" : "Green pushed towards High · red pushed away (XGBoost SHAP)"}
            </div>
            {groups.map((g) => {
              const Icon = GROUP_LABEL[g.group]?.icon || Fish;
              const w = (Math.abs(g.value) / maxAbs) * 50;
              const positive = g.value >= 0;
              return (
                <div key={g.group} className="c2-shap-row">
                  <div className="c2-shap-label">
                    <Icon size={13} /> {name(g)}
                  </div>
                  <div className="c2-shap-track">
                    <div className="c2-shap-mid" />
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{ width: `${w}%` }}
                      transition={{ duration: 0.5 }}
                      className="c2-shap-bar"
                      style={{ background: positive ? "#16a34a" : "#dc2626", [positive ? "left" : "right"]: "50%" }}
                    />
                  </div>
                  <div className="c2-shap-val" style={{ color: positive ? "#15803d" : "#b91c1c" }}>
                    {positive ? "+" : ""}
                    {g.value.toFixed(2)}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="c1-col-right">
          <div className="card">
            <h3 style={cardTitle}>
              <Fish size={17} color="#0e6bb3" /> {si ? "මෙම කලාපයේ තත්ත්ව" : "Conditions Here"}
            </h3>
            <div style={cardSub}>
              {z.lat.toFixed(3)}°N, {z.lon.toFixed(3)}°E · PFZ {si ? "ලකුණ" : "score"} {z.pfz_score}/100
            </div>
            <div className="c2-facts">
              {facts.map((f) => (
                <div key={f.label} className="c2-fact" style={{ borderColor: f.good ? "#86efac" : "#e2e8f0" }}>
                  <f.icon size={15} color={f.good ? "#16a34a" : "#64748b"} />
                  <div>
                    <div className="c2-fact-label">{f.label}</div>
                    <b>{f.value}</b>
                    <div className="c2-fact-hint" style={{ color: f.good ? "#15803d" : "#64748b" }}>{f.good ? "✓ " : ""}{f.hint}</div>
                  </div>
                </div>
              ))}
            </div>
            <div style={{ marginTop: 14 }}>
              <div className="c2-fact-label" style={{ marginBottom: 6 }}>{si ? "AI සම්භාවිතා" : "AI probabilities"}</div>
              <div className="c2-prob-stack">
                {[
                  ["High", z.prob_high],
                  ["Medium", z.prob_medium],
                  ["Low", z.prob_low],
                ].map(([lvl, v]) => (
                  <div key={lvl} style={{ width: `${v}%`, background: LEVEL_COLOR[lvl] }} title={`${lvl} ${v}%`} />
                ))}
              </div>
              <div style={{ display: "flex", gap: 12, fontSize: 11.5, marginTop: 5, color: "#334155", flexWrap: "wrap" }}>
                <span style={{ color: LEVEL_COLOR.High }}>■ {t.pfzHigh} {z.prob_high}%</span>
                <span style={{ color: LEVEL_COLOR.Medium }}>■ {t.pfzMedium} {z.prob_medium}%</span>
                <span style={{ color: LEVEL_COLOR.Low }}>■ {t.pfzLow} {z.prob_low}%</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <h3 style={cardTitle}>
          <Fish size={17} color="#0e6bb3" /> {si ? "AI මාදිලිය සාමාන්‍යයෙන් වැඩිපුර බලන්නේ" : "What The Model Relies On Overall"}
        </h3>
        <div style={cardSub}>
          {data.model_info.model_name} · {si ? "නිරවද්‍යතාව" : "accuracy"} {(data.model_info.accuracy * 100).toFixed(1)}% · {si ? "අනාවැකිය" : "predicts"} t+1 {si ? "දින" : "day"}
        </div>
        <div className="c2-importance">
          {(data.global_importance || []).map((g) => (
            <div key={g.group} className="c2-importance-row">
              <span>{name(g)}</span>
              <div className="c2-importance-track">
                <div style={{ width: `${g.pct}%` }} />
              </div>
              <b>{g.pct}%</b>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
