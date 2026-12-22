import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  Award,
  Clock,
  Edit3,
  ExternalLink,
  Map as MapIcon,
  Navigation,
  Scale,
  Search,
  Snowflake,
  Store,
  Tag,
  TrendingUp,
  Truck,
  X,
} from "lucide-react";
import { FreshnessTab, PriceTrendTab, SourceTag } from "./MarketInsights";

/**
 * Component 3 — Perishability-Aware Fish Market Value Forecasting (Navod)
 * 3-Tab Sidebar Layout:
 *   1) best   -> Catch Details Popup + Route Map + Clear Profit Breakdown + 5-Market Ranking
 *   2) map    -> Full-width OpenStreetMap showing ONLY the 5 fish markets & Home Harbour
 *   3) prices -> Today's Wholesale Market Prices (all 12 species x 5 markets)
 */

const SPECIES_LIST = [
  "Kelawalla", "Thora", "Thalapath", "Balaya", "Paraw", "Hurulla",
  "Salaya", "Kumbala", "Mora", "Mullet", "Prawns", "Thilapia",
];

const STORAGE_MODES = [
  { code: "Proper_Crushed_Ice_0C", en: "Crushed Ice (0°C)", si: "හොඳ අයිස් (0°C)" },
  { code: "Chilled_Storage_5C", en: "Chilled Storage (5°C)", si: "සිසිල් ගබඩාව (5°C)" },
  { code: "Poor_Icing_10C", en: "Poor Icing (10°C)", si: "අඩු අයිස් (10°C)" },
  { code: "Warm_Display_15C", en: "Warm Display (15°C)", si: "මඳ උණුසුම් (15°C)" },
  { code: "Ambient_Shade_25C", en: "No Ice — Shade (25°C)", si: "අයිස් නැතිව — සෙවණ (25°C)" },
  { code: "Ambient_Tropical_30C", en: "No Ice — Heat (30°C)", si: "අයිස් නැතිව — අව්ව (30°C)" },
];

const MARKET_FALLBACK_COORDS = {
  MKT_PEL: { lat: 6.9602, lon: 79.8832 },
  MKT_NEG: { lat: 7.2078, lon: 79.8301 },
  MKT_BER: { lat: 6.4716, lon: 79.9822 },
  MKT_GAL: { lat: 6.0294, lon: 80.2289 },
  MKT_TRI: { lat: 8.5731, lon: 81.2335 },
};

function shortMarketName(name = "") {
  return name.replace(" Fishery Harbour Market", "").replace(" Central Fish Market", "").replace(" Fish Market", "");
}

function gradeMeta(grade, lang) {
  switch (grade) {
    case "A_Good_Fresh":
      return { color: "#16a34a", bg: "#dcfce7", label: lang === "si" ? "A — ඉතා නැවුම්" : "Grade A — Fresh" };
    case "B_Neutral":
      return { color: "#d97706", bg: "#fef3c7", label: lang === "si" ? "B — සාමාන්‍යයි" : "Grade B — Good" };
    case "C_Acceptable_Discount":
      return { color: "#ea580c", bg: "#ffedd5", label: lang === "si" ? "C — වට්ටම් මිල" : "Grade C — Discount" };
    default:
      return { color: "#dc2626", bg: "#fee2e2", label: lang === "si" ? "නරක් වී ඇත" : "Spoiled / Rejected" };
  }
}

// Freely licensed photos (Wikimedia Commons), served from web_app/public/markets
export const MARKET_PHOTOS = {
  MKT_GAL: { src: "/markets/galle.jpg", credit: "Dudva · CC0 · Wikimedia Commons" },
  MKT_NEG: { src: "/markets/negombo.jpg", credit: "Peter van der Sluijs · CC BY-SA 3.0 · Wikimedia Commons" },
  MKT_PEL: {
    src: "/markets/colombo.jpg",
    credit: "McKay Savage · CC BY 2.0 · Wikimedia Commons",
    note: { si: "කොළඹ වරාය මාළු වෙළඳපොළ ප්‍රදේශය", en: "Colombo harbour fish market area" },
  },
  MKT_BER: { src: "/markets/sample.jpg", credit: "Dudva · CC0 · Wikimedia Commons", note: { si: "නියැදි ඡායාරූපයකි", en: "Sample photo" } },
  MKT_TRI: { src: "/markets/sample.jpg", credit: "Dudva · CC0 · Wikimedia Commons", note: { si: "නියැදි ඡායාරූපයකි", en: "Sample photo" } },
};

// Curved path between two points, so routes read as journeys rather than straight lines
function arcPoints(a, b, bend = 0.22, n = 48) {
  const [lat1, lon1] = a;
  const [lat2, lon2] = b;
  const mx = (lat1 + lat2) / 2;
  const my = (lon1 + lon2) / 2;
  const dx = lat2 - lat1;
  const dy = lon2 - lon1;
  const cx = mx - dy * bend;
  const cy = my + dx * bend;
  const pts = [];
  for (let i = 0; i <= n; i += 1) {
    const t = i / n;
    pts.push([(1 - t) * (1 - t) * lat1 + 2 * (1 - t) * t * cx + t * t * lat2, (1 - t) * (1 - t) * lon1 + 2 * (1 - t) * t * cy + t * t * lon2]);
  }
  return pts;
}

