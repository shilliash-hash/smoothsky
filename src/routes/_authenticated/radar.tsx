import { createFileRoute, ClientOnly } from "@tanstack/react-router";
import { useQueries, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { lazy, Suspense, useState, useEffect, useCallback, useMemo } from "react";
import { Maximize2 } from "lucide-react";
import { AppShell } from "@/components/game/AppShell";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { operationsQuery } from "@/lib/operations";
import { radarContextQuery } from "@/lib/radar-world";
import {
  radarBand,
  radarCategoryMatch,
  radarCellQuery,
  radarCells,
  radarImportance,
  type RadarBounds,
  type RadarCellAirport,
} from "@/lib/radar-cells";
import { supplyZonesQuery } from "@/lib/supply";
import type { RadarLayers, RadarMapAirport, RadarRange } from "@/components/game/RadarMap";
import { RadarAirportCard } from "@/components/game/RadarAirportCard";
import { SpecialOpsCard } from "@/components/game/SpecialOpsCard";
import { specialOpsMapQuery } from "@/lib/airport-development";
import { hubConnectionsQuery } from "@/lib/hub-connections";
import { airportBoomsQuery, boomState } from "@/lib/airport-booms";
import { loadRadarLayers, radarNeedsCells, RADAR_LAYER_DEFAULTS, saveRadarLayers } from "@/lib/radar-layers";
import { economyQuery } from "@/lib/game";
import { projectedPassengers, type Economy } from "@/lib/dispatch-engine";
import { fleetOverviewQuery } from "@/lib/fleet";
import { RadarAirportDetails, RadarFlightDetails } from "@/components/game/RadarDetails";
import { airportCategories, type AirportCategory } from "@/lib/radar-filters";
import { Checkbox } from "@/components/ui/checkbox";
import { useVisibleTiers } from "@/lib/airport-tiers";
import { TierPills } from "@/components/game/TierPills";
import { RouteError } from "@/components/game/RouteError";
import { acarsLinkLabel } from "@/lib/acars-status";
import { useIdle, RADAR_IDLE_MS } from "@/lib/use-idle";
import { liveRadarPausedQuery, liveRadarQuery, type LiveRadarFlight } from "@/lib/live-radar";
import { DeparturesBoardDialog } from "@/components/game/DeparturesBoardDialog";
import { liveRadarBoardRow } from "@/lib/departures-board";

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
        content:
          "Track worldwide active SmoothSky flights, live ACARS positions and airport activity.",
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

const combineCells = (
  results: { data?: RadarCellAirport[] | undefined; isError: boolean; dataUpdatedAt: number }[],
) => ({
  rows: results.flatMap((r) => r.data ?? []),
  error: results.some((r) => r.isError),
  updatedAt: results.reduce((t, r) => Math.max(t, r.dataUpdatedAt), 0),
});

function Radar() {
  const { data: ownerData } = useSuspenseQuery(operationsQuery);
  const { data: overview } = useSuspenseQuery(fleetOverviewQuery);
  const { idle: radarPaused, resume: resumeRadar } = useIdle(RADAR_IDLE_MS);
  const {
    data: liveFlights,
    isRefetchError,
    dataUpdatedAt,
    refetch: refetchRadar,
  } = useSuspenseQuery({
    ...liveRadarQuery,
    refetchInterval: radarPaused ? false : 60000,
  });
  const { data: pausedMap } = useQuery({ ...liveRadarPausedQuery, refetchInterval: radarPaused ? false : 60000 });
  const [tiers, setTiers] = useVisibleTiers();
  // CR-57: the map asks only for the fixed grid cells in view (docs/sql/0142); each cell is cached 15 min, never polled.
  const [viewport, setViewport] = useState<{ zoom: number; bounds: RadarBounds } | null>(null);
  const cells = useMemo(
    () => (viewport ? radarCells(radarBand(viewport.zoom), viewport.bounds) : []),
    [viewport],
  );
  // CR-82: the map opens clean; the grid cells (airport rows) are requested only while tiles or dots are switched on.
  const [layers, setLayers] = useState<RadarLayers>({ ...RADAR_LAYER_DEFAULTS });
  const [layersLoaded, setLayersLoaded] = useState(false);
  useEffect(() => {
    setLayers(loadRadarLayers(window.localStorage));
    setLayersLoaded(true);
  }, []);
  useEffect(() => {
    if (layersLoaded) saveRadarLayers(window.localStorage, layers);
  }, [layers, layersLoaded]);
  const needCells = layersLoaded && radarNeedsCells(layers);
  const cellData = useQueries({
    queries: cells.map((c) => ({ ...radarCellQuery(c, tiers), enabled: needCells })),
    combine: combineCells,
  });
  // CR-82: shared Production Boom list (10 min cache, never polled) - cog on the map and a badge on the airport tile.
  const { data: booms = [] } = useQuery({ ...airportBoomsQuery, enabled: layersLoaded && layers.boom });
  const { data: eco } = useQuery(economyQuery);
  const boomRate = Number(eco?.["freight_boom_rate_bonus"] ?? 0.3) || 0.3;
  const boomByIcao = useMemo(() => new Map(booms.map((b) => [b.icao, boomState(b)])), [booms]);
  const { data: supply = null } = useQuery(supplyZonesQuery);
  const [selectedIcao, setSelectedIcao] = useState<string | null>(null);
  const { data: endpoints, isError: contextError } = useQuery(
    radarContextQuery(selectedIcao ? [selectedIcao] : []),
  );
  const d = useMemo(
    () => ({
      ...ownerData,
      airports: [
        ...new Map(
          [...ownerData.airports, ...(endpoints?.airports ?? [])].map((a) => [a.icao, a]),
        ).values(),
      ],
      metrics: [
        ...new Map(
          [...ownerData.metrics, ...(endpoints?.metrics ?? [])].map((a) => [a.icao, a]),
        ).values(),
      ],
      pools: [
        ...new Map(
          [...ownerData.pools, ...(endpoints?.pools ?? [])].map((a) => [a.airport_icao, a]),
        ).values(),
      ],
    }),
    [ownerData, endpoints],
  );
  const [selected, setSelected] = useState("");
  const [rangeOnly, setRangeOnly] = useState(false);
  const [flight, setFlight] = useState<LiveRadarFlight | null>(null);
  const currentFlight = liveFlights.find((f) => f.id === flight?.id) ?? null;
  // CR-65: Airport Special Ops (beacon + dotted route); one 15-min cached read, only while the layer is on.
  const { data: specialOps = [] } = useQuery({ ...specialOpsMapQuery, enabled: layersLoaded && layers.ops });
  // CR-96: the same 10-min cache as /missions and Dispatch.
  const { data: hubBoard } = useQuery({ ...hubConnectionsQuery, enabled: layersLoaded && layers.hub });
  const [opId, setOpId] = useState<string | null>(null);
  const [categories, setCategories] = useState<AirportCategory[]>(["Civilian", "Military"]);
  // Map rows = cell rows + the player's own bases / parked fleet (always shown, even before the next snapshot).
  const mapAirports = useMemo<RadarMapAirport[]>(() => {
    const bases = new Map(ownerData.bases.map((b) => [b.airport_icao, b.base_type]));
    const ownParked = new Map<string, number>();
    for (const f of ownerData.fleet)
      if (f.status !== "EN_ROUTE" && f.location_icao)
        ownParked.set(f.location_icao, (ownParked.get(f.location_icao) ?? 0) + 1);
    const rows = new Map<string, RadarMapAirport>();
    for (const r of cellData.rows) {
      const mine = bases.has(r.icao);
      if (!mine && radarImportance(r) === 0 && !radarCategoryMatch(r.cat, categories)) continue;
      rows.set(r.icao, {
        ...r,
        boom: boomByIcao.get(r.icao) ?? 0,
        parked: Math.max(r.parked, ownParked.get(r.icao) ?? 0),
        mine,
        hq: bases.get(r.icao) === "MAIN",
      });
    }
    for (const a of ownerData.airports) {
      if (rows.has(a.icao) || !(bases.has(a.icao) || ownParked.has(a.icao))) continue;
      rows.set(a.icao, {
        icao: a.icao,
        name: a.name,
        lat: a.lat,
        lon: a.lon,
        size: a.size,
        cat: 0,
        pax_pct: null,
        ops_7d: 0,
        parked: ownParked.get(a.icao) ?? 0,
        fbo_n: bases.has(a.icao) ? 1 : 0,
        mine: bases.has(a.icao),
        hq: bases.get(a.icao) === "MAIN",
        boom: boomByIcao.get(a.icao) ?? 0,
      });
    }
    return [...rows.values()];
  }, [cellData.rows, ownerData.bases, ownerData.fleet, ownerData.airports, categories, boomByIcao]);
  const onAirport = useCallback((icao: string) => {
    setSelectedIcao((cur) => (cur === icao ? null : icao));
    setFlight(null);
    setOpId(null);
  }, []);
  const onFlight = useCallback((f: LiveRadarFlight) => {
    setFlight(f);
    setSelectedIcao(null);
    setOpId(null);
  }, []);
  const onSpecialOp = useCallback((id: string) => {
    setOpId((cur) => (cur === id ? null : id));
    setSelectedIcao(null);
    setFlight(null);
  }, []);
  const closeDetails = useCallback(() => {
    setSelectedIcao(null);
    setFlight(null);
    setOpId(null);
  }, []);
  useEffect(() => {
    if (!selectedIcao && !flight && !opId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeDetails();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedIcao, flight, opId, closeDetails]);
  const airport = d.airports.find((a) => a.icao === selectedIcao) ?? null;
  const row = mapAirports.find((a) => a.icao === selectedIcao);
  const metric = d.metrics.find((m) => m.icao === selectedIcao);
  // Departures board renders the radar's own live-flights cache: no extra query, no extra polling.
  const [boardOpen, setBoardOpen] = useState(false);
  // The clock only ticks every second while a live flight panel or the board is open (CR-57: no 1 s page re-render otherwise).
  const [now, setNow] = useState(d.serverTime);
  const fastClock = !!currentFlight || boardOpen;
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), fastClock ? 1000 : 30_000);
    return () => clearInterval(t);
  }, [fastClock]);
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
                  { live: { received_at: f.last_telemetry_at, paused: !!pausedMap?.[f.id], pause_kind: pausedMap?.[f.id] } },
                  f.departed_at,
                  now,
                ).replace(" — use Cancel flight", "")
              : "Simulated",
        ),
      ),
    [liveFlights, now, pausedMap],
  );
  const onBoardSelect = useCallback(
    (id: string) => {
      const f = liveFlights.find((x) => x.id === id);
      if (!f) return;
      onFlight(f);
      setBoardOpen(false);
      requestAnimationFrame(() =>
        document
          .getElementById("radar-details")
          ?.scrollIntoView({ behavior: "smooth", block: "start" }),
      );
    },
    [liveFlights, onFlight],
  );

  const chosen = selected;
  const pool = d.pools.find((p) => p.airport_icao === airport?.icao);
  const rules = d.rules as Economy;
  const capacity = airport
    ? Number((rules["airport_capacities"] as number[])[airport.size - 1]) // CR-65: the level no longer scales pools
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

  const range = useMemo<RadarRange>(() => {
    const f = d.fleet.find((x) => x.id === chosen);
    const origin = ownerData.airports.find((a) => a.icao === f?.location_icao);
    const ferry = Math.floor(Number(f?.type?.range_nm ?? 0));
    return f && origin && ferry > 0
      ? { key: chosen, origin: { lat: origin.lat, lon: origin.lon }, ferry, usable: ferry }
      : null;
  }, [d.fleet, ownerData.airports, chosen]);
  const densities = useMemo(
    () => ({
      avgas: Number(overview.rules.avgas_kg_per_litre),
      jeta: Number(overview.rules.jeta_kg_per_litre),
    }),
    [overview.rules.avgas_kg_per_litre, overview.rules.jeta_kg_per_litre],
  );
  const zones = useMemo(() => supply?.zones ?? [], [supply]);
  const showDetails = () =>
    requestAnimationFrame(() =>
      document
        .getElementById("radar-details")
        ?.scrollIntoView({ behavior: "smooth", block: "start" }),
    );
  const ago = (t: number) => {
    if (!t) return "…";
    const s = Math.max(0, Math.round((now - t) / 1000));
    return s < 90 ? `${s}s ago` : `${Math.round(s / 60)} min ago`;
  };
  const layerLabels: Record<keyof RadarLayers, string> = {
    tiles: "Airport tiles",
    dots: "Airport dots",
    flights: "Live flights",
    zones: "Crisis zones",
    fbo: "FBO",
    ops: "Special Ops",
    boom: "Production Boom",
    hub: "Hub Connections",
  };

  return (
    <AppShell company={d.company}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="readout text-xs uppercase text-amber">Fleet & World · Live operations</p>
          <h1 className="mt-1 text-3xl font-semibold">Operational radar</h1>
        </div>
        <span className="readout text-xs text-muted-foreground">
          {mapAirports.length.toLocaleString()} airports in view ·{" "}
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
        notice={
          isRefetchError
            ? "Live update unavailable — showing last received flights. Retrying…"
            : undefined
        }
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
        {(Object.keys(layerLabels) as (keyof RadarLayers)[]).map((key) => (
          <label key={key} className="flex items-center gap-2 text-sm">
            <Switch
              checked={layers[key]}
              onCheckedChange={(value) => setLayers((current) => ({ ...current, [key]: value }))}
            />
            {layerLabels[key]}
          </label>
        ))}
      </div>
      <div className="relative border-y border-border">
        {(cellData.error || contextError) && (
          <p role="alert" className="py-2 text-sm text-amber">
            Airport update unavailable — retrying with last received data.
          </p>
        )}
        <div className="flex flex-wrap items-end gap-x-8 gap-y-4 border-t border-border py-4">
          <fieldset className="flex flex-wrap items-center gap-4">
            <legend className="mb-2 text-xs uppercase text-muted-foreground">
              Airport categories
            </legend>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setCategories([...airportCategories])}
            >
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
              airports={mapAirports}
              flights={liveFlights}
              focusedFlight={flight?.id ?? null}
              selectedAirport={selectedIcao}
              range={range}
              rangeOnly={rangeOnly}
              layers={layers}
              zones={zones}
              specialOps={specialOps}
              booms={booms}
              boomRate={boomRate}
              hubConnections={hubBoard?.connections}
              onAirport={onAirport}
              onFlight={onFlight}
              onSpecialOp={onSpecialOp}
              onMapClick={closeDetails}
              onViewport={setViewport}
              overlay={
                <>
                  {opId && <SpecialOpsCard id={opId} onClose={closeDetails} />}
                  {selectedIcao && (
                    <RadarAirportCard
                      row={row}
                      airport={airport ?? undefined}
                      metric={metric}
                      passengerStock={stock}
                      passengerCapacity={capacity}
                      densities={densities}
                      selectedAircraftId={chosen}
                      onClose={closeDetails}
                      onDetails={showDetails}
                    />
                  )}
                  <p className="readout pointer-events-none absolute bottom-2 left-2 z-[1000] border border-border bg-panel/85 px-2 py-0.5 text-[10px] text-muted-foreground">
                    Airports {ago(cellData.updatedAt)} · flights {ago(dataUpdatedAt)} · no
                    background refresh
                  </p>
                </>
              }
            />
          </Suspense>
        </ClientOnly>
        <div className="radar-legend flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border bg-panel px-4 py-3 text-xs">
          <span className="readout uppercase text-muted-foreground">Legend</span>
          <span className="flex items-center gap-2">
            <i aria-hidden="true" className="h-3 w-4 border border-primary bg-panel" />
            Tile · airport with traffic, aircraft or FBO
          </span>
          <span className="flex items-center gap-2 text-amber">
            <i aria-hidden="true" className="h-3 w-4 border border-amber bg-panel" />
            Your base
          </span>
          <span className="flex items-center gap-2">
            <i aria-hidden="true" className="h-1.5 w-6 bg-radar-pax" />
            Passenger pool %
          </span>
          <span>↕ operations · 7 days · ▣ aircraft on ground · ⚑ FBO</span>
          <span className="text-primary">✈ Your flight</span>
          <span className="text-amber">✈ Other airlines</span>
          <span className="flex items-center gap-2 text-radar-range">
            <i
              aria-hidden="true"
              className="h-3 w-3 shrink-0 rounded-full border border-dashed border-current"
            />
            Max range
          </span>
          <span className="text-destructive">⚠ Crisis zone</span>
          <span className="flex items-center gap-2 text-amber">
            <i aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-amber shadow-[0_0_6px_var(--amber)]" />
            Airport Special Ops · ◯ destination
          </span>
          <span className="flex items-center gap-2">
            <i aria-hidden="true" className="border border-amber px-0.5 text-[9px] not-italic text-amber">L2</i>
            Airport development level
          </span>
        </div>
      </div>
      <p className="mt-1 text-right text-[10px] text-muted-foreground">
        Airports & runways: OurAirports · provisional classification · fuel: SmoothSky simulation ·
        map data refreshed every 15 min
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
            avgasDensity={densities.avgas}
            jetaDensity={densities.jeta}
            fbo={
              row?.fbo_n
                ? { n: row.fbo_n }
                : d.bases.some((b) => b.airport_icao === airport.icao)
                  ? { n: 1 }
                  : null
            }
            parked={row?.parked ?? 0}
            onClose={closeDetails}
          />
        ) : selectedIcao ? (
          <p className="mt-4 text-sm text-muted-foreground">Loading {selectedIcao}…</p>
        ) : currentFlight ? (
          <RadarFlightDetails flight={currentFlight} now={now} pauseKind={pausedMap?.[currentFlight.id] ?? null} onClose={closeDetails} />
        ) : null}
      </div>
    </AppShell>
  );
}
