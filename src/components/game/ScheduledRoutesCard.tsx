import { useQuery } from "@tanstack/react-query";
import { CalendarClock } from "lucide-react";
import { pairLabel, routeForecast, routePledgesQuery, type RoutePledgeBoard, type RouteZone } from "@/lib/route-pledges";

const zoneOrder: Record<RouteZone, number> = { MISSED: 0, NEAR: 1, MET: 2, FROZEN: 3, PENDING: 4 };
const zoneView: Record<RouteZone, { label: string; text: string; bar: string }> = {
  MISSED: { label: "At risk", text: "text-destructive", bar: "bg-destructive" },
  NEAR: { label: "Neutral zone", text: "text-amber", bar: "bg-amber" },
  MET: { label: "Target met", text: "text-primary", bar: "bg-primary" },
  FROZEN: { label: "Frozen", text: "text-radar-range", bar: "bg-muted-foreground" },
  PENDING: { label: "Starts Monday", text: "text-radar-range", bar: "bg-muted-foreground" },
};

/** CR-106: worst zone of this week's running routes, for the dot on the Routes tab. null = nothing is running. */
export function worstRouteZone(board: RoutePledgeBoard): { dot: string; label: string } | null {
  const zones = board.routes.map(r => routeForecast(r, board.rules).zone).filter(z => z === "MISSED" || z === "NEAR" || z === "MET");
  const worst = zones.sort((a, b) => zoneOrder[a] - zoneOrder[b])[0];
  return worst ? { dot: zoneView[worst].bar, label: `${zones.filter(z => z === worst).length} ${zoneView[worst].label.toLowerCase()}` } : null;
}

/**
 * CR-106: the "Routes" tab of the Operational flights widget (it replaces the CR-100 Dashboard strip). Pure view over the
 * routePledgesQuery cache the widget already reads. Routes that need passengers come first.
 */
export function ScheduledRoutesTab({ board }: { board: RoutePledgeBoard }) {
  if (board.routes.length === 0) return <div className="flex h-full flex-col items-center justify-center gap-3 px-4 py-8 text-center">
    <CalendarClock className="h-7 w-7 text-muted-foreground" aria-hidden />
    <p className="text-sm text-muted-foreground">No routes yet. Promise a weekly number of passengers on a route and earn a bonus and reliability.</p>
  </div>;
  const rows = board.routes.map(r => ({ r, f: routeForecast(r, board.rules) }))
    .sort((a, b) => zoneOrder[a.f.zone] - zoneOrder[b.f.zone] || b.f.toTarget - a.f.toTarget);
  return <ol className="divide-y divide-border/60">{rows.map(({ r, f }) => {
    const view = zoneView[f.zone];
    const running = r.week && !r.week.frozen ? r.week : null;
    const target = r.week?.target ?? r.target_pax;
    return <li key={r.id} className="grid grid-cols-[0.85fr_1.6fr_0.75fr] items-center gap-2 px-3 py-2.5">
      <p className="readout min-w-0 break-all text-sm text-amber">{r.flight_number}</p>
      <div className="min-w-0">
        <p className="readout text-sm">{pairLabel(r)}</p>
        <div className="mt-1.5 h-1.5 overflow-hidden rounded bg-muted" aria-hidden="true"><div className={`h-full rounded ${view.bar}`} style={{ width: `${running && target > 0 ? Math.min(100, (running.pax / target) * 100) : 0}%` }} /></div>
        <p className="readout mt-1 text-[10px] text-muted-foreground">{running ? `${running.pax.toLocaleString("en-US")} / ${target.toLocaleString("en-US")} PAX` : `Target ${target.toLocaleString("en-US")} PAX`}</p>
      </div>
      <div className="min-w-0 text-right"><p className={`readout text-[11px] uppercase ${view.text}`}>{view.label}</p>{running && f.toTarget > 0 && <p className="readout mt-1 text-[10px] text-muted-foreground">{f.toTarget.toLocaleString("en-US")} to go</p>}</div>
    </li>;
  })}</ol>;
}

/**
 * CR-100 Debrief line for a flight stamped with a scheduled route (estimate.route_pledge, frozen at dispatch). Reads the same cached
 * route list only when the debrief is open and the flight carries a stamp.
 */
export function RouteDebriefLine({ estimate, divertState, open }: { estimate: unknown; divertState?: unknown; open: boolean }) {
  const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});
  const stamp = obj(obj(obj(divertState)["contract"])["route_pledge"] ?? obj(estimate)["route_pledge"]);
  const id = typeof stamp["pledge_id"] === "string" ? stamp["pledge_id"] : null;
  const { data: board } = useQuery({ ...routePledgesQuery, enabled: open && !!id });
  if (!id) return null;
  const route = board?.routes.find(r => r.id === id);
  const sameWeek = route?.week && board?.week_start === stamp["week"];
  const f = route && board ? routeForecast(route, board.rules) : null;
  return <div className="border-b border-border pb-3">
    <p className="text-xs uppercase text-muted-foreground">Scheduled route</p>
    <p className="mt-2 flex flex-wrap items-center gap-2 text-sm"><span className="readout rounded border border-border px-1.5 text-xs text-amber">{String(stamp["flight_number"] ?? route?.flight_number ?? "ROUTE")}</span>
      {route && sameWeek && route.week ? <span>This week <b className="readout">{route.week.pax} / {route.week.target}</b> PAX</span> : <span className="text-muted-foreground">Counted for the week of {String(stamp["week"] ?? "")}</span>}</p>
    {stamp["bonus"] === false && <p className="mt-1 text-xs text-muted-foreground">Hub Connection flight: passengers count towards the target, its revenue has its own premium.</p>}
    {f && sameWeek && <p className={`mt-1 text-xs ${f.zone === "MET" ? "text-primary" : f.zone === "NEAR" ? "text-amber" : "text-muted-foreground"}`}>{f.zone === "MET" ? "Target reached. Bonus and reputation are settled after Sunday." : f.zone === "NEAR" ? `In the neutral zone: ${f.toTarget} PAX to the target.` : f.zone === "MISSED" ? `${f.toTarget} PAX to the target by Sunday 23:59 UTC.` : "Frozen this week."}</p>}
    <p className="mt-1 text-[11px] text-muted-foreground">Counts after an ACARS landing on the route pair.</p>
  </div>;
}
