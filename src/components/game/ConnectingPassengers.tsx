import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InfoHint } from "@/components/game/InfoHint";
import { fleetQuery } from "@/lib/game";
import {
  connectionHub, connectionsQuery, destinationLabel, destinationTone, flightConnectionsQuery, isUrgent, liveRows, satisfactionTrend, seatSplit,
  timeLeft, trendArrow, waitingOn, waitingTotal, type ConnectionBoard, type ConnectionHub, hubTargets,
} from "@/lib/connections";

// CR-128: every view below reads the shared 10-minute my_connections cache; only the Debrief asks for one flight when it is opened.

const pax = (n: number) => n.toLocaleString("en-US");

/** "Network" tab of the Operational flights widget: who waits, where to and for how long. */
export function NetworkPassengersTab({ board, companyId }: { board: ConnectionBoard; companyId: string }) {
  const now = Date.now();
  const rows = liveRows(board, now);
  const { data: fleet = [] } = useQuery(fleetQuery(companyId)); // same cache as the Fleet panel
  if (rows.length === 0) {
    return <div className="flex h-full flex-col items-center justify-center gap-3 px-4 py-6 text-center">
      <Users className="h-7 w-7 text-muted-foreground" aria-hidden />
      <p className="text-sm font-medium">Nobody is waiting for a connection</p>
      <p className="text-sm text-muted-foreground">Fly passengers into {hubTargets(board.hubs)} from other airports. Some will want to continue to your routes, your hubs or other airlines.</p>
    </div>;
  }
  return <ol className="divide-y divide-border/60">{rows.map(r => {
    const parked = fleet.find(f => f.location_icao === r.from && f.status === "AVAILABLE" && (f.type?.pax ?? 0) > 0);
    const label = r.kind === "PICKUP" ? "Pick up" : "Plan";
    return <li key={`${r.from}-${r.to}`} className="grid grid-cols-[2.25rem_minmax(0,1fr)_auto_auto] items-center gap-2 px-3 py-2.5">
      <span className="readout text-base text-amber">{pax(r.pax)}<span className="sr-only"> passengers</span></span>
      <div className="min-w-0">
        <p className="readout flex items-center gap-1 text-sm">{r.from}<ArrowRight aria-label="to" className="h-3 w-3 shrink-0 text-muted-foreground" />{r.to}</p>
        <p className={`mt-0.5 truncate text-[11px] ${destinationTone(r)}`}>{destinationLabel(r)}</p>
      </div>
      <span className={`readout text-[10px] ${isUrgent(r.expires_at, now) ? "text-amber" : "text-muted-foreground"}`}>{timeLeft(r.expires_at, now)} left</span>
      <Button asChild size="sm" variant="outline" className="h-7 px-2 text-xs" title={parked ? `Plan ${r.from} to ${r.to} with ${parked.registration}` : `No free passenger aircraft at ${r.from}. Fly one there first.`}>
        {parked ? <Link to="/dispatch" search={{ aircraft: parked.id, destination: r.to }}>{label}</Link> : <Link to="/dispatch">{label}</Link>}
      </Button>
    </li>;
  })}</ol>;
}

function SatisfactionValue({ hub }: { hub: ConnectionHub }) {
  const trend = satisfactionTrend(hub);
  return <b className={`readout font-medium ${hub.satisfaction >= 70 ? "text-primary" : "text-foreground"}`}>{Math.round(hub.satisfaction)} / 100{trend !== "flat" && <><span aria-hidden="true"> {trendArrow[trend]}</span><span className="sr-only"> {trend} on last week</span></>}</b>;
}

