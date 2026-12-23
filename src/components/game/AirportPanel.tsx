import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Info, Warehouse } from "lucide-react";
import { AirportDiagram } from "@/components/game/AirportDiagram";
import { mergeRunways } from "@/lib/airport-diagram-geo";
import { airportDiagramQuery, diagramFailureText, requestDiagramRetry, runwayTitle, schematicDiagram, type DiagramAirport } from "@/lib/airport-diagram";
import { airportTrafficQuery, shareRows } from "@/lib/airport-traffic";

const SHADES = ["#d1fae5", "#a7f3d0", "#6ee7b7", "#34d399", "#10b981"], OTHER = "#27403a";
function Donut({ rows, center, label }: { rows: { flights: number; other?: boolean }[]; center: number; label: string }) {
  const total = rows.reduce((s, r) => s + r.flights, 0) || 1, r = 38, circ = 2 * Math.PI * r;
  let acc = 0;
  return <svg viewBox="0 0 100 100" className="h-24 w-24 shrink-0" role="img" aria-label={`${center} ${label}`}>
    <circle cx="50" cy="50" r={r} fill="none" stroke={OTHER} strokeWidth="9" />
    {rows.map((row, i) => { const len = (row.flights / total) * circ, el = <circle key={i} cx="50" cy="50" r={r} fill="none" stroke={row.other ? OTHER : SHADES[i % SHADES.length]} strokeWidth="9" strokeDasharray={`${Math.max(0, len - 0.8)} ${circ}`} strokeDashoffset={-acc} transform="rotate(-90 50 50)" />; acc += len; return el; })}
    <text x="50" y="49" textAnchor="middle" fontSize="17" fill="currentColor" fontFamily="ui-monospace,monospace" fontWeight="600">{center}</text>
    <text x="50" y="63" textAnchor="middle" fontSize="7.5" fill="#8fb3a2" fontFamily="ui-monospace,monospace">{label.toUpperCase()}</text>
  </svg>;
}
function Legend({ rows }: { rows: { name?: string; model?: string; manufacturer?: string; flights: number; pct: number; other?: boolean }[] }) {
  return <ul className="min-w-0 flex-1 space-y-1.5 text-xs">{rows.map((r, i) => <li key={i} className="flex items-center gap-2"><span className="h-2 w-2 shrink-0 rounded-[2px]" style={{ background: r.other ? OTHER : SHADES[i % SHADES.length] }} /><span className="min-w-0 flex-1 truncate" title={r.other ? "Other" : r.name ?? `${r.manufacturer} ${r.model}`}>{r.other ? "Other" : r.name ?? <><span className="readout text-primary">{r.model}</span> <span className="text-muted-foreground">{r.manufacturer}</span></>}</span><span className="readout text-muted-foreground">{r.pct}%</span></li>)}</ul>;
}

