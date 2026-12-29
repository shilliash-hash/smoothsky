import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronDown, Plane, X } from "lucide-react";
import { InfoHint } from "@/components/game/InfoHint";
import { cargoPoolLabel, cargoPoolQuery } from "@/lib/cargo-pool";
import { airportDevQuery, devProgressLabel, devLevelLabel, devLevelUpAt, devCapRoom } from "@/lib/airport-development";
import { fuelLabel } from "@/lib/fleet-rules";
import type { Airport, Operations } from "@/lib/operations";
import { hubConnectionsQuery, pctLabel } from "@/lib/hub-connections";
import { HubConnectionIcon } from "@/components/game/HubConnectionIcon";
import { airportBoomsQuery, boomState, boomText } from "@/lib/airport-booms";
import { economyQuery } from "@/lib/game";
import { bizHubSet } from "@/lib/biz-hubs";
import { AirportConnections } from "@/components/game/ConnectingPassengers";
import { BizHubIcon } from "@/components/game/BizHubIcon";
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
  const dev = useQuery(airportDevQuery(icao || null));
  const capRoom = dev.data ? devCapRoom(dev.data) : null;
  // CR-82: shared Production Boom of this airport (same 10-min cache as the map; no extra request).
  const booms = useQuery(airportBoomsQuery);
  // CR-96: shared Hub Connections cache, no extra request.
  const hubConnection = useQuery(hubConnectionsQuery).data?.connections.find((c) => c.hub_icao === icao && c.status !== "COMPLETED");
  const eco = useQuery(economyQuery);
  const boom = booms.data?.find((b) => b.icao === icao);
  const boomRate = Number(eco.data?.["freight_boom_rate_bonus"] ?? 0.3) || 0.3;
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
        {bizHubSet(eco.data).has(icao) && <BizHubIcon label />}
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
        <Cell label="Development">
          {dev.data ? devProgressLabel(dev.data) : row?.dev_level ? `${devLevelLabel(row.dev_level)}${row.dev_pct ? ` · ${row.dev_pct} %` : ""}` : "L1"}
        </Cell>
      </dl>
      {boom && boomState(boom) > 0 && (
        <p className={`readout mt-2 flex items-start gap-1 text-[10px] ${boomState(boom) === 2 ? "text-amber" : "text-muted-foreground"}`}>
          <span aria-hidden>{"\u2699\uFE0E"}</span>
          <span className="min-w-0 flex-1">{boomText(boom, boomRate)}</span>
          <InfoHint label="Production Boom">
            <p>A boom starts about 12 hours after matching specialist freight (what this airport imports) has been delivered here. Any airline that departs from this airport during the boom gets a higher bonus ceiling on matching exports.</p>
            <p>Several airlines can contribute to the same delivery goal. When the boom is running, another delivery extends it.</p>
          </InfoHint>
        </p>
      )}
      {hubConnection && (
        <p className="readout mt-2 flex items-center gap-1 text-[10px] text-primary">
          <HubConnectionIcon className="h-3.5 w-3.5" />
          <span className="min-w-0 flex-1">{hubConnection.mine ? "Your Hub Connection" : "Hub Connection"} to {hubConnection.dest_icao} · {pctLabel(hubConnection.pct)} · <Link to="/missions" className="underline-offset-2 hover:underline">Details →</Link></span>
        </p>
      )}
      {dev.data?.enabled && (
        <div className="mt-2">
          <div className="h-1.5 w-full overflow-hidden bg-muted">
            <div className="h-full bg-amber" style={{ width: `${Math.min(100, dev.data.progress_pct)}%` }} />
          </div>
          <div className="readout mt-1 flex items-start gap-1 text-[10px] text-muted-foreground">
            <span className="min-w-0 flex-1">{dev.data.level >= dev.data.max_level
              ? "Fully developed"
              : `${dev.data.moved_pax.toLocaleString()} / ${dev.data.target_pax.toLocaleString()} PAX · ${dev.data.moved_cargo_kg.toLocaleString()} / ${dev.data.target_cargo_kg.toLocaleString()} kg · ${dev.data.airlines} ${dev.data.airlines === 1 ? "airline" : "airlines"}`}
            {dev.data.special_ops ? ` · ◉ Special Ops to ${dev.data.special_ops.dest_icao}` : ""}</span>
            <InfoHint label="Airport development">
              <p>PAX moved / passenger pool + cargo moved / cargo pool, departures and landings.</p>
              <p>One airline (all its pilots together) can add at most {dev.data.cap_pct ?? 20} % of this bar per UTC day, so flying the same route over and over does not speed it up.</p>
              <p>A full bar levels the airport up once a day, at {devLevelUpAt(dev.data.next_tick_at)} your time. Traffic above a full bar is not carried over.</p>
              <p>The day resets at 00:00 UTC. Counted per airport, for departures and landings together.</p>
            </InfoHint>
          </div>
          {capRoom && dev.data.level < dev.data.max_level && !dev.data.frozen && (
            <p className="readout mt-1 text-[10px] text-muted-foreground">
              Your airline's cap today: {capRoom.used} % / {capRoom.cap} %
              {capRoom.full ? " · used up until 00:00 UTC" : ` · room for ~${capRoom.pax.toLocaleString()} PAX or ~${capRoom.kg.toLocaleString()} kg`}
            </p>
          )}
        </div>
      )}
      {/* CR-128: shared 10-min cache, no request per airport. */}
      <AirportConnections icao={icao} />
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
