import React, { useMemo, useState } from "react";
import { motion } from "framer-motion";
import { CalendarClock, Edit3, Snowflake, Sun, Thermometer, TrendingDown, TrendingUp } from "lucide-react";

/**
 * Component 3 — extra tabs:
 *   FreshnessTab  -> how long the catch stays fresh (timeline + storage comparison + live air temp)
 *   PriceTrendTab -> real HARTI weekly prices + 7-day forecast + "sell today or wait?"
 */

export const GRADE_COLOR = { A: "#16a34a", B: "#f59e0b", C: "#f97316", Spoiled: "#dc2626" };
const GRADE_LABEL = {
  A: { si: "A — ඉතා නැවුම්", en: "A — Fresh" },
  B: { si: "B — සාමාන්‍ය", en: "B — Neutral" },
  C: { si: "C — අඩු මිලට", en: "C — Discount" },
  Spoiled: { si: "නරක් වී ඇත", en: "Spoiled" },
};
const ICE_MODES = { Proper_Crushed_Ice_0C: 6, Chilled_Storage_5C: 4, Poor_Icing_10C: 2, Warm_Display_15C: 1 };

const fmtRs = (v) => `Rs ${Math.round(Number(v) || 0).toLocaleString()}`;
const fmtH = (h, si) => {
  if (h == null) return si ? "පැය 72ට වැඩි" : "> 72 h";
  if (h < 48) return si ? `පැය ${Math.round(h)}` : `${Math.round(h)} h`;
  return si ? `දින ${(h / 24).toFixed(1)}` : `${(h / 24).toFixed(1)} days`;
};
const fmtDay = (iso, si) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString(si ? "si-LK" : "en-GB", { day: "numeric", month: "short" });

export function SourceTag({ kind, si, children }) {
  const s = {
    live: { bg: "#dcfce7", fg: "#166534", si: "සජීවී", en: "Live" },
    history: { bg: "#f1f5f9", fg: "#475569", si: "ඉතිහාසය", en: "History" },
    calc: { bg: "#dbeafe", fg: "#1e40af", si: "ගණනය කළ", en: "Calculated" },
    forecast: { bg: "#ede9fe", fg: "#5b21b6", si: "අනාවැකිය", en: "Forecast" },
  }[kind];
  return (
    <span className="c3-src-tag">
      <b style={{ background: s.bg, color: s.fg }}>{si ? s.si : s.en}</b>
      {children && <em>{children}</em>}
    </span>
  );
}