function pulseIcon(color, size = 16, ring = true) {
  return L.divIcon({
    className: "c3-pulse-pin",
    html: `${ring ? `<span class="c3-pulse-ring" style="border-color:${color}"></span>` : ""}<span class="c3-pulse-dot" style="background:${color};width:${size}px;height:${size}px"></span>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

// Round badge with an emoji (fish at the market, fisher at the harbour) and a pulse ring
function emojiPin(emoji, color, badge = "") {
  return L.divIcon({
    className: "c3-emoji-pin",
    html: `<span class="c3-pulse-ring" style="border-color:${color}"></span><span class="c3-emoji-face" style="border-color:${color}">${emoji}${badge ? `<i>${badge}</i>` : ""}</span>`,
    iconSize: [38, 38],
    iconAnchor: [19, 19],
  });
}

function kmBetween(a, b) {
  const R = 6371;
  const toR = (d) => (d * Math.PI) / 180;
  const dLat = toR(b[0] - a[0]);
  const dLon = toR(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a[0])) * Math.cos(toR(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h)) * 1.25;
}

function PureMarketsMap({ pricesData, lang }) {
  const si = lang === "si";
  const ref = useRef(null);
  const mapRef = useRef(null);
  const [species, setSpecies] = useState("Kelawalla");

  useEffect(() => {
    if (!ref.current || mapRef.current) return;
    const map = L.map(ref.current, { center: [7.2, 80.5], zoom: 7, zoomControl: true });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
      maxZoom: 15,
      minZoom: 6,
      className: "og-dark-tiles",
    }).addTo(map);
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  const row = (pricesData?.rows || []).find((r) => r.species === species);
  const prices = row?.prices || {};
  const vals = Object.values(prices);
  const top = vals.length ? Math.max(...vals) : null;

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !pricesData) return;

    const group = L.layerGroup().addTo(map);
    const bounds = [];
    const origin = pricesData.origin_coords ? [pricesData.origin_coords.lat, pricesData.origin_coords.lon] : null;

    (pricesData.markets || []).forEach((m) => {
      const pos = [m.lat, m.lon];
      bounds.push(pos);
      const price = prices[m.market_id];
      const isTop = price != null && price === top;
      const live = row?.sources?.[m.market_id] === "live";
      const photo = MARKET_PHOTOS[m.market_id];
      if (origin) {
        const km = kmBetween(origin, pos);
        L.polyline(arcPoints(origin, pos), {
          color: isTop ? "#fbbf24" : "#7dd3fc",
          weight: isTop ? 3.5 : 2,
          opacity: isTop ? 0.95 : 0.6,
          dashArray: "8 10",
          className: "c3-route-flow",
        }).addTo(group);
        if (isTop) {
          const mid = arcPoints(origin, pos)[24];
          L.marker(mid, {
            interactive: false,
            icon: L.divIcon({ className: "c3-km-pill", html: `<div>${Math.round(km)} km</div>`, iconSize: [60, 22], iconAnchor: [30, 11] }),
          }).addTo(group);
        }
      }
      L.marker(pos, {
        zIndexOffset: isTop ? 800 : 400,
        icon: L.divIcon({
          className: "c3-mkt-pin",
          html: `<div class="c3-mkt-card${isTop ? " top" : ""}">
              <span class="c3-mkt-photo" style="background-image:url(${photo?.src || ""})"></span>
              <span class="c3-mkt-text"><b>${isTop ? "👑 " : ""}${shortMarketName(m.market_name)}</b>
              <em>${price != null ? `Rs ${Math.round(price).toLocaleString()}` : "—"}${live ? ' <i class="c3-cell-dot live"></i>' : ""}</em></span>
            </div>${isTop ? '<span class="c3-pulse-ring gold"></span>' : ""}`,
          iconSize: [150, 46],
          iconAnchor: [23, 23],
        }),
      })
        .bindPopup(
          `<div class="c3-popup">
            ${photo ? `<img src="${photo.src}" alt="" />` : ""}
            <b>${m.market_name}</b><br/>${m.district}<br/>
            ${species}: <b>${price != null ? `Rs ${Math.round(price).toLocaleString()}/kg` : "—"}</b> ${live ? (si ? "(සජීවී · HARTI)" : "(live · HARTI)") : si ? "(2023–24)" : "(2023–24)"}<br/>
            <a href="https://www.google.com/maps/dir/?api=1${origin ? `&origin=${origin[0]},${origin[1]}` : ""}&destination=${m.lat},${m.lon}" target="_blank" rel="noreferrer">${
              si ? "Google Maps මාර්ගය" : "Directions in Google Maps"
            }</a>
            ${photo ? `<div class="c3-credit">📷 ${photo.credit}</div>` : ""}
          </div>`,
          { maxWidth: 260 }
        )
        .addTo(group);
    });

    if (origin) {
      bounds.push(origin);
      L.marker(origin, { icon: pulseIcon("#38bdf8", 16), zIndexOffset: 900 })
        .bindTooltip(`⚓ ${pricesData.origin_harbour.replace(" Fisheries Harbour", "")}`, { direction: "top", permanent: true, className: "c3-harbour-tip" })
        .addTo(group);
    }

    if (bounds.length > 1) map.fitBounds(bounds, { padding: [60, 60], maxZoom: 10 });
    return () => group.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pricesData, lang, species]);

  return (
    <div className="card" style={{ padding: 12 }}>
      <div className="c3-map-head">
        <div>
          <h2 className="c3-card-title" style={{ fontSize: 17 }}>
            {si ? "වෙළඳපොළ සිතියම" : "Markets Map"}
          </h2>
          <div className="c3-card-sub" style={{ marginBottom: 0 }}>
            {si ? "ඔබේ වරායේ සිට වෙළඳපොළවල් 5ට · 👑 = තෝරාගත් මාළුවට ඉහළම මිල" : "From your harbour to 5 markets · 👑 = highest price for the chosen fish"}
          </div>
        </div>
        <select className="c3-species-select" value={species} onChange={(e) => setSpecies(e.target.value)} aria-label={si ? "මාළු වර්ගය" : "Fish"}>
          {(pricesData?.rows || []).map((r) => (
            <option key={r.species} value={r.species}>
              {r.species}
              {r.is_live ? " ●" : ""}
            </option>
          ))}
        </select>
      </div>
      <div className="c3-map-wrap">
        <div ref={ref} className="c3-markets-map" />
        {top != null && (
          <div className="c3-map-rank">
            {(pricesData?.markets || [])
              .filter((m) => prices[m.market_id] != null)
              .sort((a, b) => prices[b.market_id] - prices[a.market_id])
              .map((m, i) => (
                <div key={m.market_id} className="c3-map-rank-row">
                  <span>{i + 1}</span>
                  <b>{shortMarketName(m.market_name)}</b>
                  <div className="c3-map-rank-bar">
                    <i style={{ width: `${(prices[m.market_id] / top) * 100}%`, background: i === 0 ? "#fbbf24" : "#38bdf8" }} />
                  </div>
                  <em>Rs {Math.round(prices[m.market_id]).toLocaleString()}</em>
                </div>
              ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default function MarketValueScreen({
  user,
  lang,
  t,
  predictMarketValue,
  fetchTodayPrices,
  sidebarOpen = false,
  onSidebarClose,
}) {
  const [subTab, setSubTab] = useState("best"); // best | fresh | trend | map | prices
  const si = lang === "si";
  const openDetails = () => {
    if (!["best", "fresh", "trend"].includes(subTab)) setSubTab("best");
    setShowModal(true);
  };
  const [showModal, setShowModal] = useState(true);
  const [species, setSpecies] = useState("Kelawalla");
  const [catchWeightKg, setCatchWeightKg] = useState(120);
  const [storageMode, setStorageMode] = useState("Proper_Crushed_Ice_0C");
  const [hoursSinceLanding, setHoursSinceLanding] = useState(8);
  const [result, setResult] = useState(null);
  const [selectedMktId, setSelectedMktId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // Today's prices state (used by 'map' & 'prices' tabs)
  const [pricesData, setPricesData] = useState(null);
  const [pricesLoading, setPricesLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  const mapContainerRef = useRef(null);
  const mapRef = useRef(null);
  const layerGroupRef = useRef(null);

  const loadPrices = async () => {
    if (pricesLoading) return;
    setPricesLoading(true);
    try {
      const data = await fetchTodayPrices(user.homeHarbour);
      setPricesData(data);
    } catch {
      // ignore non-blocking
    } finally {
      setPricesLoading(false);
    }
  };

  useEffect(() => {
    if ((subTab === "map" || subTab === "prices") && !pricesData) {
      loadPrices();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subTab]);

  const calculate = async (e) => {
    if (e) e.preventDefault();
    setLoading(true);
    setError("");
    try {
      const payload = {
        species,
        catchWeightKg: Number(catchWeightKg) || 100,
        storageMode,
        hoursSinceLanding: Number(hoursSinceLanding),
        harbourName: user.homeHarbour,
      };
      const data = await predictMarketValue(payload);
      setResult(data);
      setSelectedMktId(data.best_market?.market_id || null);
      setShowModal(false);
    } catch (err) {
      setError(
        err.response?.data?.error ||
          (lang === "si" ? "වෙළඳපොළ අනාවැකිය ලබා ගත නොහැක." : "Could not calculate market value.")
      );
    } finally {
      setLoading(false);
    }
  };

  const activeMkt = result
    ? (result.markets_ranked || []).find((m) => m.market_id === selectedMktId) ||
      result.best_market
    : null;

  // Initialize Leaflet OpenStreetMap for Best Market route
  useEffect(() => {
    if (subTab !== "best" || !result || showModal || !mapContainerRef.current) return;
    if (mapRef.current) return;

    const map = L.map(mapContainerRef.current, {
      center: [6.8, 80.3],
      zoom: 7,
      zoomControl: true,
    });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
      maxZoom: 15,
      minZoom: 6,
    }).addTo(map);
    layerGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, [subTab, result, showModal]);

  // Draw Harbour -> Best/Selected Market route & all 5 market pins
  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (subTab !== "best" || !map || !group || !result || !activeMkt) return;

    group.clearLayers();
    const mktCoord = (m) =>
      m.lat && m.lon
        ? [m.lat, m.lon]
        : [
            MARKET_FALLBACK_COORDS[m.market_id]?.lat ?? 6.9602,
            MARKET_FALLBACK_COORDS[m.market_id]?.lon ?? 79.8832,
          ];

    const origin = result.origin_coords
      ? [result.origin_coords.lat, result.origin_coords.lon]
      : [6.0316, 80.23];
    const dest = mktCoord(activeMkt);

    (result.markets_ranked || []).forEach((m, idx) => {
      const pos = mktCoord(m);
      const isActive = m.market_id === activeMkt.market_id;
      const col = m.net_profit_lkr < 0 ? "#dc2626" : idx === 0 ? "#16a34a" : "#0e6bb3";
      const marker = L.circleMarker(pos, {
        radius: isActive ? 10 : 6.5,
        fillColor: col,
        color: "#ffffff",
        weight: isActive ? 3 : 1.5,
        fillOpacity: 0.95,
      });
      marker.bindTooltip(`#${idx + 1} ${shortMarketName(m.market_name)} (${m.distance_km} km)`, {
        direction: "top",
      });
      marker.on("click", () => setSelectedMktId(m.market_id));
      marker.addTo(group);
    });

    L.circleMarker(origin, {
      radius: 8,
      fillColor: "#0b4f8c",
      color: "#ffffff",
      weight: 3,
      fillOpacity: 1,
    })
      .bindPopup(`<strong>${result.origin_harbour}</strong><br/>Start Harbour`)
      .addTo(group);

    const arc = arcPoints(origin, dest);
    const routeCol = activeMkt.net_profit_lkr < 0 ? "#dc2626" : "#0ea5a4";
    L.polyline(arc, { color: routeCol, weight: 7, opacity: 0.18 }).addTo(group);
    L.polyline(arc, {
      color: routeCol,
      weight: 3.5,
      dashArray: "10 9",
      opacity: 0.95,
      className: "c3-route-flow",
    }).addTo(group);
    L.marker(dest, { icon: emojiPin("🐟", routeCol), interactive: false, zIndexOffset: 800 }).addTo(group);
    L.marker(origin, { icon: emojiPin("🧑‍🦱", "#0b4f8c", "🎣"), interactive: false, zIndexOffset: 800 }).addTo(group);

    const mid = arc[Math.floor(arc.length / 2)];
    L.marker(mid, {
      icon: L.divIcon({
        className: "mkt-route-pill",
        html: `<div style="background:#07345e;color:#fff;padding:3px 9px;border-radius:99px;font-size:11px;font-weight:700;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,0.28);border:1.5px solid #fff;">${activeMkt.distance_km} km</div>`,
        iconSize: [74, 24],
        iconAnchor: [37, 12],
      }),
      interactive: false,
    }).addTo(group);

    const dist = Math.hypot(origin[0] - dest[0], origin[1] - dest[1]);
    if (dist < 0.02) {
      map.setView(origin, 11, { animate: true });
    } else {
      map.fitBounds([origin, dest], { padding: [48, 48], maxZoom: 11, animate: true });
    }
  }, [subTab, result, activeMkt]);

  const gMeta = result ? gradeMeta(result.perishability.quality_grade, lang) : null;
  const freshPct = result?.perishability?.freshness_pct ?? 0;

  const activeOrigin = result?.origin_coords || { lat: 6.0316, lon: 80.23 };
  const activeDest = activeMkt
    ? activeMkt.lat && activeMkt.lon
      ? { lat: activeMkt.lat, lon: activeMkt.lon }
      : MARKET_FALLBACK_COORDS[activeMkt.market_id] || { lat: 6.9602, lon: 79.8832 }
    : null;

  const filteredRows = (pricesData?.rows || []).filter((r) =>
    r.species.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
      <div className="c3-layout">
        {/* Sidebar Navigation (Left on Desktop, Top pills on Mobile) */}
        <aside className={`c3-sidebar ${sidebarOpen ? "open" : ""}`}>
          <div className="drawer-head">{t.navMarket}</div>
          <button
            type="button"
            className={`c3-tab-btn ${subTab === "best" ? "active" : ""}`}
            onClick={() => {
              setSubTab("best");
              onSidebarClose?.();
            }}
          >
            <Award size={17} />
            <span>{lang === "si" ? "හොඳම වෙළඳපොළ" : "Best Market"}</span>
          </button>
          <button
            type="button"
            className={`c3-tab-btn ${subTab === "fresh" ? "active" : ""}`}
            onClick={() => {
              setSubTab("fresh");
              onSidebarClose?.();
            }}
          >
            <Snowflake size={17} />
            <span>{lang === "si" ? "නැවුම් බව" : "Freshness"}</span>
          </button>
          <button
            type="button"
            className={`c3-tab-btn ${subTab === "trend" ? "active" : ""}`}
            onClick={() => {
              setSubTab("trend");
              onSidebarClose?.();
            }}
          >
            <TrendingUp size={17} />
            <span>{lang === "si" ? "මිල ප්‍රවණතාව" : "Price Trend"}</span>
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
            <span>{lang === "si" ? "වෙළඳපොළ සිතියම" : "Markets Map"}</span>
          </button>
          <button
            type="button"
            className={`c3-tab-btn ${subTab === "prices" ? "active" : ""}`}
            onClick={() => {
              setSubTab("prices");
              onSidebarClose?.();
            }}
          >
            <Tag size={17} />
            <span>{lang === "si" ? "අද මිල ගණන්" : "Today's Prices"}</span>
          </button>
          <div className="og-ai-note">
            {(lang === "si") ? "AI මගින් වැරදි සිදුවිය හැක. වැදගත් තොරතුරු දෙවරක් පරීක්ෂා කරන්න." : "AI can make mistakes. Double-check important information."}
          </div>
        </aside>

        {/* Main Content Panel */}
        <div className="c3-main">
          {/* TAB 1: BEST MARKET (Popup + Route Map + Breakdown) */}
          {subTab === "best" && (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
                <div>
                  <div style={{ fontSize: 12, color: "#52637a", fontWeight: 600 }}>
                    {species} · {catchWeightKg} kg · {hoursSinceLanding}h
                  </div>
                  <h2 style={{ fontSize: 20, fontWeight: 800, color: "#071e35" }}>{t.mktTitle}</h2>
                </div>
                <button className="btn-secondary" onClick={() => setShowModal(true)}>
                  <Edit3 size={15} />
                  {lang === "si" ? "විස්තර වෙනස් කරන්න" : "Edit Catch Details"}
                </button>
              </div>

              {error && <div className="error-box">{error}</div>}

              {!result && !showModal && (
                <div className="card" style={{ textAlign: "center", padding: 36 }}>
                  <Store size={38} color="#0e6bb3" style={{ margin: "0 auto 10px" }} />
                  <p style={{ fontSize: 14, color: "#52637a", marginBottom: 14 }}>
                    {lang === "si"
                      ? "හොඳම වෙළඳපොළ සොයා ගැනීමට ඔබගේ අස්වැන්න විස්තර ඇතුළත් කරන්න."
                      : "Enter your catch details to find the most profitable market."}
                  </p>
                  <button className="btn-primary" style={{ maxWidth: 280 }} onClick={() => setShowModal(true)}>
                    <TrendingUp size={17} />
                    {lang === "si" ? "විස්තර ඇතුළත් කරන්න" : "Enter Catch Details"}
                  </button>
                </div>
              )}

              {result && activeMkt && (
                <>
                  <div className="c1-dashboard-grid" style={{ alignItems: "stretch" }}>
                    <div className="c1-col-left" style={{ display: "flex", flexDirection: "column" }}>
                      <div className="card" style={{ padding: 14, marginBottom: 0, flex: 1, display: "flex", flexDirection: "column" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                          <span style={{ fontSize: 15, fontWeight: 800, color: "#07345e" }}>
                            <Navigation size={15} style={{ verticalAlign: "-2px", marginRight: 5 }} color="#0e6bb3" />
                            {lang === "si" ? "හොඳම වෙළඳපොළ මාර්ගය" : "Route to Best Market"}
                          </span>
                          <span style={{ fontSize: 12, fontWeight: 700, color: "#0e6bb3" }}>
                            {activeMkt.distance_km} km
                          </span>
                        </div>

                        <div
                          ref={mapContainerRef}
                          style={{
                            width: "100%",
                            height: 360,
                            minHeight: 300,
                            flex: 1,
                            borderRadius: 16,
                            overflow: "hidden",
                            border: "1px solid #d8e3ee",
                            zIndex: 1,
                          }}
                        />

                        {activeDest && (
                          <a
                            href={`https://www.google.com/maps/dir/?api=1&origin=${activeOrigin.lat},${activeOrigin.lon}&destination=${activeDest.lat},${activeDest.lon}`}
                            target="_blank"
                            rel="noreferrer"
                            className="btn-primary"
                            style={{ marginTop: 12, textDecoration: "none" }}
                          >
                            <Navigation size={17} />
                            {lang === "si" ? "Google Maps මාර්ගය විවෘත කරන්න" : "Open Directions in Google Maps"}
                            <ExternalLink size={15} />
                          </a>
                        )}
                      </div>
                    </div>

                    <div className="c1-col-right" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                      {(() => {
                        const isBest = activeMkt.market_id === result.best_market.market_id;
                        const isSpoiled = result.perishability.quality_grade === "Spoiled_Rejected";
                        const isLoss = activeMkt.net_profit_lkr < 0;
                        const bgGrad = isSpoiled
                          ? "linear-gradient(135deg, #991b1b 0%, #dc2626 100%)"
                          : isLoss
                          ? "linear-gradient(135deg, #9a3412 0%, #ea580c 100%)"
                          : "linear-gradient(135deg, #0b4f8c 0%, #0ea5a4 100%)";
                        const absVal = Math.abs(Number(activeMkt.net_profit_lkr)).toLocaleString();
                        return (
                          <>
                          <motion.div
                            key={`${activeMkt.market_id}-${activeMkt.net_profit_lkr}`}
                            className="c3-mkt-merged"
                            initial={{ scale: 0.97, opacity: 0.9 }}
                            animate={{ scale: 1, opacity: 1 }}
                          >
                            {MARKET_PHOTOS[activeMkt.market_id] && (
                              <div className="c3-mkt-merged-photo">
                                <img src={MARKET_PHOTOS[activeMkt.market_id].src} alt={activeMkt.market_name} />
                                <div className="c3-mkt-merged-credit">📷 {MARKET_PHOTOS[activeMkt.market_id].credit}</div>
                              </div>
                            )}
                            <div className="c3-mkt-merged-body" style={{ background: bgGrad }}>
                              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                <span className="c3-mkt-merged-kicker">
                                  <Award size={15} />
                                  {isSpoiled
                                    ? lang === "si" ? "නරක් වී ඇත — විකුණන්න එපා" : "Spoiled — Do Not Sell"
                                    : isLoss
                                    ? lang === "si" ? "පාඩුදායකයි" : "Net Loss Warning"
                                    : isBest
                                    ? t.mktBestMarket
                                    : lang === "si" ? "තෝරාගත් වෙළඳපොළ" : "Selected Market"}
                                </span>
                                <span className="c3-mkt-merged-km">{activeMkt.distance_km} km</span>
                              </div>
                              <div className="c3-mkt-merged-name">{activeMkt.market_name}</div>
                              <div className="c3-mkt-merged-district">
                                {activeMkt.district}
                                {MARKET_PHOTOS[activeMkt.market_id]?.note ? ` · ${MARKET_PHOTOS[activeMkt.market_id].note[lang === "si" ? "si" : "en"]}` : ""}
                              </div>
                              <div className="c3-mkt-merged-value">{isLoss ? `− Rs ${absVal}` : `Rs ${absVal}`}</div>
                              <div className="c3-mkt-merged-label">
                                {isLoss
                                  ? lang === "si" ? "ඇස්තමේන්තුගත පාඩුව" : "Estimated Loss"
                                  : lang === "si" ? "අතට ලැබෙන ශුද්ධ ලාභය" : "Take-Home Net Profit"}
                              </div>
                            </div>
                          </motion.div>
                          </>
                        );
                      })()}

                      <div className="card" style={{ padding: 14, marginBottom: 0 }}>
                        <h3 style={{ fontSize: 14, fontWeight: 800, color: "#07345e", marginBottom: 8 }}>
                          {lang === "si" ? "ලාභ ගණනය — පැහැදිලි විස්තරය" : "Clear Profit Breakdown"}
                        </h3>
                        <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
                          <div style={{ display: "flex", justifyContent: "space-between", color: "#334155" }}>
                            <span>{lang === "si" ? "තොග මිල (1 kg)" : "Wholesale Price (1 kg)"}</span>
                            <b>Rs {Number(activeMkt.predicted_price_lkr_per_kg).toLocaleString()}</b>
                          </div>
                          <div style={{ marginTop: -2 }}>
                            {activeMkt.live_price ? (
                              <SourceTag kind="live" si={si}>
                                HARTI {activeMkt.live_price.location} · {activeMkt.live_price.week}
                              </SourceTag>
                            ) : (
                              <SourceTag kind="history" si={si}>
                                {si ? "2023–24 එම මාසයේ මිල" : "same month, 2023–24"}
                              </SourceTag>
                            )}
                          </div>
                          <div style={{ display: "flex", justifyContent: "space-between", color: "#334155" }}>
                            <span>{lang === "si" ? "ගුණාත්මක ගුණකය" : "Quality Factor"}</span>
                            <b>× {result.perishability.price_multiplier.toFixed(2)} (Rs {Number(activeMkt.effective_price_lkr_per_kg).toLocaleString()}/kg)</b>
                          </div>
                          <div style={{ display: "flex", justifyContent: "space-between", color: "#15803d", fontWeight: 700, paddingTop: 4, borderTop: "1px dashed #d8e3ee" }}>
                            <span>{lang === "si" ? `විකුණුම් වටිනාකම (${result.catch_weight_kg} kg)` : `Gross Value (${result.catch_weight_kg} kg)`}</span>
                            <span>+ Rs {Number(activeMkt.gross_value_lkr).toLocaleString()}</span>
                          </div>
                          <div style={{ display: "flex", justifyContent: "space-between", color: "#b91c1c" }}>
                            <span>{lang === "si" ? `ප්‍රවාහන / ඉන්ධන (${activeMkt.distance_km} km)` : `Transport & Fuel (${activeMkt.distance_km} km)`}</span>
                            <span>− Rs {Number(activeMkt.transport_cost_lkr).toLocaleString()}</span>
                          </div>
                          <div style={{ display: "flex", justifyContent: "space-between", color: "#b91c1c" }}>
                            <span>{lang === "si" ? "වෙළඳපොළ ගාස්තු" : "Market Fee"}</span>
                            <span>− Rs {Number(activeMkt.market_fee_lkr).toLocaleString()}</span>
                          </div>
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              fontSize: 15,
                              fontWeight: 800,
                              paddingTop: 6,
                              borderTop: "2px solid #cbd5e1",
                              color: activeMkt.net_profit_lkr < 0 ? "#dc2626" : "#15803d",
                            }}
                          >
                            <span>{activeMkt.net_profit_lkr < 0 ? (lang === "si" ? "ශුද්ධ පාඩුව" : "Net Loss") : (lang === "si" ? "ශුද්ධ ලාභය" : "Net Profit")}</span>
                            <span>
                              {activeMkt.net_profit_lkr < 0
                                ? `− Rs ${Math.abs(Number(activeMkt.net_profit_lkr)).toLocaleString()}`
                                : `Rs ${Number(activeMkt.net_profit_lkr).toLocaleString()}`}
                            </span>
                          </div>
                        </div>
                      </div>

                      {gMeta && (
                        <div className="card" style={{ padding: 14, marginBottom: 0 }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                            <span style={{ fontSize: 13.5, fontWeight: 800, color: "#07345e" }}>
                              {t.mktFreshness}: <b style={{ color: gMeta.color }}>{freshPct}%</b>
                            </span>
                            <span style={{ background: gMeta.bg, color: gMeta.color, fontSize: 11, fontWeight: 800, padding: "3px 9px", borderRadius: 99 }}>
                              {gMeta.label}
                            </span>
                          </div>
                          <div className="prob-track" style={{ height: 10 }}>
                            <motion.div
                              className="prob-fill"
                              initial={{ width: 0 }}
                              animate={{ width: `${freshPct}%` }}
                              transition={{ duration: 0.6 }}
                              style={{ background: gMeta.color }}
                            />
                          </div>
                          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "#52637a", marginTop: 6 }}>
                            <span>{lang === "si" ? "ඉතිරි කාලය" : "Safe life left"}: <b>{result.perishability.remaining_safe_hours} h</b></span>
                            <span>{lang === "si" ? "උපරිම" : "Max"}: <b>{result.perishability.max_shelf_life_hours} h</b></span>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="card" style={{ marginTop: 16 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                      <h3 style={{ fontSize: 15, fontWeight: 800, color: "#07345e" }}>
                        <Store size={16} style={{ verticalAlign: "-3px", marginRight: 6 }} color="#0e6bb3" />
                        {t.mktCompare}
                      </h3>
                      <span style={{ fontSize: 11, color: "#52637a", fontWeight: 600 }}>
                        {lang === "si" ? "මාර්ගය බැලීමට ක්ලික් කරන්න" : "Tap to view route"}
                      </span>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(195px, 1fr))", gap: 9 }}>
                      {(result.markets_ranked || []).map((m, idx) => {
                        const isLoss = m.net_profit_lkr < 0;
                        const isSelected = m.market_id === activeMkt.market_id;
                        const absVal = Math.abs(Number(m.net_profit_lkr)).toLocaleString();
                        return (
                          <button
                            type="button"
                            key={m.market_id}
                            onClick={() => setSelectedMktId(m.market_id)}
                            style={{
                              textAlign: "left",
                              fontFamily: "inherit",
                              cursor: "pointer",
                              borderRadius: 14,
                              padding: "11px 12px",
                              border: "2px solid",
                              borderColor: isSelected ? "#0e6bb3" : isLoss ? "#fca5a5" : idx === 0 ? "#0ea5a4" : "#e2ebf4",
                              background: isSelected ? "#e7f3ff" : isLoss ? "#fef2f2" : idx === 0 ? "#ecfdf5" : "#f8fbfe",
                            }}
                          >
                            <div style={{ fontWeight: 800, fontSize: 13, color: "#07345e" }}>
                              #{idx + 1} · {shortMarketName(m.market_name)}
                            </div>
                            <div style={{ fontWeight: 800, fontSize: 15, marginTop: 3, color: isLoss ? "#dc2626" : idx === 0 ? "#15803d" : "#0b4f8c" }}>
                              {isLoss ? `− Rs ${absVal}` : `Rs ${absVal}`}
                            </div>
                            <div style={{ fontSize: 11, color: "#52637a", marginTop: 3 }}>
                              <Truck size={11} style={{ verticalAlign: "-1px" }} /> {m.distance_km} km · Rs {m.predicted_price_lkr_per_kg}/kg{" "}
                              <i className={`c3-cell-dot ${m.price_source === "live" ? "live" : ""}`} title={m.price_source === "live" ? "HARTI" : "2023–24"} />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}
            </>
          )}

          {(subTab === "fresh" || subTab === "trend") && (
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
              <div>
                <div style={{ fontSize: 12, color: "#52637a", fontWeight: 600 }}>
                  {species} · {catchWeightKg} kg · {hoursSinceLanding}h
                </div>
                <h2 style={{ fontSize: 20, fontWeight: 800, color: "#071e35" }}>
                  {subTab === "fresh" ? (si ? "මාළු කොපමණ කාලයක් නැවුම්ද?" : "How Long Will It Stay Fresh?") : si ? "අද විකුණන්නද, රැඳී සිටින්නද?" : "Sell Today Or Wait?"}
                </h2>
              </div>
              <button className="btn-secondary" onClick={openDetails}>
                <Edit3 size={14} /> {si ? "විස්තර වෙනස් කරන්න" : "Edit details"}
              </button>
            </div>
          )}
          {subTab === "fresh" && <FreshnessTab result={result} lang={lang} onEdit={openDetails} />}
          {subTab === "trend" && <PriceTrendTab result={result} lang={lang} onEdit={openDetails} />}

          {/* TAB 2: PURE MARKETS MAP VIEW */}
          {subTab === "map" && <PureMarketsMap pricesData={pricesData} lang={lang} />}

          {/* TAB 3: TODAY'S WHOLESALE MARKET PRICES */}
          {subTab === "prices" && (
            <div className="card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, marginBottom: 14 }}>
                <div>
                  <h2 style={{ fontSize: 18, fontWeight: 800, color: "#07345e" }}>
                    {lang === "si" ? "අද වෙළඳපොළ තොග මිල ගණන් (LKR / kg)" : "Today's Wholesale Prices (LKR / kg)"}
                  </h2>
                  <p style={{ fontSize: 12, color: "#52637a", marginTop: 2 }}>
                    {lang === "si" ? "මාළු වර්ග 12 × වෙළඳපොළවල් 5" : "12 Sri Lankan species × 5 major markets"}
                  </p>
                  {pricesData?.data_source?.latest_week && (
                    <div style={{ marginTop: 6 }}>
                      <SourceTag kind="live" si={si}>
                        HARTI {si ? "සතිපතා තොග මිල" : "weekly wholesale"} · {pricesData.data_source.latest_week} · {pricesData.live_cells}/{pricesData.total_cells}
                      </SourceTag>
                    </div>
                  )}
                </div>
                <div style={{ position: "relative", minWidth: 200 }}>
                  <Search size={15} color="#52637a" style={{ position: "absolute", left: 11, top: "50%", transform: "translateY(-50%)" }} />
                  <input
                    className="input"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={lang === "si" ? "මාළු වර්ගය සොයන්න..." : "Search species..."}
                    style={{ minHeight: 40, paddingLeft: 34, fontSize: 13 }}
                  />
                </div>
              </div>

              {pricesLoading ? (
                <p style={{ fontSize: 13, color: "#52637a" }}>{t.checking}</p>
              ) : (
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                    <thead>
                      <tr style={{ background: "#f1f5f9", color: "#07345e", textAlign: "left" }}>
                        <th style={{ padding: "10px 10px", borderRadius: "10px 0 0 0" }}>{lang === "si" ? "මාළු වර්ගය" : "Species"}</th>
                        {(pricesData?.markets || []).map((m) => (
                          <th key={m.market_id} style={{ padding: "10px 8px", whiteSpace: "nowrap" }}>
                            {shortMarketName(m.market_name)}
                          </th>
                        ))}
                        <th style={{ padding: "10px 10px", borderRadius: "0 10px 0 0" }}>{lang === "si" ? "සාමාන්‍යය" : "Avg"}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRows.map((row) => (
                        <tr key={row.species} style={{ borderBottom: "1px solid #e2ebf4" }}>
                          <td style={{ padding: "10px 10px", fontWeight: 700, color: "#07345e" }}>{row.species}</td>
                          {(pricesData?.markets || []).map((m) => {
                            const val = row.prices[m.market_id];
                            const isMax = val === row.max_price;
                            const isLive = row.sources?.[m.market_id] === "live";
                            const rng = row.live_ranges?.[m.market_id];
                            return (
                              <td
                                key={m.market_id}
                                style={{
                                  padding: "10px 8px",
                                  fontWeight: isMax ? 800 : 500,
                                  color: isMax ? "#15803d" : "#334155",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                <span title={rng ? `HARTI ${rng[2]}: Rs ${rng[0]}–${rng[1]}` : si ? "2023–24 දත්ත" : "2023–24 data"}>
                                  <i className={`c3-cell-dot ${isLive ? "live" : ""}`} />
                                  {val ? `Rs ${val.toLocaleString()}` : "—"}
                                </span>
                              </td>
                            );
                          })}
                          <td style={{ padding: "10px 10px", fontWeight: 700, color: "#0b4f8c", whiteSpace: "nowrap" }}>
                            Rs {row.avg_price.toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="c3-price-legend">
                    <span><i className="c3-cell-dot live" /> {si ? "සජීවී: HARTI සතිපතා තොග මිල (ළඟම වෙළඳපොළ)" : "Live: HARTI weekly wholesale price (nearest market)"}</span>
                    <span><i className="c3-cell-dot" /> {si ? "HARTI වාර්තා නොකරන මාළු: 2023–24 එම මාසයේ මිල" : "Fish HARTI does not report: same month, 2023–24"}</span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Catch Details Input Popup Modal */}
      <AnimatePresence>
        {showModal && ["best", "fresh", "trend"].includes(subTab) && (
          <div className="modal-overlay" onClick={() => result && setShowModal(false)}>
            <motion.form
              onSubmit={calculate}
              className="modal-sheet"
              initial={{ scale: 0.94, opacity: 0, y: 24 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.94, opacity: 0, y: 24 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
                <h3 style={{ fontSize: 19, fontWeight: 800, color: "#07345e" }}>
                  {lang === "si" ? "ඔබගේ අස්වැන්න විස්තර ඇතුළත් කරන්න" : "Enter Catch Details"}
                </h3>
                {result && (
                  <button
                    type="button"
                    onClick={() => setShowModal(false)}
                    style={{ border: "none", background: "#eef4f9", borderRadius: 99, width: 34, height: 34, cursor: "pointer" }}
                  >
                    <X size={18} />
                  </button>
                )}
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 12 }}>
                <div>
                  <label className="field-label">{t.mktSpecies}</label>
                  <select className="input" value={species} onChange={(e) => setSpecies(e.target.value)}>
                    {SPECIES_LIST.map((sp) => (
                      <option key={sp} value={sp}>{sp}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="field-label">
                    <Scale size={12} style={{ verticalAlign: "-1px", marginRight: 3 }} />
                    {t.mktWeight}
                  </label>
                  <input
                    className="input"
                    type="number"
                    min="1"
                    max="5000"
                    required
                    value={catchWeightKg}
                    onChange={(e) => setCatchWeightKg(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ marginBottom: 12 }}>
                <label className="field-label">
                  <Snowflake size={12} style={{ verticalAlign: "-1px", marginRight: 3 }} />
                  {t.mktStorage}
                </label>
                <select className="input" value={storageMode} onChange={(e) => setStorageMode(e.target.value)}>
                  {STORAGE_MODES.map((m) => (
                    <option key={m.code} value={m.code}>
                      {lang === "si" ? m.si : m.en}
                    </option>
                  ))}
                </select>
              </div>

              <div style={{ marginBottom: 18 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <label className="field-label" style={{ marginBottom: 0 }}>
                    <Clock size={12} style={{ verticalAlign: "-1px", marginRight: 3 }} />
                    {t.mktHours}
                  </label>
                  <span style={{ fontSize: 13, fontWeight: 800, color: "#0e6bb3" }}>{hoursSinceLanding} h</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="72"
                  step="1"
                  value={hoursSinceLanding}
                  onChange={(e) => setHoursSinceLanding(Number(e.target.value))}
                  style={{ width: "100%", marginTop: 6, accentColor: "#0e6bb3" }}
                />
              </div>

              <button className="btn-primary" type="submit" disabled={loading}>
                <TrendingUp size={18} />
                {loading
                  ? t.checking
                  : lang === "si"
                  ? "හොඳම වෙළඳපොළ සොයන්න"
                  : "Find Best Market"}
              </button>
            </motion.form>
          </div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
