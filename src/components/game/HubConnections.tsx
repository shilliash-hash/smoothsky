import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, Plane, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { InfoHint } from "@/components/game/InfoHint";
import { HubConnectionIcon } from "@/components/game/HubConnectionIcon";
import { devLevelLabel, timeLeft } from "@/lib/airport-development";
import {
  HUB_CONNECTIONS_KEY, claimHubConnection, hubAircraft, hubConnectionsQuery, hubRowState, hubSectors, hubStopsQuery, pctLabel, releaseHubConnection,
  type HubAircraft, type HubBoard, type HubConnection,
} from "@/lib/hub-connections";
import { formatCr } from "@/lib/rules";

const SHOWN = 5;
const nm = (v: number) => `${Math.round(Number(v)).toLocaleString()} NM`;

/** CR-96: own section on /missions. Offers come from one cached read; nothing is polled. */
export function HubConnections({ fleet, hasAirline, now }: { fleet: HubAircraft[]; hasAirline: boolean; now: number }) {
  const { data: board } = useQuery(hubConnectionsQuery);
  const [all, setAll] = useState(false);
  if (!board || (!board.enabled && !board.connections.some((c) => c.mine))) return null;
  const live = board.connections.filter((c) => c.mine || Date.parse(c.expires_at) > now);
  const ready = (c: HubConnection) => Number(hubRowState(c, now) !== "LOCKED" && hubAircraft(fleet, c, board.max_sectors).length > 0);
  // The server order (own, priority, soonest expiry) is kept inside each group.
  const rows = [...live].sort((a, b) => Number(b.mine) - Number(a.mine) || ready(b) - ready(a));
  const busy = live.some((c) => c.mine && c.status === "CLAIMED");
  const open = live.filter((c) => !c.mine).length;
  return (
    <section className="mt-8" aria-labelledby="hub-connections">
      <h2 id="hub-connections" className="flex items-center gap-2 text-lg font-semibold">
        <HubConnectionIcon className="h-5 w-5 text-primary" />Hub Connections · {open} open
        <InfoHint label="Hub Connections">
          <p>Once a day every active airport of level {devLevelLabel(board.min_level)} or higher publishes one route to a hub in another country.</p>
          <p><span className="text-foreground">How it works:</span> assign an aircraft parked at the hub, then fly normal flights with it: passengers, cargo or both, at normal prices. On arrival at the destination you receive the premium on top of the revenue of those flights.</p>
          <p><span className="text-foreground">Stopovers:</span> up to {board.max_sectors - 1}. Each one has to bring you clearly closer to the destination. A detour does not raise the premium.</p>
          <p><span className="text-foreground">Who can take it:</span> first only airlines that recently developed the hub, later everyone. First come, first served. One per player per UTC day, ACARS flights only.</p>
          <p><span className="text-foreground">Time:</span> {board.deadline_hours} h from the moment you take it. Late arrival pays {Math.round(board.late_factor * 100)} % of the premium, more than 24 h late pays none.</p>
        </InfoHint>
      </h2>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
        Fly normal flights from a developed airport to a hub abroad and earn a premium on their revenue.{board.used_today && !busy ? " You have used today's connection; the next one is available after 00:00 UTC." : ""}
      </p>
      <div className="mt-3 divide-y divide-border border-y border-border">
        {rows.slice(0, all ? undefined : SHOWN).map((c) => c.mine
          ? <MyConnection key={c.id} c={c} fleet={fleet} board={board} now={now} />
          : <OpenConnection key={c.id} c={c} fleet={fleet} board={board} now={now} canClaim={hasAirline && !busy && !board.used_today} />)}
        {rows.length === 0 && <p className="py-6 text-sm text-muted-foreground">No Hub Connections right now. New ones appear at 03:20 UTC when an airport reaches level {devLevelLabel(board.min_level)} and has recent traffic.</p>}
      </div>
      {rows.length > SHOWN && <Button variant="ghost" size="sm" className="mt-2" aria-expanded={all} onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all (${rows.length})`}</Button>}
    </section>
  );
}

function Route({ c }: { c: HubConnection }) {
  const end = (icao: string, name: string | null, country: string | null) => (
    <span className="inline-flex min-w-0 items-baseline gap-1.5" title={[icao, name, country].filter(Boolean).join(" · ")}>
      <span>{icao}</span>
      {name && <span className="max-w-[14rem] truncate font-sans text-[0.85em] font-normal text-muted-foreground">{name}{country ? `, ${country}` : ""}</span>}
    </span>
  );
  return (
    <p className="readout flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-primary">
      {end(c.hub_icao, c.hub_name, c.hub_country)}<span aria-hidden="true">→</span><span className="sr-only">to</span>{end(c.dest_icao, c.dest_name, c.dest_country)}
      <span className="rounded-sm border border-amber/60 px-1 text-[11px] text-amber" title="Premium on the revenue of the flights of this connection">{pctLabel(c.pct)}</span>
    </p>
  );
}

const refreshOnDone = (qc: ReturnType<typeof useQueryClient>) => () => qc.invalidateQueries({ queryKey: [...HUB_CONNECTIONS_KEY] });

function OpenConnection({ c, fleet, board, now, canClaim }: { c: HubConnection; fleet: HubAircraft[]; board: HubBoard; now: number; canClaim: boolean }) {
  const qc = useQueryClient();
  const state = hubRowState(c, now);
  const options = hubAircraft(fleet, c, board.max_sectors);
  const [picked, setPicked] = useState("");
  const aircraft = options.find((f) => f.id === picked) ?? options[0];
  const sectors = aircraft ? hubSectors(c.distance_nm, Number(aircraft.type?.range_nm ?? 0), board.max_sectors) : null;
  const claim = useMutation({
    mutationFn: () => claimHubConnection(c.id, aircraft!.id),
    onSuccess: () => { toast.success(`Hub Connection ${c.hub_icao} → ${c.dest_icao} is yours`, { description: "Dispatch the assigned aircraft within 12 hours." }); },
    onError: (e: Error) => { toast.error(e.message); },
    onSettled: refreshOnDone(qc),
  });
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 py-4">
      <div className="flex min-w-0 items-start gap-3">
        <HubConnectionIcon className="mt-0.5 h-5 w-5 text-primary" />
        <div className="min-w-0">
          <Route c={c} />
          <p className="mt-1 text-xs text-muted-foreground">{nm(c.distance_nm)} · hub {devLevelLabel(c.hub_level)} · offer ends in {timeLeft(c.expires_at, now)}</p>
          <p className={`mt-1 text-xs ${state === "PRIORITY" ? "text-amber" : "text-muted-foreground"}`}>
            {state === "PRIORITY" ? `You developed this hub: reserved for you and other developers for ${timeLeft(c.open_to_all_at, now)}`
              : state === "LOCKED" ? `Reserved for airlines that developed this hub · open to everyone in ${timeLeft(c.open_to_all_at, now)}`
              : "Open to every airline"}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {state === "LOCKED" ? <span className="flex items-center gap-1 text-xs text-muted-foreground"><Lock className="h-3.5 w-3.5" aria-hidden="true" />Not open yet</span>
          : !aircraft ? <span className="text-xs text-muted-foreground">No suitable aircraft parked at {c.hub_icao}</span>
          : (
            <>
              <div className="text-right">
                <label className="sr-only" htmlFor={`hc-${c.id}`}>Aircraft for {c.hub_icao} to {c.dest_icao}</label>
                <select id={`hc-${c.id}`} className="readout h-8 max-w-[15rem] rounded-md border border-input bg-background px-2 text-xs" value={aircraft.id} onChange={(e) => setPicked(e.target.value)}>
                  {options.map((f) => <option key={f.id} value={f.id}>{f.registration}{f.type?.model ? ` · ${f.type.model}` : ""}</option>)}
                </select>
                <p className="mt-1 text-[11px] text-muted-foreground">{sectors === 1 ? "Non-stop" : `Needs ${Number(sectors) - 1} ${sectors === 2 ? "stopover" : "stopovers"}`}</p>
              </div>
              <Button size="sm" disabled={!canClaim || claim.isPending} onClick={() => claim.mutate()}>{claim.isPending ? "Taking…" : "Take it"}</Button>
            </>
          )}
      </div>
    </div>
  );
}

function MyConnection({ c, fleet, board, now }: { c: HubConnection; fleet: HubAircraft[]; board: HubBoard; now: number }) {
  const qc = useQueryClient();
  const k = c.claim!;
  const [askStops, setAskStops] = useState(false);
  const range = Number(fleet.find((f) => f.id === k.aircraft_id)?.type?.range_nm ?? 0);
  const canStop = c.status === "CLAIMED" && !k.in_flight && k.sectors + 1 < board.max_sectors;
  const direct = range > 0 && k.remaining_nm <= range;
  const stops = useQuery(hubStopsQuery(c.id, k.current_icao, askStops && canStop));
  const release = useMutation({
    mutationFn: () => releaseHubConnection(c.id),
    onSuccess: () => { toast.success(k.sectors > 0 ? "Hub Connection ended without a premium" : "Hub Connection released"); },
    onError: (e: Error) => { toast.error(e.message); },
    onSettled: refreshOnDone(qc),
  });
  if (c.status === "COMPLETED") {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
        <div className="flex min-w-0 items-start gap-3"><HubConnectionIcon className="mt-0.5 h-5 w-5 text-muted-foreground" /><Route c={c} /></div>
        <span className={k.late ? "text-destructive" : "text-primary"}>Completed · premium {formatCr(Number(k.paid_sc ?? 0))}{k.late ? " · late" : ""}</span>
      </div>
    );
  }
  const away = !k.in_flight && k.aircraft_icao !== k.current_icao;
  return (
    <div className="-mx-3 rounded-md bg-primary/5 px-3 py-4 ring-1 ring-primary/40">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <HubConnectionIcon className="mt-0.5 h-5 w-5 text-primary" />
          <div className="min-w-0">
            <p className="text-xs uppercase text-amber">Your connection · {k.registration}</p>
            <Route c={c} />
            <p className="mt-1 text-xs text-muted-foreground">
              {k.in_flight ? "Flight under way" : `Next departure from ${k.current_icao}`} · {nm(k.remaining_nm)} to go · {k.deadline_at ? (timeLeft(k.deadline_at, now) === "expired" ? "late" : `arrive within ${timeLeft(k.deadline_at, now)}`) : ""}
              {k.sectors > 0 ? ` · ${k.sectors} ${k.sectors === 1 ? "flight" : "flights"} done, ${formatCr(Number(k.pending_sc))} waiting for the arrival` : ""}
            </p>
            {away && <p className="mt-1 text-xs text-destructive">{k.registration} is at {k.aircraft_icao}. Ferry it back to {k.current_icao} to continue.</p>}
          </div>
        </div>
        {!k.in_flight && (
          <div className="flex flex-wrap items-center gap-2">
            {!away && direct && <Button asChild size="sm"><Link to="/dispatch" search={{ aircraft: k.aircraft_id, destination: c.dest_icao }}><Plane className="h-4 w-4" />Dispatch to {c.dest_icao}</Link></Button>}
            {!away && canStop && !askStops && <Button size="sm" variant={direct ? "outline" : "default"} onClick={() => setAskStops(true)}>Find stopovers</Button>}
            <Button size="sm" variant="ghost" disabled={release.isPending} onClick={() => release.mutate()}><Undo2 className="h-4 w-4" />{k.sectors > 0 ? "End without premium" : "Release"}</Button>
          </div>
        )}
      </div>
      {askStops && canStop && !away && (
        <div className="mt-3 border-t border-border pt-3 text-xs">
          {stops.isPending ? <p role="status" className="text-muted-foreground">Looking for stopovers…</p>
            : stops.isError ? <p role="alert" className="text-destructive">Stopovers are unavailable right now.</p>
            : stops.data.length === 0 ? <p className="text-muted-foreground">No suitable airport found. You can still choose your own stopover in Dispatch: it has to be at least {nm(k.min_progress_nm)} closer to {c.dest_icao}.</p>
            : (
              <ul className="grid gap-2 sm:grid-cols-2">
                {stops.data.map((s) => (
                  <li key={s.icao} className="flex items-center justify-between gap-2 border border-border px-2 py-1.5">
                    <span className="min-w-0"><span className="readout text-primary">{s.icao}</span> <span className="text-muted-foreground">{s.name}, {s.country}</span>
                      <span className="block text-muted-foreground">{nm(s.from_nm)} + {nm(s.to_nm)}</span></span>
                    <Button asChild size="sm" variant="outline" className="h-7"><Link to="/dispatch" search={{ aircraft: k.aircraft_id, destination: s.icao }}>Dispatch</Link></Button>
                  </li>
                ))}
              </ul>
            )}
        </div>
      )}
    </div>
  );
}
