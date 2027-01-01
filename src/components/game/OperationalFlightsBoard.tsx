import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowRight, CalendarClock, Globe2, Maximize2, Navigation, PlaneTakeoff, RefreshCw, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { operationalBoardQuery } from "@/lib/game";
import { Button } from "@/components/ui/button";
import { liveRadarQuery } from "@/lib/live-radar";
import { FidsReadout } from "./FidsReadout";
import { readDivertState } from "@/lib/divert";
import { FlightBriefing } from "./FlightBriefing";
import { RecallFlightButton } from "./RecallFlightButton";
import { DeparturesBoardDialog } from "./DeparturesBoardDialog";
import { ScheduledRoutesTab, worstRouteZone } from "./ScheduledRoutesCard";
import { NetworkPassengersTab } from "./ConnectingPassengers";
import { WorldConnectionsBoard } from "./WorldConnectionsBoard";
import { activeConnections, connectionsQuery, isUrgent, liveRows, waitingTotal } from "@/lib/connections";
import { routeForPair, routePledgesQuery, untilWeekEnd } from "@/lib/route-pledges";
import { flightDistance, landedAgo, RECENT_STALE_MS, worldRecentBoardRow, worldRecentQuery } from "@/lib/world-recent";
import { boardFlightNumber, boardStatuses as statuses, boardTone as tone, boardUtcTime as utcTime, liveRadarBoardRow, type BoardView, type DepartureBoardRow } from "@/lib/departures-board";

const WIDGET_ROWS = 2;
const footerClass = "readout flex w-full items-center justify-center gap-2 border-t border-border px-3 py-2.5 text-xs uppercase tracking-wide text-muted-foreground transition-colors hover:bg-primary/5 hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary";

const pilots: Record<string, string> = { ROSTER: "ROSTER PILOT", FREELANCE: "FREELANCER", FREELANCER: "FREELANCER", OWNER: "OWNER" };

function BoardRoute({ origin, destination }: { origin: string; destination: string }) {
  return <div className="flex flex-wrap items-center gap-1.5 text-[15px] sm:text-[17px]"><FidsReadout variant="board" value={origin} /><ArrowRight aria-label="to" className="h-4 w-4 shrink-0 text-amber" /><FidsReadout variant="board" value={destination} /></div>;
}

/** One flight of any airline, live or landed. */
function GlobalRow({ flight, note, status, time }: { flight: { airline_name: string; is_own: boolean; flight_number: string | null; registration: string; aircraft_model: string; origin_icao: string; destination_icao: string }; note: string | null; status: string; time: string | null }) {
  return <li className={`flight-board-row grid grid-cols-[0.85fr_1.6fr_0.75fr] items-center gap-2 px-3 py-4 ${flight.is_own ? "bg-primary/5" : ""}`}>
    <div className="min-w-0"><p className="break-words text-xs text-foreground">{flight.airline_name}{flight.is_own && <span className="readout ml-1 text-[10px] text-primary">YOU</span>}</p><p className="readout mt-1 break-all text-sm text-amber">{flight.flight_number ?? "—"}</p><p className="readout mt-1 break-words text-[10px] text-muted-foreground">{flight.registration} · {flight.aircraft_model}</p></div>
    <div className="min-w-0"><BoardRoute origin={flight.origin_icao} destination={flight.destination_icao} />{note && <p className="readout mt-2 text-[10px] text-muted-foreground">{note}</p>}</div>
    <div className="min-w-0 text-right"><span className={`readout text-[11px] ${tone(status) === "mint" ? "text-primary" : "text-amber"}`}>{statuses[status] ?? status}</span>{time && <p className="readout mt-1 text-[10px] text-muted-foreground">{time}</p>}</div>
  </li>;
}

