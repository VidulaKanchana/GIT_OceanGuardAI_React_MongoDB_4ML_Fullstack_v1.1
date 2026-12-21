import React, { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  Clock,
  Compass,
  Droplets,
  ExternalLink,
  Fish,
  Map as MapIcon,
  MapPin,
  Navigation,
  RefreshCw,
  Thermometer,
  Waves,
} from "lucide-react";

/**
 * Component 2 — Fish Abundance Location Mapping & PFZ (Pasan)
 * Interactive OpenStreetMap (Leaflet) with click-to-route navigation path!
 */

// Sri Lankan vessel average cruising speeds (km/h) for ETA calculation
const BOAT_SPEED_KMH = {
  IMUL: 14.0,
  "DAY-B": 16.0,
  OFRP: 22.0,
  MTRB: 12.0,
};

function zoneColor(level) {
  if (level === "High") return "#16a34a";
  if (level === "Medium") return "#d97706";
  return "#dc2626";
}

function calcBearing(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const toDeg = (r) => (r * 180) / Math.PI;
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
  const deg = (toDeg(Math.atan2(y, x)) + 360) % 360;
  const dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  const dir = dirs[Math.round(deg / 22.5) % 16];
  return { deg: Math.round(deg), dir };
}

function formatEta(distanceKm, boatType) {
  const speed = BOAT_SPEED_KMH[boatType] || 15;
  const hoursTotal = distanceKm / speed;
  const hrs = Math.floor(hoursTotal);
  const mins = Math.round((hoursTotal - hrs) * 60);
  if (hrs === 0) return `${mins} min`;
  return `${hrs}h ${mins}m`;
}

