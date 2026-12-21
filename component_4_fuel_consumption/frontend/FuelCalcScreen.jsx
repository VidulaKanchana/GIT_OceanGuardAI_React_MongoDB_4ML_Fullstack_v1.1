import React, { useEffect, useState } from "react";
import { motion } from "framer-motion";
import {
  ArrowLeftRight,
  Clock,
  Compass,
  Droplet,
  Fuel,
  Gauge,
  RefreshCw,
  Waves,
  Wind,
} from "lucide-react";

/**
 * Component 4 — Journey Fuel Consumption Estimation (Shan)
 * Modular React screen mounted inside web_app/ shell.
 */

const HEADING_PRESETS = [
  { deg: 0, en: "North (0°)", si: "උතුර (0°)" },
  { deg: 45, en: "NE (45°)", si: "ඊසාන (45°)" },
  { deg: 90, en: "East (90°)", si: "නැගෙනහිර (90°)" },
  { deg: 135, en: "SE (135°)", si: "ගිනිකොන (135°)" },
  { deg: 180, en: "South (180°)", si: "දකුණ (180°)" },
  { deg: 225, en: "SW (225°)", si: "නිරිත (225°)" },
  { deg: 270, en: "West (270°)", si: "බස්නාහිර (270°)" },
  { deg: 315, en: "NW (315°)", si: "වයඹ (315°)" },
];