/** Home base card: one block per own hub. */
export function HubConnectionsLine({ icao }: { icao: string }) {
  const { data: board } = useQuery(connectionsQuery);
  const hub = connectionHub(board, icao);
  if (!hub) return null;
  const waiting = waitingTotal(liveRows(board, Date.now()).filter(r => r.from === icao));
  return <div className="mt-2 text-[11px] text-muted-foreground">
    <div className="flex justify-between gap-2"><span className="flex items-center gap-1">Hub satisfaction<InfoHint label="Hub satisfaction">
      <p>How many connecting passengers from this hub reach their destination, over the last 14 days. 50 is neutral and it never falls below that.</p>
      <p>An average of 70 or more over a week adds a little airline reputation. 85 or more adds twice as much.</p>
    </InfoHint></span><SatisfactionValue hub={hub} /></div>
    <div className="mt-1 h-1.5 overflow-hidden rounded bg-muted" aria-hidden="true"><div className="h-full rounded bg-primary" style={{ width: `${Math.min(100, Math.max(0, hub.satisfaction))}%` }} /></div>
    <div className="mt-1 flex justify-between"><span>Connecting passengers waiting</span><b className={`readout inline-flex items-center gap-1 font-medium ${waiting > 0 ? "text-amber" : "text-muted-foreground"}`}><Users aria-hidden className="h-3.5 w-3.5" />{pax(waiting)}</b></div>
  </div>;
}

const CARD_ROWS = 4;
/** Radar airport card: your own hubs, and hubs where passengers wait for a flight to one of yours. */
export function AirportConnections({ icao }: { icao: string }) {
  const { data: board } = useQuery(connectionsQuery);
  const now = Date.now();
  const rows = liveRows(board, now).filter(r => r.from === icao);
  const hub = connectionHub(board, icao);
  if (!hub && rows.length === 0) return null;
  return <div className="mt-2 border-t border-border pt-2">
    <p className="flex items-center justify-between gap-2 text-xs"><span className="font-medium">Connecting passengers</span>{hub && <span className="text-[10px] text-muted-foreground">satisfaction <SatisfactionValue hub={hub} /></span>}</p>
    {rows.length === 0 ? <p className="mt-1 text-[10px] text-muted-foreground">Nobody is waiting. Passengers you fly in here may want to continue.</p> : <>
      <ul className="mt-1 divide-y divide-border/60">{rows.slice(0, CARD_ROWS).map(r => <li key={r.to} className="flex items-center gap-2 py-1 text-[11px]">
        <span className="readout w-10 shrink-0">{r.to}</span><span className={`min-w-0 flex-1 truncate ${destinationTone(r)}`}>{r.kind === "PICKUP" ? `From ${r.airline ?? "another airline"}` : destinationLabel(r)}</span>
        <span className="readout shrink-0 text-[10px]"><span className="text-amber">{pax(r.pax)} waiting</span><span className="text-muted-foreground"> · {timeLeft(r.expires_at, now)}</span></span>
      </li>)}</ul>
      <p className="mt-1 text-[10px] text-muted-foreground">{rows.length > CARD_ROWS ? `${rows.length - CARD_ROWS} more on the Dashboard. ` : ""}Part of the passengers above, not extra ones.</p>
    </>}
  </div>;
}

/** Dispatch: seats of this flight. Advisory; the database boards the passengers when the flight is dispatched. */
export function ConnectingSeats({ origin, destination, passengers, seats }: { origin: string | undefined; destination: string; passengers: number; seats: number }) {
  const { data: board } = useQuery(connectionsQuery);
  const now = Date.now();
  const row = waitingOn(board, origin, destination, now);
  if (!row) return null;
  const s = seatSplit(passengers, seats, row.pax);
  const total = Math.max(1, s.connecting + s.local + s.empty);
  return <div className="mt-3 border border-border bg-panel p-3 text-xs">
    <p className="flex items-center justify-between gap-2"><b className="text-sm font-medium">{s.connecting > 0 ? `Includes ${pax(s.connecting)} connecting` : `${pax(row.pax)} connecting passengers waiting`}</b><span className={`readout ${isUrgent(row.expires_at, now) ? "text-amber" : "text-muted-foreground"}`}>{timeLeft(row.expires_at, now)} left</span></p>
    <div className="mt-2 flex h-2 gap-0.5 overflow-hidden" aria-hidden="true">
      <span className="bg-amber" style={{ width: `${(s.connecting / total) * 100}%` }} /><span className="bg-primary" style={{ width: `${(s.local / total) * 100}%` }} /><span className="flex-1 bg-muted" />
    </div>
    <p className="readout mt-1.5 flex flex-wrap gap-x-3 text-[10px]"><span className="text-amber">{pax(s.connecting)} connecting</span><span className="text-primary">{pax(s.local)} local</span><span className="text-muted-foreground">{pax(s.empty)} empty seats</span></p>
    <p className="mt-2 text-muted-foreground">{s.left > 0 ? `${pax(s.left)} more would like to board. ` : ""}They board first and pay the normal fare. Another airline may take them before you: the final number is confirmed when you dispatch. ACARS only.</p>
  </div>;
}