export default function FishingMapScreen({ user, lang, t, fetchFishingZones, sidebarOpen = false, onSidebarClose }) {
  const [subTab, setSubTab] = useState("overview"); // overview | map
  const [selectedBoat, setSelectedBoat] = useState(user.boatType);
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [activeZone, setActiveZone] = useState(null);

  const mapContainerRef = useRef(null);
  const mapRef = useRef(null);
  const layerGroupRef = useRef(null);
  const routeLayerRef = useRef(null);

  useEffect(() => {
    setSelectedBoat(user.boatType);
  }, [user.boatType]);

  // Re-initialize Leaflet OpenStreetMap cleanly when switching tabs
  useEffect(() => {
    if (!mapContainerRef.current) return;
    if (mapRef.current) {
      mapRef.current.remove();
      mapRef.current = null;
    }
    const map = L.map(mapContainerRef.current, {
      center: [6.8, 80.5],
      zoom: 7,
      zoomControl: true,
    });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
      maxZoom: 14,
      minZoom: 6,
    }).addTo(map);
    layerGroupRef.current = L.layerGroup().addTo(map);
    routeLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, [subTab]);

  // Load PFZ zones from backend
  const loadZones = async (boatOverride = selectedBoat, dateOverride = date) => {
    setLoading(true);
    setError("");
    try {
      const res = await fetchFishingZones({
        boatType: boatOverride,
        harbourName: user.homeHarbour,
        date: dateOverride,
        topK: 10,
      });
      setData(res);
      setActiveZone(res.top_zones?.[0] || null);
    } catch (err) {
      setError(
        err.response?.data?.error ||
          (lang === "si"
            ? "මාළු බිම් දත්ත ලබා ගැනීමට නොහැකි විය."
            : "Could not load fishing zones.")
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadZones(user.boatType, date);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.homeHarbour, user.boatType]);

  // Draw harbour pin, reachable circle & all PFZ zone markers
  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group || !data) return;

    group.clearLayers();
    const { lat: oLat, lon: oLon, harbour } = data.origin;

    // Boat reachable radius circle
    L.circle([oLat, oLon], {
      radius: data.limits.max_range_km * 1000,
      color: "#0e6bb3",
      weight: 1.5,
      dashArray: "6 6",
      fillColor: "#38bdf8",
      fillOpacity: 0.06,
    }).addTo(group);

    // Harbour origin marker
    L.circleMarker([oLat, oLon], {
      radius: 8,
      fillColor: "#0b4f8c",
      color: "#ffffff",
      weight: 3,
      fillOpacity: 1,
    })
      .bindPopup(`<strong>${harbour}</strong><br/>Origin Harbour`)
      .addTo(group);

    // PFZ zone markers
    (data.map_zones || []).forEach((z) => {
      const marker = L.circleMarker([z.lat, z.lon], {
        radius: 6.5,
        fillColor: zoneColor(z.pfz_level),
        color: "#ffffff",
        weight: 1.5,
        fillOpacity: 0.9,
      });
      marker.bindTooltip(
        `${z.pfz_level} (${z.confidence_pct}%) · ${z.distance_km} km`,
        { direction: "top" }
      );
      marker.on("click", () => {
        setActiveZone(z);
      });
      marker.addTo(group);
    });
  }, [data, subTab]);

  // Draw best navigation route line whenever activeZone changes
  useEffect(() => {
    const map = mapRef.current;
    const routeGroup = routeLayerRef.current;
    if (!map || !routeGroup || !data || !activeZone) return;

    routeGroup.clearLayers();
    const start = [data.origin.lat, data.origin.lon];
    const end = [activeZone.lat, activeZone.lon];
    const color = zoneColor(activeZone.pfz_level);
    const bearing = calcBearing(start[0], start[1], end[0], end[1]);
    const eta = formatEta(activeZone.distance_km, selectedBoat);

    // Dashed best route polyline (direct sea course)
    L.polyline([start, end], {
      color: "#0b4f8c",
      weight: 5,
      opacity: 0.35,
    }).addTo(routeGroup);

    L.polyline([start, end], {
      color: "#0e6bb3",
      weight: 3.5,
      dashArray: "10 8",
      opacity: 0.95,
    }).addTo(routeGroup);

    // Highlighted destination ring
    L.circleMarker(end, {
      radius: 11,
      fillColor: color,
      color: "#ffffff",
      weight: 3,
      fillOpacity: 0.95,
    })
      .bindPopup(
        `<strong>${activeZone.pfz_level} Zone (${activeZone.confidence_pct}%)</strong><br/>` +
          `Distance: ${activeZone.distance_km} km<br/>` +
          `Bearing: ${bearing.deg}° ${bearing.dir}<br/>` +
          `ETA (${selectedBoat}): ${eta}`
      )
      .addTo(routeGroup);

    // Midpoint route label pill
    const midLat = (start[0] + end[0]) / 2;
    const midLon = (start[1] + end[1]) / 2;
    L.marker([midLat, midLon], {
      icon: L.divIcon({
        className: "route-pill-icon",
        html: `<div style="background:#07345e;color:#fff;padding:3px 8px;border-radius:99px;font-size:11px;font-weight:700;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,0.28);border:1.5px solid #fff;">${activeZone.distance_km} km · ${bearing.deg}° ${bearing.dir}</div>`,
        iconSize: [120, 24],
        iconAnchor: [60, 12],
      }),
      interactive: false,
    }).addTo(routeGroup);

    // Smoothly fit map bounds to show full route
    map.fitBounds([start, end], { padding: [48, 48], maxZoom: 11, animate: true });
  }, [activeZone, data, selectedBoat, subTab]);

  const labelText = (level) =>
    level === "High" ? t.pfzHigh : level === "Medium" ? t.pfzMedium : t.pfzLow;

  const activeBearing =
    data && activeZone
      ? calcBearing(data.origin.lat, data.origin.lon, activeZone.lat, activeZone.lon)
      : null;

  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
      <div className="c3-layout">
        {/* Sidebar Navigation (Fixed full-height left on Desktop, Top pills on Mobile) */}
        <aside className={`c3-sidebar ${sidebarOpen ? "open" : ""}`}>
          <div className="drawer-head">{t.navFishing}</div>
          <button
            type="button"
            className={`c3-tab-btn ${subTab === "overview" ? "active" : ""}`}
            onClick={() => {
              setSubTab("overview");
              onSidebarClose?.();
            }}
          >
            <Fish size={17} />
            <span>{lang === "si" ? "මාළු බිම් සහ මාර්ගය" : "Zones & Routes"}</span>
          </button>
          <button
            type="button"
            className={`c3-tab-btn ${subTab === "map" ? "active" : ""}`}
            onClick={() => {
              setSubTab("map");
              onSidebarClose?.();
            }}
          >
            <MapIcon size={17} />
            <span>{lang === "si" ? "සම්පූර්ණ සිතියම" : "Full Map View"}</span>
          </button>
        </aside>

        <div className="c3-main">
          {/* Header Row */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, marginBottom: 12 }}>
            <div>
              <div style={{ fontSize: 12, color: "#52637a", fontWeight: 600 }}>
                {user.homeHarbour.replace(" Fisheries Harbour", "")}
              </div>
              <h2 style={{ fontSize: 20, fontWeight: 800, color: "#071e35" }}>{t.pfzTitle}</h2>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input
                type="date"
                className="input"
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  loadZones(selectedBoat, e.target.value);
                }}
                style={{ minHeight: 40, padding: "6px 10px", fontSize: 13, width: 148 }}
              />
              <button
                className="btn-secondary"
                onClick={() => loadZones(selectedBoat, date)}
                disabled={loading}
                style={{ minHeight: 40 }}
              >
                <RefreshCw size={15} />
              </button>
            </div>
          </div>

          {error && <div className="error-box">{error}</div>}

          {subTab === "map" ? (
            <div className="card" style={{ padding: 12 }}>
              <div
                ref={mapContainerRef}
                style={{
                  width: "100%",
                  height: "70vh",
                  minHeight: 440,
                  borderRadius: 16,
                  overflow: "hidden",
                  border: "1px solid #d8e3ee",
                  zIndex: 1,
                }}
              />
            </div>
          ) : (
            <>
              {/* Summary Pills */}
              {data && (
                <div className="c2-summary-grid" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8, marginBottom: 14 }}>
          <div className="metric-tile" style={{ textAlign: "center", padding: 10 }}>
            <div style={{ fontSize: 11, color: "#52637a", fontWeight: 700 }}>{t.pfzTotal}</div>
            <div style={{ fontSize: 19, fontWeight: 800, color: "#07345e" }}>{data.summary.total_zones}</div>
          </div>
          <div className="metric-tile" style={{ textAlign: "center", padding: 10, background: "#dcfce7", borderColor: "#86efac" }}>
            <div style={{ fontSize: 11, color: "#15803d", fontWeight: 700 }}>{t.pfzHigh}</div>
            <div style={{ fontSize: 19, fontWeight: 800, color: "#15803d" }}>{data.summary.high_zones}</div>
          </div>
          <div className="metric-tile" style={{ textAlign: "center", padding: 10, background: "#fef3c7", borderColor: "#fcd34d" }}>
            <div style={{ fontSize: 11, color: "#b45309", fontWeight: 700 }}>{t.pfzMedium}</div>
            <div style={{ fontSize: 19, fontWeight: 800, color: "#b45309" }}>{data.summary.medium_zones}</div>
          </div>
          <div className="metric-tile" style={{ textAlign: "center", padding: 10, background: "#fee2e2", borderColor: "#fca5a5" }}>
            <div style={{ fontSize: 11, color: "#b91c1c", fontWeight: 700 }}>{t.pfzLow}</div>
            <div style={{ fontSize: 19, fontWeight: 800, color: "#b91c1c" }}>{data.summary.low_zones}</div>
          </div>
        </div>
      )}

      {/* 2-Column Desktop / Stacked Mobile Layout */}
      <div className="c1-dashboard-grid">
        {/* Left: Real Interactive OpenStreetMap (Leaflet) */}
        <div className="card" style={{ padding: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <h3 style={{ fontSize: 15, fontWeight: 800, color: "#07345e" }}>
              {lang === "si" ? "OpenStreetMap මාළු බිම් සහ මාර්ගය" : "OpenStreetMap PFZ & Best Route"}
            </h3>
            {data && (
              <span style={{ fontSize: 11, color: "#52637a", fontWeight: 600 }}>
                ≤ {data.limits.max_range_km} km
              </span>
            )}
          </div>

          <div
            ref={mapContainerRef}
            style={{
              width: "100%",
              height: 390,
              borderRadius: 16,
              overflow: "hidden",
              border: "1px solid #d8e3ee",
              zIndex: 1,
            }}
          />

          {/* Active Best Route Navigation Summary */}
          {activeZone && data && activeBearing && (
            <div style={{ marginTop: 12, padding: 12, borderRadius: 14, background: "#f4f8fc", border: "1px solid #d8e3ee" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                <div style={{ fontWeight: 800, fontSize: 14, color: "#07345e" }}>
                  <Navigation size={14} style={{ verticalAlign: "-2px", marginRight: 5 }} color="#0e6bb3" />
                  {lang === "si" ? "හොඳම ගමන් මාර්ගය" : "Best Sea Route"}
                </div>
                <span style={{ color: zoneColor(activeZone.pfz_level), fontWeight: 800, fontSize: 12 }}>
                  {labelText(activeZone.pfz_level)} · {activeZone.confidence_pct}%
                </span>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, marginTop: 8 }}>
                <div style={{ background: "#fff", borderRadius: 10, padding: "8px 10px", border: "1px solid #e2ebf4" }}>
                  <div style={{ fontSize: 10.5, color: "#52637a", fontWeight: 600 }}>{lang === "si" ? "දුර" : "Distance"}</div>
                  <div style={{ fontSize: 14, fontWeight: 800, color: "#07345e" }}>{activeZone.distance_km} km</div>
                </div>
                <div style={{ background: "#fff", borderRadius: 10, padding: "8px 10px", border: "1px solid #e2ebf4" }}>
                  <div style={{ fontSize: 10.5, color: "#52637a", fontWeight: 600 }}>{lang === "si" ? "දිශාව" : "Heading"}</div>
                  <div style={{ fontSize: 14, fontWeight: 800, color: "#07345e" }}>{activeBearing.deg}° {activeBearing.dir}</div>
                </div>
                <div style={{ background: "#fff", borderRadius: 10, padding: "8px 10px", border: "1px solid #e2ebf4" }}>
                  <div style={{ fontSize: 10.5, color: "#52637a", fontWeight: 600 }}><Clock size={10} /> ETA ({selectedBoat})</div>
                  <div style={{ fontSize: 14, fontWeight: 800, color: "#0e6bb3" }}>{formatEta(activeZone.distance_km, selectedBoat)}</div>
                </div>
              </div>

              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", fontSize: 12, color: "#334155", marginTop: 8 }}>
                <span><MapPin size={12} /> {activeZone.lat.toFixed(3)}°N, {activeZone.lon.toFixed(3)}°E</span>
                <span><Waves size={12} /> {activeZone.depth_m} m</span>
                <span><Thermometer size={12} /> {activeZone.sst_c}°C</span>
                <span><Droplets size={12} /> {activeZone.chl_mg_m3} mg/m³</span>
              </div>

              <a
                href={`https://www.google.com/maps/dir/?api=1&origin=${data.origin.lat},${data.origin.lon}&destination=${activeZone.lat},${activeZone.lon}`}
                target="_blank"
                rel="noreferrer"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  marginTop: 9,
                  fontSize: 12.5,
                  fontWeight: 700,
                  color: "#0e6bb3",
                  textDecoration: "none",
                }}
              >
                {lang === "si" ? "Google Maps මාර්ගය විවෘත කරන්න" : "Open Directions in Google Maps"}
                <ExternalLink size={12} />
              </a>
            </div>
          )}
        </div>

        {/* Right: Top Recommended Fishing Grounds List */}
        <div className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <h3 style={{ fontSize: 16, fontWeight: 800, color: "#07345e" }}>
              <Fish size={17} style={{ verticalAlign: "-3px", marginRight: 6 }} color="#0e6bb3" />
              {t.pfzTopZones}
            </h3>
            <span style={{ fontSize: 11, color: "#52637a", fontWeight: 600 }}>XGBoost · t+1d</span>
          </div>

          {loading ? (
            <p style={{ fontSize: 13, color: "#52637a" }}>{t.checking}</p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 500, overflowY: "auto" }}>
              {(data?.top_zones || []).map((z, idx) => {
                const isSel = activeZone && activeZone.lat === z.lat && activeZone.lon === z.lon;
                const b = data?.origin ? calcBearing(data.origin.lat, data.origin.lon, z.lat, z.lon) : null;
                return (
                  <button
                    type="button"
                    key={idx}
                    onClick={() => setActiveZone(z)}
                    style={{
                      textAlign: "left",
                      width: "100%",
                      border: "1.5px solid",
                      borderColor: isSel ? "#0e6bb3" : "#e2ebf4",
                      background: isSel ? "#e7f3ff" : "#f8fbfe",
                      borderRadius: 14,
                      padding: "10px 12px",
                      cursor: "pointer",
                      fontFamily: "inherit",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span style={{ fontWeight: 800, fontSize: 13, color: "#07345e" }}>
                        #{idx + 1} · {z.lat.toFixed(3)}°N, {z.lon.toFixed(3)}°E
                      </span>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 800,
                          color: "#fff",
                          background: zoneColor(z.pfz_level),
                          padding: "3px 8px",
                          borderRadius: 99,
                        }}
                      >
                        {labelText(z.pfz_level)} {z.confidence_pct}%
                      </span>
                    </div>
                    <div style={{ display: "flex", gap: 12, fontSize: 11.5, color: "#52637a", marginTop: 5, flexWrap: "wrap" }}>
                      <span><Compass size={11} /> {z.distance_km} km {b ? `(${b.deg}° ${b.dir})` : ""}</span>
                      <span>ETA {formatEta(z.distance_km, selectedBoat)}</span>
                      <span>{z.depth_m} m</span>
                      <span>Chl {z.chl_mg_m3}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
            </>
          )}
        </div>
      </div>
    </motion.div>
  );
}
