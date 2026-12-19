import { useState } from "react";
import { formatCr } from "@/lib/rules";
import { bonusNoteLabel, chartModel, conditionLabel, fmtDir, matchLabel, mismatchReason, nearestPoint, type WeatherOps } from "@/lib/weather-ops";

// Series colours validated for the dark chart surface (dataviz validator: lightness band, CVD, contrast all PASS).
const SIM = "#56b17a";
const METAR = "#dc831e";

const css = `
@keyframes wxWipe { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0 0 0 0); } }
@keyframes wxFade { from { opacity: 0; } to { opacity: 1; } }
@keyframes wxStamp { 0% { opacity: 0; transform: scale(1.6) rotate(-8deg); } 70% { opacity: 1; transform: scale(0.95) rotate(-8deg); } 100% { opacity: 1; transform: scale(1) rotate(-8deg); } }
.wx-draw { clip-path: inset(0 100% 0 0); animation: wxWipe 1.6s ease-out forwards; }
.wx-draw-late { animation-delay: .35s; }
.wx-fade { opacity: 0; animation: wxFade .5s ease-out 1.7s forwards; }
.wx-stamp { opacity: 0; transform-origin: center; animation: wxStamp .45s ease-out 1.9s forwards; }
@media (prefers-reduced-motion: reduce) { .wx-draw, .wx-fade, .wx-stamp { animation: none; clip-path: none; opacity: 1; } .wx-stamp { transform: rotate(-8deg); } }
`;

