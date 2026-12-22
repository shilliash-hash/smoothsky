import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CalendarClock } from "lucide-react";
import { pairLabel, routeForecast, routePledgesQuery, untilWeekEnd } from "@/lib/route-pledges";

/**
 * CR-100 Dashboard strip: this week's scheduled routes at a glance. Same cached read as /bases (no extra request when both are
 * visited); refreshed only after the player's own landing (dashboardRefreshKeys). Hidden when the feature is off or not offered.
 */
export function ScheduledRoutesCard() {
  const { data: board } = useQuery(routePledgesQuery);
  if (!board?.enabled || !board.eligible) return null;
  const live = board.routes.filter(r => r.week && !r.week.frozen);
  const f = live.map(r => ({ r, f: routeForecast(r, board.rules) }));
  const met = f.filter(x => x.f.zone === "MET").length;
  const near = f.filter(x => x.f.zone === "NEAR").length;
  const risk = f.filter(x => x.f.zone === "MISSED");
  const worst = risk.sort((a, b) => a.f.toTarget - b.f.toTarget)[0];
  return <section className="instrument mt-6 flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3" aria-label="Scheduled routes this week">
    <div className="flex items-center gap-2"><CalendarClock className="h-4 w-4 text-amber" aria-hidden /><h2 className="font-semibold">Scheduled routes</h2><span className="readout text-[11px] uppercase text-muted-foreground">settles in {untilWeekEnd(board.week_end, Date.now())}</span></div>
    {board.routes.length === 0
      ? <p className="text-sm text-muted-foreground">No routes yet. Promise a weekly number of passengers on a route and earn a bonus and reliability.</p>
      : <div className="flex flex-wrap gap-2 text-center">
        <Stat n={met} label="target met" tone="text-primary" />
        <Stat n={near} label="neutral zone" tone="text-amber" />
        <Stat n={risk.length} label="at risk" tone="text-destructive" />
        {board.routes.length > live.length && <Stat n={board.routes.length - live.length} label="frozen / next week" tone="text-radar-range" />}
      </div>}
    {worst && <p className="text-sm">{worst.r.flight_number} {pairLabel(worst.r)} needs <b className="readout">{worst.f.toTarget}</b> PAX by Sunday 23:59 UTC.</p>}
    <Link to="/bases" hash="scheduled-routes" className="ml-auto text-sm text-primary hover:underline">Open Scheduled routes →</Link>
  </section>;
}

function Stat({ n, label, tone }: { n: number; label: string; tone: string }) {
  return <div className="min-w-20 rounded bg-panel px-3 py-1.5"><p className={`readout text-lg ${tone}`}>{n}</p><p className="text-[11px] text-muted-foreground">{label}</p></div>;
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