/** Debrief: passengers who finished their connection on this flight, and new ones created by the landing. */
export function ConnectionsDebrief({ flightId, aircraftId, open, onLeave }: { flightId: string; aircraftId: string | undefined; open: boolean; onLeave: () => void }) {
  // The switch comes from the shared board, so before go-live no extra request is made.
  const { data: board } = useQuery({ ...connectionsQuery, enabled: open });
  const { data } = useQuery({ ...flightConnectionsQuery(flightId), enabled: open && !!board?.enabled });
  if (!data || (data.boarded.length === 0 && data.created.length === 0)) return null;
  const aboard = data.boarded.reduce((n, b) => n + b.pax, 0);
  const delivered = data.boarded.filter(b => b.status === "DELIVERED");
  const done = delivered.reduce((n, b) => n + b.pax, 0);
  const next = data.created.find(c => c.waiting > 0);
  return <div className="border-b border-border pb-3 text-sm">
    {aboard > 0 && <>
      <p className="text-xs uppercase text-muted-foreground">Connections completed</p>
      <p className="mt-2"><span className="readout text-xl text-amber">{pax(done)} / {pax(aboard)}</span> <span className="text-muted-foreground">reached their destination</span></p>
      {delivered.length > 0 && <p className="mt-1 text-xs text-muted-foreground">{delivered.map(b => `${pax(b.pax)} from ${b.from}`).join(" · ")}</p>}
      {data.satisfaction.map(h => <p key={h.icao} className="mt-1 flex justify-between gap-2 text-xs"><span>Hub satisfaction · {h.icao}</span><span className="readout text-primary">{Math.round(h.before)} → {Math.round(h.after)}</span></p>)}
    </>}
    {data.created.length > 0 && <div className={aboard > 0 ? "mt-3" : ""}>
      <p className="text-xs uppercase text-muted-foreground">New connecting passengers</p>
      <dl className="mt-2 space-y-1 text-xs">
        {data.finished !== null && <div className="flex gap-3"><dt className="readout w-8 text-right">{pax(data.finished)}</dt><dd>Arrived at their destination</dd></div>}
        <div className="flex gap-3"><dt className="readout w-8 text-right text-amber">{pax(data.onward)}</dt><dd>Want to fly on <span className="text-muted-foreground">· {data.ttl_hours} h to depart</span></dd></div>
        {data.created.map(c => <div key={c.to} className="flex gap-3 pl-11"><dt className="readout text-amber">{pax(c.pax)}</dt><dd className="flex min-w-0 flex-1 justify-between gap-2"><span className="readout">{c.to}</span><span className={`truncate ${destinationTone(c)}`}>{destinationLabel(c)}</span></dd></div>)}
        <div className="flex gap-3"><dt className="readout w-8 text-right">{pax(data.pool)}</dt><dd>Joined the airport passenger pool</dd></div>
      </dl>
      {next && aircraftId && <Button asChild size="sm" className="mt-3"><Link to="/dispatch" search={{ aircraft: aircraftId, destination: next.to }} onClick={onLeave}>Plan the flight to {next.to} · {pax(next.waiting)} waiting</Link></Button>}
    </div>}
  </div>;
}
