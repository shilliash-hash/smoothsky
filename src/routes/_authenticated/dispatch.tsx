import { displayTerminology } from "@/lib/display-terminology";
import { createFileRoute, Link, redirect, ClientOnly, useNavigate, useRouter } from "@tanstack/react-router";
import { useMutation, useQuery, useSuspenseQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import type { RouteWaypoint } from "@/lib/route-waypoints";
import { Plane, Play, Check, X, Radar, Navigation, Diamond, Package, Droplet, CircleHelp, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/game/AppShell";
import { Button } from "@/components/ui/button";
import { badgeVariants } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { bestPayloadMix, payloadPlanning } from "@/lib/payload-planning";
import { operationsQuery, type Quote } from "@/lib/operations";
import { flightAction } from "@/lib/operations.functions";
import { flightProgress, ticketRevenueBreakdown } from "@/lib/dispatch-engine";
import { formatCr } from "@/lib/rules";
import { useDispatchMetricPreference, dispatchMetricLabel, dispatchMetricValue, routeAirMinutes, estimatedBlockMinutes } from "@/lib/dispatch-metric";
import { fleetOverviewQuery } from "@/lib/fleet";
import { fuelLabel, plannedFuel } from "@/lib/fleet-rules";
import { flightNumberSchema } from "@/lib/flight-number";
import { passengerTopRoute } from "@/lib/dispatch-airports";
import { useRouteBoard, fuelRowFromDeal, fuelSignal, applyBoardQuickFilter, remoteBoostLabel, type FuelSignal, type FuelSignalRow } from "@/lib/dispatch-deals";
import { boardCountdownLabel, msUntilNextUtcHour, sortRouteBoard, utcHourBucket } from "@/lib/route-board";
import { RouteError } from "@/components/game/RouteError";
import { SimbriefImport } from "@/components/game/SimbriefImport";
import type { SimbriefPlan } from "@/lib/pilot.functions";
import { simbriefRampToGallons } from "@/lib/fuel-units";
import { adminAccessQuery } from '@/lib/admin';
import { FreightProfileCard } from "@/components/game/FreightProfileCard";
import { FREIGHT_CATEGORIES, industryMatch, industryProfile, type FreightCategory } from "@/lib/freight-matrix";
import { acarsLinkLabel, simulationControlsVisible } from '@/lib/acars-status';
import { FlightDebrief } from '@/components/game/FlightDebrief';
import { FlightBriefing } from '@/components/game/FlightBriefing';
import { FuelTankPanel } from "@/components/game/FuelTankPanel";
import { WeightBalancePanel } from "@/components/game/WeightBalancePanel";
import { AirliftDispatchHint } from "@/components/game/AirliftDispatchHint";
import { HubFlightHint } from "@/components/game/HubFlightHint";
import { InfoHint } from "@/components/game/InfoHint";
import { QuoteSupplyBadge, SupplyZoneWarning } from "@/components/game/SupplyNotice";
import { CorridorSaturationBadge } from "@/components/game/CorridorSaturationBadge";
import { QuoteReputationBadge } from "@/components/game/ReputationBadge";
import { FlightModeSelector } from '@/components/game/FlightModeSelector';
import { DivertControls } from '@/components/game/DivertControls';
import { ContinuationFuelNotice } from '@/components/game/ContinuationFuelNotice';
import { RecallFlightButton } from '@/components/game/RecallFlightButton';
const RoutePreviewMap = lazy(() => import("@/components/game/RoutePreviewMap"));
const DispatchMiniMap = lazy(() => import("@/components/game/DispatchMiniMap"));
const DISPATCH_TIPS_KEY = "smoothsky_dispatch_tips_hidden";
const DISPATCH_GUIDE_STEPS = [
  {
    title: "Choose a Mode",
    body: "Choose Route Board for contracts or Ad-hoc for a specific destination ICAO.",
  },
  {
    title: "Select a Route",
    body: "Click an airport on the left (or the map) to open its detailed planning panel.",
  },
  {
    title: "Fine-tune & Dispatch",
    body: "Adjust PAX, cargo and fuel sliders (updates only this specific flight), then dispatch.",
  },
] as const;
import { dispatchMaintenanceBlock, groundedInfo, maintenanceDueConfig } from '@/lib/maintenance';
import { economyQuery } from '@/lib/game';
import { bizHubSet } from '@/lib/biz-hubs';
import { BizHubIcon } from '@/components/game/BizHubIcon';
import { canDispatchPayload, commercialRangeError, flightModePayload, flightModeRange, normalizeFlightMode, type FlightMode } from '@/lib/flight-mode';
import { activeFlightDetailsQuery } from '@/lib/flight-details';
import { vacationQuery } from '@/lib/vacation-query';
import { loadDispatchWhenOpen } from '@/lib/vacation';
import { VacationPanel } from '@/components/vacation/VacationPanel';
import { dispatchActiveFlightQuery, type DispatchActiveFlight } from '@/lib/dispatch-gate-query';
import { loadDispatchWithoutActiveFlight } from '@/lib/dispatch-gate';
import { adhocAirportQuery, normalizeAdhocIcao, resolveSelectedDestination } from "@/lib/adhoc-destination";
import { cancellationReasonLabel } from "@/lib/pirep-review";
export const Route = createFileRoute("/_authenticated/dispatch")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { aircraft?: string | undefined; destination?: string | undefined } => ({
    aircraft: typeof search["aircraft"] === "string" ? search["aircraft"] : undefined,
    destination: typeof search["destination"] === "string" ? search["destination"] : undefined,
  }),
  loader: async ({ context }) => {
    const vacation = await context.queryClient.fetchQuery({ ...vacationQuery, staleTime: 0 });
    await loadDispatchWhenOpen(vacation, async () => {
      await loadDispatchWithoutActiveFlight(
        () => context.queryClient.fetchQuery({ ...dispatchActiveFlightQuery(context.user.id), staleTime: 0 }),
        async () => {
          const [d] = await Promise.all([context.queryClient.ensureQueryData(operationsQuery), context.queryClient.ensureQueryData(fleetOverviewQuery)]);
          if (!(d?.company ?? null)) throw redirect({ to: "/onboarding" });
        },
      );
    });
  },
  errorComponent: RouteError,
  head: () => ({
    meta: [
      { title: "Dispatch — SmoothSky" },
      {
        name: "description",
        content: "Plan passenger routes and review flight economics in SmoothSky.",
      },
      { property: "og:title", content: "Dispatch — SmoothSky" },
      {
        property: "og:description",
        content: "Passenger dispatch, flight estimates and settlements.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: DispatchGate,
});

function DispatchGate() {
  const { data: vacation } = useSuspenseQuery(vacationQuery);
  const qc = useQueryClient();
  useEffect(() => {
    if (!vacation?.active || !vacation.ends_at) return;
    const delay = new Date(vacation.ends_at).getTime() - Date.now();
    // One expiry refresh, not polling; long vacations are handled in bounded timers.
    const timer = setTimeout(() => { void qc.invalidateQueries({ queryKey: vacationQuery.queryKey }); }, Math.max(0, Math.min(delay + 500, 2_147_483_647)));
    return () => clearTimeout(timer);
  }, [vacation, qc]);
  if (vacation?.active) {
    return <AppShell>
      <p className="readout text-xs uppercase text-amber">Operations paused</p>
      <h1 className="mt-1 mb-6 text-3xl font-semibold">Company on vacation</h1>
      <VacationPanel compact />
    </AppShell>;
  }
  return <ActivePilotGate />;
}

function ActivePilotGate() {
  const { user } = Route.useRouteContext();
  const { data: flight } = useSuspenseQuery(dispatchActiveFlightQuery(user.id));
  return flight ? <ActivePilotFlight flight={flight} /> : <Dispatch />;
}

function ActivePilotFlight({ flight }: { flight: DispatchActiveFlight }) {
  const { user } = Route.useRouteContext();
  const qc = useQueryClient();
  const router = useRouter();
  const action = useServerFn(flightAction);
  const [showDivert, setShowDivert] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  async function refresh() {
    setRefreshing(true);
    try {
      await qc.fetchQuery({ ...dispatchActiveFlightQuery(user.id), staleTime: 0 });
      await router.invalidate();
    } catch (error) {
      toast.error(error instanceof Error ? displayTerminology(error.message) : "Flight status unavailable");
    } finally {
      setRefreshing(false);
    }
  }
  const mutation = useMutation({
    mutationFn: (kind: "start" | "settle" | "cancel") => action({ data: { action: kind, flight: flight.id } }),
    onSuccess: async (_, kind) => {
      await qc.invalidateQueries({ refetchType: "none" });
      toast.success(kind === "start" ? "Test flight airborne" : kind === "settle" ? "Flight settled in Smooth Coins" : "Flight cancelled");
      await refresh();
    },
    onError: error => toast.error(displayTerminology(error.message)),
  });
  const busy = refreshing || mutation.isPending;
  const active = flight.status === "DISPATCHED" || flight.status === "EN_ROUTE";
  const web = flight.execution_source === "WEB_MANUAL";
  return <AppShell>
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="readout text-xs uppercase text-amber">Operations · Active flight</p>
        <h1 className="mt-1 text-3xl font-semibold">Flight already dispatched</h1>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy} onClick={() => void refresh()}><RefreshCw className="h-4 w-4" />Refresh status</Button>
        <Button asChild><Link to="/dashboard"><Plane className="h-4 w-4" />Go to Dashboard</Link></Button>
      </div>
    </div>
    <section className="mt-6 border-y border-border py-6" aria-label="Your active flight">
      <p className="readout text-lg text-primary">{flight.flight_number ?? "Flight"} · {flight.aircraft?.registration ?? "—"}</p>
      <p className="readout mt-2 text-lg">{flight.origin_icao} → {flight.destination_icao}</p>
      <p className="readout mt-2 text-xs text-amber">{flight.status.replaceAll("_", " ")}</p>
      <div className="mt-5 flex flex-wrap gap-2">
        <FlightBriefing flightId={flight.id} />
        {active && !flight.divert_state && <RecallFlightButton flightId={flight.id} flightNumber={flight.flight_number} originIcao={flight.origin_icao} />}
        {flight.status === "DISPATCHED" && web && <Button disabled={busy} onClick={() => mutation.mutate("start")}><Play className="h-4 w-4" />Start test flight</Button>}
        {flight.status === "EN_ROUTE" && web && <Button disabled={busy} onClick={() => mutation.mutate("settle")}><Check className="h-4 w-4" />Complete & settle</Button>}
        {active && flight.divert_state && <Button variant="outline" disabled={busy} onClick={() => {
          if (confirm(`Cancel continuation ${flight.flight_number ?? "flight"}? New fuel uplift is refunded; the contract stays on hold at ${flight.origin_icao}.`)) mutation.mutate("cancel");
        }}><X className="h-4 w-4" />Cancel continuation</Button>}
        {flight.status === "DIVERTED" && <Button variant="outline" onClick={() => setShowDivert(value => !value)}><Navigation className="h-4 w-4" />Divert resolution</Button>}
      </div>
      {showDivert && flight.status === "DIVERTED" && <div className="mt-5"><DivertControls flight={flight.id} destination={flight.destination_icao} state={flight.divert_state} polling={false} /></div>}
    </section>
  </AppShell>;
}

function RouteSignals({ paxTop, categories, fuel, savings, bizHub }: { bizHub: boolean; paxTop: boolean; categories: readonly FreightCategory[]; fuel?: FuelSignal; savings?: number | undefined }) {
  if (!paxTop && categories.length === 0 && !fuel && !bizHub) return null;
  const fuelLabel = fuel === "no-fuel"
    ? "No fuel service at destination: no fuel available for this aircraft type. Ensure you carry sufficient fuel for your subsequent departure."
    : `Tankering Advantage: fuel is cheaper at origin than at the destination (save ~${(savings ?? 0).toFixed(2)} Ⓢ/gal). Carry extra fuel to avoid expensive refueling on your next leg.`;
  const paxLabel = "PAX Top Route — best passenger-only estimate, at least 15% ahead of the next route. Cargo settings do not change this marker.";
  const freightLabel = `Industry Match: ${categories.map(c => FREIGHT_CATEGORIES[c].label).join(", ")}. Specialist cargo can earn a demand-scaled bonus.`;
  return <>
    {paxTop && <span role="img" aria-label={paxLabel} title={paxLabel} className="inline-flex shrink-0 text-amber"><Diamond className="h-3.5 w-3.5" /></span>}
    {categories.length > 0 && <span role="img" aria-label={freightLabel} title={freightLabel} className="inline-flex shrink-0 text-primary"><Package className="h-3.5 w-3.5" /></span>}
    {fuel && <span role="img" aria-label={fuelLabel} title={fuelLabel} className={`inline-flex shrink-0 ${fuel === "no-fuel" ? "text-amber" : "text-primary"}`}><Droplet className="h-3.5 w-3.5" /></span>}
    {bizHub && <BizHubIcon />}
  </>;
}

type RouteTileData = { icao: string; size: number; name: string; city?: string | null; is_fbo?: boolean; estimate_error?: string | null; distance_nm: number; estimated_margin: number | null; estimated_revenue: number | null; remote_boost?: boolean; remote_boost_pct?: number };

function Dispatch() {
  const { data: d } = useSuspenseQuery(operationsQuery);
  const { data: overview } = useSuspenseQuery(fleetOverviewQuery);
  const { data: isAdmin = false } = useQuery(adminAccessQuery);
  const activeFlightIds = useMemo(() => d.flights.filter(f => f.status === "DISPATCHED" || f.status === "EN_ROUTE" || f.status === "DIVERTED").map(f => f.id), [d.flights]);
  const { data: activeFlightDetails = [] } = useQuery(activeFlightDetailsQuery(activeFlightIds));
  const activeFlightDetailMap = useMemo(() => new Map(activeFlightDetails.map(f => [f.id, f])), [activeFlightDetails]);
  const qc = useQueryClient();
  const action = useServerFn(flightAction);
  const navigate = useNavigate();
  const search = Route.useSearch();
  const [aircraft, setAircraft] = useState(search["aircraft"] ?? "");
  const [destination, setDestination] = useState(search["destination"] ?? "");
  useEffect(() => { if (search.aircraft) setAircraft(search.aircraft); }, [search.aircraft]);
  useEffect(() => {
    const focused = d.flights.find(f => f.aircraft_id === search.aircraft && (f.status === "DIVERTED" || f.status === "DISPATCHED" || f.status === "EN_ROUTE"));
    if (focused) document.getElementById(`flight-${focused.id}`)?.scrollIntoView({ block: "center" });
  }, [search.aircraft]);
  const [flightNumber, setFlightNumber] = useState<string | null>(null);
  const [route, setRoute] = useState<RouteWaypoint[] | null>(null);
  const [routeMode, setRouteMode] = useState<"route" | "direct">("route");
  const numberValid = flightNumberSchema.safeParse(flightNumber ?? d.nextFlightNumber ?? "").success;
  // CR-52: numbers may repeat; only an active flight of the company blocks one. Checked against d.flights already in cache
  // (no extra query); dispatch_flight still enforces it atomically (flights_company_number_active_unique).
  const enteredNumber = (flightNumber ?? d.nextFlightNumber ?? "").trim().toUpperCase();
  const numberTaken = numberValid && enteredNumber !== "" && d.flights.some(f => f.flight_number === enteredNumber && (f.status === "DISPATCHED" || f.status === "EN_ROUTE" || f.status === "DIVERTED"));
  const [adhocIcao, setAdhocIcao] = useState("");
  const [adhocRequested, setAdhocRequested] = useState<string | null>(null);
  const [adhocConfirmed, setAdhocConfirmed] = useState<string | null>(null);
  const [metric, setMetric] = useDispatchMetricPreference();
  const [industryOnly, setIndustryOnly] = useState(false);
  const [pavedOnly, setPavedOnly] = useState(false);
  const [t2Plus, setT2Plus] = useState(false);
  const [boardMode, setBoardMode] = useState<"board" | "adhoc">("board");
  const [hourBucket, setHourBucket] = useState(() => utcHourBucket(Date.now()));
  useEffect(() => {
    // Single timer to the next full UTC hour; the board query key rotates, nothing polls.
    const t = setTimeout(() => setHourBucket(utcHourBucket(Date.now())), msUntilNextUtcHour(Date.now()) + 500);
    return () => clearTimeout(t);
  }, [hourBucket]);
  const [tipsHidden, setTipsHidden] = useState(true);
  const [guideStep, setGuideStep] = useState(1);
  const [quoteResult, setQuoteResult] = useState<{ key: string; context: string; value: Quote } | null>(null);
  const [busy, setBusy] = useState(false);
  const [opsLimit, setOpsLimit] = useState(10);
  const webSimAllowed = d.rules["web_simulation_enabled"] === true;
  const [simulation, setSimulation] = useState(webSimAllowed);
  useEffect(() => { if (!webSimAllowed) setSimulation(false); }, [webSimAllowed]);
  const [cargoKg, setCargoKg] = useState(0);
  const [cargoQuoteKg, setCargoQuoteKg] = useState(0);
  const [passengers, setPassengers] = useState<number | null>(null);
  const [quotePassengers, setQuotePassengers] = useState<number | null>(null);
  const [targetFuel, setTargetFuel] = useState<number | null>(null);
  const [targetQuoteFuel, setTargetQuoteFuel] = useState<number | null>(null);
  const [pendingRamp, setPendingRamp] = useState<SimbriefPlan["rampFuel"]>(null);
  const [flightMode, setFlightMode] = useState<FlightMode>("commercial");
  const allCargo = flightMode !== "commercial";
  const simulationEnabled = simulation && webSimAllowed;
  const [quoteError, setQuoteError] = useState("");
  const [now, setNow] = useState(d.serverTime);
  const activeSpotRental = d.fleet.find((f) => f.ownership === "RENTAL" && f.status === "AVAILABLE");
  // No implicit default: the player picks an airframe first, so the Route Board / quote queries only run after a choice.
  // Preselection comes only from ?aircraft= (Spot Rental redirect from /market, Radar, Fleet "Resolve", missions/relay reposition).
  const selected = aircraft ? d.fleet.find((f) => f.id === aircraft) : undefined;
  const selectedIsRental = selected?.ownership === "RENTAL";
  const origin = d.airports.find((a) => a.icao === selected?.location_icao);
  const companyBaseIcaos = useMemo(() => [...new Set([
    ...(d.company?.home_base_icao ? [d.company.home_base_icao] : []),
    ...d.bases.map(base => base.airport_icao),
  ])], [d.company?.home_base_icao, d.bases]);
  const marketDay = hourBucket;
  const rulesKey = JSON.stringify([d.rules, d.bases, overview.rules, marketDay]);
  const usableRangePct = 1;
  const ferry = flightMode === "ferry";
  const mxStatus = (selected as { maintenance_status?: string | null } | undefined)?.maintenance_status ?? null;
  // CR-54: a check past its grace window grounds the aircraft for payloads (server: enforce_maintenance_dispatch, docs/sql/0138); economy is cached (15 min).
  const { data: economyCfg } = useQuery(economyQuery);
  const bizHubs = useMemo(() => bizHubSet(economyCfg), [economyCfg]);
  const mxGrounded = selected ? groundedInfo(selected as Parameters<typeof groundedInfo>[0], maintenanceDueConfig(economyCfg)) : null;
  const mxBlock = mxStatus === "MAJOR_DEFECT" && ferry ? null : dispatchMaintenanceBlock(mxStatus, ferry ? null : mxGrounded);
  // CR-43: the PAX All-Cargo seat removal is retired; dedicated freighters fly their catalogue capacity (no bonus).
  const isFreighter = selected?.type?.is_freighter === true;
  const cargoCapacity = Math.floor(selected?.type?.cargo_kg ?? 0);
  const payload = { ...flightModePayload(flightMode, cargoQuoteKg, cargoCapacity), ...(quotePassengers !== null ? { passengers: quotePassengers } : {}), ...(targetQuoteFuel !== null ? { targetFuelGal: targetQuoteFuel } : {}) };
  const quoteContext = JSON.stringify([selected?.id, selected?.status, destination, flightMode, rulesKey]);
  const quoteKey = JSON.stringify([quoteContext, payload.cargoKg, quotePassengers, targetQuoteFuel]);
  const confirmedQuote = quoteResult?.context === quoteContext ? quoteResult.value : null;
  const planning = confirmedQuote ? payloadPlanning(confirmedQuote, flightMode, passengers, cargoKg, targetFuel) : null;
  const quote = planning?.quote ?? confirmedQuote;
  useEffect(() => {
    if (adhocRequested && confirmedQuote && destination === adhocRequested) {
      toast.success("Calculation finished — check and adjust PAX/cargo and fuel load in the right panel below. Optionally you can import your Simbrief flight plan. Confirm/dispatch mission and have a great flight!");
      setAdhocConfirmed(adhocRequested);
      setAdhocRequested(null);
    }
  }, [adhocRequested, confirmedQuote, destination]);
  const myActiveFlight = d.flights.find(f => !f.pilot_mode && (f.status === "DISPATCHED" || f.status === "EN_ROUTE" || f.status === "DIVERTED")) ?? null;
  const payloadPending = cargoKg !== cargoQuoteKg || passengers !== quotePassengers || targetFuel !== targetQuoteFuel || quoteResult?.key !== quoteKey;
  const rangeNm = selected?.type?.range_nm ?? 0;
  const payloadRange = flightModeRange("commercial", rangeNm, usableRangePct);
  const beyondPayloadRange = !ferry && quote !== null && quote.distance_nm > payloadRange;
  const rangeError = beyondPayloadRange || commercialRangeError(quoteError);
  const ferryAvailable = !ferry && rangeError && (quote === null || quote.distance_nm <= rangeNm);
  function selectFlightMode(mode: FlightMode) {
    const capacity = Math.floor(selected?.type?.cargo_kg ?? 0);
    const next = flightModePayload(mode, isFreighter && mode === "cargo" && flightMode !== "cargo" ? capacity : cargoKg, capacity);
    setFlightMode(mode);
    setCargoKg(next.cargoKg);
    setCargoQuoteKg(next.cargoKg);
    setPassengers(mode === 'commercial' ? null : 0);
    setQuotePassengers(mode === 'commercial' ? null : 0);
    setTargetFuel(null);
    setTargetQuoteFuel(null);
    setQuoteResult(null);
    setQuoteError("");
  }
  const revenueBreakdown = quote && selected?.type ? ticketRevenueBreakdown(quote.ticket_revenue ?? quote.revenue, quote.passengers, selected.type.tier, quote.rules.charter_by_tier, quote.short_hop_charter, quote.demand?.hub_bonus ?? 0) : null;
  const reserveMinutes = Number(d.rules["fuel_reserve_minutes"]);
  const fuelDensity = Number(selected?.type?.fuel_type === "100LL" ? overview.rules.avgas_kg_per_litre : overview.rules.jeta_kg_per_litre);
  const fuelPlan = quote ? plannedFuel(quote.fuel_gal, reserveMinutes, Number(selected?.type?.fuel_burn_gph ?? 0)) : null;
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (cargoKg > cargoCapacity) setCargoKg(cargoCapacity);
  }, [cargoCapacity, cargoKg]);
  useEffect(() => {
    const t = setTimeout(() => setTargetQuoteFuel(targetFuel), 300);
    return () => clearTimeout(t);
  }, [targetFuel]);
  useEffect(() => { setTargetFuel(null); setTargetQuoteFuel(null); }, [selected?.id, destination]);
  useEffect(() => { setPassengers(null); setQuotePassengers(null); setCargoKg(0); setCargoQuoteKg(0); }, [selected?.id]);
  useEffect(() => {
    // CR-43: PAX aircraft → Commercial/Ferry, dedicated freighters → Freighter/Ferry (full main deck by default).
    const next = normalizeFlightMode(flightMode, isFreighter);
    if (next !== flightMode) selectFlightMode(next);
    if (isFreighter && next === "cargo") { setCargoKg(cargoCapacity); setCargoQuoteKg(cargoCapacity); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, isFreighter]);
  useEffect(() => {
    try {
      setTipsHidden(localStorage.getItem(DISPATCH_TIPS_KEY) === "true");
    } catch {
      setTipsHidden(false);
    }
  }, []);
  useEffect(() => {
    if (destination) setGuideStep(3);
  }, [destination]);
  const handleHideTips = () => {
    setTipsHidden(true);
    try {
      localStorage.setItem(DISPATCH_TIPS_KEY, "true");
    } catch {
      // The guide can still be dismissed for this visit when browser storage is unavailable.
    }
  };
  const handleShowTips = () => {
    setGuideStep(destination ? 3 : 1);
    setTipsHidden(false);
    try {
      localStorage.removeItem(DISPATCH_TIPS_KEY);
    } catch {
      // Showing the guide does not depend on browser storage being available.
    }
  };
  useEffect(() => {
    if (!pendingRamp || !quote?.tank) return;
    const gal = simbriefRampToGallons(pendingRamp.value, pendingRamp.unit, fuelDensity);
    setPendingRamp(null);
    if (gal === null) return;
    const v = Math.round(Math.min(quote.tank.max_target_gal, Math.max(quote.tank.min_target_gal, gal)));
    setTargetFuel(v);
    toast.info(`Target fuel synced from SimBrief ramp fuel: ${v} gal`);
  }, [pendingRamp, quote, fuelDensity]);
  useEffect(() => {
    const t = setTimeout(() => setCargoQuoteKg(cargoKg), 300);
    return () => clearTimeout(t);
  }, [cargoKg]);
  useEffect(() => {
    const t = setTimeout(() => setQuotePassengers(passengers), 300);
    return () => clearTimeout(t);
  }, [passengers]);
  useEffect(() => {
    setQuoteError("");
    if (!selected || selected.status !== "AVAILABLE" || !destination) return;
    let active = true;
    action({ data: { action: "quote", aircraft: selected.id, destination, ...payload } })
      .then((q) => {
        if (active) {
          const result = q as Quote;
          setQuoteResult({ key: quoteKey, context: quoteContext, value: result });
          if (quotePassengers !== null) setPassengers(current => current === quotePassengers ? result.passengers : current);
          setCargoKg(current => current === cargoQuoteKg ? result.cargo_kg ?? 0 : current);
        }
      })
      .catch((e) => {
        if (active) setQuoteError(displayTerminology(e.message));
      });
    return () => {
      active = false;
    };
  }, [selected?.id, selected?.status, destination, action, quoteKey]);
  const availableAircraftId = selected?.status === "AVAILABLE" ? selected.id : undefined;
  const deals = useRouteBoard(availableAircraftId, origin?.icao, hourBucket, boardMode === "board");
  const originIndustry = useMemo(() => origin ? industryProfile(origin) : null, [origin]);
  const industryMatches = useMemo(() => {
    const matches = new Map<string, FreightCategory[]>();
    if (!originIndustry) return matches;
    for (const airport of deals.data ?? []) {
      // CR-33: the database decides the branch and match; legacy profile only for unclassified ports.
      if (airport.freight_branch !== undefined) {
        matches.set(airport.icao, airport.industry_match && airport.freight_branch in FREIGHT_CATEGORIES ? [airport.freight_branch as FreightCategory] : []);
      } else matches.set(airport.icao, industryMatch(originIndustry, industryProfile(airport)));
    }
    return matches;
  }, [deals.data, originIndustry]);
  const dealsByIcao = useMemo(() => new Map((deals.data ?? []).map(a => [a.icao, a])), [deals.data]);
  const selectedFuelRow = useMemo<FuelSignalRow | undefined>(() => {
    const m = quote?.fuel_market;
    if (!m || !destination || m.destination_icao !== destination) return undefined;
    return { icao: destination, tankering_savings_per_gal: Number(m.tankering_savings_per_gal), destination_fuel_available: !!m.destination_fuel_available };
  }, [quote?.fuel_market, destination]);
  const fuelRowFor = (icao: string) => (icao === selectedFuelRow?.icao ? selectedFuelRow : fuelRowFromDeal(dealsByIcao.get(icao)));
  const destinations = useMemo(() => {
    if (boardMode !== "board") return [];
    const matched = industryOnly ? (deals.data ?? []).filter(row => (industryMatches.get(row.icao)?.length ?? 0) > 0) : deals.data ?? [];
    const boardRows = applyBoardQuickFilter(matched, { pavedOnly, t2Plus });
    return sortRouteBoard(boardRows, selected?.type?.cruise_kts ?? 0);
  }, [deals.data, selected?.type?.cruise_kts, industryOnly, pavedOnly, t2Plus, industryMatches, boardMode]);
  const paxTopRoute = useMemo(() => passengerTopRoute((deals.data ?? []).map(row => ({
    ...row,
    estimated_margin: dispatchMetricValue(row.estimated_margin, routeAirMinutes(row.distance_nm, selected?.type?.cruise_kts ?? 0), metric),
  }))), [deals.data, metric, selected?.type?.cruise_kts]);
  const paxTopSet = useMemo(() => new Set(paxTopRoute ? [paxTopRoute] : []), [paxTopRoute]);
  const renderRouteTile = (a: RouteTileData) => (
                  <Button
                    key={a.icao}
                    variant="ghost"
                    aria-pressed={destination === a.icao}
                    onClick={() => setDestination(a.icao)}
                    type="button"
                    className={`h-auto w-full justify-between gap-3 rounded-none py-3 text-left ${destination === a.icao ? "bg-accent" : ""}`}
                  >
                    <span className="min-w-0 whitespace-normal">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="readout text-primary">{a.icao}</span>
                        <span aria-label={`Airport tier ${a.size}`} className={cn(badgeVariants({ variant: "outline" }), "readout shrink-0 rounded-sm border-border bg-muted px-1.5 py-0 text-[10px] leading-4 text-muted-foreground")}>T{a.size}</span>
                        <RouteSignals bizHub={bizHubs.has(a.icao)} paxTop={paxTopRoute === a.icao} categories={industryMatches.get(a.icao) ?? []} fuel={fuelSignal(fuelRowFor(a.icao))} savings={fuelRowFor(a.icao)?.tankering_savings_per_gal} />
                        {a.is_fbo && <span className="readout rounded-sm border border-amber/60 bg-amber/10 px-1 text-[10px] text-amber">COMPANY NETWORK</span>}
                        {a.remote_boost && <span title="Isolated airport: ticket and cargo revenue boosted, frozen in the quote" className="readout rounded-sm border border-primary/60 bg-primary/10 px-1 text-[10px] text-primary">{remoteBoostLabel(a.remote_boost_pct).toUpperCase()}</span>}
                      </span>
                      <span className="block whitespace-normal text-xs text-muted-foreground">
                        {a.name}{a.city && ` · ${a.city}`}
                      </span>
                      {a.estimate_error && <span className="mt-1 block text-xs text-amber">{displayTerminology(a.estimate_error)}</span>}
                    </span>
                    <span className="readout shrink-0 text-right text-xs">
                      <span className="block text-muted-foreground">{Math.round(a.distance_nm)} NM</span>
                      <span className={`mt-1 block ${a.estimated_margin !== null && a.estimated_margin >= 0 ? "text-primary" : "text-amber"}`}>{dispatchMetricLabel(a.estimated_margin, routeAirMinutes(a.distance_nm, selected?.type?.cruise_kts ?? 0), metric)}</span>
                      {a.estimated_revenue !== null && <span className="mt-1 block text-[10px] text-muted-foreground">Income: {formatCr(a.estimated_revenue)}</span>}
                    </span>
                  </Button>
  );
  const adhocLookupIcao = normalizeAdhocIcao(destination);
  const knownDestination = deals.data?.find(a => a.icao === destination) ?? d.airports.find(a => a.icao === destination) ?? null;
  const adhocAirport = useQuery(adhocAirportQuery(adhocLookupIcao, boardMode === "adhoc" && !knownDestination));
  const rawDestination = knownDestination ?? (boardMode === "adhoc" && adhocAirport.data?.icao === adhocLookupIcao ? adhocAirport.data : null);
  const selectedDestination = useMemo(() => resolveSelectedDestination(rawDestination, boardMode === "adhoc" || !(rawDestination && "freight_branch" in rawDestination) ? quote?.freight_market ?? null : null), [rawDestination, boardMode, quote?.freight_market]);
  const mapPins = useMemo(() => boardMode === "board" ? destinations : selectedDestination ? [{
    icao: selectedDestination.icao,
    name: selectedDestination.name,
    lat: selectedDestination.lat,
    lon: selectedDestination.lon,
    size: selectedDestination.size,
    distance_nm: quote?.distance_nm ?? 0,
    estimated_margin: quote?.net ?? null,
    is_fbo: companyBaseIcaos.includes(selectedDestination.icao),
    freight_branch: selectedDestination.freight_branch,
    industry_match: selectedDestination.industry_match,
  }] : [], [boardMode, destinations, selectedDestination, quote?.distance_nm, quote?.net, companyBaseIcaos]);
  const selectedMatches = originIndustry && selectedDestination
    ? industryMatches.get(selectedDestination.icao) ?? industryMatch(originIndustry, industryProfile(selectedDestination))
    : [];
  const activeRoute = route && route[0]?.ident === origin?.icao && route[route.length - 1]?.ident === destination ? route : null;
  async function run(kind: "dispatch" | "start" | "settle" | "cancel" | "divert", flight?: string, alternate?: string) {
    setBusy(true);
    try {
      await action({ data: { action: kind, aircraft: selected?.id, destination: alternate ?? destination, flight, flightNumber: kind === "dispatch" ? (flightNumber ?? d.nextFlightNumber ?? "") : undefined, ...(kind === "dispatch" ? { ...payload, simulation: simulationEnabled, ...(activeRoute && routeMode === "route" ? { routeWaypoints: activeRoute } : {}) } : {}) } });
      if (kind === "dispatch") {
        setFlightNumber(null);
        setCargoKg(0);
        setCargoQuoteKg(0);
        setPassengers(null);
        setQuotePassengers(null);
        setFlightMode("commercial");
        setDestination("");
        setRoute(null);
        setQuoteResult(null);
      }
      if (kind === "dispatch") {
        // Mark caches stale, but leave the planner before anything can refetch its routes/quotes.
        await qc.invalidateQueries({ refetchType: "none" });
      } else {
        await qc.invalidateQueries();
      }
      toast.success(
        kind === "divert" ? "Divert landing recorded — contract on hold" : kind === "settle"
          ? "Flight settled in Smooth Coins"
          : kind === "start"
            ? "Test flight airborne"
            : kind === "cancel"
              ? "Flight cancelled"
              : simulationEnabled ? "Passengers reserved — ready for departure" : "Flight dispatched — connect your ACARS client",
      );
      if (kind === "dispatch") await navigate({ to: "/dashboard" });
    } catch (e) {
      if (kind === "dispatch" && e instanceof Error && commercialRangeError(e.message)) setQuoteError(displayTerminology(e.message));
      toast.error(e instanceof Error ? displayTerminology(e.message) : "Flight action failed");
    } finally {
      setBusy(false);
    }
  }
  if (!d.company) return null;
  return (
    <AppShell company={d.company}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="readout text-xs uppercase text-amber">Operations · Flight planning</p>
          <h1 className="mt-1 text-3xl font-semibold">Dispatch</h1>
        </div>
        <div className="flex items-center gap-2">
          <Button asChild variant="outline">
            <Link to="/radar">
              <Radar className="h-4 w-4" />
              Open radar
            </Link>
          </Button>
          <Button
  type="button"
  variant="outline"
  aria-label={tipsHidden ? "Show Dispatch Quick Guide" : "Hide Dispatch Quick Guide"}
  title={tipsHidden ? "Show Dispatch Quick Guide" : "Hide Dispatch Quick Guide"}
  className="border-amber/60 bg-amber/10 text-amber hover:bg-amber/20 hover:text-amber"
  onClick={() => (tipsHidden ? handleShowTips() : handleHideTips())}
>
  <CircleHelp className="h-4 w-4" />
  <span className="readout text-xs font-semibold tracking-wider">GUIDE</span>
</Button>
        </div>
      </div>
      {!tipsHidden && (
        <section aria-label="Dispatch Quick Guide" aria-live="polite" className="mt-5 border border-primary/30 bg-panel px-4 py-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="readout text-xs uppercase text-primary">Dispatch Quick Guide</p>
                <span className="readout text-[10px] uppercase text-muted-foreground">Step {guideStep} of {DISPATCH_GUIDE_STEPS.length}</span>
              </div>
              <p className="mt-2 text-sm"><span className="readout text-amber">{guideStep}. {DISPATCH_GUIDE_STEPS[guideStep - 1]?.title}</span> — {DISPATCH_GUIDE_STEPS[guideStep - 1]?.body}</p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {guideStep < DISPATCH_GUIDE_STEPS.length ? (
                <Button size="sm" variant="outline" onClick={() => setGuideStep(step => Math.min(DISPATCH_GUIDE_STEPS.length, step + 1))}>Next</Button>
              ) : (
                <Button size="sm" variant="outline" onClick={handleHideTips}>Done</Button>
              )}
              <Button size="sm" variant="ghost" onClick={handleHideTips}>Hide tips</Button>
            </div>
          </div>
          <div className="mt-3 flex gap-1.5" aria-hidden="true">
            {DISPATCH_GUIDE_STEPS.map((step, index) => (
              <span key={step.title} className={`h-0.5 w-8 ${index + 1 === guideStep ? "bg-primary" : "bg-border"}`} />
            ))}
          </div>
        </section>
      )}
      {simulationControlsVisible(webSimAllowed, isAdmin) && <div className="mt-5 flex flex-wrap items-center gap-4 border-y border-border py-3">
        <label className="flex items-center gap-2 text-sm"><Switch checked={simulationEnabled} onCheckedChange={setSimulation} disabled={!webSimAllowed} />Simulation without ACARS</label>
        <span className="readout text-xs text-amber">{!webSimAllowed ? "ACARS LIVE MODE · web simulation disabled by administrator" : simulationEnabled ? `WEB TEST · ${String(d.rules["simulation_time_scale"])}×` : "ACARS LIVE MODE"}</span>
      </div>}
      <section className="mt-6 border-y border-border py-5">
        <label className="text-xs uppercase text-muted-foreground" htmlFor="dispatch-aircraft">
          Aircraft
        </label>
        <select
          id="dispatch-aircraft"
          className="mt-2 block w-full rounded-sm border border-input bg-panel p-3"
          value={selected?.id ?? ""}
          onChange={(e) => {
            setAircraft(e.target.value);
            setDestination("");
            setFlightMode("commercial");
            setCargoKg(0);
            setCargoQuoteKg(0);
          }}
        >
          <option value="">Select aircraft</option>
          {d.fleet
            .map((f) => (
              <option key={f.id} value={f.id} disabled={f.status !== "AVAILABLE" && f.id !== selected?.id}>
                {f.status !== "AVAILABLE" ? `[${f.status === "EN_ROUTE" ? "IN FLIGHT" : f.status.replaceAll("_", " ")}] ` : ""}{f.ownership === "RENTAL" ? "[SPOT RENTAL] " : ""}{f.registration} · {f.type?.model} · {f.location_icao}
              </option>
            ))}
        </select>
        {myActiveFlight && (
          <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-sm border border-amber/60 bg-amber/10 p-3 text-sm text-amber">
            <span>You have an active flight in progress: <strong>{myActiveFlight.flight_number}</strong> ({myActiveFlight.origin_icao} → {myActiveFlight.destination_icao}, {myActiveFlight.status.replace("_", " ")}). Complete, divert, or recall it before dispatching another flight.</span>
            <Button type="button" size="sm" variant="outline" onClick={() => document.getElementById(`flight-${myActiveFlight.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" })}>Go to active flight</Button>
          </div>
        )}
        {activeSpotRental && !selectedIsRental && (
          <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-sm border border-destructive/60 bg-destructive/10 p-3 text-sm text-destructive">
            <span><strong>Unused Spot Rental:</strong> {activeSpotRental.registration} · {activeSpotRental.type?.model} at {activeSpotRental.location_icao} is waiting. Fly the aircraft you dispatch — the flight is settled for the selected airframe.</span>
            <Button type="button" size="sm" variant="destructive" onClick={() => { setAircraft(activeSpotRental.id); setDestination(""); setFlightMode("commercial"); setCargoKg(0); setCargoQuoteKg(0); }}>Switch to Spot Rental</Button>
          </div>
        )}
        {selectedIsRental && (
          <div className="mt-3 rounded-sm border border-amber/60 bg-amber/10 p-3 text-sm text-amber">
            <strong>SPOT RENTAL · 1 FLIGHT</strong> — {selected?.registration} · {selected?.type?.model}. This airframe is valid for a single flight and returns after arrival; load it in your simulator before connecting ACARS.
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-5 text-sm text-muted-foreground">
          <span>{selected ? (origin?.name ?? selected.location_icao ?? "—") : d.fleet.some((f) => f.status === "AVAILABLE") ? "Select an aircraft to open the Route Board" : "No available aircraft"}</span>
          {selected && <span>{ferry ? `${Math.floor(rangeNm)} NM ferry limit (100%) · empty repositioning` : `Max range ${Math.floor(rangeNm)} NM · payload & fuel bounded by MTOW`}</span>}
          <span>{formatCr(d.balance)} available</span>
        </div>
      </section>
      {d.fleet.length === 0 ? (
        <div className="py-12 text-center">
          <p>No aircraft leased yet.</p>
          <Button asChild className="mt-4">
            <Link to="/market">Lease aircraft</Link>
          </Button>
        </div>
      ) : (
        selected?.status === "AVAILABLE" && (
          <div className="mt-6 grid gap-6 lg:grid-cols-[1.1fr_1fr]">
            <section>
              <div className="mb-3 flex flex-wrap items-center gap-2" role="tablist" aria-label="Dispatch mode">
                <Button size="sm" role="tab" aria-selected={boardMode === "board"} variant={boardMode === "board" ? "default" : "outline"} onClick={() => setBoardMode("board")}>Route Board ({boardMode === "board" && deals.data ? deals.data.length : 30})</Button>
                <Button size="sm" role="tab" aria-selected={boardMode === "adhoc"} variant={boardMode === "adhoc" ? "default" : "outline"} onClick={() => setBoardMode("adhoc")}>Ad-hoc / Custom ICAO</Button>
                {boardMode === "board" && <BoardCountdown />}
              </div>
              {boardMode === "board" && <p className="mb-3 text-xs text-muted-foreground">Contracts for this aircraft, sorted by real Ⓢ/BH with automatic load. Your selected route and its price stay frozen when the board rotates.</p>}
              {boardMode === "adhoc" && <>
              <form onSubmit={(e) => { e.preventDefault(); const icao = adhocIcao.trim().toUpperCase(); if (icao) { setAdhocIcao(icao); setDestination(icao); setAdhocConfirmed(null); setAdhocRequested(icao); } }}>
                <label htmlFor="destination-icao" className="mb-2 block text-xs uppercase text-muted-foreground">Destination ICAO</label>
                <div className="flex gap-2">
                  <Input id="destination-icao" aria-label="Destination ICAO" className="readout min-w-0 flex-1" value={adhocIcao} onChange={(e) => setAdhocIcao(e.target.value.toUpperCase())} placeholder="e.g. EPWA" autoComplete="off" spellCheck={false} />
                  <Button type="submit" disabled={!adhocIcao.trim()}>Calculate route</Button>
                </div>
              </form>
              {adhocConfirmed && adhocConfirmed === destination && quote && (
                <div role="status" className="mt-3 rounded-sm border border-primary/60 bg-primary/10 p-3 text-sm text-primary">
                  <p className="font-medium">Calculation finished — check and adjust PAX/cargo and fuel load in the right panel below. Optionally you can import your Simbrief flight plan. Confirm/dispatch mission and have a great flight!</p>
                </div>
              )}
              {adhocConfirmed && adhocConfirmed === destination && quote && <div className="mt-3 border border-border">{renderRouteTile({
                icao: destination,
                size: selectedDestination?.size ?? 0,
                name: selectedDestination?.name ?? destination,
                city: selectedDestination?.city ?? "",
                is_fbo: companyBaseIcaos.includes(destination),
                estimate_error: null,
                distance_nm: quote.distance_nm,
                estimated_margin: quote.net,
                estimated_revenue: (quote.ticket_revenue ?? quote.revenue ?? 0) + (quote.cargo_revenue ?? 0),
              })}</div>}
              {companyBaseIcaos.length > 0 && <div className="mt-4">
                <p className="mb-2 text-xs uppercase text-muted-foreground">Company bases · HQ / FBO</p>
                <div className="flex flex-wrap gap-2">
                  {companyBaseIcaos.map(icao => <Button key={icao} type="button" size="sm" variant={destination === icao ? "default" : "outline"} aria-pressed={destination === icao} disabled={icao === origin?.icao} title={d.airports.find(airport => airport.icao === icao)?.name ?? icao} onClick={() => { setAdhocIcao(icao); setDestination(icao); setAdhocConfirmed(null); setAdhocRequested(icao); }}><Navigation className="h-3 w-3" />{icao}{icao === d.company?.home_base_icao && <span className="text-[10px]">HQ</span>}</Button>)}
                </div>
              </div>}
              <p className="mt-2 text-xs text-amber">Ad-hoc routes use the same pricing. Hops under the short-hop threshold for this aircraft tier earn a linearly reduced fare.</p>
              </>}
              <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="Income metric">
                <Button size="sm" variant={metric === "total" ? "default" : "outline"} aria-pressed={metric === "total"} onClick={() => setMetric("total")}>Ⓢ Total Net</Button>
                <Button size="sm" variant={metric === "bh" ? "default" : "outline"} aria-pressed={metric === "bh"} onClick={() => setMetric("bh")}>Ⓢ/BH</Button>
                <InfoHint label="Block hour estimate">Estimated contribution margin per block hour: airborne estimate + 18 min for ground operations. Weekly lease costs are excluded.</InfoHint>
              </div>
              {boardMode === "board" && <>
              <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="Freight filter">
                <Button size="sm" variant={industryOnly ? "default" : "outline"} aria-pressed={industryOnly} onClick={() => setIndustryOnly(value => !value)}><Package className="h-3 w-3" />Industry Match</Button>
                <Button size="sm" variant={pavedOnly ? "default" : "outline"} aria-pressed={pavedOnly} onClick={() => setPavedOnly(value => !value)}>Paved only</Button>
                <Button size="sm" variant={t2Plus ? "default" : "outline"} aria-pressed={t2Plus} onClick={() => setT2Plus(value => !value)}>T2+</Button>
                <InfoHint label="Passenger and freight route signals">
                  <p><span className="text-amber">◆ PAX Top Route</span> marks the strongest zero-cargo passenger estimate when it leads the next route by at least 15%. It stays independent of PAX/cargo sliders and sorting.</p>
                  <p><span className="text-primary">▣ Industry Match</span> means the destination imports an origin export. The filter shows only these routes; specialist cargo can earn a demand-scaled bonus.</p>
                  <p><span className="text-primary">💧 Tankering Advantage</span> — fuel is cheaper at origin than at the destination; carrying extra fuel avoids expensive refueling on your next leg. <span className="text-amber">Amber drop</span> — no fuel service at destination for this aircraft type. Drops appear automatically on route cards.</p>
                  <p><span className="inline-flex items-center gap-1 text-amber"><BizHubIcon />Biz hub</span> marks a business-aviation hub. Bizjet - T4 charters from Special Missions often fly there; ticket prices on this board do not change.</p>
                  <p><span className="text-primary">Paved only</span> keeps destinations with a paved runway long enough for this aircraft; <span className="text-primary">T2+</span> hides Size 1 airfields. Both filter this hour's board without reloading it.</p>
                  <p><span className="text-primary">Remote +10%</span> marks isolated airports: ticket and cargo revenue include the remote incentive, frozen in your quote at dispatch.</p>
                  <p>Passenger ticket sales remain the core income in Commercial mode. Freight is an optional boost, not a requirement for a profitable route.</p>
                </InfoHint>
                <div className="ml-auto flex items-center gap-2">
                  {deals.isFetching && <span className="text-xs text-muted-foreground" role="status">Updating…</span>}
                </div>
              </div>

              <div aria-label="Destination results" aria-busy={deals.isFetching} className="mt-3 max-h-[800px] lg:max-h-[880px] overflow-y-auto divide-y divide-border">
                {destinations.map((a) => renderRouteTile(a))}
                {deals.error && <p role="alert" className="py-4 text-destructive">Airport search unavailable. Please try again.</p>}
                {destinations.length === 0 && (
                  <p className="py-8 text-muted-foreground">{deals.isFetching ? "Loading destinations…" : industryOnly ? "No Industry Match in these results. Turn off the filter to see all passenger routes." : (pavedOnly || t2Plus) && (deals.data?.length ?? 0) > 0 ? "No routes match Paved only / T2+ this hour. Turn the filters off or wait for the next UTC rotation." : "No profitable routes from here this hour. Try Ad-hoc or wait for the next UTC rotation."}</p>
                )}
              </div>
              </>}
            </section>
            <section className="border-t border-border pt-4 lg:border-t-0 lg:pt-0">
              <SimbriefImport
                origin={origin?.icao ?? ""}
                onImport={(plan) => {
                  if (plan.flightNumber && flightNumberSchema.safeParse(plan.flightNumber.slice(0, 8)).success) setFlightNumber(plan.flightNumber.slice(0, 8));
                  if (plan.destination) setDestination(plan.destination);
                  setRoute(plan.route); setRouteMode("route");
                  setPendingRamp(plan.rampFuel);
                }}
              />
              {activeRoute && <div className="mb-5">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <p className="readout text-xs uppercase text-muted-foreground">{routeMode === "route" ? `SimBrief route · ${activeRoute.length - 2} fixes` : "Direct great circle"}</p>
                  <Button size="sm" variant="outline" onClick={() => setRouteMode(routeMode === "route" ? "direct" : "route")}>{routeMode === "route" ? <><X className="mr-1 h-3 w-3" />Reset to direct</> : "Show SimBrief route"}</Button>
                </div>
                <ClientOnly fallback={<div className="h-[320px] border border-border" />}>
                  <Suspense fallback={<div className="h-[320px] border border-border" />}><RoutePreviewMap points={activeRoute} mode={routeMode} /></Suspense>
                </ClientOnly>
                <p className="mt-1 text-[11px] text-muted-foreground">Visual only — prices and fuel use the direct distance.</p>
              </div>}
              {!activeRoute && origin && <div className="relative z-0 isolate mb-5">
               <p className="mb-2 readout text-xs uppercase text-muted-foreground">{destination ? `${origin.icao} → ${destination} · great circle` : boardMode === "board" ? "Destinations map · click a pin to select" : `${origin.icao} · departure`}</p>
               <ClientOnly fallback={<div className="h-[300px] border border-border" />}>
               <Suspense fallback={<div className="h-[300px] border border-border" />}><DispatchMiniMap origin={origin} pins={mapPins} top={paxTopSet} selected={destination} onSelect={setDestination} /></Suspense>
              </ClientOnly>
               </div>}
               {origin && <FreightProfileCard origin={origin} destination={selectedDestination} market={quote?.freight_market ?? null} frozen={selectedDestination?.freight_branch !== undefined ? { branch: String(selectedDestination.freight_branch), match: selectedDestination.industry_match } : undefined} />}
              <label htmlFor="flight-number" className="block text-xs uppercase text-muted-foreground">Flight number</label>
              <Input id="flight-number" className="mb-5 mt-2 readout" value={flightNumber ?? d.nextFlightNumber ?? ""} maxLength={8} onChange={(e) => setFlightNumber(e.target.value.toUpperCase())} aria-invalid={!numberValid} />
              {!numberValid ? <p role="alert" className="mb-4 text-sm text-destructive">Flight number must contain 3–8 letters or digits and start with a letter.</p> : numberTaken ? <p role="alert" className="mb-4 text-sm text-destructive">A flight with this number is already dispatched. Change the flight number.</p> : <p className="-mt-4 mb-5 text-xs text-muted-foreground">You can reuse a number, e.g. the same route every day. Only one active flight per number.</p>}
              <div className="mb-5 border-y border-border py-4">
                <FlightModeSelector value={flightMode} onChange={selectFlightMode} rangeNm={rangeNm} usableRangePct={usableRangePct} isFreighter={isFreighter} />
                {ferry ? <div className="mt-4 border-l-2 border-amber bg-panel px-3 py-3 text-sm text-amber">
                  <p className="readout text-xs uppercase">Ferry repositioning · 0 PAX · 0 kg</p>
                  <p className="mt-2">No revenue · fuel, airport fees and maintenance only.</p>
                  <p className="readout mt-2 text-xs">Full range: {Math.floor(rangeNm)} NM (100%)</p>
                </div> : allCargo ? <p className="mt-3 text-xs text-muted-foreground">Dedicated freighter: main deck + lower hold {cargoCapacity.toLocaleString()} kg · freighter terminal stock · −{Math.round(Number(overview.rules.cargo_airport_fee_discount ?? 0.4) * 100)}% airport fees{quote?.freighter_rate ? ` · ${Math.round(quote.freighter_rate.degressive_factor * 100)}% rate above ${Math.round(quote.freighter_rate.degressive_threshold_kg / 1000)} t` : ""}</p> : null}
              </div>
              <p className="readout text-xs uppercase text-amber">Pre-flight estimate</p>
              <h2 className="readout mt-2 flex flex-wrap items-center gap-2 border-y border-border bg-panel py-3 text-2xl text-primary">
                <span>{origin?.icao ?? "—"} → {destination || "—"}</span>
                <RouteSignals bizHub={bizHubs.has(destination)} paxTop={paxTopRoute === destination} categories={selectedMatches} fuel={fuelSignal(selectedFuelRow)} savings={selectedFuelRow?.tankering_savings_per_gal} />
              </h2>
              {quote && <AirliftDispatchHint origin={origin} destination={selectedDestination} cargoKg={Number(quote.cargo_kg ?? 0)} passengers={Number(quote.passengers ?? 0)}
                capacityKg={cargoCapacity} seats={Number(selected?.type?.pax ?? 0)} ferry={ferry} acars />}
              {quote && <HubFlightHint aircraftId={aircraft} origin={origin} destination={selectedDestination} distance={Number(quote.distance_nm)}
                revenue={ferry ? 0 : Number(quote.revenue ?? 0)} ferry={ferry} />}
              {quoteError && (
                <p role="alert" className="mt-4 text-destructive">
                  {quoteError}
                </p>
              )}
              {beyondPayloadRange && !commercialRangeError(quoteError) && <p role="alert" className="mt-4 text-amber">Route exceeds the aircraft range of {payloadRange} NM.</p>}
              {ferryAvailable && <Button variant="outline" className="mt-3 h-auto w-full whitespace-normal py-2 text-amber" onClick={() => selectFlightMode("ferry")}><Plane className="h-4 w-4" />Not enough MTOW/fuel for payload · Switch to empty Ferry</Button>}
              {quote ? (
                <>
                  <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
                    <p className="text-sm text-muted-foreground">
                      {quote.passengers} passengers · {quote.cargo_kg ?? 0} kg cargo · {Math.round(quote.distance_nm)} NM ·{" "}
                      {Math.round(quote.minutes)} min airborne · ~{Math.round(estimatedBlockMinutes(quote.minutes) ?? 0)} min block
                    </p>
                    {quote.saturation && <CorridorSaturationBadge saturation={quote.saturation} />}
                    {quote.reputation && <QuoteReputationBadge reputation={quote.reputation} />}
                    {quote.supply && <QuoteSupplyBadge supply={quote.supply} rules={quote.rules as unknown as Record<string, unknown>} />}
                  </div>
                  {quote.supply && <SupplyZoneWarning supply={quote.supply} />}
                  {quote.demand && !quote.all_cargo && quote.demand.factor < 1 && <p className="mt-1 text-xs text-amber">Passengers: {quote.passengers}/{quote.demand.raw_passengers} (-{Math.round((1 - quote.demand.factor) * 100)}% local demand to Size {quote.demand.destination_size})</p>}
                  {quote.tank && <FuelTankPanel tank={quote.tank} value={targetFuel ?? quote.tank.target_fuel_gal} onChange={setTargetFuel} kgPerLitre={fuelDensity} market={quote.fuel_market} {...(quote.weight_budget ? { reserveGal: quote.weight_budget.reserve_fuel_gal } : {})} />}
                  {quote.weight_budget && <WeightBalancePanel {...(selected?.location_icao ? { originIcao: selected.location_icao } : {})} freighter={isFreighter} budget={quote.weight_budget} passengers={quote.passengers} cargoKg={quote.cargo_kg ?? 0} freightLoad={quote.freight_load} canAutoLoad={!ferry && planning !== null} onAutoLoad={() => {
                    if (!confirmedQuote) return;
                    const mix = bestPayloadMix(confirmedQuote, flightMode, targetFuel);
                    setPassengers(mix.passengers); setCargoKg(mix.cargoKg);
                  }} {...(planning ? { controls: { mode: flightMode, maxPax: planning.maxPax, maxCargo: planning.maxCargo, ticketRevenue: quote.ticket_revenue ?? 0, cargoRevenue: quote.cargo_revenue ?? 0,
                    onPassengers: (v: number) => { setPassengers(v); setCargoKg(planning.cargoKg); },
                    onCargo: (v: number) => { setPassengers(planning.passengers); setCargoKg(v); },
                  } } : {})} />}
                  {payloadPending && <p role="status" className="mt-2 text-xs text-muted-foreground">Confirming load estimate…</p>}
                  {quote.runway_unpaved && <p className="mt-1 text-xs text-amber">[UNPAVED] No paved runway nearby — remote strip fallback</p>}
                  {quote.runway_gravel && <p className="mt-1 text-xs text-amber">[GRAVEL] Gravel runway — gravel kit{Number(quote.gravel_wear ?? 0) > 0 ? ` · wear ${formatCr(Number(quote.gravel_wear))} (${quote.gravel_cycles ?? 1} gravel cycle${(quote.gravel_cycles ?? 1) > 1 ? "s" : ""})` : ""}</p>}
                  {quote.remote_boost && <p className="mt-1 text-xs text-primary"><span className="readout rounded-sm border border-primary/60 bg-primary/10 px-1 text-[10px]">{remoteBoostLabel(quote.remote_boost_pct).toUpperCase()}</span> Isolated airport incentive included in revenue{(quote.remote_bonus ?? 0) > 0 ? `: +${formatCr(Number(quote.remote_bonus))}` : ""}.</p>}
                  <dl className="readout mt-5 space-y-3">
                    {[
                      ...(isFreighter ? [] : [["Ticket revenue", quote.ticket_revenue ?? quote.revenue]]),
                      ...((quote.cargo_kg ?? 0) > 0 ? [[`Cargo revenue (${quote.cargo_kg} kg)`, quote.cargo_revenue ?? 0]] : []),
                      [quote.tank?.persistent ? "Fuel burn (value)" : "Fuel", -quote.fuel_cost],
                      [quote.weight_budget ? `Landing (MTOW ${(quote.weight_budget.mtow_kg / 1000).toFixed(1)} t × ${formatCr(quote.weight_budget.landing_fee_per_ton_mtow)}/t × T${quote.demand?.destination_size ?? "?"} rate)` : "Landing", -quote.landing_fee],
                      ["Handling fee", -quote.handling_fee],
                      [Number(quote.gravel_wear ?? 0) > 0 ? `Maintenance reserve (incl. gravel wear ${formatCr(Number(quote.gravel_wear))})` : "Maintenance reserve", -quote.maintenance],
                      ...(Number(quote.lease_insurance ?? 0) > 0 ? [["Lessor hull insurance (leased)", -Number(quote.lease_insurance)]] : []),
                    ].map(([label, value]) => (
                      <div key={String(label)} className="flex justify-between gap-3 text-sm">
                        <dt className="min-w-0">{label}{label === "Ticket revenue" && !allCargo && revenueBreakdown && quote && (
                          <span className="block text-xs text-muted-foreground">
                            (Distance: {formatCr(revenueBreakdown.distanceRevenue)} at {formatCr(quote.rules.fare_per_nm)}/pax/NM + Tier {selected?.type?.tier} charter: {formatCr(revenueBreakdown.charterRevenue)} at {formatCr(revenueBreakdown.surchargePerPassenger)}/pax{revenueBreakdown.isShortHop && <span className="text-amber"> (-{revenueBreakdown.reductionPercent}% short-hop: {Math.round(quote.distance_nm)} NM / {revenueBreakdown.thresholdNm} NM)</span>}{revenueBreakdown.hubRevenue > 0 && <span className="text-primary"> incl. +{revenueBreakdown.hubPercent}% Hub {destination} bonus: {formatCr(revenueBreakdown.hubRevenue)}</span>})
                          </span>
                        )}{String(label).startsWith("Fuel") && Number(quote.retrofit_fuel_saving ?? 0) > 0 && <span className="block text-xs text-primary">incl. retrofit −{Math.round(Number(quote.retrofit_fuel_discount ?? 0) * 100)}%: {formatCr(Number(quote.retrofit_fuel_saving))}</span>}{label === "Handling fee" && quote.fob_discounts && (quote.fob_discounts.handling_origin + quote.fob_discounts.handling_destination) > 0 && <span className="block text-xs text-primary">{(quote.fob_discounts.handling_origin + quote.fob_discounts.handling_destination) === 2 ? "Free · Company FBO hubs" : "−50% · Company FBO"}</span>}</dt>
                        <dd className="shrink-0">{formatCr(Number(value))}</dd>
                      </div>
                    ))}
                    <div className="flex justify-between border-t border-border pt-4">
                      <dt>{metric === "bh" ? "Est. contribution / BH" : "Contribution margin"}</dt>
                      <dd className={quote.net >= 0 ? "text-primary" : "text-destructive"}>
                        {metric === "bh" ? dispatchMetricLabel(quote.net, quote.minutes, metric) : formatCr(quote.net)}
                      </dd>
                    </div>
                  </dl>
                  {fuelPlan && <aside aria-label="Fuel planning and billing" className="mt-4 border-y border-border bg-panel px-3 py-4 text-sm">
                    <div className="flex items-center gap-1.5"><p className="readout text-xs uppercase text-primary">Fuel · Pay-as-you-burn</p>
                    <InfoHint label="Fuel billing">
                      <p>Billed from actual ACARS consumption ({Math.round((quote.weight_budget?.fuel_billing_floor_pct ?? 0.8) * 100)}% estimated trip fuel minimum floor; {reserveMinutes}-min safety reserve is never charged unless consumed). {quote.tank?.persistent ? `Owned/leased: you pay ${formatCr(quote.tank.uplift_cost)} at departure for ${Math.round(quote.tank.added_fuel_gal)} gal uplift only; remaining fuel stays in the tanks for the next flight.` : "Spot rental: choose your real fuel load above; nothing is charged at departure, you pay only for fuel burned and the aircraft is returned after landing."}</p>
                      <p>Load at least the planned fuel before departure. Compare it with your SimBrief / aircraft EFB block fuel: taxi, contingency and alternate requirements may increase the simulator's total. Use the higher requirement; SmoothSky's estimate does not validate your simulator fuel load.</p>
                      <p>Reserve follows the current administrator setting. Weekly lease costs are excluded from this estimate.</p>
                    </InfoHint></div>
                    <p className="readout mt-1 text-xs text-muted-foreground">Billing floor {Math.round((quote.weight_budget?.fuel_billing_floor_pct ?? 0.8) * 100)}% of trip fuel · reserve never charged unless burned</p>
                    <dl className="mt-3 space-y-2 text-xs">
                      <div><dt className="text-muted-foreground">Estimated trip consumption</dt><dd className="readout mt-1">{fuelLabel(fuelPlan.tripGallons, fuelDensity)}</dd></div>
                      <div><dt className="text-muted-foreground">Required reserve · {reserveMinutes} min</dt><dd className="readout mt-1">{fuelLabel(fuelPlan.reserveGallons, fuelDensity)}</dd></div>
                      <div><dt className="text-primary">Planned fuel including reserve</dt><dd className="readout mt-1 text-primary">{fuelLabel(fuelPlan.plannedGallons, fuelDensity)}</dd></div>
                    </dl>
                  </aside>}
                   {quote.fob_discounts && quote.fob_discounts.savings > 0 && <div className="mt-4 border-y border-border py-3 text-xs text-primary"><p className="readout">FBO savings included · {formatCr(quote.fob_discounts.savings)}</p><p className="mt-1">Fuel {quote.fob_discounts.fuel * 100}% · Landing {quote.fob_discounts.landing * 100}% · Handling {quote.fob_discounts.handling_origin * 100}% origin / {quote.fob_discounts.handling_destination * 100}% destination · Maintenance {quote.fob_discounts.maintenance * 100}%</p></div>}
                  {mxBlock && <p className="mt-4 border-y border-destructive/40 py-3 text-xs text-destructive">{mxBlock}</p>}
                  <Button
                    className="mt-5 w-full"
                    disabled={
                      !!myActiveFlight || (mxStatus === "AOG" || (mxStatus === "MAJOR_DEFECT" && !ferry) || (mxGrounded !== null && !ferry)) || busy || payloadPending || rangeError || !canDispatchPayload(flightMode, quote.passengers, quote.cargo_kg ?? 0) || !numberValid || numberTaken

                    }
                    title={myActiveFlight ? "You already have an active flight — finish it first" : undefined}
                    onClick={() => run("dispatch")}
                  >
                    <Plane className="h-4 w-4" />
                    {ferry ? "Dispatch ferry flight" : "Dispatch flight"}
                  </Button>
                </>
              ) : (
                <p className="mt-6 text-sm text-muted-foreground">
                  {quoteError ? "Estimate unavailable" : destination ? "Calculating…" : "No destination selected"}
                </p>
              )}
            </section>
          </div>
        )
      )}
      <section className="mt-10">
        <h2 className="text-lg font-semibold">Flight operations</h2>
        <span className="readout text-xs text-amber">
          {webSimAllowed ? `WEB TEST · ${String(d.rules["simulation_time_scale"])}× · ACARS LIVE` : "ACARS LIVE MODE · real-time telemetry"}
        </span>
        <p className="mt-2 text-xs text-muted-foreground">Unstarted dispatches auto-recall after {String(d.rules["dispatch_timeout_hours"] ?? 3)} h without ACARS activity for {String(d.rules["dispatch_telemetry_grace_minutes"] ?? 30)} min. Departed, en-route and diverted flights are never auto-recalled.</p>
        <div className="mt-3 divide-y divide-border border-y border-border">
          {d.flights.slice(0, opsLimit).map((f) => {

            const details = activeFlightDetailMap.get(f.id);
            const telemetry = details?.telemetry ?? null;
            const estimate = details?.estimate ?? null;
            const divertState = details?.divert_state ?? null;
            const acars = f.execution_source === "ACARS_AGENT";
            const progress = acars ? 0 : flightProgress({ ...f, rules_snapshot: d.rules }, now);
            const live = (telemetry as { live?: { altitude_ft?: number; ground_speed_kt?: number; fuel_gal?: number; phase?: string } } | null)?.live;
            const active = f.status === "DISPATCHED" || f.status === "EN_ROUTE";
            const continuationTank = (estimate as Quote | null)?.tank;
            const continuationFuelKgPerGal = (estimate as Quote | null)?.weight_budget?.fuel_kg_per_gal;
            return (
              <div key={f.id} id={`flight-${f.id}`} className="flex scroll-mt-24 flex-wrap items-center justify-between gap-4 py-4">
                <div>
                  <p className="readout text-primary">
                    {f.flight_number} · {f.aircraft?.registration ?? "—"} · {f.origin_icao} → {f.destination_icao}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {f.passengers} pax{Number((estimate as Quote | null)?.cargo_kg ?? 0) > 0 ? ` · ${(estimate as Quote).cargo_kg} kg cargo` : ""} · {f.status.replace("_", " ")}
                    {f.status === "CANCELLED" && f.cancellation_reason && <span className="text-destructive"> · ACARS: {cancellationReasonLabel(f.cancellation_reason)}</span>}
                  </p>
                  {acars && active && (
                    <p className="readout mt-2 text-xs text-amber">
                      {acarsLinkLabel(f.status, telemetry, f.departed_at, now)}{live ? ` · ${live.phase ?? ""} · ${Math.round(live.altitude_ft ?? 0)} ft · ${Math.round(live.ground_speed_kt ?? 0)} kt · ${Math.round(live.fuel_gal ?? 0)} gal` : ""}
                    </p>
                  )}
                  {f.status === "EN_ROUTE" && !acars && (
                    <progress
                      aria-label="Flight progress"
                      className="mt-2 h-2 w-48 accent-primary"
                      value={progress}
                      max={1}
                    />
                  )}
                </div>
                <div className={cn("flex flex-wrap gap-2", f.status === "DIVERTED" && "w-full min-w-0")}>
                  {f.status === "DIVERTED" && details && <DivertControls flight={f.id} destination={f.destination_icao} state={divertState} />}
                  {(active || f.status === "DIVERTED") && <FlightBriefing flightId={f.id} />}
                  {f.status === "DISPATCHED" && divertState && <div className="w-full min-w-0">
                    <ContinuationFuelNotice persistent={d.fleet.find(a => a.id === f.aircraft_id)?.ownership !== "RENTAL"} ready />
                    {continuationTank && <FuelTankPanel tank={continuationTank} value={continuationTank.target_fuel_gal} onChange={() => {}} market={(estimate as Quote).fuel_market} {...(continuationFuelKgPerGal ? { kgPerLitre: continuationFuelKgPerGal / 3.785411784 } : {})} readOnly />}
                  </div>}
                  {f.status === "DISPATCHED" && !acars && details && (
                    <>
                      <Button size="sm" disabled={busy || !simulationEnabled || f.execution_source !== "WEB_MANUAL"} title={!simulationEnabled ? "Web simulation disabled — fly via ACARS" : undefined} onClick={() => run("start", f.id)}>
                        <Play className="h-4 w-4" />
                        Start test flight · {String(d.rules["simulation_time_scale"])}×
                      </Button>
                    </>
                  )}
                  {f.status === "EN_ROUTE" && !acars && (
                    <Button size="sm" variant="outline" disabled={busy || progress < 1 || !simulationEnabled} onClick={() => {
                      const alternate = prompt("Test divert — alternate airport ICAO");
                      if (alternate?.trim()) void run("divert", f.id, alternate.trim().toUpperCase());
                    }}><Navigation className="h-4 w-4" />Divert (test)</Button>
                  )}
                  {f.status === "EN_ROUTE" && !acars && (
                    <Button disabled={busy || progress < 1} onClick={() => run("settle", f.id)}>
                      <Check className="h-4 w-4" />
                      {progress < 1
                        ? `${Math.round(progress * 100)}% · En route`
                        : "Complete & settle"}
                    </Button>
                  )}
                  {active && divertState && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        if (confirm(`Cancel continuation ${f.flight_number}? New fuel uplift is refunded; the contract stays on hold at ${f.origin_icao}.`)) void run("cancel", f.id);
                      }}
                    >
                      <X className="h-4 w-4" />
                      Cancel continuation
                    </Button>
                  )}
                  {active && details && !divertState && <RecallFlightButton flightId={f.id} flightNumber={f.flight_number} originIcao={f.origin_icao} />}
                  {f.status === "COMPLETED" && (
                    <><FlightDebrief flightId={f.id} flightNumber={f.flight_number} route={`${f.origin_icao} → ${f.destination_icao}`} settlement={f.settlement} estimatedMinutes={f.estimated_minutes} /><span className="readout text-primary">
                      {formatCr((f.settlement as Quote)?.net ?? 0)}
                    </span></>
                  )}
                </div>
              </div>
            );
          })}
          {d.flights.length === 0 && (
            <p className="py-8 text-muted-foreground">No flights dispatched yet.</p>
          )}
                        </div>
        {d.flights.length > opsLimit && (
          <div className="mt-3 flex justify-center">
            <Button variant="outline" size="sm" onClick={() => setOpsLimit((prev) => prev + 10)}>
              Show more ({d.flights.length - opsLimit} remaining)
            </Button>
          </div>
        )}
      </section>
    </AppShell>
  );
}

function BoardCountdown() {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNowMs(Date.now()), 1000); return () => clearInterval(t); }, []);
  return <span className="readout ml-auto text-xs text-muted-foreground" role="timer">Board refreshes in {boardCountdownLabel(nowMs)}</span>;
}
