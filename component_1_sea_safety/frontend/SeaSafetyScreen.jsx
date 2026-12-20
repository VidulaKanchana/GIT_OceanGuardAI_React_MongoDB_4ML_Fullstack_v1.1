import React, { useEffect, useState } from "react";
import { motion } from "framer-motion";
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
      <div style={{ display: "flex", gap: 6, marginBottom: 12, overflowX: "auto" }}>
        {["IMUL", "DAY-B", "OFRP", "MTRB"].map((code) => (
          <button
            key={code}
            onClick={() => {
              setSelectedBoat(code);
              runCheck(coords, code);
            }}
            style={{
              border: "1.5px solid",
              borderColor: selectedBoat === code ? "#1c7ed6" : "#d8e3ee",
              background: selectedBoat === code ? "#1c7ed6" : "#fff",
              color: selectedBoat === code ? "#fff" : "#071e35",
              fontWeight: 700,
              fontSize: 12,
              padding: "7px 14px",
              borderRadius: 999,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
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

      {/* Responsive Desktop 2-Column Dashboard Grid */}
      <div className="c1-dashboard-grid">
        {/* Left Column: Risk Banner + Check Now */}
        <div className="c1-col-left">
          <motion.div
            key={`${riskKey}-${selectedBoat}-${result?.timestamp}`}
            initial={{ scale: 0.96, opacity: 0.8 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ duration: 0.35 }}
            className={`risk-banner ${riskKey}`}
            style={{ marginBottom: 14 }}
          >
            <motion.div
              animate={riskKey === "dangerous" ? { scale: [1, 1.08, 1] } : {}}
              transition={{ duration: 1.4, repeat: Infinity }}
              style={{ display: "inline-flex", marginBottom: 8 }}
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

          <button className="btn-primary" onClick={() => runCheck(coords, selectedBoat)} disabled={loading} style={{ marginBottom: 14 }}>
            <RefreshCw size={18} className={loading ? "spin" : ""} />
            {loading ? t.checking : t.refresh}
          </button>
        </div>

        {/* Right Column: Marine Conditions + Recent Checks */}
        <div className="c1-col-right">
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
