import React, { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Compass,
  MapPin,
  RefreshCw,
  ShieldAlert,
  Waves,
  Wind,
} from "lucide-react";

/**
 * Component 1 — Sea Safety & Boat Risk Prediction (Vidula)
 * Modular React screen mounted inside web_app/ shell.
 */
export default function SeaSafetyScreen({
  user,
  lang,
  t,
  predictSeaSafety,
  fetchSafetyHistory,
  getCachedC1,
}) {
  const [result, setResult] = useState(null);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);
  const [usingGps, setUsingGps] = useState(false);
  const [coords, setCoords] = useState(null);
  const [offlineFallback, setOfflineFallback] = useState(false);
  const [selectedBoat, setSelectedBoat] = useState(user.boatType);

  const mapContainerRef = useRef(null);
  const mapRef = useRef(null);
  const markerLayerRef = useRef(null);

  useEffect(() => {
    setSelectedBoat(user.boatType);
  }, [user.boatType]);

  const runCheck = async (gpsCoords = coords, boatOverride = selectedBoat) => {
    setLoading(true);
    setOfflineFallback(false);
    try {
      const payload = {
        boatType: boatOverride,
        lat: gpsCoords?.lat ?? null,
        lon: gpsCoords?.lon ?? null,
        harbourName: user.homeHarbour,
        timestamp: new Date().toISOString(),
      };
      const data = await predictSeaSafety(payload);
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
        runCheck(next, selectedBoat);
      },
      () => {
        setUsingGps(false);
        setCoords(null);
        runCheck(null, selectedBoat);
      },
      { timeout: 6000 }
    );
  };

  useEffect(() => {
    runCheck(null, user.boatType);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.homeHarbour, user.boatType]);

  // Initialize compact Leaflet Safety Map
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const map = L.map(mapContainerRef.current, {
      center: [6.4, 80.2],
      zoom: 9,
      zoomControl: true,
    });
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

  // Update Ship icon, Risk circle & Wind/Wave warning overlay whenever result changes
  useEffect(() => {
    const map = mapRef.current;
    const layer = markerLayerRef.current;
    if (!map || !layer || !result) return;

    layer.clearLayers();
    const { input_lat: lat, input_lon: lon, nearest_harbour } = result.location;
    const rLevel = (result.risk_level || "Safe").toLowerCase();
    const color =
      rLevel === "dangerous" ? "#dc2626" : rLevel === "caution" ? "#d97706" : "#16a34a";

    const windHigh = result.weather.wind_gust_kmh >= result.limits.max_safe_wind_kmh * 0.7;
    const waveHigh = result.weather.swh_est_m >= result.limits.max_safe_wave_m * 0.7;

    // Risk aura circle around vessel
    L.circle([lat, lon], {
      radius: 14000,
      color,
      weight: 2,
      fillColor: color,
      fillOpacity: rLevel === "dangerous" ? 0.28 : 0.18,
    }).addTo(layer);

    // Crisp Ship SVG Marker Icon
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
      </div>
    `;
    L.marker([lat, lon], { icon: shipIcon }).bindPopup(popupHtml).addTo(layer);

    map.setView([lat, lon], 9, { animate: true });
  }, [result]);

  const riskKey = (result?.risk_level || "Safe").toLowerCase();
  const riskLabel =
    riskKey === "dangerous" ? t.dangerous : riskKey === "caution" ? t.caution : t.safe;
  const riskAdvice =
    riskKey === "dangerous" ? t.dangerAdvice : riskKey === "caution" ? t.cautionAdvice : t.safeAdvice;

  const RiskIcon =
    riskKey === "dangerous" ? ShieldAlert : riskKey === "caution" ? AlertTriangle : CheckCircle2;

  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
      {/* Greeting + Quick Location & Refresh */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
        <div>
          <div style={{ fontSize: 12, color: "#52637a", fontWeight: 600 }}>
            {t.welcome}, {user.name.split(" ")[0]}
          </div>
          <h2 style={{ fontSize: 19, fontWeight: 800, color: "#071e35" }}>{t.safetyTitle}</h2>
        </div>
        <button className="btn-secondary" onClick={detectGps} style={{ fontSize: 12, padding: "6px 10px" }}>
          <MapPin size={14} color={usingGps ? "#16a34a" : "#1c7ed6"} />
          {usingGps ? t.usingGps : t.useGps}
        </button>
      </div>

      {/* Boat Quick Switch Chips */}
      <div className="c1-boat-chips">
        {["IMUL", "DAY-B", "OFRP", "MTRB"].map((code) => (
          <button
            key={code}
            onClick={() => {
              setSelectedBoat(code);
              runCheck(coords, code);
            }}
            className={`c1-boat-chip ${selectedBoat === code ? "active" : ""}`}
          >
            {code}
          </button>
        ))}
      </div>

      {offlineFallback && (
        <div style={{ background: "#fef3c7", color: "#92400e", padding: "8px 12px", borderRadius: 12, fontSize: 12, fontWeight: 600, marginBottom: 12 }}>
          {t.offlineBanner}
        </div>
      )}

      {/* Responsive Dashboard Grid: Mobile = Warning first, Map second | Desktop = Map Left, Warning Right */}
      <div className="c1-dashboard-grid c1-top-grid" style={{ alignItems: "stretch" }}>
        {/* Map Card (Top-Left on Desktop, 2nd on Mobile) */}
        <div className="c1-col-left c1-map-order" style={{ display: "flex", flexDirection: "column" }}>
          <div className="card c1-map-card" style={{ padding: 12, marginBottom: 0, flex: 1, display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <span style={{ fontSize: 13.5, fontWeight: 800, color: "#07345e" }}>
                <MapPin size={14} style={{ verticalAlign: "-2px", marginRight: 4 }} color="#0e6bb3" />
                {lang === "si" ? "ඔබගේ ස්ථානය සහ මුහුදු අවදානම" : "Vessel Location & Risk Map"}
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
                style={{
                  width: "100%",
                  borderRadius: 14,
                  overflow: "hidden",
                  border: "1px solid #d8e3ee",
                  zIndex: 1,
                  flex: 1,
                }}
              />

              {/* Live Wind & Wave Overlay Pills */}
              {result && (
                <div
                  style={{
                    position: "absolute",
                    bottom: 8,
                    left: 8,
                    right: 8,
                    display: "flex",
                    gap: 6,
                    flexWrap: "wrap",
                    zIndex: 500,
                    pointerEvents: "none",
                  }}
                >
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      padding: "4px 9px",
                      borderRadius: 99,
                      fontSize: 11,
                      fontWeight: 800,
                      color: "#fff",
                      background:
                        result.weather.wind_gust_kmh >= result.limits.max_safe_wind_kmh
                          ? "#dc2626"
                          : result.weather.wind_gust_kmh >= result.limits.max_safe_wind_kmh * 0.7
                          ? "#d97706"
                          : "#0e6bb3",
                      boxShadow: "0 2px 8px rgba(0,0,0,0.28)",
                    }}
                  >
                    <Wind size={12} /> {result.weather.wind_gust_kmh} km/h
                  </span>
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      padding: "4px 9px",
                      borderRadius: 99,
                      fontSize: 11,
                      fontWeight: 800,
                      color: "#fff",
                      background:
                        result.weather.swh_est_m >= result.limits.max_safe_wave_m
                          ? "#dc2626"
                          : result.weather.swh_est_m >= result.limits.max_safe_wave_m * 0.7
                          ? "#d97706"
                          : "#0ea5a4",
                      boxShadow: "0 2px 8px rgba(0,0,0,0.28)",
                    }}
                  >
                    <Waves size={12} /> Hs {result.weather.swh_est_m} m
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Warning / Risk Status Box (Top-Right on Desktop, 1st on Mobile) */}
        <div className="c1-col-right c1-warn-order" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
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
              style={{ display: "inline-flex", justifyContent: "center", marginBottom: 8 }}
            >
              <RiskIcon size={50} strokeWidth={2.3} />
            </motion.div>
            <div style={{ fontSize: 12, fontWeight: 700, opacity: 0.92, letterSpacing: 0.6 }}>
              {t.next4h} · {selectedBoat}
            </div>
            <div style={{ fontSize: 34, fontWeight: 800, marginTop: 4, letterSpacing: 0.3 }}>
              {loading ? t.checking : riskLabel}
            </div>
            {result && (
              <div style={{ fontSize: 13, fontWeight: 600, opacity: 0.95, marginTop: 6 }}>
                {t.confidence}: {result.confidence_pct}% · {result.location.nearest_harbour.replace(" Fisheries Harbour", "")}
              </div>
            )}
            <p style={{ fontSize: 13.5, lineHeight: 1.5, marginTop: 12, opacity: 0.95 }}>
              {riskAdvice}
            </p>
          </motion.div>

          <button className="btn-primary" onClick={() => runCheck(coords, selectedBoat)} disabled={loading}>
            <RefreshCw size={18} className={loading ? "spin" : ""} />
            {loading ? t.checking : t.refresh}
          </button>
        </div>
      </div>

      {/* Bottom Row: Marine Conditions & Recent Safety Checks */}
      <div className="c1-dashboard-grid" style={{ marginTop: 16 }}>
        <div className="c1-col-left">
          {result && (
            <div className="card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                <h3 style={{ fontSize: 16, fontWeight: 800 }}>
                  {lang === "si" ? "මුහුදු කාලගුණය" : "Marine Conditions"}
                </h3>
                <span style={{ fontSize: 12, color: "#52637a", fontWeight: 600 }}>
                  {t.boatLimit}: {result.limits.max_safe_wind_kmh} km/h · {result.limits.max_safe_wave_m} m
                </span>
              </div>

              <div className="c1-metric-grid">
                <div className="metric-tile">
                  <div style={{ display: "flex", alignItems: "center", gap: 6, color: "#52637a", fontSize: 12, fontWeight: 600 }}>
                    <Wind size={15} color="#1c7ed6" /> {t.windGust}
                  </div>
                  <div style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>{result.weather.wind_gust_kmh} <span style={{ fontSize: 12, fontWeight: 600 }}>km/h</span></div>
                </div>
                <div className="metric-tile">
                  <div style={{ display: "flex", alignItems: "center", gap: 6, color: "#52637a", fontSize: 12, fontWeight: 600 }}>
                    <Waves size={15} color="#0ea5a4" /> {t.waveHeight}
                  </div>
                  <div style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>{result.weather.swh_est_m} <span style={{ fontSize: 12, fontWeight: 600 }}>m</span></div>
                </div>
                <div className="metric-tile">
                  <div style={{ display: "flex", alignItems: "center", gap: 6, color: "#52637a", fontSize: 12, fontWeight: 600 }}>
                    <Clock size={15} color="#d97706" /> {t.wavePeriod}
                  </div>
                  <div style={{ fontSize: 20, fontWeight: 800, marginTop: 4 }}>{result.weather.wave_period_s} <span style={{ fontSize: 12, fontWeight: 600 }}>s</span></div>
                </div>
                <div className="metric-tile">
                  <div style={{ display: "flex", alignItems: "center", gap: 6, color: "#52637a", fontSize: 12, fontWeight: 600 }}>
                    <Compass size={15} color="#6366f1" /> {t.monsoon}
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 800, marginTop: 6 }}>{result.weather.monsoon_season.replaceAll("_", " ")}</div>
                </div>
              </div>

              {/* Probability Breakdown */}
              <div style={{ marginTop: 16 }}>
                {[
                  { key: "Safe", label: t.safe, color: "#16a34a" },
                  { key: "Caution", label: t.caution, color: "#d97706" },
                  { key: "Dangerous", label: t.dangerous, color: "#dc2626" },
                ].map((item) => {
                  const pct = result.probabilities?.[item.key] ?? 0;
                  return (
                    <div className="prob-row" key={item.key}>
                      <span style={{ width: 112, color: "#334155" }}>{item.label}</span>
                      <div className="prob-track">
                        <motion.div
                          className="prob-fill"
                          initial={{ width: 0 }}
                          animate={{ width: `${pct}%` }}
                          transition={{ duration: 0.6 }}
                          style={{ background: item.color }}
                        />
                      </div>
                      <span style={{ width: 46, textAlign: "right" }}>{pct}%</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="c1-col-right">
          {/* Recent Checks from MongoDB */}
          <div className="card">
            <h3 style={{ fontSize: 16, fontWeight: 800, marginBottom: 10 }}>{t.recentChecks}</h3>
            {history.length === 0 ? (
              <p style={{ fontSize: 13, color: "#52637a" }}>{t.noHistory}</p>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {history.slice(0, 5).map((item) => {
                  const col =
                    item.riskLevel === "Dangerous" ? "#dc2626" : item.riskLevel === "Caution" ? "#d97706" : "#16a34a";
                  return (
                    <div
                      key={item._id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        padding: "10px 12px",
                        borderRadius: 12,
                        background: "#f4f8fc",
                        fontSize: 13,
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 700 }}>{item.boatType} · {item.nearestHarbour.replace(" Fisheries Harbour", "")}</div>
                        <div style={{ fontSize: 11, color: "#52637a" }}>
                          {item.windGustKmh} km/h · {item.swhEstM} m
                        </div>
                      </div>
                      <span style={{ color: col, fontWeight: 800, fontSize: 12 }}>
                        {item.riskLevel === "Dangerous" ? t.dangerous : item.riskLevel === "Caution" ? t.caution : t.safe}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </motion.div>
  );
}
