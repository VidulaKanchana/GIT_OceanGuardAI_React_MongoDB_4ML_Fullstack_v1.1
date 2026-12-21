import React, { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  ArrowLeftRight,
  Banknote,
  CheckCircle2,
  ClipboardList,
  Clock,
  Compass,
  Fish,
  Fuel,
  MapPin,
  Navigation,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Waves,
  Wind,
} from "lucide-react";

/**
 * Component 4 — Journey Fuel Consumption Estimation (Shan)
 * Tabs: Trip fuel · Best departure time · Live fuel prices · Fuel log (real trips)
 */

const HEADINGS = [
  { deg: 0, si: "උතුර", en: "N" },
  { deg: 45, si: "ඊසාන", en: "NE" },
  { deg: 90, si: "නැගෙනහිර", en: "E" },
  { deg: 135, si: "ගිනිකොන", en: "SE" },
  { deg: 180, si: "දකුණ", en: "S" },
  { deg: 225, si: "නිරිත", en: "SW" },
  { deg: 270, si: "බටහිර", en: "W" },
  { deg: 315, si: "වයඹ", en: "NW" },
];
const DIR_SI = HEADINGS.map((h) => h.si);
const DIR_EN = HEADINGS.map((h) => h.en);

const cardTitle = { fontSize: 16, fontWeight: 800, color: "#071e35", display: "flex", alignItems: "center", gap: 8 };
const cardSub = { fontSize: 12, color: "#52637a", marginTop: 2, marginBottom: 12 };

const lkr = (v) => (v == null ? "--" : `Rs. ${Math.round(v).toLocaleString("en-LK")}`);
const dirText = (deg, si) => (si ? DIR_SI : DIR_EN)[Math.round(deg / 45) % 8];

function hoursText(h, si) {
  if (h == null) return "--";
  const hh = Math.floor(h);
  const mm = Math.round((h - hh) * 60);
  if (si) return hh ? `පැය ${hh} මි. ${mm}` : `මිනිත්තු ${mm}`;
  return hh ? `${hh}h ${mm}m` : `${mm} min`;
}

function clock(iso, si) {
  if (!iso) return "--";
  return new Date(iso).toLocaleTimeString(si ? "si-LK" : "en-GB", { hour: "2-digit", minute: "2-digit" });
}

