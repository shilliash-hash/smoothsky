import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronDown, Plane, X } from "lucide-react";
import { cargoPoolLabel, cargoPoolQuery } from "@/lib/cargo-pool";
import { fuelLabel } from "@/lib/fleet-rules";
import type { Airport, Operations } from "@/lib/operations";
import type { RadarMapAirport } from "./RadarMap";

// CR-57: floating airport card on the radar map (replaces the Leaflet popup). It shows the map row at once and fills in
// the exact numbers when the single-airport details arrive; cargo shares the cache with the panel below (no extra query).
function Cell({
  label,
  children,
  wrap = false,
}: {
  label: string;
  children: React.ReactNode;
  wrap?: boolean;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</dt>
      <dd className={`readout text-xs tabular-nums ${wrap ? "whitespace-nowrap" : "truncate"}`}>
        {children}
      </dd>
    </div>
  );
}

export function RadarAirportCard({
  row,
  airport,
  metric,
  passengerStock,
  passengerCapacity,
  densities,
  selectedAircraftId,
  onClose,
  onDetails,
}: {
  row: RadarMapAirport | undefined;
  airport: Airport | undefined;
  metric: Operations["metrics"][number] | undefined;
  passengerStock: number;
  passengerCapacity: number;
  densities: { avgas: number; jeta: number };
  selectedAircraftId: string;
  onClose: () => void;
  onDetails: () => void;
}) {
  const icao = airport?.icao ?? row?.icao ?? "";
  const cargo = useQuery(cargoPoolQuery(icao));
  if (!icao) return null;
  const size = airport?.size ?? row?.size;
  const loaded = !!airport && passengerCapacity > 0;
  const pct = loaded
    ? Math.round((passengerStock / passengerCapacity) * 100)
    : (row?.pax_pct ?? null);
  const fbo = row?.mine
    ? row.hq
      ? "Your HQ"
      : "Your FBO"
    : row?.fbo_n
      ? `${row.fbo_n} ${row.fbo_n === 1 ? "company" : "companies"}`
      : "—";
  return (
    <div
      role="region"
      aria-label={`${icao} airport summary`}
      className={`absolute left-3 top-3 z-[1000] w-[390px] max-w-[calc(100%-4.5rem)] border bg-panel/95 p-3 shadow-xl backdrop-blur-sm ${row?.mine ? "border-amber" : "border-primary"}`}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        aria-label="Close airport card"
        className="absolute right-2 top-2 text-muted-foreground hover:text-foreground"
        onClick={onClose}
      >
        <X className="h-4 w-4" />
      </button>
      <p className="readout flex items-center gap-2 text-lg font-semibold">
        {icao}
        {size ? (
          <span className="border border-border px-1 text-[10px] font-normal text-muted-foreground">
            T{size}
          </span>
        ) : null}
      </p>
      <p className="truncate pr-5 text-xs text-muted-foreground">
        {airport
          ? `${airport.name} · ${airport.city ? `${airport.city}, ` : ""}${airport.country}`
          : row?.name}
        {airport?.longest_runway_ft
          ? ` · RWY ${airport.longest_runway_ft.toLocaleString()} ft`
          : ""}
      </p>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2">
        <Cell label="Passengers" wrap>
          {loaded
            ? `${Math.floor(passengerStock).toLocaleString()} / ${Math.round(passengerCapacity).toLocaleString()} · ${pct}%`
            : pct == null
              ? "…"
              : `${pct}% (map)`}
        </Cell>
        <Cell label="Cargo">
          {cargo.data ? cargoPoolLabel(cargo.data) : cargo.isError ? "unavailable" : "…"}
        </Cell>
        <Cell label="Jet-A1">
          {metric ? fuelLabel(Number(metric.jeta_stock ?? 0), densities.jeta).split(" · ")[0] : "…"}
        </Cell>
        <Cell label="100LL">
          {metric
            ? fuelLabel(Number(metric.avgas_stock ?? 0), densities.avgas).split(" · ")[0]
            : "…"}
        </Cell>
        <Cell label="Traffic 7 days">{row ? `${row.ops_7d} operations` : "—"}</Cell>
        <Cell label="On ground">{row ? `${row.parked} aircraft` : "—"}</Cell>
        <Cell label="FBO">{fbo}</Cell>
      </dl>
      <div className="mt-3 flex flex-wrap gap-2">
        {selectedAircraftId && (
          <Link
            to="/dispatch"
            search={{ aircraft: selectedAircraftId, destination: icao }}
            className="inline-flex items-center gap-1 bg-primary px-2 py-1 text-xs font-semibold text-primary-foreground"
          >
            <Plane className="h-3.5 w-3.5" /> Plan route here
          </Link>
        )}
        <button
          type="button"
          onClick={onDetails}
          className="inline-flex items-center gap-1 border border-border px-2 py-1 text-xs hover:bg-secondary"
        >
          Details <ChevronDown className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
