import { useMemo, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Navigation, Network, Package, Plane, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { airportTrafficNoteQuery } from "@/lib/airport-traffic-note";
import { cargoPoolLabel, cargoPoolLbs, cargoPoolQuery } from "@/lib/cargo-pool";
import { distanceNm } from "@/lib/dispatch-engine";
import { fuelLabel } from "@/lib/fleet-rules";
import { FREIGHT_CATEGORIES, industryProfile, type FreightCategory } from "@/lib/freight-matrix";
import { liveRadarProgress, type LiveRadarFlight } from "@/lib/live-radar";
import type { Airport, Operations } from "@/lib/operations";
import { AirportPanel } from "@/components/game/AirportPanel";
import { FboOperators } from "@/components/game/FboRegistryPanel";
import { acarsLinkLabel } from "@/lib/acars-status";
import { etaRemainingLabel, headingLabel, poolRatio, radarBaseSynergy, radarRangeStatus, telemetryAgeLabel, zuluTimeLabel } from "@/lib/radar-details";

function PoolBar({ label, ratio, amber = false }: { label: string; ratio: number; amber?: boolean }) {
  const percent = Math.round(poolRatio(ratio, 1) * 100);
  return <div className="mt-2 flex items-center gap-2">
    <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-sm bg-muted" role="img" aria-label={`${label} ${percent}% full`}>
      <div className={`h-full ${amber ? "bg-amber" : "bg-primary"}`} style={{ width: `${percent}%` }} />
    </div>
    <span className="readout text-[10px] tabular-nums text-muted-foreground">{percent}%</span>
  </div>;
}

function TelemetryTile({ label, children, detail, bar }: { label: string; children: ReactNode; detail?: ReactNode; bar?: ReactNode }) {
  return <div className="rounded-lg border border-border/70 bg-background/40 p-3">
    <dt className="readout text-[10px] uppercase tracking-wider text-muted-foreground">{label}</dt>
    <dd className="mt-2 readout text-sm tabular-nums text-foreground">{children}</dd>
    {bar}
    {detail && <dd className="mt-1 text-[10px] text-muted-foreground">{detail}</dd>}
  </div>;
}

function FreightPill({ category, tone = "primary" }: { category: FreightCategory; tone?: "primary" | "muted" }) {
  return <span title={FREIGHT_CATEGORIES[category].label} className={`readout rounded-sm border px-1.5 py-0.5 text-[10px] ${tone === "primary" ? "border-primary/60 bg-primary/10 text-primary" : "border-border bg-panel text-muted-foreground"}`}>
    {FREIGHT_CATEGORIES[category].short}
  </span>;
}

function FuelSupply({ label, stock, capacity, density }: { label: string; stock: number; capacity: number; density: number }) {
  return <div className="min-w-0 flex-1 rounded-lg border border-border/60 bg-panel/60 p-3">
    <div className="flex items-center justify-between gap-3">
      <span className="readout text-[10px] uppercase tracking-wider text-muted-foreground">{label} · simulated supply</span>
      <span className="readout text-xs tabular-nums text-primary">{Math.floor(stock).toLocaleString()} / {Math.round(capacity).toLocaleString()} US gal</span>
    </div>
    <PoolBar label={`${label} supply`} ratio={poolRatio(stock, capacity)} />
    <p className="mt-1 text-[10px] text-muted-foreground">{fuelLabel(stock, density)}</p>
  </div>;
}

export function RadarAirportDetails({ airport, metric, passengerStock, passengerCapacity, bases, airports, fleet, selectedAircraftId, avgasDensity, jetaDensity, fbo = null, parked = 0, onClose }: {
  airport: Airport;
  metric: Operations["metrics"][number] | undefined;
  passengerStock: number;
  passengerCapacity: number;
  bases: Operations["bases"];
  airports: Operations["airports"];
  fleet: Operations["fleet"];
  selectedAircraftId: string;
  avgasDensity: number;
  jetaDensity: number;
  /** CR-35: set when the airport has a public/own FBO flag (n = companies). */
  fbo?: { n: number } | null;
  /** Parked aircraft, counted from data the radar already holds (no query). */
  parked?: number;
  onClose: () => void;
}) {
  const cargo = useQuery(cargoPoolQuery(airport.icao));
  const traffic = useQuery(airportTrafficNoteQuery(airport.icao));
  const profile = useMemo(() => industryProfile(airport), [airport]);
  const synergy = useMemo(() => radarBaseSynergy(airport, bases, airports), [airport, bases, airports]);
  const base = bases.find(item => item.airport_icao === airport.icao);
  const route = useMemo(() => {
    const aircraft = fleet.find(item => item.id === selectedAircraftId);
    const origin = airports.find(item => item.icao === aircraft?.location_icao);
    if (!aircraft || !origin) return null;
    const range = Number(aircraft.type?.range_nm ?? 0);
    const distance = distanceNm(origin, airport);
    return {
      registration: aircraft.registration,
      originIcao: origin.icao,
      distance: Math.round(distance),
      range: Number.isFinite(range) && range > 0 ? range : null,
      rangeStatus: radarRangeStatus(distance, range),
    };
  }, [airport, airports, fleet, selectedAircraftId]);
  const surface = airport.runway_surface?.replaceAll("_", " ").toUpperCase() ?? "UNKNOWN SURFACE";
  const paved = /ASPH|CONC|PAVED|BITUM|TAR/.test(surface);
  const close = <Button variant="ghost" size="icon" aria-label="Close details" onClick={onClose}><X className="h-4 w-4" /></Button>;

  return <section role="dialog" aria-label="Airport details" className="mt-5 border-y border-border py-5">
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="readout rounded-sm border border-primary/50 bg-primary/15 px-2 py-1 text-sm font-bold text-primary">{airport.icao}</span>
          <h2 className="text-xl font-semibold">{airport.name}</h2>
          <span className="readout rounded-sm border border-border bg-panel px-2 py-0.5 text-[10px] text-amber">T{airport.size}</span>
          {base && <span className="readout rounded-sm border border-amber/60 bg-amber/10 px-2 py-0.5 text-[10px] text-amber">⚑ Your FBO · {base.base_type === "MAIN" ? "Main hub" : "Satellite"}</span>}
          {fbo && <span className="readout rounded-sm border border-primary/50 bg-primary/10 px-2 py-0.5 text-[10px] text-primary">⚑ {fbo.n} {fbo.n === 1 ? "FBO company" : "FBO companies"}</span>}
          <span className="readout rounded-sm border border-border bg-panel px-2 py-0.5 text-[10px] text-muted-foreground" title="Aircraft parked here, worldwide fleets">✈ {parked} parked</span>
        </div>
        <p className="mt-2 text-sm text-muted-foreground">{airport.city} · {airport.country} · {airport.airport_type.replaceAll("_", " ")} · Development L{airport.development_level ?? 1}</p>
      </div>
      {close}
    </div>

    {route && <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border/60 bg-panel/60 px-3 py-2 text-xs">
      <span className="flex items-center gap-2 text-muted-foreground"><Navigation className="h-3.5 w-3.5 text-primary" />{route.registration} · from {route.originIcao}</span>
      <span className="readout tabular-nums">{route.distance.toLocaleString()} NM</span>
      {route.range !== null && <span className="readout text-muted-foreground">Range {Math.round(route.range).toLocaleString()} NM</span>}
      {route.rangeStatus !== null && <span className={`readout rounded-sm border px-2 py-0.5 text-[10px] ${route.rangeStatus === "IN RANGE" ? "border-primary/60 bg-primary/10 text-primary" : "border-amber/60 bg-amber/10 text-amber"}`}>{route.rangeStatus}</span>}
    </div>}

    <dl className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
      <TelemetryTile label="Runway" detail={<span className={surface === "UNKNOWN SURFACE" ? "text-muted-foreground" : paved ? "text-primary" : "text-amber"}>{surface}</span>}>
        {airport.longest_runway_ft == null ? "Unknown" : `${airport.longest_runway_ft.toLocaleString()} ft`}
      </TelemetryTile>
      <TelemetryTile label="Elevation" detail={(airport.elevation_ft ?? 0) > 3000 ? "High-elevation airfield" : "Field elevation"}>
        {airport.elevation_ft == null ? "Unknown" : `${airport.elevation_ft.toLocaleString()} ft`}
      </TelemetryTile>
      <TelemetryTile label="Passenger pool" detail={traffic.data ?? undefined} bar={<PoolBar label="Passenger pool" ratio={poolRatio(passengerStock, passengerCapacity)} />}>
        {Math.floor(passengerStock).toLocaleString()} / {Math.round(passengerCapacity).toLocaleString()} pax
      </TelemetryTile>
      <TelemetryTile label="Cargo pool" bar={cargo.data ? <PoolBar label="Cargo pool" ratio={poolRatio(cargo.data.stock, cargo.data.capacity)} amber /> : undefined} detail={cargo.data ? cargoPoolLbs(cargo.data) : undefined}>
        {cargo.data ? cargoPoolLabel(cargo.data) : cargo.isError ? "Unavailable" : "Loading…"}
      </TelemetryTile>
    </dl>

    <div className="mt-3 flex flex-col gap-2.5 lg:flex-row">
      <FuelSupply label="100LL" stock={Number(metric?.avgas_stock ?? 0)} capacity={Number(metric?.avgas_capacity ?? 0)} density={avgasDensity} />
      <FuelSupply label="Jet-A1" stock={Number(metric?.jeta_stock ?? 0)} capacity={Number(metric?.jeta_capacity ?? 0)} density={jetaDensity} />
    </div>

    {fbo && <FboOperators icao={airport.icao} />}
    {/* CR-44: airports with an FBO bake on demand; T2–T7 are pre-baked into R2 (batch), so their layout is shown too. T1 strips keep no panel. */}
    {(fbo || airport.size >= 2) && <AirportPanel embedded icao={airport.icao} airport={airport} />}

    <div className="mt-4 rounded-lg border border-border/60 bg-panel/50 p-3">
      <p className="readout mb-3 flex items-center gap-2 text-[10px] uppercase tracking-wider text-muted-foreground"><Package className="h-3.5 w-3.5 text-primary" />Air freight profile</p>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="readout w-20 text-xs">Exports</span>
        {profile.exports.length ? profile.exports.map(category => <FreightPill key={category} category={category} />) : <span className="text-xs text-muted-foreground">Air Mail only</span>}
        <span className="readout text-[10px] text-muted-foreground">+ Air Mail {profile.airMailKg[0].toLocaleString()}–{profile.airMailKg[1].toLocaleString()} kg</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className="readout w-20 text-xs">Demands</span>
        {profile.imports.length ? profile.imports.map(category => <FreightPill key={category} category={category} tone="muted" />) : <span className="text-xs text-muted-foreground">No specialist demand</span>}
      </div>
    </div>

    {synergy.length > 0 && <div className="mt-3 rounded-lg border border-primary/30 bg-primary/5 p-3">
      <p className="readout mb-2 flex items-center gap-2 text-[10px] uppercase tracking-wider text-primary"><Network className="h-3.5 w-3.5" />FBO network synergy</p>
      <div className="space-y-1.5 text-xs">
        {synergy.map(link => <div key={link.icao} className="flex flex-wrap gap-x-4 gap-y-1">
          <span className="readout text-amber">{link.icao} · {link.baseType === "MAIN" ? "Main hub" : "Satellite"}</span>
          {link.toBase.length > 0 && <span>{airport.icao} → {link.icao}: {link.toBase.map(category => FREIGHT_CATEGORIES[category].short).join(", ")}</span>}
          {link.fromBase.length > 0 && <span>{link.icao} → {airport.icao}: {link.fromBase.map(category => FREIGHT_CATEGORIES[category].short).join(", ")}</span>}
        </div>)}
      </div>
    </div>}

    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border pt-4">
      {base && <Button asChild variant="outline"><Link to="/bases">Manage {base.base_type === "MAIN" ? "main hub" : "satellite FBO"}</Link></Button>}
      {fleet.filter(item => item.location_icao === airport.icao && item.status === "AVAILABLE").map(item => <Button asChild size="sm" key={item.id}>
        <Link to="/dispatch" search={{ aircraft: item.id }}><Plane className="h-4 w-4" />Plan dispatch · {item.registration}</Link>
      </Button>)}
      {selectedAircraftId && <Button asChild variant="outline"><Link to="/dispatch" search={{ aircraft: selectedAircraftId, destination: airport.icao }}>Plan route to {airport.icao}{route ? ` · ${route.distance.toLocaleString()} NM` : ""}</Link></Button>}
    </div>
  </section>;
}

export function RadarFlightDetails({ flight, now, pauseKind = null, onClose }: { flight: LiveRadarFlight; now: number; pauseKind?: "PAUSE" | "TOD" | null; onClose: () => void }) {
  const progress = liveRadarProgress(flight, now);
  const percent = Math.round(progress * 100);
  const acars = flight.execution_source === "ACARS_AGENT";
  const airborne = flight.status === "EN_ROUTE";
  const status = airborne && acars && pauseKind ? (pauseKind === "TOD" ? "ACARS · TOD HOLD" : "ACARS · PAUSED") : airborne ? `${acars ? "LIVE ACARS" : "SIMULATED"} · EN ROUTE` : flight.status === "DISPATCHED" ? "DISPATCHED · AWAITING DEPARTURE" : flight.status;
  const altitude = flight.last_altitude_ft == null ? "—" : `${Math.round(flight.last_altitude_ft).toLocaleString()} ft`;
  const flightLevel = flight.last_altitude_ft != null && flight.last_altitude_ft >= 18000 ? `FL${Math.round(flight.last_altitude_ft / 100).toString().padStart(3, "0")}` : "Reported altitude";

  return <section role="dialog" aria-label="Flight details" className="mt-5 border-y border-border py-5">
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="readout text-xl font-semibold text-primary">{flight.flight_number}</h2>
          <span className="readout rounded-sm border border-border bg-panel px-2 py-1 text-xs">{flight.origin_icao} → {flight.destination_icao}</span>
          <span className="readout rounded-sm border border-border bg-panel px-2 py-1 text-[10px] text-muted-foreground">{flight.registration} · {flight.aircraft_model}</span>
          <span className={`readout flex items-center gap-2 rounded-sm border px-2 py-1 text-[10px] ${airborne ? "border-primary/50 bg-primary/10 text-primary" : "border-amber/60 bg-amber/10 text-amber"}`}>
            <span className="relative flex h-2 w-2"><span className={`absolute inline-flex h-full w-full rounded-full ${airborne ? "animate-ping bg-primary/60" : "bg-amber/60"}`} /><span className={`relative inline-flex h-2 w-2 rounded-full ${airborne ? "bg-primary" : "bg-amber"}`} /></span>
            {status}
          </span>
        </div>
        <p className="mt-2 text-sm text-muted-foreground">{flight.airline_name}{flight.is_own && <span className="readout ml-3 text-xs text-primary">YOUR FLIGHT</span>}</p>
      </div>
      <Button variant="ghost" size="icon" aria-label="Close details" onClick={onClose}><X className="h-4 w-4" /></Button>
    </div>

    {acars && <p className="readout mt-3 text-xs text-amber">{acarsLinkLabel(flight.status, { live: { received_at: flight.last_telemetry_at, paused: !!pauseKind, pause_kind: pauseKind } }, flight.departed_at, now).replace(" — use Cancel flight", "")}</p>}

    <div className="mt-4 rounded-lg border border-border/60 bg-panel/50 p-3">
      <div className="grid grid-cols-[auto_minmax(80px,1fr)_auto] items-center gap-3">
        <div><p className="readout text-[10px] uppercase tracking-wider text-muted-foreground">Departure</p><p className="readout mt-1 text-xs tabular-nums">{zuluTimeLabel(flight.departed_at, "Pending")}</p></div>
        <div>
          <div className="flex items-center gap-2"><div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-sm bg-muted" role="img" aria-label={`Route progress ${percent}%`}><div className="h-full bg-primary" style={{ width: `${percent}%` }} /></div><Plane className="h-4 w-4 shrink-0 text-primary" /></div>
          <div className="mt-1 flex justify-between gap-2 text-[10px] text-muted-foreground"><span className="readout tabular-nums">{percent}%</span><span>{etaRemainingLabel(flight.eta_at, now)}</span></div>
        </div>
        <div className="text-right"><p className="readout text-[10px] uppercase tracking-wider text-muted-foreground">ETA</p><p className="readout mt-1 text-xs tabular-nums">{zuluTimeLabel(flight.eta_at, "After departure")}</p></div>
      </div>
    </div>

    <dl className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
      <TelemetryTile label="Altitude" detail={flightLevel}>{altitude}</TelemetryTile>
      <TelemetryTile label="Ground speed" detail="Over ground">{flight.last_groundspeed_kts == null ? "—" : `${Math.round(flight.last_groundspeed_kts).toLocaleString()} kt`}</TelemetryTile>
      <TelemetryTile label="Heading" detail="Current track">{headingLabel(flight.last_heading)}</TelemetryTile>
      <TelemetryTile label="Last telemetry" detail={zuluTimeLabel(flight.last_telemetry_at, "No GPS packet")}>{telemetryAgeLabel(flight.last_telemetry_at, now)}</TelemetryTile>
    </dl>

    {flight.is_own && <div className="mt-4 flex justify-end border-t border-border pt-4"><Button asChild variant="outline"><Link to="/dispatch">Flight operations</Link></Button></div>}
  </section>;
}
