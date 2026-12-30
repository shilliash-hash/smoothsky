import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { PlaneTakeoff, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InfoHint } from "@/components/game/InfoHint";
import { fleetQuery } from "@/lib/game";
import { bestParked, expectedLoad, isFreePassengerAircraft, isUrgent, localPax, timeLeft, worldConnectionsQuery } from "@/lib/connections";
import { FidsReadout } from "./FidsReadout";

const num = (n: number) => n.toLocaleString("en-US");
const columns = "grid-cols-[7rem_7rem_7rem_8rem_7rem_minmax(16rem,1fr)]";
const REFRESH_MS = 30_000;

/** CR-136: "Connections" on the full-size departures board: who waits at every hub, how full the flight can be and which of your aircraft is there. */
export function WorldConnectionsBoard({ companyId, open, onLeave }: { companyId: string; open: boolean; onLeave: () => void }) {
  const [mineOnly, setMineOnly] = useState(false);
  const { data: fleet = [] } = useQuery({ ...fleetQuery(companyId), enabled: open }); // same cache as the Fleet panel
  const ports = useMemo(() => [...new Set(fleet.filter(isFreePassengerAircraft).map(f => f.location_icao))].sort().slice(0, 200), [fleet]);
  const world = useInfiniteQuery(worldConnectionsQuery(null, open));
  // With the whole list already here the filter needs no request; only a longer list is filtered by the server.
  const complete = !!world.data && !world.hasNextPage;
  const near = useInfiniteQuery(worldConnectionsQuery(ports, open && mineOnly && !!world.data && !complete && ports.length > 0));
  const query = mineOnly && !complete && ports.length > 0 ? near : world;
  const now = Date.now();
  const rows = (query.data?.pages.flatMap(p => p.rows) ?? []).filter(r => Date.parse(r.expires_at) > now && (!mineOnly || ports.includes(r.from)));
  const updated = query.dataUpdatedAt ? new Date(query.dataUpdatedAt).toLocaleTimeString("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit" }) : "--:--";
  const empty = query.isPending ? "Loading connections…" : query.error ? "Connections unavailable" : mineOnly ? "Nobody is waiting where your free passenger aircraft are parked" : "Nobody is waiting for a connection right now";
  return <>
    <div className="flex flex-wrap items-center gap-2 border-b border-[color:var(--fids-board-edge)] px-5 py-2">
      <div role="group" aria-label="Filter connections" className="flex gap-1">
        <Button size="sm" className="h-7 text-xs" variant={mineOnly ? "ghost" : "secondary"} aria-pressed={!mineOnly} onClick={() => setMineOnly(false)}>All hubs</Button>
        <Button size="sm" className="h-7 text-xs" variant={mineOnly ? "secondary" : "ghost"} aria-pressed={mineOnly} onClick={() => setMineOnly(true)}><PlaneTakeoff className="h-3.5 w-3.5" />Your aircraft here</Button>
      </div>
      <Button size="sm" variant="ghost" className="readout ml-auto h-7 text-[11px] uppercase text-muted-foreground" disabled={query.isFetching} title="Refreshes at most every 30 seconds"
        onClick={() => { if (Date.now() - query.dataUpdatedAt > REFRESH_MS) void query.refetch(); }}><RefreshCw className={`h-3.5 w-3.5 ${query.isFetching ? "animate-spin" : ""}`} />Updated {updated} UTC</Button>
    </div>
    <div className="max-h-[calc(92vh-10.5rem)] overflow-auto overscroll-contain">
      <div className="min-w-[58rem]">
        <div className={`readout sticky top-0 z-10 grid ${columns} gap-4 border-b border-[color:var(--fids-board-edge)] bg-[oklch(0.13_0.005_155)] px-5 py-2 text-[11px] uppercase tracking-[0.1em] text-muted-foreground`}>
          <span>From</span><span>To</span><span>Connecting</span>
          <span className="flex items-center gap-1">Local PAX<InfoHint label="Local PAX">
            <p>Passengers from the airport pool who can fill the rest of the aircraft. Dispatch adds them to the connecting passengers by itself.</p>
            <p>It is an estimate. Route saturation, reputation and weight are added in Dispatch, and flights from one airport share the same pool.</p>
          </InfoHint></span>
          <span>Time left</span><span>Hub / your aircraft</span>
        </div>
        {rows.length === 0 ? <p role={query.error ? "alert" : undefined} className="readout px-5 py-16 text-center text-sm uppercase text-muted-foreground">{empty}</p>
          : <ol>{rows.map(r => {
            const plane = bestParked(fleet, r);
            const seats = plane?.type?.pax ?? 0;
            return <li key={`${r.from}-${r.to}`} className={`grid ${columns} items-center gap-4 border-b border-[oklch(0.2_0.006_155)] px-5 py-2.5 text-lg md:text-xl ${r.mine ? "bg-primary/5" : ""}`}>
              <FidsReadout variant="board" value={r.from} /><FidsReadout variant="board" value={r.to} />
              <FidsReadout variant="board" className="fids-amber" value={String(r.pax)} />
              <span className="readout text-base">up to {num(localPax(r))}</span>
              <span className={`readout text-base ${isUrgent(r.expires_at, now) ? "text-amber" : "text-muted-foreground"}`}>{timeLeft(r.expires_at, now)}</span>
              <span className="flex min-w-0 items-center justify-between gap-3">
                <span className="readout min-w-0 text-sm">
                  <span className="block truncate" title={r.airline ?? undefined}>{r.mine ? <span className="text-primary">Your hub</span> : r.airline ?? "Another airline"}<span className="text-muted-foreground"> · {num(r.nm)} NM</span></span>
                  {plane && <span className="block truncate text-[11px] text-primary">{plane.registration} is here · about {num(expectedLoad(r, seats))} of {num(seats)} seats</span>}
                </span>
                {plane && <Button asChild size="sm" variant="outline" className="h-7 shrink-0 px-2 text-xs"><Link to="/dispatch" search={{ aircraft: plane.id, destination: r.to }} onClick={onLeave}>Plan</Link></Button>}
              </span>
            </li>;
          })}</ol>}
        {query.hasNextPage && <div className="p-3 text-center"><Button size="sm" variant="outline" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? "Loading…" : "Show 50 more"}</Button></div>}
      </div>
    </div>
    <p className="readout flex justify-between gap-3 border-t border-[color:var(--fids-board-edge)] bg-[oklch(0.16_0.006_155)] px-5 py-2.5 text-[10px] uppercase text-muted-foreground"><span>Shortest deadline first · Any airline may take them</span><span className="hidden sm:inline">Esc to close</span></p>
  </>;
}
