import React, { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import SeaFieldMap from "./SeaFieldMap";
import BoatViewer3D from "./BoatViewer3D";
import {
  AlertTriangle,
  Anchor,
  Ban,
  CheckCircle2,
  Clock,
  CloudRain,
  Cloud,
  Compass,
  Cpu,
  LifeBuoy,
  Map as MapIcon,
  MapPin,
  Navigation,
  Radio,
  RefreshCw,
  Sailboat,
  ShieldAlert,
  ShieldCheck,
  Users,
  Waves,
  Wind,
} from "lucide-react";

/* ------------------------------------------------------------------ */
/* Shared helpers                                                      */
/* ------------------------------------------------------------------ */

const RISK_COLOR = { safe: "#16a34a", caution: "#d97706", dangerous: "#dc2626" };
const CAUTION_RATIO = 0.7; // same thresholds as the training labels
const DANGER_RATIO = 1.0;

function formatClock(iso, lang) {
  if (!iso) return "--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--";
  return d.toLocaleString(lang === "si" ? "si-LK" : "en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    day: "numeric",
    month: "short",
  });
}

function formatTime(iso, lang) {
  return new Date(iso).toLocaleTimeString(lang === "si" ? "si-LK" : "en-GB", { hour: "2-digit", minute: "2-digit" });
}

function formatAgo(iso, nowMs, lang) {
  if (!iso) return "";
  const mins = Math.max(0, Math.round((nowMs - new Date(iso).getTime()) / 60000));
  if (lang === "si") return mins < 1 ? "දැන්" : `මිනිත්තු ${mins}කට පෙර`;
  return mins < 1 ? "just now" : `${mins} min ago`;
}

function ratioLevel(ratio) {
  if (ratio == null || Number.isNaN(ratio)) return null;
  if (ratio >= DANGER_RATIO) return "dangerous";
  if (ratio >= CAUTION_RATIO) return "caution";
  return "safe";
}

function levelColor(value, limit) {
  const lvl = value != null && limit ? ratioLevel(value / limit) : null;
  return lvl ? RISK_COLOR[lvl] : "#334155";
}

function riskText(level, t) {
  const k = (level || "").toLowerCase();
  return k === "dangerous" ? t.dangerous : k === "caution" ? t.caution : t.safe;
}

const cardTitle = { fontSize: 16, fontWeight: 800, color: "#071e35", display: "flex", alignItems: "center", gap: 8 };
const cardSub = { fontSize: 12, color: "#52637a", marginTop: 2, marginBottom: 12 };

/**
 * Component 1 — Sea Safety & Boat Risk Prediction (Vidula)
 * Three tabs: Can I go to sea? · Live weather · Boat safety limits
 */