function EmptyInsight({ si, onEdit }) {
  return (
    <div className="card" style={{ textAlign: "center", padding: 28 }}>
      <p style={{ fontSize: 14, color: "#334155", marginBottom: 12 }}>
        {si ? "මුලින්ම ඔබේ මාළු අස්වැන්නේ විස්තර ඇතුළත් කරන්න." : "Enter your catch details first."}
      </p>
      <button type="button" className="btn-primary c1-check-btn" onClick={onEdit} style={{ margin: "0 auto" }}>
        <Edit3 size={14} /> {si ? "විස්තර ඇතුළත් කරන්න" : "Enter details"}
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Freshness                                                           */
/* ------------------------------------------------------------------ */

function FishBox({ freshness, grade, storageMode, si }) {
  const ice = ICE_MODES[storageMode] || 0;
  const hot = storageMode === "Ambient_Tropical_30C" || storageMode === "Ambient_Shade_25C";
  // Fresh fish is silver-blue; it dulls towards grey-brown as freshness drops
  const f = Math.max(0, Math.min(100, freshness)) / 100;
  const body = `rgb(${Math.round(150 + (1 - f) * 40)}, ${Math.round(170 + f * 40 - (1 - f) * 60)}, ${Math.round(185 + f * 50 - (1 - f) * 110)})`;
  return (
    <div className="c3-fishbox" aria-hidden="true">
      {hot && <Sun className="c3-fishbox-sun" size={34} color="#f59e0b" />}
      {/* One lap = sleep → wake → swim a round → turn → sleep facing the other way; slower when less fresh */}
      <div className="c3-fishbox-tub" style={{ "--lap": `${freshness >= 70 ? 24 : freshness >= 35 ? 32 : 40}s` }}>
        <svg className={`c3-fishbox-fish ${freshness >= 70 ? "healthy" : freshness >= 35 ? "tired" : "sick"}`} viewBox="0 0 120 50">
          <path className="c3-fish-tail" d="M92 25 L118 8 L112 25 L118 42 Z" fill={body} />
          <ellipse cx="52" cy="25" rx="44" ry="17" fill={body} />
          <path d="M40 10 Q52 -2 66 10" fill={body} />
          <circle cx="20" cy="21" r="4" fill={f > 0.5 ? "#0f172a" : "#64748b"} />
          <circle cx="19" cy="20" r="1.4" fill="#fff" opacity={f} />
          {/* Sleepy eyelid: mostly closed, slowly half-opens, then drifts shut again */}
          <ellipse className="c3-eyelid" cx="20" cy="21" rx="5.2" ry="5.2" fill={body} />
          <path className="c3-eyelid-line" d="M15 21 Q20 24 25 21" stroke="rgba(15,23,42,0.55)" strokeWidth="1.2" fill="none" />
          <path d="M60 14 Q66 25 60 36" stroke="rgba(0,0,0,0.15)" strokeWidth="2" fill="none" />
        </svg>
        <span className="c3-zzz" aria-hidden="true">
          <i>z</i>
          <i>z</i>
          <i>Z</i>
        </span>
        {Array.from({ length: ice }, (_, i) => (
          <span key={i} className="c3-ice" style={{ left: `${8 + i * 15}%`, animationDelay: `${-i * 0.7}s` }} />
        ))}
        {hot && [0, 1, 2].map((i) => <span key={i} className="c3-heat" style={{ left: `${25 + i * 22}%`, animationDelay: `${-i * 0.9}s` }} />)}
      </div>
      <div className="c3-fishbox-meter">
        <motion.span initial={{ width: 0 }} animate={{ width: `${freshness}%` }} transition={{ duration: 0.8 }} style={{ background: GRADE_COLOR[grade] }} />
      </div>
      <div className="c3-fishbox-label">
        <b style={{ color: GRADE_COLOR[grade] }}>{freshness}%</b> {si ? "නැවුම්" : "fresh"} · {GRADE_LABEL[grade]?.[si ? "si" : "en"]}
      </div>
    </div>
  );
}

function FreshnessChart({ timeline, nowH, si }) {
  const W = 640;
  const H = 220;
  const P = { l: 38, r: 12, t: 12, b: 28 };
  const maxH = timeline[timeline.length - 1]?.h || 72;
  const x = (h) => P.l + (h / maxH) * (W - P.l - P.r);
  const y = (v) => P.t + (1 - v / 100) * (H - P.t - P.b);
  const pts = timeline.map((p) => `${x(p.h)},${y(p.freshness_pct)}`).join(" ");
  // Grade bands along the bottom
  const bands = [];
  timeline.forEach((p, i) => {
    const prev = bands[bands.length - 1];
    if (!prev || prev.grade !== p.grade) bands.push({ grade: p.grade, from: p.h, to: timeline[i + 1]?.h ?? p.h });
    else prev.to = timeline[i + 1]?.h ?? p.h;
  });
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(f * maxH));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="c3-chart" role="img" aria-label={si ? "නැවුම් බව කාලයත් සමඟ" : "Freshness over time"}>
      {[0, 25, 50, 75, 100].map((v) => (
        <g key={v}>
          <line x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} stroke="#e2e8f0" />
          <text x={P.l - 6} y={y(v) + 4} textAnchor="end" className="c3-axis">
            {v}%
          </text>
        </g>
      ))}
      {bands.map((b, i) => (
        <rect key={i} x={x(b.from)} y={H - P.b + 4} width={Math.max(2, x(b.to) - x(b.from))} height={7} rx={3} fill={GRADE_COLOR[b.grade]} />
      ))}
      {ticks.map((h) => (
        <text key={h} x={x(h)} y={H - 4} textAnchor="middle" className="c3-axis">
          {h}h
        </text>
      ))}
      <motion.polyline
        points={pts}
        fill="none"
        stroke="#0e6bb3"
        strokeWidth="3"
        strokeLinejoin="round"
        initial={{ pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 1 }}
      />
      {nowH <= maxH && (
        <g>
          <line x1={x(nowH)} x2={x(nowH)} y1={P.t} y2={H - P.b} stroke="#0f172a" strokeDasharray="4 4" />
          <text x={x(nowH) + 4} y={P.t + 10} className="c3-axis" style={{ fontWeight: 800, fill: "#0f172a" }}>
            {si ? "දැන්" : "now"}
          </text>
        </g>
      )}
    </svg>
  );
}

