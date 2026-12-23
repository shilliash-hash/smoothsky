import { useQuery } from "@tanstack/react-query";
import { Warehouse } from "lucide-react";
import { fboAirportQuery } from "@/lib/fbo-registry";

/** CR-35: company FBOs at one airport (HQ / SAT, FUEL, MRO). Loaded when the airport panel opens; cached 15 min, no polling. */
export function FboOperators({ icao }: { icao: string }) {
  const q = useQuery(fboAirportQuery(icao));
  return <div className="mt-4 rounded-lg border border-border/60 bg-panel/50 p-3">
    <p className="readout mb-2 text-[10px] uppercase tracking-wider text-muted-foreground">FBO operators at {icao}</p>
    {q.isPending && <p className="text-xs text-muted-foreground">Loading companies…</p>}
    {q.isError && <p role="alert" className="text-xs text-amber">Registry is unavailable right now.</p>}
    {q.data && <ul className="divide-y divide-border text-sm">{q.data.fbos.map((f, i) => <li key={i} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
      <span className="min-w-0 truncate font-medium">{f.name}{f.code ? <span className="readout ml-2 text-muted-foreground">{f.code}</span> : null}</span>
      <span className="readout text-xs text-muted-foreground">{f.base_type === "MAIN" ? "HQ" : "SAT"}{f.fuel ? " · FUEL" : ""}{f.mx ? " · MRO" : ""}{f.wh ? <> · <Warehouse className="inline h-3.5 w-3.5 align-[-2px]" aria-hidden /> WAREHOUSE</> : null} · since {f.since}</span></li>)}
      {q.data.fbos.length === 0 && <li className="py-1.5 text-xs text-muted-foreground">No public company FBO here (personal companies are not listed).</li>}</ul>}
  </div>;
}