export default function SeaSafetyScreen({
  user,
  lang,
  t,
  predictSeaSafety,
  fetchSafetyHistory,
  fetchSeaField,
  getCachedC1,
  sidebarOpen = false,
  onSidebarClose,
}) {
  const si = lang === "si";
  const [result, setResult] = useState(null);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);
  const [usingGps, setUsingGps] = useState(false);
  const [coords, setCoords] = useState(null);
  const [offlineFallback, setOfflineFallback] = useState(false);
  const [selectedBoat, setSelectedBoat] = useState(user.boatType);
  const [nowMs, setNowMs] = useState(Date.now());
  const [subTab, setSubTab] = useState("decision"); // decision | weather | limits | map
  const [fieldRefreshKey, setFieldRefreshKey] = useState(0);

  const mapContainerRef = useRef(null);
  const mapRef = useRef(null);
  const markerLayerRef = useRef(null);

  useEffect(() => {
    setSelectedBoat(user.boatType);
  }, [user.boatType]);

  // forceRefresh=true (Check Now button) bypasses the ML service's live-weather cache
  const runCheck = async (gpsCoords = coords, boatOverride = selectedBoat, forceRefresh = false) => {
    setLoading(true);
    setOfflineFallback(false);
    try {
      const data = await predictSeaSafety({
        boatType: boatOverride,
        lat: gpsCoords?.lat ?? null,
        lon: gpsCoords?.lon ?? null,
        harbourName: user.homeHarbour,
        timestamp: new Date().toISOString(),
        forceRefresh,
      });
      setResult(data);
      try {
        const h = await fetchSafetyHistory();
        setHistory(h.logs || []);
      } catch {
        // non-blocking
      }
    } catch {
      const cached = getCachedC1();
      if (cached) {
        setResult(cached);
        setOfflineFallback(true);
      }
    } finally {
      setLoading(false);
    }
  };
  const checkNow = () => {
    if (subTab === "map") setFieldRefreshKey((k) => k + 1);
    runCheck(coords, selectedBoat, true);
  };

  const detectGps = () => {
    if (!navigator.geolocation) {
      setUsingGps(false);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const next = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        setCoords(next);
        setUsingGps(true);
        runCheck(next, selectedBoat, true);
      },
      () => {
        setUsingGps(false);
        setCoords(null);
        runCheck(null, selectedBoat);
      },
      { timeout: 6000 }
    );
  };

  // Opening the page shows the last check; only "Check Now" fetches new live data.
  // A fresh check runs only when nothing was saved yet for this boat and harbour.
  useEffect(() => {
    const cached = getCachedC1();
    const sameSetup =
      cached && cached.boat_type === user.boatType && (!cached.location?.nearest_harbour || cached.location.nearest_harbour === user.homeHarbour);
    if (sameSetup) {
      setResult(cached);
      fetchSafetyHistory()
        .then((h) => setHistory(h.logs || []))
        .catch(() => {});
      return;
    }
    runCheck(null, user.boatType);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.homeHarbour, user.boatType]);

  // No automatic live refresh; this ticker only keeps "x min ago" current.
  useEffect(() => {
    const tick = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(tick);
  }, []);

  // Leaflet map (kept mounted; hidden with CSS on other tabs)
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const map = L.map(mapContainerRef.current, { center: [6.4, 80.2], zoom: 9, zoomControl: true });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
      maxZoom: 14,
      minZoom: 6,
    }).addTo(map);
    markerLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const layer = markerLayerRef.current;
    if (!map || !layer || !result) return;

    layer.clearLayers();
    const { input_lat: lat, input_lon: lon, nearest_harbour } = result.location;
    const lvl = (result.risk_level || "Safe").toLowerCase();
    const color = RISK_COLOR[lvl] || RISK_COLOR.safe;
    const windHigh = result.weather.wind_gust_kmh >= result.limits.max_safe_wind_kmh * CAUTION_RATIO;
    const waveHigh = result.weather.swh_est_m >= result.limits.max_safe_wave_m * CAUTION_RATIO;

    L.circle([lat, lon], {
      radius: 14000,
      color,
      weight: 2,
      fillColor: color,
      fillOpacity: lvl === "dangerous" ? 0.28 : 0.18,
    }).addTo(layer);

    const shipIcon = L.divIcon({
      className: "og-ship-marker",
      html: `<div style="width:38px;height:38px;border-radius:50%;background:${color};border:3px solid #fff;display:flex;align-items:center;justify-content:center;box-shadow:0 4px 14px rgba(0,0,0,0.32);">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M2 21c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1 .6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/>
          <path d="M19.38 20A11.6 11.6 0 0 0 21 14l-9-4-9 4c0 2.9.94 5.34 2.81 7.76"/>
          <path d="M19 13V7a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v6"/>
          <path d="M12 10v4"/>
          <path d="M12 2v3"/>
        </svg>
      </div>`,
      iconSize: [38, 38],
      iconAnchor: [19, 19],
    });
    const popupHtml = `
      <div style="font-size:12px;line-height:1.45;">
        <strong>${result.boat_type} · ${nearest_harbour}</strong><br/>
        Status: <b style="color:${color}">${result.risk_level}</b> (${result.confidence_pct}%)<br/>
        Wind: <b>${result.weather.wind_gust_kmh} km/h</b> ${windHigh ? "⚠️" : "✅"}<br/>
        Wave (Hs): <b>${result.weather.swh_est_m} m</b> ${waveHigh ? "⚠️" : "✅"}
      </div>`;
    L.marker([lat, lon], { icon: shipIcon }).bindPopup(popupHtml).addTo(layer);
    map.setView([lat, lon], 9, { animate: true });
  }, [result]);

  useEffect(() => {
    if (subTab !== "decision" || !mapRef.current) return;
    const id = setTimeout(() => mapRef.current && mapRef.current.invalidateSize(), 60);
    return () => clearTimeout(id);
  }, [subTab]);

  const tabs = [
    { key: "decision", icon: Sailboat, label: si ? "මුහුදු යන්න පුළුවන්ද?" : "Can I Go to Sea?" },
    { key: "weather", icon: Waves, label: si ? "සජීවී කාලගුණය" : "Live Weather" },
    { key: "limits", icon: ShieldCheck, label: si ? "බෝට්ටු ආරක්ෂිත සීමා" : "Boat Safety Limits" },
    { key: "map", icon: MapIcon, label: si ? "සජීවී සිතියම" : "Live Sea Map" },
  ];


  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
      <div className="c3-layout">
        <aside className={`c3-sidebar c1-sidebar ${sidebarOpen ? "open" : ""}`}>
          <div className="drawer-head">{t.navSafety}</div>
          {tabs.map(({ key, icon: Icon, label }) => (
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
              <span>{label}</span>
            </button>
          ))}
          <div className="og-ai-note">
            {(lang === "si") ? "AI මගින් වැරදි සිදුවිය හැක. වැදගත් තොරතුරු දෙවරක් පරීක්ෂා කරන්න." : "AI can make mistakes. Double-check important information."}
          </div>
        </aside>

        <div className="c3-main">
          {/* Header */}
          <div className="c1-header">
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 12, color: "#52637a", fontWeight: 600 }}>
                {t.welcome}, {user.name.split(" ")[0]}
              </div>
              <h2 className="c1-page-title" style={{ fontSize: 19, fontWeight: 800, color: "#071e35" }}>{t.safetyTitle}</h2>
            </div>
            <div className="c1-header-actions">
              <button
                className="btn-primary c1-check-btn"
                onClick={checkNow}
                disabled={loading}
                style={{ width: "auto", minHeight: 44, fontSize: 13, padding: "6px 14px", boxShadow: "0 4px 12px rgba(28, 126, 214, 0.25)" }}
              >
                <RefreshCw size={15} className={loading ? "spin" : ""} />
                <span className="c1-check-full">{loading ? t.checking : t.refresh}</span>
                <span className="c1-check-short">{si ? "පරීක්ෂා" : "Check"}</span>
              </button>
              <button
                className="btn-secondary c1-gps-btn"
                onClick={detectGps}
                aria-label={usingGps ? t.usingGps : t.useGps}
                title={usingGps ? t.usingGps : t.useGps}
                style={{ fontSize: 12, padding: "6px 10px" }}
              >
                <MapPin size={14} color={usingGps ? "#16a34a" : "#1c7ed6"} />
                <span className="c1-gps-label">{usingGps ? t.usingGps : t.useGps}</span>
              </button>
            </div>
          </div>

          {result && <LiveStamp result={result} lang={lang} nowMs={nowMs} offlineFallback={offlineFallback} />}

          {/* TAB 1 — stays mounted so the Leaflet map survives tab switches */}
          <div style={{ display: subTab === "decision" ? "block" : "none" }}>
            <DecisionTab
              result={result}
              history={history}
              loading={loading}
              lang={lang}
              t={t}
              selectedBoat={selectedBoat}
              mapContainerRef={mapContainerRef}
            />
          </div>

          {subTab === "weather" && (
            <WeatherTab
              result={result}
              lang={lang}
              t={t}
              loading={loading}
              fetchSeaField={fetchSeaField}
              boatType={selectedBoat}
              onOpenMap={() => {
                setSubTab("map");
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
            />
          )}
          {subTab === "limits" && (
            <LimitsTab result={result} lang={lang} t={t} loading={loading} />
          )}
          {subTab === "map" && fetchSeaField && (
            <SeaFieldMap
              lang={lang}
              fetchSeaField={fetchSeaField}
              refreshKey={fieldRefreshKey}
              limits={result?.limits}
              boatType={selectedBoat}
              location={result?.location}
            />
          )}
        </div>
      </div>
    </motion.div>
  );
}