export function FreshnessTab({ result, lang, onEdit }) {
  const si = lang === "si";
  if (!result?.freshness) return <EmptyInsight si={si} onEdit={onEdit} />;
  const f = result.freshness;
  const p = result.perishability;
  const now = f.timeline.reduce((best, t) => (Math.abs(t.h - f.hours_since_landing) < Math.abs(best.h - f.hours_since_landing) ? t : best), f.timeline[0]);
  const cur = f.storage_compare.find((c) => c.storage_mode === f.storage_mode);
  const nextDrop = (() => {
    if (!cur) return null;
    const h = f.hours_since_landing;
    if (cur.a_until_h != null && h < cur.a_until_h) return { to: "B", in: cur.a_until_h - h };
    if (cur.b_until_h != null && h < cur.b_until_h) return { to: "C", in: cur.b_until_h - h };
    if (cur.c_until_h != null && h < cur.c_until_h) return { to: "Spoiled", in: cur.c_until_h - h };
    return null;
  })();
  const gradeNow = { A_Good_Fresh: "A", B_Neutral: "B", C_Acceptable_Discount: "C", Spoiled_Rejected: "Spoiled" }[p.quality_grade] || now.grade;

  return (
    <>
      <div className="c1-dashboard-grid">
        <div className="c1-col-left">
          <div className="card">
            <h3 className="c3-card-title">
              <Snowflake size={17} color="#0ea5e9" /> {si ? "ඔබේ මාළු දැන්" : "Your Catch Now"}
            </h3>
            <div className="c3-card-sub">
              {result.species} · {result.catch_weight_kg} kg · {si ? "ගොඩබෑමෙන් පසු" : "landed"} {fmtH(f.hours_since_landing, si)} {si ? "" : "ago"}
            </div>
            <FishBox freshness={p.freshness_pct} grade={gradeNow} storageMode={f.storage_mode} si={si} />
            <div className="c3-next-drop" style={{ borderColor: nextDrop ? GRADE_COLOR[nextDrop.to] : "#86efac" }}>
              <CalendarClock size={16} />
              {nextDrop ? (
                <span>
                  {si
                    ? `තව ${fmtH(nextDrop.in, si)}කින් "${GRADE_LABEL[nextDrop.to].si}" වෙනවා`
                    : `Drops to "${GRADE_LABEL[nextDrop.to].en}" in ${fmtH(nextDrop.in, si)}`}
                </span>
              ) : (
                <span>{si ? "ඊළඟ පැය 72 තුළ ශ්‍රේණිය වෙනස් නොවේ" : "Grade holds for the next 72 h"}</span>
              )}
            </div>
            {f.species_note && <div className="c3-note">{si ? "මෙම වර්ගයට FAO දත්ත නැති නිසා කෙලවල්ලා දත්ත භාවිතා කළා." : f.species_note}</div>}
          </div>
        </div>
        <div className="c1-col-right">
          <div className="card">
            <h3 className="c3-card-title">
              <TrendingDown size={17} color="#0e6bb3" /> {si ? "නැවුම් බව කාලයත් සමඟ" : "Freshness Over Time"}
            </h3>
            <div className="c3-card-sub">
              {si ? "ඔබේ ගබඩා ක්‍රමයට · පහළ තීරුව = ශ්‍රේණිය" : "For your storage method · bottom strip = grade"}
            </div>
            <FreshnessChart timeline={f.timeline} nowH={f.hours_since_landing} si={si} />
            <div className="c3-grade-legend">
              {Object.keys(GRADE_COLOR).map((g) => (
                <span key={g}>
                  <i style={{ background: GRADE_COLOR[g] }} /> {GRADE_LABEL[g][si ? "si" : "en"]}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      {f.ambient && (
        <div className="card c3-ambient" style={{ marginTop: 14 }}>
          <Thermometer size={20} color="#ef4444" />
          <div>
            <b>
              {si ? `දැන් ${result.origin_harbour.replace(" Fisheries Harbour", "")} උෂ්ණත්වය ${Math.round(f.ambient.temp_c)}°C` : `Now ${Math.round(f.ambient.temp_c)}°C at ${result.origin_harbour.replace(" Fisheries Harbour", "")}`}
            </b>
            <span>
              {f.ambient.no_ice &&
                (si
                  ? ` · අයිස් නැතිව තැබුවොත් ${fmtH(f.ambient.no_ice.a_until_h, si)}කින් ශ්‍රේණිය අඩු වෙලා, ${fmtH(f.ambient.no_ice.c_until_h, si)}කින් නරක් වෙනවා.`
                  : ` · Without ice it drops a grade in ${fmtH(f.ambient.no_ice.a_until_h, si)} and spoils in ${fmtH(f.ambient.no_ice.c_until_h, si)}.`)}
            </span>
            <SourceTag kind="live" si={si}>
              Open-Meteo
            </SourceTag>
          </div>
        </div>
      )}

      <div className="card" style={{ marginTop: 14 }}>
        <h3 className="c3-card-title">
          <Snowflake size={17} color="#0ea5e9" /> {si ? "ගබඩා ක්‍රම සංසන්දනය" : "Storage Methods Compared"}
        </h3>
        <div className="c3-card-sub">{si ? "ගොඩබෑමේ සිට ශ්‍රේණිය වෙනස් වන කාලය" : "Time after landing until each grade change"}</div>
        <div className="c3-storage-list">
          {f.storage_compare.map((c) => {
            const mine = c.storage_mode === f.storage_mode;
            const segs = [
              ["A", 0, c.a_until_h ?? 72],
              ["B", c.a_until_h ?? 72, c.b_until_h ?? 72],
              ["C", c.b_until_h ?? 72, c.c_until_h ?? 72],
              ["Spoiled", c.c_until_h ?? 72, 72],
            ].filter(([, a, b]) => b > a);
            return (
              <div key={c.storage_mode} className={`c3-storage-row${mine ? " mine" : ""}`}>
                <div className="c3-storage-name">
                  {si ? c.si : c.en} {mine && <span className="c3-mine">{si ? "ඔබේ" : "yours"}</span>}
                </div>
                <div className="c3-storage-bar">
                  {segs.map(([g, a, b]) => (
                    <span key={g} style={{ left: `${(a / 72) * 100}%`, width: `${((b - a) / 72) * 100}%`, background: GRADE_COLOR[g] }} />
                  ))}
                </div>
                <div className="c3-storage-val">{c.c_until_h != null ? `${si ? "නරක් වේ" : "spoils"} ${fmtH(c.c_until_h, si)}` : c.a_until_h != null ? `A ${fmtH(c.a_until_h, si)}` : si ? "පැය 72ම A" : "A for 72 h+"}</div>
              </div>
            );
          })}
          <div className="c3-storage-scale">
            <span>0h</span>
            <span>24h</span>
            <span>48h</span>
            <span>72h</span>
          </div>
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Price trend + sell decision                                         */
/* ------------------------------------------------------------------ */

function PriceChart({ history, forecast, si }) {
  const W = 640;
  const H = 240;
  const P = { l: 52, r: 14, t: 14, b: 30 };
  const all = [...history.map((h) => ({ d: h.date, lo: h.low, hi: h.high, v: h.mid })), ...forecast.map((f) => ({ d: f.date, lo: f.low, hi: f.high, v: f.price }))];
  if (!all.length) return null;
  const t = (iso) => new Date(`${iso}T00:00:00`).getTime();
  const t0 = Math.min(...all.map((a) => t(a.d)));
  const t1 = Math.max(...all.map((a) => t(a.d)));
  const vMin = Math.min(...all.map((a) => a.lo)) * 0.95;
  const vMax = Math.max(...all.map((a) => a.hi)) * 1.05;
  const x = (iso) => P.l + ((t(iso) - t0) / Math.max(1, t1 - t0)) * (W - P.l - P.r);
  const y = (v) => P.t + (1 - (v - vMin) / Math.max(1, vMax - vMin)) * (H - P.t - P.b);
  const histLine = history.map((h) => `${x(h.date)},${y(h.mid)}`).join(" ");
  const fcLine = forecast.map((f) => `${x(f.date)},${y(f.price)}`).join(" ");
  const band = [...forecast.map((f) => `${x(f.date)},${y(f.high)}`), ...[...forecast].reverse().map((f) => `${x(f.date)},${y(f.low)}`)].join(" ");
  const yTicks = [0, 0.5, 1].map((k) => vMin + k * (vMax - vMin));
  const todayIso = forecast[0]?.date;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="c3-chart" role="img" aria-label={si ? "මිල ප්‍රවණතාව" : "Price trend"}>
      {yTicks.map((v) => (
        <g key={v}>
          <line x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} stroke="#e2e8f0" />
          <text x={P.l - 6} y={y(v) + 4} textAnchor="end" className="c3-axis">
            {Math.round(v)}
          </text>
        </g>
      ))}
      {forecast.length > 1 && <polygon points={band} fill="rgba(139,92,246,0.14)" />}
      {history.length > 1 && <polyline points={histLine} fill="none" stroke="#16a34a" strokeWidth="2.5" />}
      {history.map((h) => (
        <g key={h.date}>
          <line x1={x(h.date)} x2={x(h.date)} y1={y(h.low)} y2={y(h.high)} stroke="#16a34a" strokeWidth="1.5" opacity="0.5" />
          <circle cx={x(h.date)} cy={y(h.mid)} r="4.5" fill="#16a34a" stroke="#fff" strokeWidth="1.5" />
        </g>
      ))}
      {history.length > 0 && forecast.length > 0 && (
        <line
          x1={x(history[history.length - 1].date)}
          y1={y(history[history.length - 1].mid)}
          x2={x(forecast[0].date)}
          y2={y(forecast[0].price)}
          stroke="#94a3b8"
          strokeDasharray="3 5"
        />
      )}
      <motion.polyline
        points={fcLine}
        fill="none"
        stroke="#7c3aed"
        strokeWidth="2.5"
        strokeDasharray="7 5"
        initial={{ pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 0.9 }}
      />
      {forecast.map((f) => (
        <circle key={f.date} cx={x(f.date)} cy={y(f.price)} r="3" fill="#7c3aed" />
      ))}
      {todayIso && (
        <g>
          <line x1={x(todayIso)} x2={x(todayIso)} y1={P.t} y2={H - P.b} stroke="#0f172a" strokeDasharray="4 4" opacity="0.6" />
          <text x={x(todayIso) + 4} y={P.t + 10} className="c3-axis" style={{ fontWeight: 800, fill: "#0f172a" }}>
            {si ? "අද" : "today"}
          </text>
        </g>
      )}
      {[...history.map((h) => h.date), forecast[forecast.length - 1]?.date].filter(Boolean).map((d, i, arr) =>
        i % Math.ceil(arr.length / 6) === 0 || i === arr.length - 1 ? (
          <text key={d} x={x(d)} y={H - 8} textAnchor="middle" className="c3-axis">
            {fmtDay(d, si)}
          </text>
        ) : null
      )}
    </svg>
  );
}

export function PriceTrendTab({ result, lang, onEdit }) {
  const si = lang === "si";
  const [showAll, setShowAll] = useState(false);
  const outlook = result?.price_outlook;
  const decision = result?.sell_decision;
  const live = outlook?.level_source === "live";
  const latestWeek = useMemo(() => outlook?.history?.[outlook.history.length - 1], [outlook]);
  if (!outlook || !decision) return <EmptyInsight si={si} onEdit={onEdit} />;

  const best = decision.options[decision.best_day];
  const dayWord = (d) => (si ? ["අද", "හෙට", "අනිද්දා"][d] : ["Today", "Tomorrow", "Day after"][d]);
  const up = outlook.change_7d_pct >= 0;

  return (
    <>
      <div className="card c3-decision" style={{ borderColor: decision.best_day === 0 ? "#86efac" : "#c4b5fd" }}>
        <div className="c3-decision-kicker">
          {si ? "විකුණන්න හොඳම දවස" : "Best day to sell"} · {outlook.market_name.replace(" Fishery Harbour Market", "").replace(" Central Fish Market", "").replace(" Fish Market", "")}
        </div>
        <div className="c3-decision-main">
          {decision.best_day === 0
            ? si
              ? "✅ අදම විකුණන්න"
              : "✅ Sell today"
            : si
            ? `🕒 ${dayWord(decision.best_day)} විකුණන්න`
            : `🕒 Sell ${dayWord(decision.best_day).toLowerCase()}`}
        </div>
        <div className="c3-decision-sub">
          {decision.best_day === 0
            ? si
              ? "රැඳී සිටියොත් නැවුම් බව අඩු වෙන නිසා, මිල වැඩි වීමෙන් ලැබෙන ලාභයට වඩා පාඩුව වැඩියි."
              : "Waiting loses more in freshness than any price rise would add."
            : si
            ? `අදට වඩා ${fmtRs(decision.gain_vs_today_lkr)} වැඩිපුර ලැබෙනවා (මිල වැඩිවීම, නැවුම් බව අඩුවීමත් සමඟ).`
            : `${fmtRs(decision.gain_vs_today_lkr)} more than today, after the freshness loss.`}
        </div>
        <div className="c3-options">
          {decision.options.map((o) => (
            <div key={o.day} className={`c3-option${o.day === decision.best_day ? " best" : ""}`}>
              <div className="c3-option-day">
                {dayWord(o.day)} <span>{fmtDay(o.date, si)}</span>
              </div>
              <div className="c3-option-net" style={{ color: o.net_lkr < 0 ? "#dc2626" : "#071e35" }}>
                {fmtRs(o.net_lkr)}
              </div>
              <div className="c3-option-meta">
                {fmtRs(o.price_lkr_per_kg)}/kg · <b style={{ color: GRADE_COLOR[o.grade] }}>{o.grade}</b> {o.freshness_pct}%
              </div>
            </div>
          ))}
        </div>
        <div className="c3-note" style={{ marginTop: 8 }}>
          {si ? "ශුද්ධ ලාභය = මිල × ගුණාත්මක ගුණකය × බර − වෙළඳපොළ ගාස්තු − ප්‍රවාහන වියදම" : "Net = price × quality factor × weight − market fee − transport"}
        </div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, flexWrap: "wrap" }}>
          <div>
            <h3 className="c3-card-title">
              {up ? <TrendingUp size={17} color="#16a34a" /> : <TrendingDown size={17} color="#dc2626" />} {si ? `${result.species} මිල ප්‍රවණතාව` : `${result.species} Price Trend`}
            </h3>
            <div className="c3-card-sub">
              {si ? "කොළ = සැබෑ සතිපතා තොග මිල · දම් = ඊළඟ දින 7 අනාවැකිය" : "Green = real weekly wholesale price · purple = next 7 days forecast"}
            </div>
          </div>
          <div className={`c3-change ${up ? "up" : "down"}`}>
            {up ? "▲" : "▼"} {Math.abs(outlook.change_7d_pct)}% <span>{si ? "දින 7" : "7 days"}</span>
          </div>
        </div>
        <PriceChart history={outlook.history} forecast={outlook.forecast} si={si} />
        <div className="c3-chart-foot">
          {latestWeek ? (
            <SourceTag kind="live" si={si}>
              HARTI · {latestWeek.week} · {latestWeek.location}
            </SourceTag>
          ) : (
            <SourceTag kind="history" si={si}>
              {si ? "මෙම මාළු වර්ගයට HARTI මිලක් නැත, 2023–24 දත්ත" : "HARTI does not report this fish; 2023–24 data"}
            </SourceTag>
          )}
          <SourceTag kind="forecast" si={si}>
            {si ? "අපගේ මිල අනාවැකිය" : "our price forecast"}
          </SourceTag>
        </div>
        <button type="button" className="c2-collapse" style={{ marginTop: 8 }} onClick={() => setShowAll((s) => !s)}>
          <span style={{ fontSize: 13, fontWeight: 700, color: "#0b4f8c" }}>{showAll ? (si ? "වගුව සඟවන්න" : "Hide table") : si ? "දිනපතා වගුව බලන්න" : "Show daily table"}</span>
        </button>
        {showAll && (
          <div style={{ overflowX: "auto", marginTop: 6 }}>
            <table className="c2-trend-table">
              <thead>
                <tr>
                  <th style={{ textAlign: "left" }}>{si ? "දිනය" : "Date"}</th>
                  <th>{si ? "මිල" : "Price"} Rs/kg</th>
                  <th>{si ? "පරාසය" : "Range"}</th>
                  <th style={{ textAlign: "left" }}>{si ? "වර්ගය" : "Kind"}</th>
                </tr>
              </thead>
              <tbody>
                {outlook.history.map((h) => (
                  <tr key={h.date}>
                    <td style={{ textAlign: "left" }}>{fmtDay(h.date, si)}</td>
                    <td>{h.mid.toLocaleString()}</td>
                    <td>
                      {h.low.toLocaleString()}–{h.high.toLocaleString()}
                    </td>
                    <td style={{ textAlign: "left" }}>
                      <SourceTag kind="live" si={si} />
                    </td>
                  </tr>
                ))}
                {outlook.forecast.slice(1).map((f) => (
                  <tr key={f.date}>
                    <td style={{ textAlign: "left" }}>{fmtDay(f.date, si)}</td>
                    <td>{f.price.toLocaleString()}</td>
                    <td>
                      {f.low.toLocaleString()}–{f.high.toLocaleString()}
                    </td>
                    <td style={{ textAlign: "left" }}>
                      <SourceTag kind="forecast" si={si} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!live && (
          <div className="c3-note" style={{ marginTop: 8 }}>
            {si ? "සැබෑ සතිපතා මිලක් නැති නිසා අනාවැකිය 2023–24 මිල මට්ටමෙන් ගණනය කළා." : "No real weekly price for this fish, so the forecast starts from the 2023–24 price level."}
          </div>
        )}
      </div>
    </>
  );
}