export default function FuelCalcScreen({ user, lang, t, predictFuel }) {
  const [distanceKm, setDistanceKm] = useState(35);
  const [headingDeg, setHeadingDeg] = useState(180);
  const [roundTrip, setRoundTrip] = useState(true);
  const [plannedSpeedKmh, setPlannedSpeedKmh] = useState("");
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const calculate = async (overrides = {}) => {
    setLoading(true);
    setError("");
    try {
      const payload = {
        boatType: user.boatType,
        distanceKm: Number(overrides.distanceKm ?? distanceKm) || 30,
        headingDeg: Number(overrides.headingDeg ?? headingDeg),
        roundTrip: overrides.roundTrip ?? roundTrip,
        plannedSpeedKmh: plannedSpeedKmh ? Number(plannedSpeedKmh) : null,
        harbourName: user.homeHarbour,
      };
      const data = await predictFuel(payload);
      setResult(data);
    } catch (err) {
      setError(
        err.response?.data?.error ||
          (lang === "si" ? "ඉන්ධන ගණනය කිරීමට නොහැක." : "Fuel prediction failed.")
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    calculate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.boatType, user.homeHarbour]);

  const penalty = result?.weather_penalty_pct ?? 0;

  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
      {/* Header */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
        <div>
          <div style={{ fontSize: 12, color: "#52637a", fontWeight: 600 }}>
            {user.boatType} · {user.homeHarbour.replace(" Fisheries Harbour", "")}
          </div>
          <h2 style={{ fontSize: 20, fontWeight: 800, color: "#071e35" }}>{t.fuelTitle}</h2>
        </div>
        <button className="btn-secondary" onClick={() => calculate()} disabled={loading} style={{ minHeight: 40 }}>
          <RefreshCw size={15} />
          {t.fuelCalculate}
        </button>
      </div>

      {error && <div className="error-box">{error}</div>}

      <div className="c1-dashboard-grid" style={{ alignItems: "start" }}>
        {/* Left: Trip Inputs */}
        <div className="c1-col-left">
          <div className="card">
            <h3 style={{ fontSize: 15, fontWeight: 800, color: "#07345e", marginBottom: 12 }}>
              {lang === "si" ? "ගමන් විස්තර" : "Trip Parameters"}
            </h3>

            <div style={{ marginBottom: 12 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <label className="field-label" style={{ marginBottom: 0 }}>
                  {lang === "si" ? "එක් පැත්තකට දුර (km)" : "One-Way Distance (km)"}
                </label>
                <span style={{ fontSize: 14, fontWeight: 800, color: "#0e6bb3" }}>{distanceKm} km</span>
              </div>
              <input
                type="range"
                min="3"
                max="250"
                step="1"
                value={distanceKm}
                onChange={(e) => setDistanceKm(Number(e.target.value))}
                style={{ width: "100%", marginTop: 6, accentColor: "#0e6bb3" }}
              />
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 12 }}>
              <div>
                <label className="field-label">
                  <Compass size={12} style={{ verticalAlign: "-1px", marginRight: 3 }} />
                  {lang === "si" ? "ගමන් දිශාව" : "Sea Heading"}
                </label>
                <select
                  className="input"
                  value={headingDeg}
                  onChange={(e) => {
                    const deg = Number(e.target.value);
                    setHeadingDeg(deg);
                    calculate({ headingDeg: deg });
                  }}
                >
                  {HEADING_PRESETS.map((h) => (
                    <option key={h.deg} value={h.deg}>
                      {lang === "si" ? h.si : h.en}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="field-label">
                  <Gauge size={12} style={{ verticalAlign: "-1px", marginRight: 3 }} />
                  {lang === "si" ? "වේගය (km/h)" : "Speed (optional)"}
                </label>
                <input
                  className="input"
                  type="number"
                  min="5"
                  max="40"
                  placeholder={result ? `${result.planned_speed_kmh}` : "Auto"}
                  value={plannedSpeedKmh}
                  onChange={(e) => setPlannedSpeedKmh(e.target.value)}
                />
              </div>
            </div>

            <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setRoundTrip(true);
                  calculate({ roundTrip: true });
                }}
                style={{
                  flex: 1,
                  justifyContent: "center",
                  borderColor: roundTrip ? "#0e6bb3" : "#d8e3ee",
                  background: roundTrip ? "#e7f3ff" : "#fff",
                  color: roundTrip ? "#0b4f8c" : "#52637a",
                }}
              >
                <ArrowLeftRight size={15} />
                {lang === "si" ? "යාම සහ ඒම" : "Round Trip"}
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setRoundTrip(false);
                  calculate({ roundTrip: false });
                }}
                style={{
                  flex: 1,
                  justifyContent: "center",
                  borderColor: !roundTrip ? "#0e6bb3" : "#d8e3ee",
                  background: !roundTrip ? "#e7f3ff" : "#fff",
                  color: !roundTrip ? "#0b4f8c" : "#52637a",
                }}
              >
                {lang === "si" ? "එක් පැත්තක්" : "One-Way"}
              </button>
            </div>

            <button className="btn-primary" onClick={() => calculate()} disabled={loading}>
              <Fuel size={18} />
              {loading ? t.checking : t.fuelCalculate}
            </button>
          </div>
        </div>

        {/* Right: Prediction Banner + Sea Drag Breakdown */}
        <div className="c1-col-right" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {result && (
            <>
              <motion.div
                key={`${result.boat_type}-${result.total_fuel_liters}`}
                initial={{ scale: 0.97, opacity: 0.9 }}
                animate={{ scale: 1, opacity: 1 }}
                style={{
                  background: "linear-gradient(135deg, #0b4f8c 0%, #1c7ed6 100%)",
                  color: "#fff",
                  borderRadius: 22,
                  padding: "20px 18px",
                  boxShadow: "0 14px 30px rgba(11, 79, 140, 0.24)",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontSize: 12, fontWeight: 700, opacity: 0.92 }}>
                    {result.fuel_type} · Rs {result.price_per_liter_lkr}/L
                  </span>
                  <span style={{ fontSize: 11.5, fontWeight: 700, background: "rgba(255,255,255,0.2)", padding: "3px 9px", borderRadius: 99 }}>
                    {result.total_distance_km} km
                  </span>
                </div>

                <div style={{ display: "flex", alignItems: "baseline", gap: 14, flexWrap: "wrap", marginTop: 8 }}>
                  <div>
                    <div style={{ fontSize: 32, fontWeight: 800 }}>{result.total_fuel_liters} L</div>
                    <div style={{ fontSize: 12, opacity: 0.9 }}>{lang === "si" ? "අවශ්‍ය ඉන්ධන" : "Estimated Fuel"}</div>
                  </div>
                  <div style={{ borderLeft: "1px solid rgba(255,255,255,0.3)", paddingLeft: 14 }}>
                    <div style={{ fontSize: 28, fontWeight: 800 }}>Rs {Number(result.total_cost_lkr).toLocaleString()}</div>
                    <div style={{ fontSize: 12, opacity: 0.9 }}>{lang === "si" ? "ඇස්තමේන්තුගත වියදම" : "Estimated Cost"}</div>
                  </div>
                </div>

                <div style={{ display: "flex", gap: 14, marginTop: 12, fontSize: 12.5, opacity: 0.95, flexWrap: "wrap" }}>
                  <span><Clock size={12} style={{ verticalAlign: "-1px" }} /> {result.estimated_hours} h</span>
                  <span>
                    {penalty >= 0
                      ? `+${penalty}% ${lang === "si" ? "කාලගුණ බලපෑම" : "sea/wind drag"}`
                      : `${penalty}% ${lang === "si" ? "ප්‍රවාහ ඉතිරිය" : "tail-current saved"}`}
                  </span>
                </div>
              </motion.div>

              <div className="card" style={{ marginBottom: 0 }}>
                <h3 style={{ fontSize: 15, fontWeight: 800, color: "#07345e", marginBottom: 8 }}>
                  {lang === "si" ? "මුහුදු බලපෑම සහ විස්තර" : "Fuel & Sea Conditions"}
                </h3>
                <div className="c1-metric-grid">
                  <div className="metric-tile">
                    <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 12, color: "#52637a", fontWeight: 600 }}>
                      <Droplet size={14} color="#0e6bb3" /> {lang === "si" ? "යාමට / ඒමට" : "Out / Return"}
                    </div>
                    <div style={{ fontSize: 16, fontWeight: 800, marginTop: 4 }}>
                      {result.outbound_liters}L / {result.return_liters}L
                    </div>
                  </div>
                  <div className="metric-tile">
                    <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 12, color: "#52637a", fontWeight: 600 }}>
                      <Wind size={14} color="#1c7ed6" /> {t.windGust}
                    </div>
                    <div style={{ fontSize: 16, fontWeight: 800, marginTop: 4 }}>{result.sea_conditions.wind_gust_kmh} km/h</div>
                  </div>
                  <div className="metric-tile">
                    <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 12, color: "#52637a", fontWeight: 600 }}>
                      <Waves size={14} color="#0ea5a4" /> {t.waveHeight}
                    </div>
                    <div style={{ fontSize: 16, fontWeight: 800, marginTop: 4 }}>{result.sea_conditions.swh_est_m} m</div>
                  </div>
                  <div className="metric-tile">
                    <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 12, color: "#52637a", fontWeight: 600 }}>
                      <Compass size={14} color="#6366f1" /> {lang === "si" ? "සාගර ප්‍රවාහය" : "Sea Current"}
                    </div>
                    <div style={{ fontSize: 16, fontWeight: 800, marginTop: 4 }}>{result.sea_conditions.current_speed_ms} m/s</div>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </motion.div>
  );
}
