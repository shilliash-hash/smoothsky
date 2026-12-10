import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { AirportPanel } from "@/components/game/AirportPanel";
import { fboAirportQuery, type FboRegistryAirport } from "@/lib/fbo-registry";

/** CR-35: radar pop-out for an airport with FBOs — company list (loaded on click) + the CR-44 Airport panel. */
export function FboRegistryPanel({ airport, onClose }: { airport: FboRegistryAirport; onClose: () => void }) {
  const q = useQuery(fboAirportQuery(airport.icao));
  return <div className="mt-5 space-y-4">
    <div className="instrument p-5">
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-lg font-semibold"><span className="readout text-primary">{airport.icao}</span> FBO registry <span className="readout text-xs text-muted-foreground">{airport.n} {airport.n === 1 ? "company" : "companies"}</span></h2>
        <button type="button" onClick={onClose} aria-label="Close FBO registry" className="rounded p-1 text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
      </div>
      {q.isPending && <p className="mt-3 text-xs text-muted-foreground">Loading companies…</p>}
      {q.isError && <p role="alert" className="mt-3 text-xs text-amber">Registry is unavailable right now.</p>}
      {q.data && <ul className="mt-3 divide-y divide-border text-sm">{q.data.fbos.map((f, i) => <li key={i} className="flex flex-wrap items-center justify-between gap-2 py-2">
        <span className="min-w-0 truncate font-medium">{f.name}{f.code ? <span className="readout ml-2 text-muted-foreground">{f.code}</span> : null}</span>
        <span className="readout text-xs text-muted-foreground">{f.base_type === "MAIN" ? "HQ" : "SAT"}{f.fuel ? " · FUEL" : ""}{f.mx ? " · MRO" : ""} · since {f.since}</span></li>)}
        {q.data.fbos.length === 0 && <li className="py-2 text-xs text-muted-foreground">No active FBO here any more.</li>}</ul>}
    </div>
    <AirportPanel icao={airport.icao} airport={{ icao: airport.icao, name: airport.name, elevation_ft: airport.elev }} />
  </div>;
}