/** CR-85: "METAR vs simulator" — both wind lines draw themselves; when they overlap the MATCH stamp drops in. */
export function WeatherOpsPanel({ data }: { data: WeatherOps }) {
  const [hover, setHover] = useState<number | null>(null);
  const m = chartModel(data);
  const p = hover === null ? null : nearestPoint(m, hover);
  const matched = data.match === "MATCH";
  const effects = matched && data.level > 0;
  const metarWind = data.metar ? `${fmtDir(data.metar.wdir)} ${data.metar.wspd ?? "—"} kt${data.metar.wgst ? ` G${data.metar.wgst}` : ""}` : "—";
  const simWind = data.sim_wspd !== null ? `${fmtDir(data.sim_wdir)} ${data.sim_wspd} kt` : "—";
  const lastSim = m.points.length ? m.points[m.points.length - 1] : null;
  return <div className="border-b border-border pb-4">
    <style>{css}</style>
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <p className="text-xs uppercase text-muted-foreground">Real weather · {data.airport}{data.station && data.station !== data.airport ? ` (METAR ${data.station}, ${data.station_nm} NM)` : ""}</p>
      {data.conditions.length > 0 && <div className="flex flex-wrap gap-1">
        {data.conditions.map((c) => <span key={c} className="border border-amber/40 px-1.5 py-0.5 text-[11px] uppercase text-amber">{conditionLabel[c] ?? c}{c === "CROSSWIND" && data.xwind_kt !== null ? ` ${data.xwind_kt} kt` : ""}</span>)}
      </div>}
    </div>

    {m.points.length > 1 ? <figure className="relative mt-3">
      <div className="mb-1 flex gap-4 text-xs text-muted-foreground" aria-hidden="true">
        <span className="flex items-center gap-1.5"><svg width="18" height="6"><line x1="0" y1="3" x2="18" y2="3" stroke={METAR} strokeWidth="2" strokeDasharray="4 3" /></svg>METAR wind</span>
        <span className="flex items-center gap-1.5"><svg width="18" height="6"><line x1="0" y1="3" x2="18" y2="3" stroke={SIM} strokeWidth="2" /></svg>Simulator wind ({data.sim ?? "ACARS"})</span>
      </div>
      <svg viewBox={`0 0 ${m.width} ${m.height}`} className="w-full touch-none" role="img"
        aria-label={`Wind on final: METAR ${metarWind}, simulator ${simWind}. ${matched ? "Match." : matchLabel[data.match]}`}
        onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setHover(((e.clientX - r.left) / r.width) * m.width); }}
        onPointerLeave={() => setHover(null)}>
        {m.ticksKt.map((k) => <g key={`k${k}`}>
          <line x1={m.pad.l} x2={m.width - m.pad.r} y1={m.y(k)} y2={m.y(k)} className="stroke-border" strokeWidth="1" opacity={k === 0 ? 1 : 0.5} />
          <text x={m.pad.l - 6} y={m.y(k) + 3} textAnchor="end" className="fill-muted-foreground text-[10px]">{k}</text>
        </g>)}
        {m.ticksT.map((t) => <text key={`t${t}`} x={m.x(t)} y={m.height - 8} textAnchor="middle" className="fill-muted-foreground text-[10px]">{t === 0 ? "TD" : `${t}s`}</text>)}
        <text x={m.pad.l - 6} y={m.pad.t - 2} textAnchor="end" className="fill-muted-foreground text-[10px]">kt</text>
        {m.bandTop !== null && m.bandBottom !== null && <rect className="wx-fade" x={m.pad.l} width={m.width - m.pad.l - m.pad.r} y={m.bandTop} height={Math.max(0, m.bandBottom - m.bandTop)} fill={METAR} fillOpacity="0.14" />}
        {m.gustY !== null && <line className="wx-fade" x1={m.pad.l} x2={m.width - m.pad.r} y1={m.gustY} y2={m.gustY} stroke={METAR} strokeWidth="1" strokeDasharray="1 3" />}
        {m.metarY !== null && <path className="wx-draw" d={`M${m.pad.l},${m.metarY} L${m.width - m.pad.r},${m.metarY}`} fill="none" stroke={METAR} strokeWidth="2" strokeDasharray="4 3" />}
        {m.simPath && <path className="wx-draw wx-draw-late" d={m.simPath} fill="none" stroke={SIM} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />}
        {m.metarY !== null && <text className="wx-fade fill-foreground text-[10px]" x={m.width - m.pad.r + 6} y={m.metarY + 3}>METAR {data.metar?.wspd} kt</text>}
        {lastSim && <text className="wx-fade fill-foreground text-[10px]" x={m.width - m.pad.r + 6} y={Math.abs(lastSim.y - (m.metarY ?? -99)) < 12 ? lastSim.y + 14 : lastSim.y + 3}>Sim {Math.round(lastSim.kt)} kt</text>}
        {p && <g pointerEvents="none">
          <line x1={p.x} x2={p.x} y1={m.pad.t} y2={m.height - m.pad.b} className="stroke-muted-foreground" strokeWidth="1" />
          <circle cx={p.x} cy={p.y} r="4" fill={SIM} className="stroke-card" strokeWidth="2" />
        </g>}
      </svg>
      {p && <div className="readout pointer-events-none absolute right-2 top-7 border border-border bg-card px-2 py-1 text-xs">
        {p.t === 0 ? "Touchdown" : `${Math.round(-p.t)} s before touchdown`} · {Math.round(p.agl)} ft<br />
        Sim {fmtDir(p.dir)} {Math.round(p.kt)} kt · METAR {metarWind}
      </div>}
      {matched && <div className="wx-stamp pointer-events-none absolute left-[45%] top-[30%] border-2 border-primary px-3 py-1 text-lg font-bold tracking-widest text-primary" style={{ background: "color-mix(in oklab, var(--card) 70%, transparent)" }}>MATCH</div>}
    </figure> : <p className="mt-2 text-xs text-muted-foreground">{matchLabel[data.match]}</p>}

    <dl className="readout mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
      <div><dt className="text-muted-foreground">METAR</dt><dd>{metarWind}{data.flight_cat && data.flight_cat !== "VFR" ? ` · ${data.flight_cat}` : ""}</dd></div>
      <div><dt className="text-muted-foreground">Simulator</dt><dd>{simWind}</dd></div>
      <div><dt className="text-muted-foreground">Crosswind</dt><dd>{data.xwind_kt !== null ? `${data.xwind_kt} kt` : "—"}{data.final_track !== null ? ` · track ${fmtDir(data.final_track)}` : ""}</dd></div>
      <div><dt className="text-muted-foreground">Drift check</dt><dd>{data.drift_err_kt !== null ? `±${data.drift_err_kt} kt` : "—"}</dd></div>
    </dl>
    {data.metar?.raw && <p className="mt-2 break-all font-mono text-[11px] text-muted-foreground">{data.metar.raw}</p>}
    {data.unverified && data.unverified.length > 0 && <p className="mt-2 text-xs text-amber">
      Not credited (your simulator did not confirm it): {data.unverified.map((c) => conditionLabel[c] ?? c).join(", ")}.
    </p>}
    <p className={`mt-2 text-xs ${effects ? "text-primary" : "text-muted-foreground"}`}>
      {matched ? (effects
        ? <>Weather level {data.level}: landing rating ×{Number(data.rep_mult).toFixed(2)}{data.punct_exempt ? " · a late arrival is not rated" : ""}{data.bonus_sc > 0 ? ` · bonus +${formatCr(data.bonus_sc)}` : data.bonus_note ? ` · ${bonusNoteLabel[data.bonus_note] ?? data.bonus_note}` : ""}{data.is_record ? " · new crosswind record" : ""}</>
        : (data.punct_tol && data.punct_tol > 1
          ? `Match in real wind: no weather bonus, but a delay of up to ${Math.round((data.punct_tol - 1) * 100)}% of the scheduled block is forgiven.`
          : "Match, but the weather was easy: nothing to add."))
        : data.level === 0 && (data.match === "MISMATCH" || data.match === "DRIFT_MISMATCH")
          ? "Easy weather: nothing was at stake, so this flight is rated exactly as it would be without weather."
          : mismatchReason(data) ?? matchLabel[data.match]}
    </p>
    {matched && data.dir_checked === false && <p className="mt-1 text-xs text-muted-foreground">Wind direction was not compared: the wind was too light for a meaningful direction (under 8 kt).</p>}
    <details className="mt-3 text-xs text-muted-foreground">
      <summary className="cursor-pointer select-none text-foreground">How is this rated?</summary>
      <div className="mt-2 space-y-2">
        <p><strong className="text-foreground">1. The real weather.</strong> After your PIREP we take the METAR of the airport you landed at (or the nearest station within 20 NM) that was valid at touchdown (at most 75 minutes old). Only the METAR decides what the weather was: crosswind on your final track of 15 kt or more (25 kt = double), gusts of 25 kt or more, IFR / LIFR, snow or freezing rain, thunderstorm. Together that is a level from 0 to 3.</p>
        <p><strong className="text-foreground">2. Your simulator.</strong> ACARS 1.6.0 records the wind your simulator showed on the last minutes of the approach (every 5 s below 3 000 ft). It matches when the speed is within 10 kt of the METAR and, if both winds are at least 8 kt, the direction is within 30° (a variable sector such as 070V140 widens that by 20°). Snow, thunderstorm, gusts and crosswind need the direction to be compared from 5 kt. IMC needs your simulator visibility to be low too.</p>
        <p><strong className="text-foreground">3. Drift check.</strong> The path you actually flew has to show the drift that the wind you report would cause, so a number typed into a script does not pass.</p>
        <p><strong className="text-foreground">4. What a match gives.</strong> Level 1–3: landing rating ×(1 + 0.10 × level), a late arrival is not rated, a bonus of 3% × level of the flight revenue (max 3 000 SC, 3 per day, not after a hard landing or on a flight under PIREP review). Level 0 with a real wind in the METAR (8 kt or more): no bonus, but up to 15% of the scheduled block is forgiven.</p>
        <p><strong className="text-foreground">5. What it never does.</strong> No weather in your simulator, an older ACARS, a calm day or no METAR nearby: the flight is rated exactly as before. A "no match" never costs you anything.</p>
      </div>
    </details>
  </div>;
}