/* ------------------------------------------------------------------ */
/* TAB 1 — Can I go to sea?                                            */
/* ------------------------------------------------------------------ */

function DecisionTab({ result, history, loading, lang, t, selectedBoat, mapContainerRef }) {
  const si = lang === "si";
  const riskKey = (result?.risk_level || "Safe").toLowerCase();
  const verdict = {
    safe: { icon: CheckCircle2, en: "YES — Good to go", si: "ඔව්, යන්න පුළුවන්" },
    caution: { icon: AlertTriangle, en: "GO WITH CAUTION", si: "ප්‍රවේශමෙන් පමණක් යන්න" },
    dangerous: { icon: Ban, en: "NO — Don't go today", si: "එපා, අද යන්න එපා" },
  }[riskKey] || { icon: ShieldAlert, en: "", si: "" };
  const VerdictIcon = verdict.icon;
  const advice = riskKey === "dangerous" ? t.dangerAdvice : riskKey === "caution" ? t.cautionAdvice : t.safeAdvice;

  const lim = result?.limits;
  const outlook = (result?.data_source?.trend || []).filter((r) => r.offset_h >= 0);
  const outlookLevels = outlook.map((r) =>
    ratioLevel(
      Math.max(
        r.wind_gust_kmh != null ? r.wind_gust_kmh / lim.max_safe_wind_kmh : 0,
        r.wave_height_m != null ? r.wave_height_m / lim.max_safe_wave_m : 0
      )
    )
  );
  const firstSafeIdx = outlookLevels.findIndex((l) => l === "safe");
  const firstCautionIdx = outlookLevels.findIndex((l) => l === "caution");
  let outlookMsg;
  if (firstSafeIdx === 0) {
    outlookMsg = { color: "#15803d", si: "✅ දැන්ම යන්න සුදුසුයි", en: "✅ Good to go right now" };
  } else if (firstSafeIdx > 0) {
    const at = formatTime(outlook[firstSafeIdx].time, lang);
    outlookMsg = { color: "#15803d", si: `🕒 ${at} සිට යන්න සුදුසුයි`, en: `🕒 Good to go from ${at}` };
  } else if (firstCautionIdx >= 0) {
    const at = firstCautionIdx === 0 ? null : formatTime(outlook[firstCautionIdx].time, lang);
    outlookMsg = {
      color: "#b45309",
      si: at ? `⚠️ ${at} සිට පරිස්සමින් යන්න පුළුවන්` : "⚠️ දැන් පරිස්සමින් යන්න පුළුවන්",
      en: at ? `⚠️ You can go carefully from ${at}` : "⚠️ You can go now, but carefully",
    };
  } else {
    outlookMsg = {
      color: "#b91c1c",
      si: "⛔ ඊළඟ පැය 12 තුළ ඔබේ බෝට්ටුවට යන්න සුදුසු වේලාවක් නැත",
      en: "⛔ Not safe for your boat in the next 12 hours",
    };
  }

  const checklist = [
    { icon: LifeBuoy, en: "Life jackets for every crew member", si: "සියලු දෙනාටම ජීවිතාරක්ෂක කබා" },
    { icon: Radio, en: "Radio / phone charged & working", si: "රේඩියෝව / දුරකථනය ආරෝපණය කර ඇත" },
    { icon: Users, en: "Tell family your route & return time", si: "ගමන් මාර්ගය සහ ආපසු එන වේලාව පවුලට කියන්න" },
    { icon: Anchor, en: "Enough fuel + spare for return", si: "ආපසු එන්නත් ප්‍රමාණවත් ඉන්ධන" },
  ];

  return (
    <>
      <div className="c1-dashboard-grid c1-top-grid" style={{ alignItems: "stretch" }}>
        {/* Verdict */}
        <div className="c1-col-left c1-warn-order" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <motion.div
            key={`${riskKey}-${selectedBoat}-${result?.timestamp}`}
            initial={{ scale: 0.96, opacity: 0.8 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ duration: 0.35 }}
            className={`risk-banner ${riskKey}`}
            style={{ marginBottom: 0, flex: 1, display: "flex", flexDirection: "column", justifyContent: "center" }}
          >
            <motion.div
              animate={riskKey === "dangerous" ? { scale: [1, 1.08, 1] } : {}}
              transition={{ duration: 1.4, repeat: Infinity }}
              style={{ display: "inline-flex", justifyContent: "center", marginBottom: 6 }}
            >
              <VerdictIcon size={50} strokeWidth={2.3} />
            </motion.div>
            <div style={{ fontSize: 12, fontWeight: 700, opacity: 0.92, letterSpacing: 0.6 }}>
              {t.next4h} · {selectedBoat}
            </div>
            <div className="c1-verdict-title" style={{ fontSize: 28, fontWeight: 800, marginTop: 4, lineHeight: 1.2 }}>
              {loading ? t.checking : si ? verdict.si : verdict.en}
            </div>
            {result && (
              <div style={{ fontSize: 13, fontWeight: 600, opacity: 0.95, marginTop: 6 }}>
                {riskText(result.risk_level, t)} · {t.confidence}: {result.confidence_pct}% ·{" "}
                {result.location.nearest_harbour.replace(" Fisheries Harbour", "")}
              </div>
            )}
            <p style={{ fontSize: 13.5, lineHeight: 1.5, marginTop: 10, opacity: 0.95 }}>{advice}</p>
          </motion.div>
        </div>
        {/* Map */}
        <div className="c1-col-right c1-map-order" style={{ display: "flex", flexDirection: "column" }}>
          <div className="card c1-map-card" style={{ padding: 12, marginBottom: 0, flex: 1, display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <span style={{ fontSize: 13.5, fontWeight: 800, color: "#07345e" }}>
                <MapPin size={14} style={{ verticalAlign: "-2px", marginRight: 4 }} color="#0e6bb3" />
                {si ? "ඔබගේ ස්ථානය සහ මුහුදු අවදානම" : "Vessel Location & Risk Map"}
              </span>
              {result && (
                <span style={{ fontSize: 11, fontWeight: 700, color: "#52637a" }}>
                  {result.location.input_lat.toFixed(2)}°N, {result.location.input_lon.toFixed(2)}°E
                </span>
              )}
            </div>
            <div style={{ position: "relative", flex: 1, display: "flex" }}>
              <div
                ref={mapContainerRef}
                className="c1-safety-map"
                style={{ width: "100%", borderRadius: 14, overflow: "hidden", border: "1px solid #d8e3ee", zIndex: 1, flex: 1 }}
              />
              {result && (
                <div style={{ position: "absolute", bottom: 8, left: 8, right: 8, display: "flex", gap: 6, flexWrap: "wrap", zIndex: 500, pointerEvents: "none" }}>
                  <MapPill icon={Wind} text={`${result.weather.wind_gust_kmh} km/h`} color={levelColor(result.weather.wind_gust_kmh, lim.max_safe_wind_kmh)} />
                  <MapPill icon={Waves} text={`Hs ${result.weather.swh_est_m} m`} color={levelColor(result.weather.swh_est_m, lim.max_safe_wave_m)} />
                </div>
              )}
            </div>
          </div>
        </div>

      </div>

      <div className="c1-dashboard-grid" style={{ marginTop: 16 }}>
        <div className="c1-col-left">
          {/* Next 12 h outlook */}
          {result && (
            <div className="card">
              <h3 style={cardTitle}>
                <Clock size={17} color="#0e6bb3" />
                {si ? "ඊළඟ පැය 12 — යන්න හොඳම වේලාව" : "Next 12 Hours — Best Time to Go"}
              </h3>
              <div style={cardSub}>
                {si
                  ? `${result.boat_type} බෝට්ටුවේ සීමාවට සාපේක්ෂව අනාවැකි සුළං සහ රළ`
                  : `Forecast wind & waves vs your ${result.boat_type} boat limits`}
              </div>
              {outlook.length === 0 ? (
                <p style={{ fontSize: 13, color: "#52637a" }}>
                  {si ? "අනාවැකි දත්ත නැත. 'දැන් පරීක්ෂා කරන්න' ඔබන්න." : "No forecast yet. Tap 'Check Now'."}
                </p>
              ) : (
                <>
                  <div className="c1-outlook">
                    {outlook.map((r, i) => {
                      const lvl = outlookLevels[i] || "safe";
                      return (
                        <div key={r.time} className="c1-outlook-slot" style={{ borderColor: RISK_COLOR[lvl] }}>
                          <div style={{ fontSize: 11, fontWeight: 700, color: "#52637a" }}>
                            {r.offset_h === 0 ? (si ? "දැන්" : "Now") : formatTime(r.time, lang)}
                          </div>
                          <div style={{ height: 6, borderRadius: 99, background: RISK_COLOR[lvl], margin: "6px 0" }} />
                          <div style={{ fontSize: 11, fontWeight: 700 }}>{r.wind_gust_kmh ?? "--"} km/h</div>
                          <div style={{ fontSize: 11, fontWeight: 700, color: "#0e7490" }}>{r.wave_height_m ?? "--"} m</div>
                        </div>
                      );
                    })}
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 700, marginTop: 12, color: outlookMsg.color }}>
                    {si ? outlookMsg.si : outlookMsg.en}
                  </div>
                </>
              )}
            </div>
          )}

          {/* AI probabilities */}
          {result && (
            <div className="card">
              <h3 style={cardTitle}>
                <Cpu size={17} color="#0e6bb3" />
                {si ? "AI අනාවැකිය (ඊළඟ පැය 4)" : "AI Forecast (next 4 hours)"}
              </h3>
              <div style={cardSub}>
                {si ? "නිරවද්‍යතාව" : "accuracy"}{" "}
                {result.model_info ? Math.round(result.model_info.accuracy * 1000) / 10 : "--"}%
              </div>
              {[
                { key: "Safe", label: t.safe, color: RISK_COLOR.safe },
                { key: "Caution", label: t.caution, color: RISK_COLOR.caution },
                { key: "Dangerous", label: t.dangerous, color: RISK_COLOR.dangerous },
              ].map((item) => {
                const pct = result.probabilities?.[item.key] ?? 0;
                return (
                  <div className="prob-row" key={item.key}>
                    <span style={{ width: 112, color: "#334155" }}>{item.label}</span>
                    <div className="prob-track">
                      <motion.div className="prob-fill" initial={{ width: 0 }} animate={{ width: `${pct}%` }} transition={{ duration: 0.6 }} style={{ background: item.color }} />
                    </div>
                    <span style={{ width: 46, textAlign: "right" }}>{pct}%</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="c1-col-right">
          {/* Pre-departure checklist */}
          <div className="card">
            <h3 style={cardTitle}>
              <ShieldCheck size={17} color="#16a34a" />
              {si ? "යාමට පෙර පරීක්ෂා කරන්න" : "Before You Leave"}
            </h3>
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
              {checklist.map(({ icon: Icon, en, si: siText }) => (
                <div key={en} style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 12px", borderRadius: 12, background: "#f4f8fc", fontSize: 13, fontWeight: 600 }}>
                  <Icon size={17} color="#0e6bb3" />
                  {si ? siText : en}
                </div>
              ))}
            </div>
          </div>

          {/* Recent checks */}
          <div className="card">
            <h3 style={{ ...cardTitle, marginBottom: 10 }}>
              <Clock size={17} color="#52637a" />
              {t.recentChecks}
            </h3>
            {history.length === 0 ? (
              <p style={{ fontSize: 13, color: "#52637a" }}>{t.noHistory}</p>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {history.slice(0, 5).map((item) => (
                  <div key={item._id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "10px 12px", borderRadius: 12, background: "#f4f8fc", fontSize: 13 }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 700 }}>
                        {item.boatType} · {item.nearestHarbour.replace(" Fisheries Harbour", "")}
                      </div>
                      <div style={{ fontSize: 11, color: "#52637a" }}>
                        {item.windGustKmh} km/h · {item.swhEstM} m
                        {item.createdAt ? ` · ${formatClock(item.createdAt, lang)}` : ""}
                      </div>
                    </div>
                    <span style={{ color: RISK_COLOR[(item.riskLevel || "").toLowerCase()] || "#334155", fontWeight: 800, fontSize: 12, flexShrink: 0, maxWidth: "42%", textAlign: "right", lineHeight: 1.3 }}>
                      {riskText(item.riskLevel, t)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function MapPill({ icon: Icon, text, color }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 4, padding: "4px 9px", borderRadius: 99, fontSize: 11, fontWeight: 800, color: "#fff", background: color, boxShadow: "0 2px 8px rgba(0,0,0,0.28)" }}>
      <Icon size={12} /> {text}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* TAB 2 — Live weather                                                */
/* ------------------------------------------------------------------ */

function Reading({ icon: Icon, color, label, value, unit, note, iconStyle }) {
  return (
    <div className="metric-tile c1-reading">
      <div className="c1-reading-label">
        <Icon size={13} color={color} style={iconStyle} /> {label}
      </div>
      <div className="c1-reading-value" style={{ color: color === "#dc2626" || color === "#d97706" ? color : "#071e35" }}>
        {value ?? "--"} {value != null && unit && <span>{unit}</span>}
      </div>
      {note && <div className="c1-reading-note">{note}</div>}
    </div>
  );
}

function WeatherTab({ result, lang, t, loading, fetchSeaField, boatType, onOpenMap }) {
  const si = lang === "si";
  if (!result) return <EmptyCard loading={loading} t={t} si={si} />;

  const src = result.data_source || {};
  const w = result.weather;
  const lim = result.limits;
  const trend = src.trend || [];
  const metar = src.metar;
  const inputs = Array.isArray(result.model_inputs) ? result.model_inputs : [];
  const kindCounts = inputs.reduce((acc, i) => ({ ...acc, [i.kind]: (acc[i.kind] || 0) + 1 }), {});
  // Waves travel *towards* direction + 180°; the arrow shows where they are heading
  const waveHeading = w.wave_direction_deg != null ? (w.wave_direction_deg + 180) % 360 : null;

  return (
    <>
      <div className="c1-dashboard-grid" style={{ alignItems: "start" }}>
        <div className="c1-col-left">
          <div className="card">
            <h3 style={cardTitle}>
              <Waves size={17} color="#0ea5a4" />
              {si ? "දැන් මුහුදු තත්ත්වය" : "Sea Conditions Now"}
            </h3>
            <div style={cardSub}>
              {result.location.nearest_harbour} · {(src.query_lat ?? result.location.input_lat).toFixed(2)}°N,{" "}
              {(src.query_lon ?? result.location.input_lon).toFixed(2)}°E
            </div>
            {fetchSeaField && (
              <SeaFieldMap
                preview
                onOpen={onOpenMap}
                lang={lang}
                fetchSeaField={fetchSeaField}
                refreshKey={0}
                limits={lim}
                boatType={boatType}
                location={result.location}
              />
            )}
            <div className="c1-metric-grid c1-reading-grid">
              <Reading icon={Wind} color={levelColor(w.wind_gust_kmh, lim.max_safe_wind_kmh)} label={t.windGust} value={w.wind_gust_kmh} unit="km/h" note={`${si ? "සීමාව" : "Limit"} ${lim.max_safe_wind_kmh} km/h`} />
              <Reading icon={Waves} color={levelColor(w.swh_est_m, lim.max_safe_wave_m)} label={t.waveHeight} value={w.swh_est_m} unit="m" note={`${si ? "සීමාව" : "Limit"} ${lim.max_safe_wave_m} m`} />
              <Reading icon={Waves} color="#0369a1" label={si ? "උපරිම රළ (Hmax)" : "Max Wave (Hmax)"} value={w.hmax_m} unit="m" />
              <Reading icon={Clock} color="#d97706" label={t.wavePeriod} value={w.wave_period_s} unit="s" />
              <Reading
                icon={Navigation}
                color="#6366f1"
                iconStyle={waveHeading != null ? { transform: `rotate(${waveHeading - 45}deg)` } : undefined}
                label={si ? "රළ දිශාව" : "Wave Direction"}
                value={w.wave_direction_deg != null ? `${w.wave_direction_deg}°` : null}
                note={si ? "රළ එන දිශාව" : "direction waves come from"}
              />
              <Reading icon={CloudRain} color="#3b82f6" label={si ? "වර්ෂාව (පැයට)" : "Rain (per hour)"} value={w.precipitation_mm} unit="mm" />
              <Reading
                icon={Cloud}
                color="#94a3b8"
                label={si ? "වලාකුළු පාදම" : "Cloud Base"}
                value={metar?.clear_sky ? (si ? "පැහැදිලි" : "Clear") : w.cloud_base_m}
                unit={metar?.clear_sky ? "" : "m"}
                note={metar ? `METAR ${metar.station} · ${metar.distance_km} km` : null}
              />
              <Reading icon={Compass} color="#6366f1" label={t.monsoon} value={w.monsoon_season.replaceAll("_", " ")} />
            </div>
          </div>
        </div>

        <div className="c1-col-right">
          <div className="card">
            <h3 style={cardTitle}>
              <Clock size={17} color="#0e6bb3" />
              {si ? "පැය 8 පෙර සිට පැය 12 ඉදිරියට" : "Past 8 h → Next 12 h"}
            </h3>
            <div style={cardSub}>
              {si ? `වර්ණ: ${result.boat_type} බෝට්ටුවේ සීමාවට සාපේක්ෂව` : `Colours relative to the ${result.boat_type} boat limits`}
            </div>
            {trend.length === 0 ? (
              <p style={{ fontSize: 13, color: "#52637a" }}>{si ? "සජීවී දත්ත නැත." : "No live data."}</p>
            ) : (
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5, minWidth: 380 }}>
                  <thead>
                    <tr style={{ color: "#52637a", textAlign: "right" }}>
                      <th style={{ textAlign: "left", padding: "6px 8px" }}>{si ? "වේලාව" : "Time"}</th>
                      <th style={{ padding: "6px 8px" }}>{si ? "සුළං" : "Gust"} km/h</th>
                      <th style={{ padding: "6px 8px" }}>{si ? "රළ" : "Wave"} m</th>
                      <th style={{ padding: "6px 8px" }}>{si ? "කාලය" : "Period"} s</th>
                      <th style={{ padding: "6px 8px" }}>{si ? "වැසි" : "Rain"} mm</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trend.map((r) => {
                      const isNow = r.offset_h === 0;
                      return (
                        <tr key={r.time} style={{ textAlign: "right", background: isNow ? "#e0f2fe" : r.offset_h < 0 ? "#f8fafc" : "transparent", fontWeight: isNow ? 800 : 600, borderTop: "1px solid #e8eff6" }}>
                          <td style={{ textAlign: "left", padding: "7px 8px", whiteSpace: "nowrap" }}>
                            {formatTime(r.time, lang)}{" "}
                            <span style={{ fontSize: 10.5, color: "#64748b", fontWeight: 600 }}>
                              {isNow ? (si ? "දැන්" : "now") : r.offset_h < 0 ? `${r.offset_h}h` : `+${r.offset_h}h`}
                            </span>
                          </td>
                          <td style={{ padding: "7px 8px", color: levelColor(r.wind_gust_kmh, lim.max_safe_wind_kmh) }}>{r.wind_gust_kmh ?? "--"}</td>
                          <td style={{ padding: "7px 8px", color: levelColor(r.wave_height_m, lim.max_safe_wave_m) }}>{r.wave_height_m ?? "--"}</td>
                          <td style={{ padding: "7px 8px" }}>{r.wave_period_s ?? "--"}</td>
                          <td style={{ padding: "7px 8px" }}>{r.precipitation_mm ?? "--"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* AI model inputs — technical, collapsed by default */}
      {inputs.length > 0 && (
        <div className="card">
          <details>
            <summary style={{ cursor: "pointer", listStyle: "none" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <span style={cardTitle}>
                  <Cpu size={17} color="#0e6bb3" />
                  {si ? `AI මොඩලයට යන අගයන් ${inputs.length}` : `${inputs.length} AI model inputs & sources`}
                </span>
                <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {Object.keys(KIND_STYLE).filter((k) => kindCounts[k]).map((k) => (
                    <KindBadge key={k} kind={k} si={si} count={kindCounts[k]} />
                  ))}
                </span>
              </div>
            </summary>
            {metar?.raw && (
              <div style={{ fontSize: 11.5, color: "#52637a", margin: "12px 0 8px", fontFamily: "ui-monospace, Consolas, monospace" }}>
                METAR {metar.station} ({metar.distance_km} km, {formatClock(metar.report_time, lang)}): {metar.raw}
              </div>
            )}
            <div style={{ overflowX: "auto", marginTop: 8 }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12, minWidth: 560 }}>
                <thead>
                  <tr style={{ color: "#52637a", textAlign: "left" }}>
                    <th style={{ padding: "6px 8px" }}>{si ? "අගය" : "Input"}</th>
                    <th style={{ padding: "6px 8px", textAlign: "right" }}>{si ? "ප්‍රමාණය" : "Value"}</th>
                    <th style={{ padding: "6px 8px" }}>{si ? "වර්ගය" : "Type"}</th>
                    <th style={{ padding: "6px 8px" }}>{si ? "මූලාශ්‍රය" : "Source"}</th>
                  </tr>
                </thead>
                <tbody>
                  {inputs.map((i) => (
                    <tr key={i.name} style={{ borderTop: "1px solid #e8eff6" }}>
                      <td style={{ padding: "5px 8px", fontFamily: "ui-monospace, Consolas, monospace" }}>{i.name}</td>
                      <td style={{ padding: "5px 8px", textAlign: "right", fontWeight: 700 }}>{i.value}</td>
                      <td style={{ padding: "5px 8px" }}><KindBadge kind={i.kind} si={si} /></td>
                      <td style={{ padding: "5px 8px", color: "#334155" }}>{i.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      )}
    </>
  );
}

const KIND_STYLE = {
  live: { bg: "#dcfce7", fg: "#166534", en: "Live", si: "සජීවී" },
  derived: { bg: "#e0f2fe", fg: "#075985", en: "From live", si: "සජීවී දත්තෙන් ගණනය" },
  static: { bg: "#f1f5f9", fg: "#334155", en: "Boat / location", si: "බෝට්ටුව / ස්ථානය" },
  clock: { bg: "#ede9fe", fg: "#5b21b6", en: "Date & time", si: "දිනය සහ වේලාව" },
  fallback: { bg: "#ffedd5", fg: "#9a3412", en: "Fallback", si: "විකල්ප අගය" },
  offline: { bg: "#ffedd5", fg: "#9a3412", en: "Offline ERA5", si: "Offline ERA5" },
};

function KindBadge({ kind, si, count }) {
  const st = KIND_STYLE[kind] || KIND_STYLE.offline;
  return (
    <span style={{ display: "inline-block", padding: "2px 8px", borderRadius: 99, fontSize: 11, fontWeight: 700, background: st.bg, color: st.fg, whiteSpace: "nowrap" }}>
      {si ? st.si : st.en}
      {count != null && ` · ${count}`}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* TAB 3 — Boat safety limits                                          */
/* ------------------------------------------------------------------ */

function LimitBar({ label, icon: Icon, value, limit, unit, si }) {
  const pct = value != null && limit ? Math.min(100, (value / limit) * 100) : 0;
  const color = levelColor(value, limit);
  return (
    <div style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "#334155" }}>
          <Icon size={15} color={color} /> {label}
        </span>
        <span>
          <b style={{ color }}>{value ?? "--"}</b> / {limit} {unit}{" "}
          <span style={{ color: "#64748b", fontWeight: 600 }}>({Math.round(pct)}%)</span>
        </span>
      </div>
      <div style={{ position: "relative", height: 14, borderRadius: 99, background: "#e8eff6", overflow: "hidden" }}>
        <motion.div initial={{ width: 0 }} animate={{ width: `${pct}%` }} transition={{ duration: 0.6 }} style={{ height: "100%", background: color, borderRadius: 99 }} />
        <div style={{ position: "absolute", top: 0, bottom: 0, left: `${CAUTION_RATIO * 100}%`, width: 2, background: "#fff" }} />
      </div>
      <div style={{ position: "relative", height: 14, fontSize: 10.5, color: "#64748b", marginTop: 3 }}>
        <span style={{ position: "absolute", left: 0 }}>0</span>
        <span style={{ position: "absolute", left: `${CAUTION_RATIO * 100}%`, transform: "translateX(-50%)" }}>70%</span>
        <span style={{ position: "absolute", right: 0 }}>{si ? "සීමාව" : "Limit"}</span>
      </div>
    </div>
  );
}

function LimitsTab({ result, lang, t, loading }) {
  const si = lang === "si";
  const boats = result?.all_boats || [];
  const [previewBoat, setPreviewBoat] = useState(result?.boat_type || "DAY-B");
  useEffect(() => {
    if (result?.boat_type) setPreviewBoat(result.boat_type);
  }, [result?.boat_type]);

  if (!result) return <EmptyCard loading={loading} t={t} si={si} />;

  const w = result.weather;
  const lim = result.limits;
  const mine = boats.find((b) => b.code === result.boat_type);
  const preview = boats.find((b) => b.code === previewBoat);
  const previewLvl = (preview?.risk_level || "").toLowerCase();
  const isMinePreview = previewBoat === result.boat_type;
  const codes = boats.length ? boats.map((b) => b.code) : ["IMUL", "DAY-B", "OFRP", "MTRB"];

  return (
    <>
      <div className="c1-dashboard-grid c1-limits-grid">
        <div className="c1-col-left">
          <div className="card c1-boat3d-card">
            <div className="c1-boat3d-stage">
              <BoatViewer3D boatType={previewBoat} waveHeight={w.swh_est_m} />
              <div className="c1-boat3d-head">
                <div>
                  <div className="c1-boat3d-code">
                    {previewBoat}
                    {isMinePreview && <span className="c1-boat3d-mine">{si ? "ඔබේ" : "YOURS"}</span>}
                  </div>
                  <div className="c1-boat3d-name">{preview?.name || ""}</div>
                </div>
                {preview && (
                  <span className="c1-boat3d-risk" style={{ background: RISK_COLOR[previewLvl] }}>
                    {riskText(preview.risk_level, t)}
                  </span>
                )}
              </div>
              <div className="c1-boat3d-hint">{si ? "කරකවන්න ඇදගෙන යන්න" : "Drag to rotate"}</div>
              {preview && (
                <div className="c1-boat3d-specs">
                  <div>
                    <span>{si ? "දිග" : "Length"}</span>
                    <b>{preview.length_ft ? `${preview.length_ft} ft` : "--"}</b>
                  </div>
                  <div>
                    <span>{si ? "පරාසය" : "Range"}</span>
                    <b>{preview.range || "--"}</b>
                  </div>
                  <div>
                    <span>{si ? "සුළං සීමාව" : "Wind limit"}</span>
                    <b>{preview.max_safe_wind_kmh} km/h</b>
                  </div>
                  <div>
                    <span>{si ? "රළ සීමාව" : "Wave limit"}</span>
                    <b>{preview.max_safe_wave_m} m</b>
                  </div>
                </div>
              )}
            </div>
            <div className="c1-boat3d-chips">
              {codes.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`c1-boat3d-chip${c === previewBoat ? " active" : ""}`}
                  onClick={() => setPreviewBoat(c)}
                >
                  {c}
                  {c === result.boat_type ? " ★" : ""}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="c1-col-right">
          <div className="card">
            <h3 style={cardTitle}>
              <Sailboat size={17} color="#0e6bb3" />
              {si ? `ඔබේ බෝට්ටුව — ${result.boat_type}` : `Your Boat — ${result.boat_type}`}
            </h3>
            <div style={cardSub}>
              {result.boat_name}
              {mine?.length_ft ? ` · ${mine.length_ft} ft` : ""}
              {mine?.range ? ` · ${mine.range}` : ""}
            </div>
            <LimitBar si={si} label={t.windGust} icon={Wind} value={w.wind_gust_kmh} limit={lim.max_safe_wind_kmh} unit="km/h" />
            <LimitBar si={si} label={t.waveHeight} icon={Waves} value={w.swh_est_m} limit={lim.max_safe_wave_m} unit="m" />
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, padding: "10px 12px", borderRadius: 12, background: "#f4f8fc", fontSize: 13, fontWeight: 700 }}>
              <span>{si ? "AI අනාවැකිය (ඊළඟ පැය 4)" : "AI forecast (next 4 h)"}</span>
              <span style={{ color: RISK_COLOR[(result.risk_level || "").toLowerCase()], whiteSpace: "nowrap" }}>
                {riskText(result.risk_level, t)} · {result.confidence_pct}%
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="card c1-boat-compare-card">
        <h3 style={cardTitle}>
          <Anchor size={17} color="#0e6bb3" />
          {si ? "මේ මොහොතේ සියලු බෝට්ටු වර්ග" : "All Boat Types Right Now"}
        </h3>
        <div style={cardSub}>
          {si
            ? "එකම සජීවී කාලගුණය, එක් එක් බෝට්ටුවට AI අනාවැකිය · බෝට්ටුවක් ඔබා 3D එකෙන් බලන්න"
            : "Same live weather, AI forecast for each boat type · tap a boat to view it in 3D"}
        </div>
        <div className="c1-boat-compare-grid">
          {boats.map((b) => {
            const lvl = b.risk_level.toLowerCase();
            const isMine = b.code === result.boat_type;
            const isPreview = b.code === previewBoat;
            return (
              <button
                type="button"
                key={b.code}
                className={`c1-boat-compare-item${isPreview ? " previewing" : ""}`}
                onClick={() => setPreviewBoat(b.code)}
                style={{
                  borderColor: isPreview ? "#0e6bb3" : isMine ? "#93c5fd" : "#e2e8f0",
                  background: isMine ? "#f0f7ff" : "#fff",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 800, fontSize: 14 }}>
                      {b.code}
                      {isMine && (
                        <span style={{ marginLeft: 6, fontSize: 10.5, fontWeight: 700, color: "#fff", background: "#0e6bb3", padding: "1px 7px", borderRadius: 99 }}>
                          {si ? "ඔබේ" : "YOURS"}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 11.5, color: "#52637a" }}>
                      {b.name}
                      {b.length_ft ? ` · ${b.length_ft} ft` : ""}
                    </div>
                  </div>
                  <span style={{ fontSize: 12, fontWeight: 800, color: "#fff", background: RISK_COLOR[lvl], padding: "4px 10px", borderRadius: 99, whiteSpace: "nowrap" }}>
                    {riskText(b.risk_level, t)}
                  </span>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 10 }}>
                  <MiniRatio icon={Wind} ratio={b.wind_ratio} text={`${si ? "සීමාව" : "limit"} ${b.max_safe_wind_kmh} km/h`} />
                  <MiniRatio icon={Waves} ratio={b.wave_ratio} text={`${si ? "සීමාව" : "limit"} ${b.max_safe_wave_m} m`} />
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}

function MiniRatio({ icon: Icon, ratio, text }) {
  const lvl = ratioLevel(ratio) || "safe";
  const pct = Math.min(100, ratio * 100);
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, fontWeight: 700, color: "#52637a" }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <Icon size={12} /> {text}
        </span>
        <span style={{ color: RISK_COLOR[lvl] }}>{Math.round(ratio * 100)}%</span>
      </div>
      <div style={{ height: 7, borderRadius: 99, background: "#e8eff6", overflow: "hidden", marginTop: 3 }}>
        <div style={{ width: `${pct}%`, height: "100%", background: RISK_COLOR[lvl] }} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Shared bits                                                         */
/* ------------------------------------------------------------------ */

function EmptyCard({ loading, t, si }) {
  return (
    <div className="card" style={{ fontSize: 13, color: "#52637a" }}>
      {loading ? t.checking : si ? "තවම දත්ත නැත. 'දැන් පරීක්ෂා කරන්න' ඔබන්න." : "No data yet. Tap 'Check Now'."}
    </div>
  );
}

/* "Live data fetched: <time> (x min ago)" line shown on every tab */
function LiveStamp({ result, lang, nowMs, offlineFallback }) {
  const si = lang === "si";
  const src = result.data_source || {};
  const failed = src.mode === "era5_offline" || offlineFallback;
  const fetchedIso = src.fetched_at || result.timestamp;
  const note = offlineFallback
    ? si ? "සම්බන්ධතාවය නැත, අවසන් වරට සුරකින ලද ප්‍රතිඵලය පෙන්වයි" : "no connection, showing the last saved result"
    : failed
    ? si ? "සජීවී දත්ත ලබාගත නොහැකි විය, ERA5 ඉතිහාසය භාවිතා කළා" : "live source unreachable, used ERA5 history"
    : null;
  return (
    <div
      className="c1-live-stamp"
      style={{
        background: failed ? "#fff7ed" : "#ecfdf5",
        border: `1px solid ${failed ? "#fed7aa" : "#a7f3d0"}`,
        color: failed ? "#9a3412" : "#065f46",
      }}
    >
      <span className={failed ? "" : "og-live-dot"} style={{ width: 9, height: 9, borderRadius: 99, background: failed ? "#f97316" : "#16a34a", flexShrink: 0 }} />
      {/* Single row; on mobile the sentence scrolls right → left */}
      <div className="c1-live-stamp-track">
        <span className="c1-live-stamp-text">
          {si ? "සජීවී දත්ත ලබාගත්තේ" : "Live data fetched"}: <b>{formatClock(fetchedIso, lang)}</b> ({formatAgo(fetchedIso, nowMs, lang)})
          {note && <span style={{ fontWeight: 500 }}> · {note}</span>}
        </span>
      </div>
    </div>
  );
}
