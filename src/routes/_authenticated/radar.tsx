import { createFileRoute, ClientOnly } from "@tanstack/react-router";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { lazy, Suspense, useState, useEffect, useCallback, useMemo } from "react";
import { Maximize2 } from "lucide-react";
import { AppShell } from "@/components/game/AppShell";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { operationsQuery, type Airport } from "@/lib/operations";
import { radarWorldQuery, radarTierQuery, radarContextQuery, radarPortCodes } from "@/lib/radar-world";
import { projectedPassengers, type Economy } from "@/lib/dispatch-engine";
import { fleetOverviewQuery } from "@/lib/fleet";
import { fboRegistryQuery } from "@/lib/fbo-registry";
import { RadarAirportDetails, RadarFlightDetails } from "@/components/game/RadarDetails";
import { airportCategories, airportMatches, type AirportCategory } from "@/lib/radar-filters";
import { Checkbox } from "@/components/ui/checkbox";
import { useVisibleTiers } from "@/lib/airport-tiers";
import { TierPills } from "@/components/game/TierPills";
import { RouteError } from "@/components/game/RouteError";
import { acarsLinkLabel } from '@/lib/acars-status';
import { useIdle, RADAR_IDLE_MS } from '@/lib/use-idle';
import { liveRadarQuery, type LiveRadarFlight } from '@/lib/live-radar';
import { DeparturesBoardDialog } from '@/components/game/DeparturesBoardDialog';
import { liveRadarBoardRow } from '@/lib/departures-board';

const RadarMap = lazy(() => import("@/components/game/RadarMap"));

