import { diagramView, niceScale, runwayTitle, type Diagram } from "@/lib/airport-diagram";

const C = { bg: "#050a08", ring: "#10b98126", apron: "#12231c", apronLine: "#25443a", twy: "#3f6a58", rwy: "#eafff5", rwyEdge: "#0a1511", label: "#34d399", threshold: "#f59e0b", thresholdHalo: "#050a08", dim: "#8fb3a2", water: "#38bdf8" };
/** Local metres (x east, y north) → SVG user units (y grows downwards). */
const poly = (p: number[]) => { const out: string[] = []; for (let i = 0; i + 1 < p.length; i += 2) out.push(`${p[i]},${-(p[i + 1] ?? 0)}`); return out.join(" "); };

/** North-up vector airport diagram (EFB/ATC style). Pure SVG, no map tiles; strokes are scaled to the view so a 4 km and a 12 km airport both stay legible. */
export function AirportDiagram({ diagram, className }: { diagram: Diagram; className?: string }) {
  const { cx, cy, half } = diagramView(diagram), size = half * 2, minX = cx - half, minY = -cy - half;
  const scale = niceScale(size), font = half * 0.052, minRwy = half * 0.016, minTwy = half * 0.0085;
  // amber threshold numbers with a thin dark outline (paint-order: stroke) so they stand out from the white runway and the dark ground alike
  const thresholdLabel = { fontSize: font, fill: C.threshold, stroke: C.thresholdHalo, strokeWidth: font * 0.22, strokeLinejoin: "round" as const, paintOrder: "stroke" as const, textAnchor: "middle" as const, dominantBaseline: "central" as const, fontFamily: "ui-monospace,monospace", fontWeight: 700 };
  const barX = minX + size * 0.06, barY = minY + size * 0.94, nx = minX + size * 0.92, ny = minY + size * 0.12;
  return <svg viewBox={`${minX} ${minY} ${size} ${size}`} role="img" aria-label={`Airport diagram ${diagram.icao}, north up`} className={className} preserveAspectRatio="xMidYMid meet">
    <rect x={minX} y={minY} width={size} height={size} fill={C.bg} />
    <g fill="none" stroke={C.ring} strokeWidth={half * 0.004}><circle cx={cx} cy={-cy} r={half * 0.33} /><circle cx={cx} cy={-cy} r={half * 0.66} /><circle cx={cx} cy={-cy} r={half * 0.97} /></g>
    <g>{diagram.apr.map((p, i) => <polygon key={`a${i}`} points={poly(p)} fill={C.apron} stroke={C.apronLine} strokeWidth={half * 0.004} strokeLinejoin="round"><title>Apron</title></polygon>)}</g>
    <g fill="none" strokeLinecap="round" strokeLinejoin="round">{diagram.twy.map((t, i) => <polyline key={`t${i}`} points={poly(t.p)} stroke={C.twy} strokeWidth={Math.max(t.w, minTwy)}><title>{t.r ? `Taxiway ${t.r}` : "Taxiway"}</title></polyline>)}</g>
    <g>{diagram.heli.map(([x, y], i) => <g key={`h${i}`}><circle cx={x} cy={-y} r={half * 0.018} fill="none" stroke={C.label} strokeWidth={half * 0.004} /><text x={x} y={-y} fontSize={half * 0.02} fill={C.label} textAnchor="middle" dominantBaseline="central" fontFamily="ui-monospace,monospace">H</text></g>)}</g>
    <g>{diagram.rwy.map((r, i) => <line key={`c${i}`} x1={r.a[0]} y1={-r.a[1]} x2={r.a[2]} y2={-r.a[3]} stroke={C.rwyEdge} strokeWidth={Math.max(r.w, minRwy) * 1.35} strokeLinecap="butt" />)}</g>
    <g>{diagram.rwy.map((r, i) => {
      const [x0, y0, x1, y1] = r.a, w = Math.max(r.w, minRwy), len = Math.hypot(x1 - x0, y1 - y0) || 1, ux = (x1 - x0) / len, uy = (y1 - y0) / len, off = half * 0.02 + font * 1.1; // label centre sits in the approach axis, clear of the runway surface
      return <g key={`r${i}`}>
        <line x1={x0} y1={-y0} x2={x1} y2={-y1} stroke={r.s === "water" ? C.water : C.rwy} strokeWidth={w} strokeLinecap="butt"><title>{`${runwayTitle(r)} · ${r.l} × ${r.w} m${r.s ? ` · ${r.s}` : ""}`}</title></line>
        {r.ends[0] && <text x={x0 - ux * off} y={-(y0 - uy * off)} {...thresholdLabel}>{r.ends[0]}</text>}
        {r.ends[1] && <text x={x1 + ux * off} y={-(y1 + uy * off)} {...thresholdLabel}>{r.ends[1]}</text>}
      </g>;
    })}</g>
    <g stroke={C.dim} strokeWidth={half * 0.006} fill="none"><path d={`M${barX} ${barY}H${barX + scale.meters}M${barX} ${barY - half * 0.025}V${barY + half * 0.025}M${barX + scale.meters} ${barY - half * 0.025}V${barY + half * 0.025}`} /></g>
    <text x={barX + scale.meters + half * 0.04} y={barY} fontSize={font * 0.85} fill={C.dim} dominantBaseline="central" fontFamily="ui-monospace,monospace">{scale.label}</text>
    <g><path d={`M${nx} ${ny - half * 0.09}L${nx + half * 0.04} ${ny + half * 0.01}L${nx} ${ny - half * 0.012}L${nx - half * 0.04} ${ny + half * 0.01}Z`} fill={C.dim} /><text x={nx} y={ny + half * 0.075} fontSize={font * 0.9} fill={C.dim} textAnchor="middle" dominantBaseline="central" fontFamily="ui-monospace,monospace" fontWeight={600}>N</text></g>
    {diagram.src === "schematic" && <text x={cx} y={minY + size * 0.07} fontSize={font * 0.8} fill="#f5b942" textAnchor="middle" fontFamily="ui-monospace,monospace">SCHEMATIC · orientation unknown</text>}
  </svg>;
}