function stamp(iso, si) {
  if (!iso) return "--";
  return new Date(iso).toLocaleString(si ? "si-LK" : "en-GB", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function ago(iso, nowMs, si) {
  if (!iso) return "";
  const m = Math.max(0, Math.round((nowMs - new Date(iso).getTime()) / 60000));
  if (m < 1) return si ? "දැන්" : "just now";
  if (m < 60) return si ? `මිනිත්තු ${m}කට පෙර` : `${m} min ago`;
  return si ? `පැය ${Math.round(m / 60)}කට පෙර` : `${Math.round(m / 60)} h ago`;
}

export default function FuelCalcScreen({ user, lang, t, predictFuel, fetchFishingZones, fuelLogApi, sidebarOpen = false, onSidebarClose }) {
  const si = lang === "si";
  const [subTab, setSubTab] = useState("trip"); // trip | depart | prices | log | model
  const [mode, setMode] = useState("pfz"); // pfz | point | manual
  const [distanceKm, setDistanceKm] = useState(30);
  const [headingDeg, setHeadingDeg] = useState(180);
  const [point, setPoint] = useState(null);
  const [roundTrip, setRoundTrip] = useState(true);
  const [fishingHours, setFishingHours] = useState("");
  const [speed, setSpeed] = useState("");
  const [departure, setDeparture] = useState(0);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [nowMs, setNowMs] = useState(Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);

  const calculate = useCallback(
    async (o = {}) => {
      const m = o.mode ?? mode;
      const pt = o.point ?? point;
      if (m === "point" && !pt) return;
      setLoading(true);
      setError("");
      try {
        const data = await predictFuel({
          boatType: user.boatType,
          harbourName: user.homeHarbour,
          destinationMode: m,
          destLat: m === "point" ? pt.lat : null,
          destLon: m === "point" ? pt.lon : null,
          distanceKm: Number(o.distanceKm ?? distanceKm) || 30,
          headingDeg: Number(o.headingDeg ?? headingDeg),
          roundTrip: o.roundTrip ?? roundTrip,
          fishingHours: (o.fishingHours ?? fishingHours) === "" ? null : Number(o.fishingHours ?? fishingHours),
          plannedSpeedKmh: speed ? Number(speed) : null,
          departureOffsetH: o.departure ?? departure,
          forceRefresh: o.force === true,
        });
        setResult(data);
      } catch (err) {
        setError(err.response?.data?.error || (si ? "ඉන්ධන ගණනය කිරීමට නොහැක." : "Fuel prediction failed."));
      } finally {
        setLoading(false);
      }
    },
    [mode, point, distanceKm, headingDeg, roundTrip, fishingHours, speed, departure, user.boatType, user.homeHarbour, predictFuel, si]
  );

  useEffect(() => {
    calculate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.boatType, user.homeHarbour]);

  // C2 fish zones shown on the map in "Pick on map" mode
  const [zones, setZones] = useState(null);
  const [zonesLoading, setZonesLoading] = useState(false);
  const [zonesErr, setZonesErr] = useState("");
  useEffect(() => {
    setZones(null);
  }, [user.boatType, user.homeHarbour]);
  useEffect(() => {
    if (mode !== "point" || zones || zonesLoading || !fetchFishingZones) return;
    setZonesLoading(true);
    setZonesErr("");
    fetchFishingZones({ boatType: user.boatType, harbourName: user.homeHarbour, topK: 12 })
      .then((d) => setZones({ list: d.map_zones || d.top_zones || [], best: d.best_zone, summary: d.summary }))
      .catch((e) => setZonesErr(e?.response?.data?.error || (si ? "මාළු කලාප ලබාගත නොහැක." : "Could not load fish zones.")))
      .finally(() => setZonesLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, zones, user.boatType, user.homeHarbour]);

  const pickPoint = (pt) => {
    setMode("point");
    setPoint(pt);
    calculate({ mode: "point", point: pt });
  };

  const pickDeparture = (h) => {
    setDeparture(h);
    calculate({ departure: h });
  };

  const tabs = [
    { key: "trip", icon: Fuel, si: "ගමනට ඉන්ධන", en: "Trip Fuel" },
    { key: "depart", icon: Clock, si: "හොඳම පිටත්වීමේ වේලාව", en: "Best Departure Time" },
    { key: "prices", icon: Banknote, si: "සජීවී ඉන්ධන මිල", en: "Live Fuel Prices" },
    { key: "log", icon: ClipboardList, si: "සැබෑ ඉන්ධන ලොගය", en: "Fuel Log" },
  ];

  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
      <div className="c3-layout">
        <aside className={`c3-sidebar c1-sidebar ${sidebarOpen ? "open" : ""}`}>
          <div className="drawer-head">{t.navFuel}</div>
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
          <div className="og-ai-note">
            {(si) ? "AI මගින් වැරදි සිදුවිය හැක. වැදගත් තොරතුරු දෙවරක් පරීක්ෂා කරන්න." : "AI can make mistakes. Double-check important information."}
          </div>
        </aside>

        <div className="c3-main">
          <div className="c1-header">
            <div>
              <div style={{ fontSize: 12, color: "#52637a", fontWeight: 600 }}>
                {user.boatType} · {user.homeHarbour.replace(" Fisheries Harbour", "")}
              </div>
              <h2 className="c1-page-title">{t.fuelTitle}</h2>
            </div>
            <div className="c1-header-actions">
              <button className="btn-primary c1-check-btn" onClick={() => calculate({ force: true })} disabled={loading} style={{ fontSize: 13 }}>
                <RefreshCw size={14} className={loading ? "spin" : ""} />
                <span className="c1-check-full">{si ? "දැන් පරීක්ෂා කරන්න" : "Check Now"}</span>
                <span className="c1-check-short">{si ? "පරීක්ෂා" : "Check"}</span>
              </button>
            </div>
          </div>

          {result && <LiveStamp result={result} si={si} nowMs={nowMs} />}
          {error && <div className="error-box">{error}</div>}

          {subTab === "trip" && (
            <TripTab
              si={si}
              result={result}
              loading={loading}
              mode={mode}
              setMode={(m) => {
                setMode(m);
                if (m !== "point") calculate({ mode: m });
              }}
              distanceKm={distanceKm}
              setDistanceKm={setDistanceKm}
              headingDeg={headingDeg}
              setHeadingDeg={setHeadingDeg}
              roundTrip={roundTrip}
              setRoundTrip={(v) => {
                setRoundTrip(v);
                calculate({ roundTrip: v });
              }}
              fishingHours={fishingHours}
              setFishingHours={setFishingHours}
              speed={speed}
              setSpeed={setSpeed}
              calculate={calculate}
              pickPoint={pickPoint}
              point={point}
              zones={zones}
              zonesLoading={zonesLoading}
              zonesErr={zonesErr}
            />
          )}
          {subTab === "depart" && <DepartTab si={si} result={result} loading={loading} departure={departure} pickDeparture={pickDeparture} />}
          {subTab === "prices" && <PricesTab si={si} result={result} loading={loading} />}
          {subTab === "log" && <LogTab si={si} result={result} user={user} api={fuelLogApi} onSaved={() => calculate()} />}
        </div>
      </div>
    </motion.div>
  );
}

/* ------------------------------------------------------------------ */

function LiveStamp({ result, si, nowMs }) {
  const ds = result.data_source || {};
  const allLive = ds.weather === "live" && ds.currents === "live" && ds.price === "live";
  const iso = ds.weather_fetched_at || ds.currents_fetched_at || ds.price_fetched_at;
  const parts = [
    `${si ? "සුළං/රළ" : "wind/waves"}: ${ds.weather === "live" ? (si ? "සජීවී" : "live") : "offline"}`,
    `${si ? "ධාරා" : "currents"}: ${ds.currents === "live" ? (si ? "සජීවී" : "live") : "offline"}`,
    `${si ? "මිල" : "price"}: ${ds.price === "live" ? "CEYPETCO" : si ? "පැරණි අගය" : "stored value"}`,
  ];
  return (
    <div
      className="c1-live-stamp"
      style={{
        background: allLive ? "#ecfdf5" : "#fff7ed",
        border: `1px solid ${allLive ? "#a7f3d0" : "#fed7aa"}`,
        color: allLive ? "#065f46" : "#9a3412",
      }}
    >
      <span className={allLive ? "og-live-dot" : ""} style={{ width: 9, height: 9, borderRadius: 99, background: allLive ? "#16a34a" : "#f97316", flexShrink: 0 }} />
      <div className="c1-live-stamp-track">
        <span className="c1-live-stamp-text">
          {si ? "සජීවී දත්ත ලබාගත්තේ" : "Live data fetched"}: <b>{stamp(iso, si)}</b> ({ago(iso, nowMs, si)})
          <span style={{ fontWeight: 500 }}> · {parts.join(" · ")}</span>
        </span>
      </div>
    </div>
  );
}

function Empty({ loading, si }) {
  return (
    <div className="card" style={{ fontSize: 13, color: "#52637a" }}>
      {loading ? (si ? "මාර්ගයේ සජීවී තත්ත්ව ලබාගනිමින්... (තත්පර 30ක් දක්වා)" : "Loading live route conditions... (up to 30 s)") : si ? "දත්ත නැත." : "No data yet."}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* TAB 1 — Trip fuel                                                   */
/* ------------------------------------------------------------------ */

function segColor(seg) {
  const s = Math.max((seg.gust_kmh || 0) / 35, (seg.wave_m || 0) / 1.8, Math.max(0, seg.head_current_kmh || 0) / 2.5);
  if (s >= 1) return "#dc2626";
  if (s >= 0.7) return "#d97706";
  return "#16a34a";
}

function TripTab(props) {
  const { si, result, loading, mode, setMode, distanceKm, setDistanceKm, headingDeg, setHeadingDeg, roundTrip, setRoundTrip, fishingHours, setFishingHours, speed, setSpeed, calculate, pickPoint, point, zones, zonesLoading, zonesErr } = props;
  const zoneLayerRef = useRef(null);
  const mapEl = useRef(null);
  const mapRef = useRef(null);
  const groupRef = useRef(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const pickRef = useRef(pickPoint);
  pickRef.current = pickPoint;
  const pointRef = useRef(point);
  pointRef.current = point;

  useEffect(() => {
    const map = L.map(mapEl.current, { center: [7.2, 80.5], zoom: 7 });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "&copy; OpenStreetMap", maxZoom: 13, minZoom: 6 }).addTo(map);
    zoneLayerRef.current = L.layerGroup().addTo(map);
    groupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    map.on("click", (e) => {
      if (modeRef.current === "point") pickRef.current({ lat: +e.latlng.lat.toFixed(4), lon: +e.latlng.lng.toFixed(4) });
    });
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const g = groupRef.current;
    if (!map || !g || !result) return;
    g.clearLayers();
    const fishDest = result.destination.source === "pfz" || (result.destination.source === "point" && !!pointRef.current?.zone);
    const o = [result.origin.lat, result.origin.lon];
    const d = [result.destination.lat, result.destination.lon];
    const out = result.legs[0];
    let prev = o;
    out.segments.forEach((s, k) => {
      const next = k === out.segments.length - 1 ? d : [(s.lat + out.segments[k + 1].lat) / 2, (s.lon + out.segments[k + 1].lon) / 2];
      L.polyline([prev, next], { color: segColor(s), weight: 6, opacity: 0.85 })
        .bindTooltip(`${s.gust_kmh} km/h · ${s.wave_m} m · ${s.liters} L`, { sticky: true })
        .addTo(g);
      prev = next;
    });
    L.circleMarker(o, { radius: 8, fillColor: "#0b4f8c", color: "#fff", weight: 3, fillOpacity: 1 }).bindTooltip(result.harbour.replace(" Fisheries Harbour", "")).addTo(g);
    L.marker(d, {
      icon: L.divIcon({
        className: "c4-dest-pin",
        html: `<div style="width:26px;height:26px;border-radius:50%;background:${fishDest ? "#16a34a" : "#0e6bb3"};border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;color:#fff;font-size:13px">${fishDest ? "🐟" : "📍"}</div>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13],
      }),
    }).addTo(g);
    map.fitBounds([o, d], { padding: [50, 50], maxZoom: 10 });
  }, [result]);

  // C2 fish zones (Pick on map): tap a zone to make it the destination
  const selectedCell = point?.zone?.cell;
  useEffect(() => {
    const map = mapRef.current;
    const g = zoneLayerRef.current;
    if (!map || !g) return;
    g.clearLayers();
    if (mode !== "point" || !zones?.list?.length) return;
    const ZC = { High: "#16a34a", Medium: "#f59e0b", Low: "#94a3b8" };
    const SAFE = { safe: si ? "ආරක්ෂිතයි" : "safe", caution: si ? "සැලකිලිමත් වන්න" : "caution", danger: si ? "අනතුරුදායකයි" : "danger" };
    zones.list.forEach((z) => {
      const sel = z.cell === selectedCell;
      const best = zones.best && z.cell === zones.best.cell;
      const mk = L.circleMarker([z.lat, z.lon], {
        radius: sel ? 13 : z.pfz_level === "High" ? 9 : 7,
        fillColor: ZC[z.pfz_level] || "#94a3b8",
        color: sel ? "#0b4f8c" : z.safety?.level === "danger" ? "#dc2626" : "#fff",
        weight: sel ? 4 : 2,
        fillOpacity: 0.85,
        bubblingMouseEvents: false,
      });
      mk.bindTooltip(
        `🐟 ${z.pfz_level} · ${Math.round(z.prob_high)}%${best ? (si ? " · හොඳම" : " · best") : ""}<br/>${z.distance_km} km ${z.bearing_dir} · ${z.depth_m} m` +
          (z.safety ? `<br/>${SAFE[z.safety.level] || z.safety.level}` : ""),
        { direction: "top" }
      );
      mk.on("click", (e) => {
        L.DomEvent.stopPropagation(e);
        pickRef.current({ lat: z.lat, lon: z.lon, zone: z });
      });
      mk.addTo(g);
    });
    if (!selectedCell) {
      const pts = zones.list.map((z) => [z.lat, z.lon]);
      if (result) pts.push([result.origin.lat, result.origin.lon]);
      map.fitBounds(pts, { padding: [40, 40], maxZoom: 9 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, zones, selectedCell, si]);

  const f = result?.fuel;
  const c = result?.cost;
  const tm = result?.time;
  const ret = roundTrip && f ? f.return_liters : 0;
  const outPct = f ? (f.outbound_liters / Math.max(f.total_liters, 0.01)) * 100 : 0;

  return (
    <div className="c1-dashboard-grid">
      <div className="c1-col-left">
        <div className="card">
          <h3 style={cardTitle}>
            <MapPin size={17} color="#0e6bb3" /> {si ? "කොහෙටද යන්නේ?" : "Where Are You Going?"}
          </h3>
          <div className="c4-mode-seg">
            {[
              ["pfz", Fish, si ? "හොඳම මාළු කලාපය" : "Best fish zone"],
              ["point", MapPin, si ? "සිතියමෙන්" : "Pick on map"],
              ["manual", Compass, si ? "දුර + දිශාව" : "Distance + heading"],
            ].map(([k, Icon, label]) => (
              <button key={k} type="button" className={mode === k ? "active" : ""} onClick={() => setMode(k)}>
                <Icon size={14} /> {label}
              </button>
            ))}
          </div>
          {mode === "pfz" && (
            <div className="c4-hint">
              {si ? "C2 AI එකෙන් ඔබේ බෝට්ටුවට හොඳම (ආරක්ෂිත) මාළු කලාපය ගමනාන්තය ලෙස ගනී." : "Uses the best (safe) fishing zone from the C2 AI as the destination."}
            </div>
          )}
          {mode === "point" && (
            <div className="c4-hint">
              {zonesLoading
                ? si
                  ? "🐟 C2 AI මාළු කලාප ලබාගනිමින්... (තත්පර 20ක් දක්වා)"
                  : "🐟 Loading C2 AI fish zones... (up to 20 s)"
                : zonesErr
                  ? zonesErr
                  : si
                    ? "🐟 C2 AI මාළු වැඩිපුර ඇති කලාප සිතියමේ පෙන්වයි. කලාපයක් ඔබා ගමනාන්තය තෝරන්න (හෝ වෙනත් තැනක් ඔබන්න)."
                    : "🐟 The C2 AI fish zones are on the map. Tap a zone to make it your destination (or tap anywhere else)."}
              {zones?.list?.length > 0 && (
                <div className="c4-zone-legend">
                  <span>
                    <i style={{ background: "#16a34a" }} /> {si ? "වැඩි" : "High"}
                  </span>
                  <span>
                    <i style={{ background: "#f59e0b" }} /> {si ? "මධ්‍යම" : "Medium"}
                  </span>
                  <span>
                    <i style={{ background: "#94a3b8" }} /> {si ? "අඩු" : "Low"}
                  </span>
                  <span>
                    <i style={{ background: "#fff", border: "2px solid #dc2626" }} /> {si ? "අනතුරුදායක මුහුද" : "rough sea"}
                  </span>
                </div>
              )}
              {point?.zone && (
                <div className="c4-zone-picked">
                  ✅ {si ? "තෝරාගත් කලාපය" : "Selected zone"}: <b>{point.zone.pfz_level}</b> ({Math.round(point.zone.prob_high)}%) · {point.zone.distance_km} km {point.zone.bearing_dir} ·{" "}
                  {point.zone.depth_m} m · SST {point.zone.sst_c}°C
                </div>
              )}
            </div>
          )}
          {mode === "manual" && (
            <>
              <label className="c4-label">
                {si ? "එක් පැත්තක දුර" : "One-way distance"}: <b>{distanceKm} km</b>
              </label>
              <input type="range" min={3} max={350} value={distanceKm} onChange={(e) => setDistanceKm(Number(e.target.value))} style={{ width: "100%", accentColor: "#0e6bb3" }} />
              <div className="c4-heading-grid">
                {HEADINGS.map((h) => (
                  <button key={h.deg} type="button" className={headingDeg === h.deg ? "active" : ""} onClick={() => setHeadingDeg(h.deg)}>
                    {si ? h.si : h.en}
                  </button>
                ))}
              </div>
            </>
          )}
          <div className="c4-options">
            <label>
              <input type="checkbox" checked={roundTrip} onChange={(e) => setRoundTrip(e.target.checked)} /> <ArrowLeftRight size={13} /> {si ? "ආපසු ගමනත්" : "Round trip"}
            </label>
            <label>
              {si ? "මාළු අල්ලන පැය" : "Fishing hours"}
              <input type="number" min={0} max={72} placeholder={si ? "ස්වයං" : "auto"} value={fishingHours} onChange={(e) => setFishingHours(e.target.value)} />
            </label>
            <label>
              {si ? "වේගය km/h" : "Speed km/h"}
              <input type="number" min={3} max={60} placeholder={si ? "ස්වයං" : "auto"} value={speed} onChange={(e) => setSpeed(e.target.value)} />
            </label>
          </div>
          {mode !== "point" && (
            <button className="btn-primary" style={{ width: "100%", marginTop: 10 }} onClick={() => calculate()} disabled={loading}>
              <Fuel size={15} /> {loading ? (si ? "ගණනය කරමින්..." : "Calculating...") : si ? "ඉන්ධන ගණනය කරන්න" : "Calculate Fuel"}
            </button>
          )}
        </div>

        {!result ? (
          <Empty loading={loading} si={si} />
        ) : (
          <div className="card c4-hero">
            <div className="c4-hero-kicker">
              <Fuel size={14} /> {si ? "මෙම ගමනට අවශ්‍ය ඉන්ධන" : "Fuel for this trip"} · {result.fuel_type}
              {result.start_fuel ? ` (+ ${result.start_fuel} ${si ? "පණගැන්වීමට" : "to start"})` : ""}
            </div>
            <div className="c4-hero-row">
              <div>
                <div className="c4-hero-big">{f.total_liters} L</div>
                <div className="c4-hero-range">
                  {si ? "පරාසය" : "range"} {f.low_liters} – {f.high_liters} L
                </div>
              </div>
              <div className="c4-hero-cost">
                <div className="c4-hero-cost-val">{lkr(c.total_lkr)}</div>
                <div className="c4-hero-range">
                  Rs. {c.price_lkr_per_l}/L {c.price.source === "live" ? "· CEYPETCO" : ""}
                </div>
              </div>
            </div>
            <div className="c4-carry">
              <ShieldCheck size={16} />
              <span>
                {si ? "රැගෙන යන්න" : "Carry"} <b>{f.carry_liters} L</b> ({lkr(c.carry_lkr)}) — {si ? "ඉහළ ඇස්තමේන්තුව + 15% සංචිතය" : "high estimate + 15% reserve"}
              </span>
            </div>
            {roundTrip && (
              <div style={{ marginTop: 10 }}>
                <div className="c4-split">
                  <div style={{ width: `${outPct}%`, background: "#0e6bb3" }} />
                  <div style={{ width: `${100 - outPct}%`, background: "#38bdf8" }} />
                </div>
                <div className="c4-split-legend">
                  <span>■ {si ? "යන ගමන" : "Out"} {f.outbound_liters} L</span>
                  <span style={{ color: "#0284c7" }}>■ {si ? "ආපසු" : "Return"} {ret} L</span>
                </div>
              </div>
            )}
            {(f.fishing_ops_liters > 0 || f.fuel_log_calibration?.applied) && (
              <div className="c4-ops-line">
                {f.fishing_ops_liters > 0 && (
                  <span>
                    ⛵ {si ? "ගමනට" : "Travel"} <b>{f.transit_liters} L</b> · 🎣 {si ? "මාළු අල්ලන අතරතුර" : "While fishing"} <b>{f.fishing_ops_liters} L</b> ({result.fishing_hours}{" "}
                    {si ? "පැය" : "h"})
                  </span>
                )}
                {f.fuel_log_calibration?.applied && (
                  <span className="c4-cal-badge">
                    <CheckCircle2 size={12} /> {si ? "සැබෑ ගමන්" : "Real trips"} {f.fuel_log_calibration.n} {si ? "අනුව ගැලපුවා" : "applied"} ×{f.fuel_log_calibration.factor}
                  </span>
                )}
              </div>
            )}
            <div className="c4-stats">
              <div>
                <Navigation size={13} />
                <b>{result.one_way_distance_km} km</b>
                <span>{dirText(result.heading_deg, si)} ({Math.round(result.heading_deg)}°)</span>
              </div>
              <div>
                <Clock size={13} />
                <b>{hoursText(tm.out_hours, si)}</b>
                <span>{si ? "යාමට" : "to get there"}</span>
              </div>
              <div>
                <Clock size={13} />
                <b>{tm.back_at ? clock(tm.back_at, si) : "--"}</b>
                <span>{si ? "ආපසු එන වේලාව" : "back at"}</span>
              </div>
              <div>
                <Wind size={13} />
                <b style={{ color: f.weather_effect_pct > 10 ? "#d97706" : "#15803d" }}>
                  {f.weather_effect_pct > 0 ? "+" : ""}
                  {f.weather_effect_pct}%
                </b>
                <span>{si ? "සන්සුන් මුහුදට වඩා" : "vs calm sea"}</span>
              </div>
            </div>
            {result.destination.source === "pfz" && (
              <div className="c4-hint" style={{ marginTop: 10 }}>
                🐟 {si ? "ගමනාන්තය: C2 හොඳම මාළු කලාපය" : "Destination: C2 best fish zone"} ({result.destination.pfz_level}, {Math.round(result.destination.prob_high)}%)
                {result.destination.safety ? ` · ${si ? "ආරක්ෂාව" : "safety"}: ${result.destination.safety}` : ""}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="c1-col-right">
        <div className="card c1-map-card" style={{ padding: 12 }}>
          <div ref={mapEl} className={`c4-map${mode === "point" ? " picking" : ""}`} />
          <div className="c4-map-legend">
            <span style={{ color: "#16a34a" }}>━ {si ? "හොඳ" : "easy"}</span>
            <span style={{ color: "#d97706" }}>━ {si ? "සුළං/රළ/ධාරා වැඩි" : "rougher"}</span>
            <span style={{ color: "#dc2626" }}>━ {si ? "දුෂ්කර" : "hard"}</span>
            <span>{si ? "(යන ගමනේ කොටස් · මත ඔබන්න)" : "(outbound segments · hover)"}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* TAB 2 — Best departure time                                         */
/* ------------------------------------------------------------------ */

function DepartTab({ si, result, loading, departure, pickDeparture }) {
  if (!result) return <Empty loading={loading} si={si} />;
  const plan = result.departure_plan || [];
  const max = Math.max(...plan.map((p) => p.total_liters));
  const min = Math.min(...plan.map((p) => p.total_liters));
  const best = result.best_departure;
  const save = plan.length ? plan[0].total_liters - best.total_liters : 0;

  return (
    <>
      <div className="card">
        <h3 style={cardTitle}>
          <Clock size={17} color="#0e6bb3" /> {si ? "පිටත්වන වේලාව අනුව ඉන්ධන" : "Fuel By Departure Time"}
        </h3>
        <div style={cardSub}>
          {si ? "එකම ගමන, ඊළඟ පැය 18 තුළ විවිධ වේලාවල සජීවී සුළං/රළ/ධාරා සමඟ" : "Same trip, live wind / waves / currents at each start time"}
        </div>
        <div className="c4-best-banner">
          <Clock size={18} />
          <span>
            {best.offset_h === 0
              ? si
                ? "දැන්ම පිටත්වීම හොඳම විකල්පයයි."
                : "Leaving now is the best option."
              : si
              ? `${clock(best.departure_time, si)} ට පිටත් වුණොත් ඉන්ධන ${save.toFixed(1)} L (${lkr(save * result.cost.price_lkr_per_l)}) ඉතිරියි.`
              : `Leave at ${clock(best.departure_time, si)} to save ${save.toFixed(1)} L (${lkr(save * result.cost.price_lkr_per_l)}).`}
          </span>
        </div>
        <div className="c4-plan">
          {plan.map((p) => {
            const h = max > min ? 30 + ((p.total_liters - min) / (max - min)) * 70 : 60;
            const isBest = p.offset_h === best.offset_h;
            const sel = p.offset_h === departure;
            return (
              <button key={p.offset_h} type="button" className={`c4-plan-col${sel ? " selected" : ""}`} onClick={() => pickDeparture(p.offset_h)}>
                <span className="c4-plan-val">{p.total_liters} L</span>
                <div className="c4-plan-bar-wrap">
                  <motion.div
                    className="c4-plan-bar"
                    initial={{ height: 0 }}
                    animate={{ height: `${h}%` }}
                    style={{ background: isBest ? "#16a34a" : p.beyond_forecast_pct > 50 ? "#94a3b8" : "#0e6bb3" }}
                  />
                </div>
                <span className="c4-plan-time">{p.offset_h === 0 ? (si ? "දැන්" : "Now") : clock(p.departure_time, si)}</span>
                <span className="c4-plan-meta">
                  {p.max_gust_kmh ?? "--"} km/h · {p.max_wave_m ?? "--"} m
                </span>
              </button>
            );
          })}
        </div>
        <div style={{ fontSize: 11.5, color: "#64748b", marginTop: 8 }}>
          {si ? "කොළ = අඩුම ඉන්ධන · අළු = පැය 24 අනාවැකියෙන් පසු · තීරුවක් ඔබා එම වේලාවට ගණනය කරන්න" : "green = least fuel · grey = beyond the 24 h forecast · tap a bar to plan for that time"}
        </div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <h3 style={cardTitle}>
          <Waves size={17} color="#0ea5e9" /> {si ? "මාර්ගය දිගේ සජීවී තත්ත්ව" : "Live Conditions Along The Route"}
        </h3>
        <div style={cardSub}>
          {si ? "AI මාදිලියට යන ආදාන (කොටසින් කොටසට)" : "What the AI model gets, segment by segment"} · {si ? "පිටත්වීම" : "departure"} {clock(result.departure_time, si)}
        </div>
        <div style={{ overflowX: "auto" }}>
          <table className="c2-trend-table">
            <thead>
              <tr>
                <th style={{ textAlign: "left" }}>{si ? "කොටස" : "Segment"}</th>
                <th>{si ? "වේලාව" : "Time"}</th>
                <th>{si ? "සුළං" : "Gust"} km/h</th>
                <th>{si ? "රළ" : "Wave"} m</th>
                <th>{si ? "ප්‍රතිවිරුද්ධ ධාරා" : "Head current"} km/h</th>
                <th>km</th>
                <th>L</th>
              </tr>
            </thead>
            <tbody>
              {result.legs.flatMap((leg) =>
                leg.segments.map((s, k) => (
                  <tr key={`${leg.leg}-${k}`} className={leg.leg === "return" ? "src-live_forecast" : ""}>
                    <td style={{ textAlign: "left" }}>
                      {leg.leg === "out" ? (si ? "යාම" : "Out") : si ? "ආපසු" : "Back"} {k + 1}
                      {s.beyond_forecast && <span className="c2-src-tag"> {si ? "අනාවැකියෙන් පසු" : "beyond fc"}</span>}
                    </td>
                    <td>{clock(new Date(new Date(result.departure_time).getTime() + (s.at_h - result.departure_offset_h) * 3600000).toISOString(), si)}</td>
                    <td>{s.gust_kmh}</td>
                    <td>{s.wave_m}</td>
                    <td style={{ color: s.head_current_kmh > 0 ? "#b45309" : "#15803d" }}>
                      {s.head_current_kmh > 0 ? "+" : ""}
                      {s.head_current_kmh}
                    </td>
                    <td>{s.km}</td>
                    <td>
                      <b>{s.liters}</b>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div style={{ fontSize: 11.5, color: "#64748b", marginTop: 8 }}>
          {si
            ? "+ ප්‍රතිවිරුද්ධ ධාරා = බෝට්ටුවට එරෙහිව (ඉන්ධන වැඩි) · − = පසුපසින් තල්ලු කරයි"
            : "+ head current = against the boat (more fuel) · − = pushing from behind"}
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* TAB 3 — Live fuel prices                                            */
/* ------------------------------------------------------------------ */

function PricesTab({ si, result, loading }) {
  if (!result) return <Empty loading={loading} si={si} />;
  const pr = result.cost.price;
  const list = result.fuel_prices || [];
  return (
    <div className="c1-dashboard-grid">
      <div className="c1-col-left">
        <div className="card">
          <h3 style={cardTitle}>
            <Banknote size={17} color="#16a34a" /> {si ? "අද ඉන්ධන මිල (CEYPETCO)" : "Today's Fuel Prices (CEYPETCO)"}
          </h3>
          <div style={cardSub}>
            {pr.source === "live"
              ? `${pr.provider} · ${si ? "ලබාගත්තේ" : "fetched"} ${stamp(pr.fetched_at, si)}`
              : si
              ? "සජීවී මිල ලබාගත නොහැකි විය, ගබඩා කළ මිල භාවිතා කළා"
              : "Live prices unavailable, using stored prices"}
          </div>
          {list.length === 0 ? (
            <div style={{ fontSize: 13, color: "#52637a" }}>{si ? "මිල ලැයිස්තුව නැත." : "No price list."}</div>
          ) : (
            <div className="c4-price-list">
              {list.map((p) => {
                const mine = p.product === pr.product;
                return (
                  <div key={p.product} className={`c4-price-row${mine ? " mine" : ""}`}>
                    <div>
                      <b>{p.product}</b>
                      <span>
                        {si ? "බලපැවැත්වෙන්නේ" : "effective"} {p.effective_date || "--"}
                        {mine ? ` · ${si ? "ඔබේ බෝට්ටුව" : "your boat"}` : ""}
                      </span>
                    </div>
                    <div className="c4-price-val">Rs. {p.price_lkr_per_l}</div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
      <div className="c1-col-right">
        <div className="card">
          <h3 style={cardTitle}>
            <Fuel size={17} color="#0e6bb3" /> {si ? "මෙම ගමනේ වියදම" : "Cost Of This Trip"}
          </h3>
          <div style={cardSub}>
            {result.fuel_type} · Rs. {pr.price_lkr_per_l}/L
          </div>
          <div className="c4-cost-grid">
            <div>
              <span>{si ? "අවම" : "Low"}</span>
              <b>{lkr(result.cost.low_lkr)}</b>
            </div>
            <div className="main">
              <span>{si ? "ඇස්තමේන්තුව" : "Estimate"}</span>
              <b>{lkr(result.cost.total_lkr)}</b>
            </div>
            <div>
              <span>{si ? "ඉහළ" : "High"}</span>
              <b>{lkr(result.cost.high_lkr)}</b>
            </div>
          </div>
          <div className="c4-carry" style={{ marginTop: 12 }}>
            <ShieldCheck size={16} />
            <span>
              {si ? "රැගෙන යන ඉන්ධන" : "Fuel to carry"} {result.fuel.carry_liters} L = <b>{lkr(result.cost.carry_lkr)}</b>
            </span>
          </div>
          <div style={{ fontSize: 11.5, color: "#64748b", marginTop: 10, lineHeight: 1.5 }}>
            {si
              ? "මිල CEYPETCO නිල වෙබ් අඩවියේ මිල ලැයිස්තුවෙන් පැය 6කට වරක් යාවත්කාලීන වේ."
              : "Prices refresh every 6 hours from the CEYPETCO official price list."}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* TAB 4 — Fuel log: real litres used on trips -> calibrates the model */
/* ------------------------------------------------------------------ */

function LogTab({ si, result, user, api, onSaved }) {
  const today = new Date().toISOString().slice(0, 10);
  const [actual, setActual] = useState("");
  const [tripDate, setTripDate] = useState(today);
  const [notes, setNotes] = useState("");
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const load = useCallback(() => {
    if (!api?.list) return;
    api
      .list()
      .then(setData)
      .catch((e) => setErr(e?.response?.data?.error || "Could not load fuel logs"));
  }, [api]);
  useEffect(load, [load]);

  const f = result?.fuel;
  const predicted = f ? f.model_liters ?? f.total_liters : null;
  const segs = result ? result.legs.flatMap((l) => l.segments) : [];
  const avg = (k) => {
    const v = segs.map((x) => x[k]).filter((x) => x != null);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : undefined;
  };

  const submit = async (e) => {
    e.preventDefault();
    setErr("");
    setMsg("");
    const a = Number(actual);
    if (!result || !(a > 0)) {
      setErr(si ? "මුලින් ගමන ගණනය කර, භාවිතා කළ ලීටර් ගණන ඇතුළත් කරන්න." : "Calculate the trip first, then enter the litres you used.");
      return;
    }
    setBusy(true);
    try {
      await api.save({
        boatType: result.boat_type,
        harbour: result.harbour,
        tripDate,
        oneWayKm: result.one_way_distance_km,
        roundTrip: result.round_trip,
        fishingHours: result.fishing_hours,
        fuelType: result.fuel_type,
        predictedLiters: predicted,
        actualLiters: a,
        avgGustKmh: avg("gust_kmh"),
        avgWaveM: avg("wave_m"),
        destLat: result.destination.lat,
        destLon: result.destination.lon,
        notes,
      });
      setActual("");
      setNotes("");
      setMsg(si ? "✅ සුරැකුවා. ස්තූතියි — මෙය AI මාදිලිය සැබෑ දත්ත වලින් නිවැරදි කරයි." : "✅ Saved. Thank you — this corrects the AI with real data.");
      load();
      onSaved?.();
    } catch (e2) {
      setErr(e2?.response?.data?.error || "Could not save");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id) => {
    try {
      await api.remove(id);
      load();
    } catch {
      setErr("Could not delete");
    }
  };

  const stats = data?.stats || [];
  const mine = stats.find((x) => x.boatType === user.boatType);

  return (
    <div className="c1-dashboard-grid">
      <div className="c1-col-left">
        <form className="card" onSubmit={submit}>
          <h3 style={cardTitle}>
            <ClipboardList size={17} color="#0e6bb3" /> {si ? "ගමනෙන් පසු සැබෑ ඉන්ධන ප්‍රමාණය" : "Real Fuel Used On The Trip"}
          </h3>
          <div style={cardSub}>
            {si
              ? "ආපසු පැමිණි පසු ඇත්තටම වැය වූ ලීටර් ගණන ඇතුළත් කරන්න. ගමන් 3කට පසු AI මාදිලිය ඔබේ බෝට්ටු වර්ගයට ස්වයංක්‍රීයව ගැලපේ."
              : "After you are back, enter the litres you actually used. After 3 trips the AI adjusts itself to your boat type."}
          </div>
          {result ? (
            <div className="c4-hint" style={{ marginBottom: 12 }}>
              {si ? "අවසන් ගණනය" : "Last calculation"}: <b>{result.boat_type}</b> · {result.one_way_distance_km} km · {result.fishing_hours}{" "}
              {si ? "පැය මාළු" : "h fishing"} · AI <b>{predicted} L</b>
            </div>
          ) : (
            <div className="c4-hint" style={{ marginBottom: 12 }}>
              {si ? "මුලින් 'ගමනට ඉන්ධන' tab එකේ ගමන ගණනය කරන්න." : "First calculate the trip in the 'Trip Fuel' tab."}
            </div>
          )}
          <div className="c4-log-form">
            <label>
              {si ? "භාවිතා කළ ලීටර්" : "Litres used"}
              <input type="number" min={0.1} max={20000} step="0.1" required value={actual} onChange={(e) => setActual(e.target.value)} />
            </label>
            <label>
              {si ? "ගමනේ දිනය" : "Trip date"}
              <input type="date" max={today} value={tripDate} onChange={(e) => setTripDate(e.target.value)} />
            </label>
            <label className="c4-log-notes">
              {si ? "සටහන් (විකල්ප)" : "Notes (optional)"}
              <input type="text" maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={si ? "උදා: එන්ජිම 15 hp, දැල් 2ක්" : "e.g. 15 hp engine, 2 nets"} />
            </label>
          </div>
          <button className="btn-primary" type="submit" disabled={busy || !result} style={{ marginTop: 12, width: "100%" }}>
            <ClipboardList size={15} /> {busy ? (si ? "සුරකිමින්..." : "Saving...") : si ? "සුරකින්න" : "Save"}
          </button>
          {msg && <div className="c4-hint" style={{ marginTop: 10, background: "#ecfdf5", color: "#166534" }}>{msg}</div>}
          {err && <div className="error-box" style={{ marginTop: 10 }}>{err}</div>}
        </form>

        <div className="card" style={{ marginTop: 14 }}>
          <h3 style={cardTitle}>
            <Clock size={17} color="#0e6bb3" /> {si ? "මගේ ගමන්" : "My Trips"}
          </h3>
          {!data ? (
            <Empty loading si={si} />
          ) : data.logs.length === 0 ? (
            <div style={{ fontSize: 13, color: "#52637a" }}>{si ? "තවම ලොග් කළ ගමන් නැත." : "No trips logged yet."}</div>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table className="c2-trend-table">
                <thead>
                  <tr>
                    <th style={{ textAlign: "left" }}>{si ? "දිනය" : "Date"}</th>
                    <th>{si ? "බෝට්ටුව" : "Boat"}</th>
                    <th>km</th>
                    <th>AI L</th>
                    <th>{si ? "සැබෑ" : "Real"} L</th>
                    <th>{si ? "වෙනස" : "Diff"}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.logs.map((l) => {
                    const d = Math.round((l.actualLiters / l.predictedLiters - 1) * 100);
                    return (
                      <tr key={l._id}>
                        <td style={{ textAlign: "left" }}>{new Date(l.tripDate).toLocaleDateString(si ? "si-LK" : "en-GB")}</td>
                        <td>{l.boatType}</td>
                        <td>{l.oneWayKm ?? "--"}</td>
                        <td>{Math.round(l.predictedLiters * 10) / 10}</td>
                        <td>
                          <b>{l.actualLiters}</b>
                        </td>
                        <td style={{ color: Math.abs(d) > 20 ? "#d97706" : "#15803d" }}>
                          {d > 0 ? "+" : ""}
                          {d}%
                        </td>
                        <td>
                          <button type="button" className="c4-icon-btn" title={si ? "මකන්න" : "Delete"} onClick={() => remove(l._id)}>
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="c1-col-right">
        <div className="card">
          <h3 style={cardTitle}>
            <ShieldCheck size={17} color="#16a34a" /> {si ? "සැබෑ දත්ත වලින් AI ගැලපීම" : "AI Calibration From Real Trips"}
          </h3>
          <div style={cardSub}>
            {si
              ? "සියලු ධීවරයන්ගේ ලොග් එකතු කර, බෝට්ටු වර්ගය අනුව (සැබෑ ÷ AI) මධ්‍යස්ථය ගණනය කරයි. ගමන් අඩු නම් බලපෑම අඩුවෙන් යොදයි."
              : "Pools every fisher's logs and takes the median (real ÷ AI) per boat type. With few trips the effect is shrunk towards 1."}
          </div>
          <table className="c2-trend-table">
            <thead>
              <tr>
                <th style={{ textAlign: "left" }}>{si ? "බෝට්ටුව" : "Boat"}</th>
                <th>{si ? "ගමන්" : "Trips"}</th>
                <th>{si ? "සැබෑ ÷ AI" : "Real ÷ AI"}</th>
                <th>AI {si ? "දෝෂය" : "error"}</th>
                <th>{si ? "තත්ත්වය" : "Status"}</th>
              </tr>
            </thead>
            <tbody>
              {stats.map((x) => (
                <tr key={x.boatType} className={x.boatType === user.boatType ? "src-live" : ""}>
                  <td style={{ textAlign: "left" }}>
                    <b>{x.boatType}</b>
                  </td>
                  <td>{x.n}</td>
                  <td>{x.medianRatio ? `×${x.medianRatio.toFixed(2)}` : "--"}</td>
                  <td>{x.mapePct != null ? `${x.mapePct}%` : "--"}</td>
                  <td>{x.n >= 3 ? (si ? "✅ යොදයි" : "✅ applied") : si ? `තව ${3 - x.n}ක්` : `${3 - x.n} more`}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {mine && mine.n > 0 && (
            <div className="c4-hint" style={{ marginTop: 10 }}>
              {si
                ? `ඔබේ බෝට්ටු වර්ගයට (${mine.boatType}) සැබෑ ගමන් ${mine.n}ක් ඇත. AI ඇස්තමේන්තුවල සාමාන්‍ය දෝෂය ${mine.mapePct}%.`
                : `${mine.boatType}: ${mine.n} real trips logged. Average AI error ${mine.mapePct}%.`}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