/** Airport panel for a company base: vector diagram + counters + runways, and a lazily loaded Traffic section. */
export function AirportPanel({ airport, icao, baseType, isHq = false, embedded = false }: { airport: DiagramAirport | null; icao: string; baseType?: string; isHq?: boolean; embedded?: boolean }) {
  const [trafficOpen, setTrafficOpen] = useState(false);
  const fallback = useMemo(() => schematicDiagram(airport ?? { icao }), [airport, icao]);
  const diagramQ = useQuery(airportDiagramQuery(icao));
  const trafficQ = useQuery(airportTrafficQuery(icao, trafficOpen));
  const baked = diagramQ.data && diagramQ.data.src === "osm" ? diagramQ.data : null;
  // diagrams baked before runway merging (R2 / localStorage) are fixed here, idempotently
  const d = useMemo(() => (baked ? { ...baked, rwy: mergeRunways(baked.rwy) } : fallback), [baked, fallback]);
  const real = d.src === "osm", t = trafficQ.data;
  const ops = t ? shareRows(t.operators, t.operators_other, t.total) : [], types = t ? shareRows(t.types, t.types_other, t.total) : [];
  const stat = (label: string, value: string | number) => <div><p className="readout text-2xl">{value}</p><p className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</p></div>;
  return <section className={embedded ? "mt-4 border-t border-border pt-4" : "instrument p-5"} aria-label={`Airport ${icao}`}>
    {!embedded && <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1"><h2 className="text-lg font-semibold"><span className="readout text-primary">{icao}</span> {airport?.name}</h2><span className="readout text-xs text-muted-foreground">{baseType ? `${baseType} FBO${isHq ? " · HQ" : ""}` : ""}</span></div>}
    <div className="mt-4 grid gap-5 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
      <div className="overflow-hidden rounded border border-border"><AirportDiagram diagram={d} className="block aspect-square w-full" /></div>
      <div className="flex min-w-0 flex-col">
        <div className="grid grid-cols-2 gap-5">{stat("Taxiways", real ? d.n.twy : "—")}{stat("Gates", real ? d.n.gate : "—")}{stat("Stands", real ? d.n.stand : "—")}{stat("Elev", airport?.elevation_ft != null ? `${Math.round(airport.elevation_ft)} FT` : "—")}</div>
        <ul className="mt-5 divide-y divide-border border-t border-border text-sm">{d.rwy.map((r, i) => <li key={i} className="flex items-center justify-between gap-3 py-2"><span className="readout text-primary">{real ? runwayTitle(r) : "RWY"}</span><span className="readout text-muted-foreground">{r.l} × {r.w} M{r.s ? ` · ${r.s}` : ""}</span></li>)}{d.rwy.length === 0 && <li className="py-2 text-xs text-muted-foreground">No runway data in the catalogue.</li>}</ul>
        <p className="mt-auto pt-4 text-[11px] text-muted-foreground">{real ? <>Layout © OpenStreetMap contributors (ODbL){d.baked_at ? ` · baked ${d.baked_at}` : ""}</> : diagramQ.isError ? <span role="status" className="text-amber" title={diagramQ.error instanceof Error ? diagramQ.error.message : undefined}>{diagramFailureText(diagramQ.error)} Showing the catalogue runway. <button type="button" className="underline underline-offset-2 hover:text-foreground disabled:opacity-50" disabled={diagramQ.isFetching} onClick={() => { requestDiagramRetry(icao); void diagramQ.refetch(); }}>{diagramQ.isFetching ? "Retrying…" : "Retry"}</button></span> : diagramQ.isPending ? "Loading airport layout… (a new airport is fetched from OpenStreetMap once and can take up to a minute)" : "Schematic runway from the airport catalogue — no detailed layout is mapped for this airfield yet."}</p>
      </div>
    </div>
    <div className="mt-5 border-t border-border pt-3">
      <button type="button" className="flex w-full items-center justify-between text-left" aria-expanded={trafficOpen} aria-controls={`traffic-${icao}`} onClick={() => setTrafficOpen(o => !o)}><span className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Traffic · last 30 days</span><ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${trafficOpen ? "rotate-180" : ""}`} /></button>
      {trafficOpen && <div id={`traffic-${icao}`} className="mt-4 space-y-5">
        {trafficQ.isPending && <p className="text-xs text-muted-foreground">Loading traffic…</p>}
        {trafficQ.isError && <p role="alert" className="flex items-start gap-2 text-xs text-amber"><Info className="mt-0.5 h-4 w-4 shrink-0" />Traffic is unavailable right now.</p>}
        {t && <>
          {t.fbos.length > 0 && <div><p className="mb-2 text-[11px] uppercase tracking-wider text-muted-foreground">Company FBOs at {t.icao}</p><ul className="flex flex-wrap gap-2">{t.fbos.map((f, i) => <li key={i} className="rounded border border-border px-2 py-1 text-xs"><span className="font-medium">{f.name}</span> <span className="readout text-muted-foreground">{f.base_type === "MAIN" ? "HQ" : "SAT"}{f.fuel ? " · FUEL" : ""}{f.maintenance ? " · MRO" : ""}{f.warehouse ? <> · <Warehouse className="inline h-3.5 w-3.5 align-[-2px]" aria-hidden /> WAREHOUSE</> : null}</span></li>)}</ul></div>}
          {t.total === 0 ? <p className="text-xs text-muted-foreground">No settled flights to or from {t.icao} in the last {t.days} days.</p> : <div className="grid gap-5 lg:grid-cols-2">
            <div className="flex items-center gap-4"><Donut rows={ops} center={t.operators_distinct} label="operators" /><Legend rows={ops} /></div>
            <div className="flex items-center gap-4"><Donut rows={types} center={t.types_distinct} label="types" /><Legend rows={types} /></div></div>}
        </>}
      </div>}
    </div>
  </section>;
}