export function OperationalFlightsBoard({ companyId }: { companyId: string }) {
  const { data, error, isPending, refetch, dataUpdatedAt } = useQuery(operationalBoardQuery(companyId));
  const [view, setView] = useState<BoardView>("active");
  const [boardOpen, setBoardOpen] = useState(false);
  // CR-136: "Connections" exists only in the full-size board; it asks the server when it is first opened.
  const [boardConnections, setBoardConnections] = useState(false);
  // CR-100: tag own flights flown on a scheduled route pair (same cached read as /bases; no extra polling).
  const { data: pledges } = useQuery(routePledgesQuery);
  // CR-106: 4th tab over the same cache. It is not a flight view, so the full-size board (Expand) never shows it.
  const [routesTab, setRoutesTab] = useState(false);
  const routes = pledges?.enabled && pledges.eligible ? pledges : null;
  // CR-128: with connecting passengers switched on the tab becomes "Network" and holds both lists; before that it stays "Routes".
  const { data: connections, dataUpdatedAt: connectionsAt, refetch: refetchConnections, isFetching: connectionsBusy } = useQuery(connectionsQuery);
  const network = activeConnections(connections);
  const waiting = network ? liveRows(network, Date.now()) : [];
  const [networkView, setNetworkView] = useState<"passengers" | "routes">("passengers");
  const isNetwork = routesTab && (!!network || !!routes);
  const isPassengers = isNetwork && !!network && (networkView === "passengers" || !routes);
  const isRoutes = isNetwork && !isPassengers && !!routes;
  const routesZone = routes ? worstRouteZone(routes) : null;
  // CR-146: with nobody in the air, Global opens on the latest landings; a click on "Live" keeps the live list.
  const [liveChosen, setLiveChosen] = useState(false);
  const show = (next: BoardView, live = false) => { setRoutesTab(false); setLiveChosen(live); setView(next); };
  // Dashboard widget is stationary: the Global view loads once when selected and only polls (60 s) while Expand is open.
  // The company board keeps its existing active-flight check (operationalBoardQuery), which drives the arrival sync.
  const global = useQuery({ ...liveRadarQuery, enabled: view === "global", refetchInterval: q => boardOpen && !boardConnections && (liveChosen || (q.state.data?.length ?? 0) > 0) ? 60_000 : false });
  const isWorld = view === "world" || (view === "global" && !liveChosen && global.data?.length === 0);
  const boardView: BoardView = isWorld ? "world" : view;
  // Loads once when first shown; 20 rows cover both the widget and Expand.
  const world = useQuery({ ...worldRecentQuery, enabled: isWorld });
  const isGlobal = view === "global" && !isWorld;
  const flights = view === "active" || view === "recent" ? data?.[view] ?? [] : [];
  const boardPending = isWorld ? world.isPending : isGlobal ? global.isPending : isPending;
  const boardError = isWorld ? world.error : isGlobal ? global.error : error;
  const boardEmpty = isWorld ? (world.data?.length ?? 0) === 0 : isGlobal ? (global.data?.length ?? 0) === 0 : flights.length === 0;
  const refresh = () => {
    if (view === "global") void global.refetch(); // also tells whether somebody took off since
    if (isWorld) { if (world.error || Date.now() - world.dataUpdatedAt > RECENT_STALE_MS) void world.refetch(); }
    else if (!isGlobal) void refetch();
  };
  // Fixed size: the widget always shows WIDGET_ROWS flights; the rest lives behind Expand (which also refreshes).
  const shownFlights = flights.slice(0, WIDGET_ROWS);
  const shownGlobal = (global.data ?? []).slice(0, WIDGET_ROWS);
  const shownWorld = (world.data ?? []).slice(0, WIDGET_ROWS);
  const hidden = Math.max(0, (isWorld ? world.data?.length ?? 0 : isGlobal ? global.data?.length ?? 0 : flights.length) - WIDGET_ROWS);
  const expand = () => { setBoardConnections(false); setBoardOpen(true); refresh(); };
  const expandConnections = () => { setBoardConnections(true); setBoardOpen(true); };
  const boardRows = useMemo<DepartureBoardRow[]>(() => {
    const routeTag = (o: string, d: string) => (routeForPair(pledges, o, d) ? " · ROUTE" : "");
    // boardOpen in the deps: "2 h ago" is counted again on every opening.
    if (isWorld) return (world.data ?? []).map(f => worldRecentBoardRow(f, Date.now()));
    return isGlobal
    ? (global.data ?? []).map(f => liveRadarBoardRow(f))
    : (view === "active" || view === "recent" ? data?.[view] ?? [] : []).map(f => ({ id: f.id, time: utcTime(f.completed_at ?? f.created_at), flight: boardFlightNumber(f.flight_number), origin: f.origin_icao, destination: f.destination_icao, aircraft: f.aircraft?.registration ?? "—", detail: `${pilots[f.pilot_mode ?? "OWNER"] ?? f.pilot_mode} · ${f.passengers} PAX${routeTag(f.origin_icao, f.destination_icao)}`, status: statuses[f.status] ?? f.status, tone: tone(f.status) }));
  }, [isWorld, world.data, isGlobal, global.data, data, view, pledges, boardOpen]);
  return <section className="min-w-0" aria-label="Operational flights">
    <h2 className="flex items-center gap-2 text-lg font-semibold"><PlaneTakeoff className="h-4 w-4 text-amber" />Operational flights</h2>
    <DeparturesBoardDialog open={boardOpen} onOpenChange={setBoardOpen} view={boardView} onViewChange={next => { setBoardConnections(false); setLiveChosen(next === "global"); setView(next); }} connections={network ? { active: boardConnections, onSelect: () => setBoardConnections(true), content: <WorldConnectionsBoard companyId={companyId} open={boardOpen && boardConnections} onLeave={() => setBoardOpen(false)} /> } : undefined} rows={boardRows} activeCount={data?.active.length} globalCount={global.data?.length} pending={boardPending} updatedAt={isWorld ? world.dataUpdatedAt : isGlobal ? global.dataUpdatedAt : dataUpdatedAt} />
    <div className="mt-3 flex items-center justify-between gap-2">
      <div role="group" aria-label="Flight board view" className="flex flex-wrap gap-1">
        <Button size="sm" className="px-2.5" variant={!isNetwork && view === "active" ? "secondary" : "ghost"} aria-pressed={!isNetwork && view === "active"} onClick={() => show("active")}>Active {data ? `· ${data.active.length}` : ""}</Button>
        <Button size="sm" className="px-2.5" variant={!isNetwork && view === "recent" ? "secondary" : "ghost"} aria-pressed={!isNetwork && view === "recent"} onClick={() => show("recent")}>Recent</Button>
        <Button size="sm" className="px-2.5" variant={!isNetwork && (isGlobal || isWorld) ? "secondary" : "ghost"} aria-pressed={!isNetwork && (isGlobal || isWorld)} onClick={() => show("global")}><Globe2 className="h-3.5 w-3.5" />Global {global.data ? `· ${global.data.length}` : ""}</Button>
        {network ? <Button size="sm" className="px-2.5" variant={isNetwork ? "secondary" : "ghost"} aria-pressed={isNetwork} title="Connecting passengers and scheduled routes" onClick={() => setRoutesTab(true)}><Users className="h-3.5 w-3.5" />Network · {waitingTotal(waiting)}{waiting.some(r => isUrgent(r.expires_at, Date.now())) && <><span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-amber" /><span className="sr-only">, some passengers leave within 12 hours</span></>}</Button>
          : routes && <Button size="sm" className="px-2.5" variant={isRoutes ? "secondary" : "ghost"} aria-pressed={isRoutes} title={routesZone ? `Scheduled routes: ${routesZone.label}` : "Scheduled routes"} onClick={() => setRoutesTab(true)}><CalendarClock className="h-3.5 w-3.5" />Routes · {routes.routes.length}{routesZone && <><span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${routesZone.dot}`} /><span className="sr-only">, {routesZone.label}</span></>}</Button>}
      </div>
      {(!isNetwork || isPassengers) && <Button size="sm" variant="outline" className="shrink-0 px-2.5" onClick={isPassengers ? expandConnections : expand} aria-label={isPassengers ? "Show connections of every airline" : "Expand departure board"} title={isPassengers ? "Connections of every airline" : "Expand departure board"}><Maximize2 className="h-3.5 w-3.5" /></Button>}
    </div>
    <div className="mt-3 border-y border-border bg-panel">
      {isNetwork && network && <div role="group" aria-label="Network view" className="readout flex gap-4 border-b border-border px-3 text-[10px] uppercase">
        <button type="button" aria-pressed={isPassengers} onClick={() => setNetworkView("passengers")} className={`-mb-px border-b-2 py-2 ${isPassengers ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>Passengers · {waitingTotal(waiting)}</button>
        {routes && <button type="button" aria-pressed={isRoutes} onClick={() => setNetworkView("routes")} className={`-mb-px flex items-center gap-1.5 border-b-2 py-2 ${isRoutes ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>Routes · {routes.routes.length}{routesZone && <><span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${routesZone.dot}`} /><span className="sr-only">, {routesZone.label}</span></>}</button>}
      </div>}
      {!isNetwork && (isGlobal || isWorld) && <div role="group" aria-label="Global view" className="readout flex gap-4 border-b border-border px-3 text-[10px] uppercase">
        <button type="button" aria-pressed={isGlobal} onClick={() => show("global", true)} className={`-mb-px border-b-2 py-2 ${isGlobal ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>Live{global.data ? ` · ${global.data.length}` : ""}</button>
        <button type="button" aria-pressed={isWorld} onClick={() => show("world")} className={`-mb-px border-b-2 py-2 ${isWorld ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>Recent global</button>
      </div>}
      {(isNetwork ? !network : !isGlobal && !isWorld) && <div className="readout grid grid-cols-[0.85fr_1.6fr_0.75fr] gap-2 border-b border-border px-3 py-2 text-[10px] uppercase text-muted-foreground"><span>{isRoutes ? "Flight" : "Flight / Aircraft"}</span><span>{isRoutes ? "Route / This week" : "Route"}</span><span className="text-right">Status</span></div>}
      <div className="h-[13.5rem] overflow-y-auto">{isPassengers ? <NetworkPassengersTab board={network} companyId={companyId} /> : isRoutes ? <ScheduledRoutesTab board={routes} /> : boardPending || (boardError && boardEmpty) || boardEmpty ? <div className="flex h-full flex-col items-center justify-center gap-3 px-4 py-8 text-center">
        <PlaneTakeoff className="h-7 w-7 text-muted-foreground" />
        <p className="text-sm text-muted-foreground" role={boardError ? "alert" : undefined}>{boardPending ? "Loading flight board…" : boardError ? "Flight board unavailable." : isGlobal ? "No active flights across the network" : view === "active" ? "No active flights" : "No recent flights"}</p>
        {boardError ? <Button size="sm" variant="outline" onClick={refresh}>Try again</Button> : !boardPending && view === "active" ? <Button asChild variant="outline" size="sm"><Link to="/dispatch">Plan a flight</Link></Button> : null}
      </div> : isWorld ? <ol className="divide-y divide-border/60">{shownWorld.map(flight => <GlobalRow key={flight.id} flight={flight} note={flightDistance(flight.distance_nm)} status="COMPLETED" time={landedAgo(flight.completed_at, Date.now())} />)}</ol> : isGlobal ? <ol className="divide-y divide-border/60">{shownGlobal.map(flight => <GlobalRow key={flight.id} flight={flight} note={flight.departed_at ? `DEP ${utcTime(flight.departed_at)} UTC` : "Awaiting departure"} status={flight.status} time={flight.status === "EN_ROUTE" ? (flight.eta_at ? `ETA ${utcTime(flight.eta_at)} UTC` : "ETA —") : null} />)}</ol> : <ol className="divide-y divide-border/60">{shownFlights.map(flight => <li key={flight.id} className="flight-board-row grid grid-cols-[0.85fr_1.6fr_0.75fr] items-center gap-2 px-3 py-4">
        <div className="min-w-0"><p className="readout break-all text-sm text-amber">{flight.flight_number ?? "—"}</p><p className="readout mt-1 break-all text-[10px] text-muted-foreground">{flight.aircraft?.registration ?? "—"}</p></div>
        <div className="min-w-0"><BoardRoute origin={flight.origin_icao} destination={flight.destination_icao} /><p className="readout mt-2 text-[10px] text-muted-foreground">{pilots[flight.pilot_mode ?? "OWNER"] ?? flight.pilot_mode} · {flight.passengers} PAX</p></div>
        <div className="min-w-0 text-right"><span className={`readout text-[11px] ${flight.status === "CANCELLED" ? "text-destructive" : flight.status === "EN_ROUTE" || flight.status === "COMPLETED" ? "text-primary" : "text-amber"}`}>{statuses[flight.status] ?? flight.status}</span><p className="readout mt-1 text-[10px] text-muted-foreground">{new Date(flight.completed_at ?? flight.created_at).toLocaleTimeString("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit" })} UTC</p>{view === "active" && <div className="mt-2 flex flex-wrap justify-end gap-1"><FlightBriefing flightId={flight.id} label="Plan" className="h-7 px-2 text-xs" />{!flight.divert_state && (flight.status === "DISPATCHED" || flight.status === "EN_ROUTE") && <RecallFlightButton flightId={flight.id} flightNumber={flight.flight_number} originIcao={flight.origin_icao} className="h-7 px-2 text-xs" />}</div>}</div>
        {flight.status === "DIVERTED" && <div className="col-span-3 flex flex-wrap items-center justify-between gap-2 border-l-2 border-amber pl-2">
          <p className="readout text-[10px] text-amber">At {readDivertState(flight.divert_state)?.airport ?? flight.origin_icao} · Contract on hold</p>
          <Button asChild variant="outline" size="sm" className="h-auto whitespace-normal py-2 text-xs text-amber"><Link to="/dispatch" search={{ aircraft: flight.aircraft_id }} hash={`flight-${flight.id}`}><Navigation className="h-3.5 w-3.5" />Resolve in Dispatch</Link></Button>
        </div>}
      </li>)}</ol>}</div>
      {isPassengers ? <button type="button" disabled={connectionsBusy} onClick={() => { if (Date.now() - connectionsAt > 30_000) void refetchConnections(); }} title="Other airlines may take waiting passengers. Refreshes at most every 30 seconds." className={footerClass}><RefreshCw className={`h-3.5 w-3.5 ${connectionsBusy ? "animate-spin" : ""}`} />Refresh waiting passengers</button> : isRoutes ? <Link to="/bases" hash="scheduled-routes" className={footerClass}><CalendarClock className="h-3.5 w-3.5" />Manage scheduled routes</Link> : <button type="button" onClick={expand} className={footerClass}>
        <Maximize2 className="h-3.5 w-3.5" />Expand for full view{hidden > 0 ? ` · ${hidden} more` : ""}
      </button>}
    </div>
    {!isNetwork && boardError && !boardEmpty && <p role="alert" className="mt-2 text-xs text-amber">Refresh unavailable · Showing last received flights</p>}
    <p className="readout mt-3 flex items-center justify-between gap-2 text-[10px] uppercase text-muted-foreground"><span>{isPassengers ? `Updated ${new Date(connectionsAt).toLocaleTimeString("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit" })}` : isRoutes ? `Week settles in ${untilWeekEnd(routes.week_end, Date.now())}` : isWorld ? "Last 20 landings · All airlines" : isGlobal ? "Global network · Live" : view === "active" ? "Company operations" : "Latest 8 company flights"} · UTC</span><Link to="/dispatch" className="inline-flex items-center gap-1 hover:text-foreground">Open in Dispatch<ArrowRight className="h-3 w-3" /></Link></p>
  </section>;
}