export const Route = createFileRoute("/_authenticated/radar")({
  loader: async ({ context }) => {
    await Promise.all([
      context.queryClient.ensureQueryData(operationsQuery),
      context.queryClient.ensureQueryData(fleetOverviewQuery),
      context.queryClient.ensureQueryData(liveRadarQuery),
    ]);
  },
  errorComponent: RouteError,
  head: () => ({
    meta: [
      { title: "Operational radar — SmoothSky" },
      {
        name: "description",
        content: "Track worldwide active SmoothSky flights, live ACARS positions and airport activity.",
      },
      { property: "og:title", content: "Operational radar — SmoothSky" },
      {
        property: "og:description",
        content: "All active SmoothSky airlines and aircraft on a live worldwide operational map.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Radar,
});

function Radar() {
  const { data: ownerData } = useSuspenseQuery(operationsQuery);
  const { data: overview } = useSuspenseQuery(fleetOverviewQuery);
  const { idle: radarPaused, resume: resumeRadar } = useIdle(RADAR_IDLE_MS);
  const { data: liveFlights, isRefetchError, dataUpdatedAt, refetch: refetchRadar } = useSuspenseQuery({
    ...liveRadarQuery,
    refetchInterval: radarPaused ? false : 60000,
  });
  const [tiers, setTiers] = useVisibleTiers();
  // CR-35: public FBO registry — fetched once (staleTime 15 min, no polling) and only while the layer is on.
  const [showFbo, setShowFbo] = useState(true);
  const { data: fboRegistry = null, isError: fboError } = useQuery(fboRegistryQuery(showFbo));
  // CR-56 D10 / CR-57 hotfix: 7-day aggregates use radarWorldQuery's own 10 min staleTime, never a 60 s poll.
  const { data: worldActivity = [], isError: worldError } = useQuery(radarWorldQuery);
  const { data: tierAirports = [], isError: tierError } = useQuery(radarTierQuery(tiers));
  const priorityCodes = useMemo(
    () =>
      radarPortCodes(
        ownerData.airports.map((a) => a.icao),
        [
          ...liveFlights.flatMap((f) => [f.origin_icao, f.destination_icao]),
          ...worldActivity.map((a) => a.icao),
          // FBO airports are always loaded, so the unified panel opens from the cache (no extra query on click)
          ...(showFbo ? (fboRegistry ?? []).map((a) => a.icao) : []),
        ],
      ),
    [ownerData.airports, liveFlights, worldActivity, showFbo, fboRegistry],
  );
  const contextCodes = useMemo(
    () => radarPortCodes(tierAirports.map((a) => a.icao), priorityCodes),
    [tierAirports, priorityCodes],
  );
  const { data: endpoints, isError: contextError } = useQuery(radarContextQuery(contextCodes));
  const d = useMemo(
    () => ({
      ...ownerData,
      airports: [
        ...new Map(
          [...ownerData.airports, ...tierAirports, ...(endpoints?.airports ?? [])].map((a) => [a.icao, a]),
        ).values(),
      ],
      metrics: [
        ...new Map([...ownerData.metrics, ...(endpoints?.metrics ?? [])].map((a) => [a.icao, a])).values(),
      ],
      pools: [
        ...new Map([...ownerData.pools, ...(endpoints?.pools ?? [])].map((a) => [a.airport_icao, a])).values(),
      ],
    }),
    [ownerData, tierAirports, endpoints],
  );
  const [selected, setSelected] = useState("__default");
  const [rangeOnly, setRangeOnly] = useState(false);
  const [airport, setAirport] = useState<Airport | null>(null);
  const [flight, setFlight] = useState<LiveRadarFlight | null>(null);
  const currentFlight = liveFlights.find((f) => f.id === flight?.id) ?? null;
  const [layers, setLayers] = useState({ pax: true, activity: true, flights: true });
  const [categories, setCategories] = useState<AirportCategory[]>([...airportCategories]);
  const visible = useMemo(() => {
    const priority = new Set(priorityCodes);
    return d.airports.filter((a) => priority.has(a.icao) || airportMatches(a, categories, tiers));
  }, [d.airports, categories, tiers, priorityCodes]);
  const airportFilter = useMemo(() => visible.map((a) => a.icao), [visible]);
  const onAirport = useCallback((a: Airport) => {
    setAirport(a);
    setFlight(null);
  }, []);
  const onFlight = useCallback((f: LiveRadarFlight) => {
    setFlight(f);
    setAirport(null);
  }, []);
  // One flag per FBO airport: click opens the unified panel, a second click on the same flag closes it.
  const onFboAirport = useCallback((icao: string) => {
    const a = d.airports.find((x) => x.icao === icao);
    if (!a) return;
    setAirport((cur) => (cur?.icao === icao ? null : a));
    setFlight(null);
  }, [d.airports]);
  const closeDetails = useCallback(() => { setAirport(null); setFlight(null); }, []);
  useEffect(() => {
    if (!airport && !flight) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") closeDetails(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [airport, flight, closeDetails]);
  // Parked aircraft per airport from the world-activity rows the radar already holds (0 extra queries).
  const parkedByIcao = useMemo(() => new Map(worldActivity.map((r) => [r.icao, r.grounded_aircraft_count])), [worldActivity]);
  const fboByIcao = useMemo(() => new Map((fboRegistry ?? []).map((a) => [a.icao, a])), [fboRegistry]);
  const metric = d.metrics.find((m) => m.icao === airport?.icao);
  const [now, setNow] = useState(d.serverTime);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // Departures board renders the radar's own live-flights cache: no extra query, no extra polling.
  const [boardOpen, setBoardOpen] = useState(false);
  const boardRows = useMemo(
    () =>
      liveFlights.map((f) =>
        liveRadarBoardRow(
          f,
          f.status === "DISPATCHED"
            ? "Awaiting departure"
            : f.execution_source === "ACARS_AGENT"
              ? acarsLinkLabel(
                  f.status,
                  { live: { received_at: f.last_telemetry_at } },
                  f.departed_at,
                  now,
                ).replace(" — use Cancel flight", "")
              : "Simulated",
        ),
      ),
    [liveFlights, now],
  );
  const onBoardSelect = useCallback(
    (id: string) => {
      const f = liveFlights.find((x) => x.id === id);
      if (!f) return;
      onFlight(f);
      setBoardOpen(false);
      requestAnimationFrame(() =>
        document.getElementById("radar-details")?.scrollIntoView({ behavior: "smooth", block: "start" }),
      );
    },
    [liveFlights, onFlight],
  );

  const chosen = selected === "__default" ? (d.fleet[0]?.id ?? "") : selected;
  const pool = d.pools.find((p) => p.airport_icao === airport?.icao);
  const rules = d.rules as Economy;
  const capacity = airport
    ? Number((rules["airport_capacities"] as number[])[airport.size - 1]) *
      (1 + 0.1 * (airport.development_level - 1))
    : 0;
  const hours = pool ? Math.max(0, (now - Date.parse(pool.updated_at)) / 3600000) : 0;
  const idle = pool
    ? Math.max(
        0,
        (now -
          Math.max(
            Date.parse(pool.updated_at),
            Date.parse(pool.last_departure_at) + Number(rules["burnout_idle_hours"]) * 3600000,
          )) /
          3600000,
      )
    : 0;
  const stock = pool
    ? projectedPassengers(Number(pool.stock), capacity, hours, idle, rules)
    : capacity * Number(rules["initial_stock"]);

  return (
    <AppShell company={d.company}>
      <style>{`[data-slot="dialog-overlay"], [data-slot="dialog-content"], [role="dialog"] { z-index: 10000 !important; }`}</style>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="readout text-xs uppercase text-amber">Fleet & World · Live operations</p>
          <h1 className="mt-1 text-3xl font-semibold">Operational radar</h1>
        </div>
        <span className="readout text-xs text-muted-foreground">
          {visible.length.toLocaleString()} / {d.airports.length.toLocaleString()} airports ·{" "}
          {liveFlights.filter((f) => f.status === "EN_ROUTE").length} airborne ·{" "}
          {liveFlights.filter((f) => f.status === "DISPATCHED").length} dispatched
        </span>
      </div>
      <DeparturesBoardDialog
        open={boardOpen}
        onOpenChange={setBoardOpen}
        view="global"
        rows={boardRows}
        pending={false}
        updatedAt={dataUpdatedAt}
        onRowSelect={onBoardSelect}
        footerLabel="Worldwide active flights · 60s refresh"
        notice={isRefetchError ? "Live update unavailable — showing last received flights. Retrying…" : undefined}
      />
      {radarPaused && (
        <button
          type="button"
          onClick={() => {
            resumeRadar();
            void refetchRadar();
          }}
          className="readout mt-4 w-full rounded-sm border border-amber/60 bg-amber/10 p-3 text-sm text-amber hover:bg-amber/20"
        >
          Radar paused after 5m inactivity · Click to resume
        </button>
      )}
      <div className="my-5 flex flex-wrap items-center gap-4">
        <select
          aria-label="Radar aircraft"
          className="min-w-0 max-w-full rounded-sm border border-input bg-panel p-2 text-sm"
          value={chosen}
          onChange={(e) => setSelected(e.target.value)}
        >
          <option value="">All aircraft</option>
          {d.fleet.map((f) => (
            <option key={f.id} value={f.id}>
              {f.registration} · {f.type?.range_nm} NM · {f.location_icao}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={rangeOnly} onCheckedChange={setRangeOnly} disabled={!chosen} />
          Within aircraft range
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={showFbo} onCheckedChange={setShowFbo} />
          FBO registry
        </label>
        {(["pax", "activity", "flights"] as const).map((key) => (
          <label key={key} className="flex items-center gap-2 text-sm">
            <Switch
              checked={layers[key]}
              onCheckedChange={(value) => setLayers((current) => ({ ...current, [key]: value }))}
            />
            {key === "pax" ? "Passenger rings" : key === "activity" ? "Activity" : "Live flights"}
          </label>
        ))}
      </div>
      <div className="relative border-y border-border">
        {(worldError || tierError || contextError) && (
          <p role="alert" className="py-2 text-sm text-amber">
            Airport update unavailable — retrying with last received data.
          </p>
        )}
        <div className="flex flex-wrap items-end gap-x-8 gap-y-4 border-t border-border py-4">
          <fieldset className="flex flex-wrap items-center gap-4">
            <legend className="mb-2 text-xs uppercase text-muted-foreground">Airport categories</legend>
            <Button size="sm" variant="outline" onClick={() => setCategories([...airportCategories])}>
              All categories
            </Button>
            {airportCategories.map((c) => (
              <label key={c} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={categories.includes(c)}
                  onCheckedChange={(checked) =>
                    setCategories((old) => (checked ? [...old, c] : old.filter((x) => x !== c)))
                  }
                />
                {c}
              </label>
            ))}
          </fieldset>
          <TierPills tiers={tiers} onChange={setTiers} />
          <Button
            className="ml-auto"
            size="sm"
            variant="outline"
            onClick={() => setBoardOpen(true)}
            aria-label={`Open departures board, ${liveFlights.length} active flights worldwide`}
          >
            <Maximize2 className="h-3.5 w-3.5" />
            Departures board <span className="readout text-amber">{liveFlights.length}</span>
          </Button>
        </div>
        <ClientOnly
          fallback={
            <div className="flex h-[600px] items-center justify-center text-muted-foreground">
              Loading radar…
            </div>
          }
        >
          <Suspense fallback={<div className="h-[600px]">Loading map…</div>}>
            <RadarMap
              data={d}
              flights={liveFlights}
              worldActivity={worldActivity}
              focusedFlight={flight?.id ?? null}
              airportFilter={airportFilter}
              selected={chosen}
              rangeOnly={rangeOnly}
              layers={layers}
              densities={{
                avgas: Number(overview.rules.avgas_kg_per_litre),
                jeta: Number(overview.rules.jeta_kg_per_litre),
              }}
              usableRangePct={1}
              onAirport={onAirport}
              onFlight={onFlight}
              fboRegistry={showFbo ? fboRegistry : null}
              onFboAirport={onFboAirport}
              onMapClick={closeDetails}
            />
          </Suspense>
        </ClientOnly>
        <div className="radar-legend flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border bg-panel px-4 py-3 text-xs">
          <span className="readout uppercase text-muted-foreground">Legend</span>
          <span className="flex items-center gap-2">
            <i className="h-2 w-2 rounded-full bg-primary" />
            Airport
          </span>
          <span className="flex items-center gap-2">
            <i className="h-2 w-2 rounded-full bg-amber" />
            Ground fleet / world flights
          </span>
          <span className="text-primary">✈ Your flight</span>
          <span className="text-radar-pax">◔ Passenger pool · % full</span>
          <span className="flex items-center gap-2 text-radar-range">
            <i aria-hidden="true" className="h-3 w-3 shrink-0 rounded-full border border-current" />
            Max range · payload reduced by MTOW
          </span>
          <span className="text-radar-activity">◎ Pulse · Active airport (7 days)</span>
          <span className="text-amber">⚑ Your FBO</span>
          <span className="text-primary">⚑ Other companies' FBO · number = companies</span>
        </div>
      </div>
      <p className="mt-1 text-right text-[10px] text-muted-foreground">
        Airports & runways: OurAirports · provisional classification · fuel: SmoothSky simulation
      </p>
      {isRefetchError && (
        <p role="alert" className="mt-4 text-sm text-amber">
          Live update unavailable — showing last received flights. Retrying…
        </p>
      )}
      <div id="radar-details" className="scroll-mt-6">
        {airport ? (
          <RadarAirportDetails
            airport={airport}
            metric={metric}
            passengerStock={stock}
            passengerCapacity={capacity}
            bases={d.bases}
            airports={d.airports}
            fleet={d.fleet}
            selectedAircraftId={chosen}
            avgasDensity={Number(overview.rules.avgas_kg_per_litre)}
            jetaDensity={Number(overview.rules.jeta_kg_per_litre)}
            fbo={
              showFbo && fboByIcao.has(airport.icao)
                ? { n: fboByIcao.get(airport.icao)!.n }
                : d.bases.some((b) => b.airport_icao === airport.icao)
                  ? { n: 1 }
                  : null
            }
            parked={parkedByIcao.get(airport.icao) ?? 0}
            onClose={() => {
              setAirport(null);
              setFlight(null);
            }}
          />
        ) : currentFlight ? (
          <RadarFlightDetails
            flight={currentFlight}
            now={now}
            onClose={() => {
              setAirport(null);
              setFlight(null);
            }}
          />
        ) : null}
        {showFbo && fboError && <p role="alert" className="mt-2 text-xs text-amber">FBO registry unavailable right now.</p>}
      </div>
    </AppShell>
  );
}
