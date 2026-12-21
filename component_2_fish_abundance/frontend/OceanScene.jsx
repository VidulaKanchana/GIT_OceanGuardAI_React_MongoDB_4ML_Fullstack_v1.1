import React, { useMemo } from "react";
import { Droplets, MapPin, Navigation, Thermometer } from "lucide-react";

// Small deterministic random so the scene does not reshuffle on every render
function seeded(seed) {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const FISH_COUNT = { High: 7, Medium: 4, Low: 1 };
const FISH_COLORS = ["#fbbf24", "#f97316", "#38bdf8", "#e2e8f0", "#facc15", "#fb7185", "#a5f3fc"];

function Fish({ color }) {
  return (
    <svg viewBox="0 0 60 30" width="100%" height="100%" aria-hidden="true">
      <path d="M44 15 L58 4 L55 15 L58 26 Z" fill={color} opacity="0.9" />
      <ellipse cx="26" cy="15" rx="22" ry="10" fill={color} />
      <path d="M18 6 Q26 0 34 6" fill={color} opacity="0.85" />
      <path d="M30 9 Q34 15 30 21" stroke="rgba(0,0,0,0.18)" strokeWidth="1.5" fill="none" />
      <circle cx="12" cy="13" r="2.6" fill="#0f172a" />
      <circle cx="11.3" cy="12.3" r="0.9" fill="#fff" />
    </svg>
  );
}

function sstNote(sst, si) {
  if (sst == null) return "";
  const d = Math.abs(sst - 28.5);
  if (d <= 1) return si ? "මාළුවන්ට හොඳම" : "ideal for fish";
  return sst > 28.5 ? (si ? "ටිකක් උණුසුම්" : "a bit warm") : si ? "ටිකක් සීතල" : "a bit cool";
}

function chlNote(chl, si) {
  if (chl == null) return "";
  if (chl >= 0.5) return si ? "ආහාර බහුලයි" : "rich in food";
  if (chl >= 0.2) return si ? "ආහාර මධ්‍යම" : "moderate food";
  return si ? "ආහාර අඩුයි" : "low food";
}

export default function OceanScene({ zone, si }) {
  const level = zone?.pfz_level || "Low";
  const chl = zone?.chl_mg_m3;
  const cur = zone?.current_speed_ms;
  const depth = zone?.depth_m;
  const curDeg = zone?.current_to_deg;

  const scene = useMemo(() => {
    const rnd = seeded((zone?.cell || 7) * 97 + 13);
    const fish = Array.from({ length: FISH_COUNT[level] ?? 2 }, (_, i) => {
      const dirRight = rnd() > 0.35;
      const size = 22 + rnd() * 16;
      return {
        top: 28 + rnd() * 40,
        size,
        dur: 9 + rnd() * 9,
        delay: -rnd() * 18,
        bob: 1.6 + rnd() * 1.6,
        dirRight,
        color: FISH_COLORS[i % FISH_COLORS.length],
      };
    });
    const planktonN = chl == null ? 6 : Math.max(5, Math.min(34, Math.round(chl * 40)));
    const plankton = Array.from({ length: planktonN }, () => ({
      left: rnd() * 100,
      top: 18 + rnd() * 62,
      size: 2 + rnd() * 3,
      dur: 5 + rnd() * 6,
      delay: -rnd() * 10,
    }));
    const bubbles = Array.from({ length: 9 }, () => ({
      left: rnd() * 100,
      size: 3 + rnd() * 6,
      dur: 4 + rnd() * 5,
      delay: -rnd() * 9,
    }));
    const weeds = Array.from({ length: 7 }, () => ({
      left: rnd() * 96,
      h: 14 + rnd() * 20,
      delay: -rnd() * 4,
    }));
    const streaks = Array.from({ length: 6 }, () => ({
      top: 30 + rnd() * 40,
      w: 30 + rnd() * 50,
      delay: -rnd() * 6,
    }));
    return { fish, plankton, bubbles, weeds, streaks };
  }, [zone?.cell, level, chl]);

  // Current: horizontal component decides which way the streaks flow; faster current = faster streaks
  const flowRight = curDeg == null ? true : Math.sin((curDeg * Math.PI) / 180) >= 0;
  const streakDur = cur ? Math.max(1.6, Math.min(7, 1.2 / Math.max(cur, 0.05))) : 5;
  // Deeper water = darker bottom
  const deep = depth == null ? 0.5 : Math.min(1, Math.log10(Math.max(depth, 10)) / 3.5);
  const bottom = `rgb(${Math.round(12 - 8 * deep)}, ${Math.round(74 - 44 * deep)}, ${Math.round(120 - 50 * deep)})`;
  const depthPct = depth == null ? 50 : Math.round(deep * 100);

  if (!zone) return null;

  return (
    <div className="c2-ocean" style={{ "--ocean-bottom": bottom }} role="img" aria-label={si ? "කලාපයේ මුහුදු තත්ත්වය" : "Sea conditions at the zone"}>
      {/* Sun rays */}
      <div className="c2-ocean-rays" />

      {/* Surface waves */}
      <svg className="c2-ocean-wave c2-ocean-wave--back" viewBox="0 0 1200 40" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 22 Q75 8 150 22 T300 22 T450 22 T600 22 T750 22 T900 22 T1050 22 T1200 22 V0 H0 Z" />
      </svg>
      <svg className="c2-ocean-wave c2-ocean-wave--front" viewBox="0 0 1200 40" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 18 Q50 30 100 18 T200 18 T300 18 T400 18 T500 18 T600 18 T700 18 T800 18 T900 18 T1000 18 T1100 18 T1200 18 V0 H0 Z" />
      </svg>

      {/* Chlorophyll / plankton */}
      {scene.plankton.map((p, i) => (
        <span
          key={`p${i}`}
          className="c2-ocean-plankton"
          style={{ left: `${p.left}%`, top: `${p.top}%`, width: p.size, height: p.size, animationDuration: `${p.dur}s`, animationDelay: `${p.delay}s` }}
        />
      ))}

      {/* Current streaks */}
      {scene.streaks.map((s, i) => (
        <span
          key={`s${i}`}
          className={`c2-ocean-streak ${flowRight ? "" : "c2-ocean-streak--left"}`}
          style={{ top: `${s.top}%`, width: s.w, animationDuration: `${streakDur}s`, animationDelay: `${s.delay}s` }}
        />
      ))}

      {/* Fish */}
      {scene.fish.map((f, i) => (
        <div
          key={`f${i}`}
          className={`c2-ocean-fish ${f.dirRight ? "c2-ocean-fish--right" : "c2-ocean-fish--left"}`}
          style={{ top: `${f.top}%`, width: f.size, height: f.size / 2, animationDuration: `${f.dur}s`, animationDelay: `${f.delay}s` }}
        >
          <div className="c2-ocean-fish-body" style={{ animationDuration: `${f.bob}s` }}>
            <Fish color={f.color} />
          </div>
        </div>
      ))}

      {/* Bubbles */}
      {scene.bubbles.map((b, i) => (
        <span
          key={`b${i}`}
          className="c2-ocean-bubble"
          style={{ left: `${b.left}%`, width: b.size, height: b.size, animationDuration: `${b.dur}s`, animationDelay: `${b.delay}s` }}
        />
      ))}

      {/* Seabed */}
      {scene.weeds.map((w, i) => (
        <span key={`w${i}`} className="c2-ocean-weed" style={{ left: `${w.left}%`, height: w.h, animationDelay: `${w.delay}s` }} />
      ))}
      <svg className="c2-ocean-bed" viewBox="0 0 400 30" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 14 Q40 4 90 12 T190 10 T300 14 T400 9 V30 H0 Z" />
      </svg>

      {/* Depth gauge */}
      <div className="c2-ocean-gauge" aria-hidden="true">
        <span style={{ height: `${Math.max(12, depthPct)}%` }} />
      </div>

      {/* Readings */}
      <div className="c2-ocean-chip c2-ocean-chip--tl">
        <Thermometer size={14} color="#ef4444" />
        <div>
          <b>{zone.sst_c ?? "—"}°C</b>
          <span>
            {si ? "උෂ්ණත්වය" : "Sea temp"} · {sstNote(zone.sst_c, si)}
          </span>
        </div>
      </div>
      <div className="c2-ocean-chip c2-ocean-chip--tr">
        <Droplets size={14} color="#16a34a" />
        <div>
          <b>{chl ?? "—"} mg/m³</b>
          <span>
            {si ? "ක්ලෝරෝෆිල්" : "Chlorophyll"} · {chlNote(chl, si)}
          </span>
        </div>
      </div>
      <div className="c2-ocean-chip c2-ocean-chip--bl">
        <Navigation size={14} color="#6366f1" style={curDeg != null ? { transform: `rotate(${curDeg - 45}deg)` } : undefined} />
        <div>
          <b>{cur ?? "—"} m/s</b>
          <span>{si ? "සාගර ධාරාව" : "Current"}{curDeg != null ? ` · ${curDeg}°` : ""}</span>
        </div>
      </div>
      <div className="c2-ocean-chip c2-ocean-chip--br">
        <MapPin size={14} color="#0e6bb3" />
        <div>
          <b>{depth != null ? `${depth} m` : "—"}</b>
          <span>{si ? "ගැඹුර" : "Depth"}</span>
        </div>
      </div>
    </div>
  );
}
