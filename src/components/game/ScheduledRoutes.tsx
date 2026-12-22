import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Snowflake, Trash2, Undo2, Pencil, Plus, Info } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { displayTerminology } from "@/lib/display-terminology";
import { formatCr } from "@/lib/rules";
import {
  ROUTE_PLEDGES_KEY, createRoutePledge, pairLabel, routeForecast, routePledgesQuery, routeStatus, routeStatusLabel, signedPoints,
  untilWeekEnd, updateRoutePledge, type RouteAction, type RoutePledgeBoard, type RouteResult, type ScheduledRoute,
} from "@/lib/route-pledges";

const chip: Record<string, string> = {
  ACTIVE: "bg-primary/15 text-primary", STARTS_MONDAY: "bg-secondary text-foreground", FROZEN_NOW: "bg-radar-range/15 text-radar-range",
  FREEZE_FROM_MONDAY: "bg-radar-range/15 text-radar-range", ENDING: "bg-destructive/15 text-destructive",
};
const resultChip: Record<RouteResult, string> = { MET: "text-primary", NEAR: "text-amber", MISSED: "text-destructive", FROZEN: "text-radar-range", VOID: "text-muted-foreground" };
const BAR_MAX = 1.2; // the bar shows up to 120 % of the target

/**
 * CR-100 Scheduled routes on /bases. One cached read (my_route_pledges, 10 min, no polling); every change goes through
 * route_pledge_create / route_pledge_update and refreshes only this key.
 */
export function ScheduledRoutes() {
  const { data: board } = useQuery(routePledgesQuery);
  if (!board || !board.enabled || !board.eligible) return null;
  return <ScheduledRoutesPanel board={board} />;
}

function ScheduledRoutesPanel({ board }: { board: RoutePledgeBoard }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<ScheduledRoute | null>(null);
  const [deleting, setDeleting] = useState<ScheduledRoute | null>(null);
  const r = board.rules;
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try { await fn(); await qc.invalidateQueries({ queryKey: ROUTE_PLEDGES_KEY }); toast.success(done); return true; }
    catch (e) { toast.error(e instanceof Error ? displayTerminology(e.message) : "Something went wrong"); return false; }
    finally { setBusy(false); }
  };
  const act = (route: ScheduledRoute, action: RouteAction, done: string, target?: number) => run(() => updateRoutePledge(route.id, action, target), done);
  return <section className="mt-8" aria-labelledby="scheduled-routes">
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="readout text-xs uppercase text-amber">Network · Weekly promise</p>
        <h2 id="scheduled-routes" className="mt-1 text-2xl font-semibold">Scheduled routes</h2>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">Promise a number of passengers on a route each week. Hit it and earn a {Math.round(r.bonus_pct * 100)} % bonus on the route revenue plus route reliability. Nothing is reserved in the passenger pools, so nobody else is blocked.</p>
      </div>
      <div className="instrument flex flex-wrap gap-5 px-4 py-3 text-sm">
        <div><p className="readout text-[11px] uppercase text-muted-foreground">Week · UTC</p><p className="font-semibold">{fmtDay(board.week_start)} – {fmtDay(addDays(board.week_start, 6))}</p></div>
        <div><p className="readout text-[11px] uppercase text-muted-foreground">Settles in</p><p className="readout font-semibold text-amber">{untilWeekEnd(board.week_end, Date.now())}</p></div>
        <div><p className="readout text-[11px] uppercase text-muted-foreground">Reputation cap</p><p className="font-semibold">±{r.rep_week_cap} / week</p></div>
      </div>
    </div>

    <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {board.hubs.map(h => <div key={h.icao} className="instrument p-4">
        <div className="flex items-baseline justify-between"><span className="readout text-lg font-semibold">{h.icao}</span><span className="readout text-[11px] uppercase text-muted-foreground">{h.base_type === "MAIN" ? "Main hub" : "Satellite"}</span></div>
        <div className="mt-2 flex gap-1.5" aria-hidden>{Array.from({ length: h.slots }, (_, i) => <span key={i} className={`h-2 flex-1 rounded-sm ${i < h.used ? "bg-primary" : "bg-secondary"}`} />)}</div>
        <p className="mt-2 text-sm text-muted-foreground">{h.used} of {h.slots} routes used{h.closing ? " · closing, no new routes" : ""}</p>
      </div>)}
    </div>

    <div className="instrument mt-4 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <h3 className="font-semibold">This week</h3>
        <p className="text-xs text-muted-foreground">Counts ACARS flights dispatched this week, both directions. Missions, relay, ferry and Hub Connection revenue do not count.</p>
      </div>
      {board.routes.length === 0 && <p className="px-4 py-8 text-center text-sm text-muted-foreground">No scheduled routes yet. Publish one below: it starts next Monday.</p>}
      {board.routes.map(route => <RouteRow key={route.id} route={route} board={board} busy={busy}
        onEdit={() => setEditing(route)} onDelete={() => setDeleting(route)}
        onAction={(a, done) => void act(route, a, done)} />)}
    </div>

    <div className="mt-4 grid gap-4 lg:grid-cols-[3fr_2fr]">
      <NewRouteForm board={board} busy={busy} onCreate={(from, to, num, target) => run(() => createRoutePledge(from, to, num, target), `Route ${num} published · starts Monday`)} />
      <div className="instrument space-y-2 p-4 text-sm leading-relaxed">
        <h3 className="font-semibold">How it is scored</h3>
        <p><span className="font-semibold text-primary">≥ 100 %</span> · bonus {Math.round(r.bonus_pct * 100)} % of route revenue × target ÷ carried, reputation + stake, streak +1</p>
        <p><span className="font-semibold text-amber">{Math.round(r.neutral_pct * 100)}–99 %</span> · no bonus, reputation unchanged, streak kept</p>
        <p><span className="font-semibold text-destructive">&lt; {Math.round(r.neutral_pct * 100)} %</span> · reputation − stake, streak resets</p>
        <p className="text-muted-foreground">Stake = {r.rep_base} + {r.rep_step} per week of streak, max {(r.rep_base + r.rep_step * r.rep_streak_cap).toFixed(1)}. Freeze and target changes apply from next Monday; this week can be frozen only before its first flight. Delete keeps earned points but ends the streak. {r.max_frozen_weeks} frozen weeks in a row end a route without penalty. Vacation Mode never costs reputation. Bonuses are paid {r.pay_delay_hours} h after Sunday (PIREP review), at most {formatCr(r.bonus_week_cap_sc)} a week.</p>
      </div>
    </div>

    <TargetDialog route={editing} board={board} busy={busy} onClose={() => setEditing(null)}
      onSave={async (route, target) => { if (await act(route, "target", `New target ${target} PAX from Monday`, target)) setEditing(null); }} />
    <Dialog open={!!deleting} onOpenChange={o => { if (!o && !busy) setDeleting(null); }}>
      <DialogContent>
        <DialogTitle>Delete {deleting?.flight_number}</DialogTitle>
        <DialogDescription asChild><div className="space-y-2 text-sm text-muted-foreground">
          {deleting && (deleting.week && !deleting.week.frozen && !deleting.week.can_freeze_now
            ? <p>{pairLabel(deleting)} already has flights this week, so this week still settles normally on Sunday (bonus or reputation change included). The route ends after that and its slot is freed.</p>
            : <p>{pairLabel(deleting)} has no flights this week. It ends now, with no result, and its slot is free at once.</p>)}
          <p>Reputation points you already earned stay. The streak of {deleting?.streak ?? 0} weeks is lost; a new route on the same pair starts from zero.</p>
        </div></DialogDescription>
        <div className="flex justify-end gap-3"><Button variant="outline" disabled={busy} onClick={() => setDeleting(null)}>Keep route</Button>
          <Button variant="destructive" disabled={busy} onClick={async () => { if (deleting && await act(deleting, "delete", "Route deleted")) setDeleting(null); }}>Delete route</Button></div>
      </DialogContent>
    </Dialog>
  </section>;
}

function RouteRow({ route, board, busy, onEdit, onDelete, onAction }: { route: ScheduledRoute; board: RoutePledgeBoard; busy: boolean; onEdit: () => void; onDelete: () => void; onAction: (a: RouteAction, done: string) => void }) {
  const status = routeStatus(route);
  const f = routeForecast(route, board.rules);
  const w = route.week;
  const pct = w && w.target > 0 ? w.pax / w.target : 0;
  const neutral = board.rules.neutral_pct;
  const barTone = f.zone === "MET" ? "bg-primary" : f.zone === "NEAR" ? "bg-amber" : f.zone === "FROZEN" ? "bg-radar-range" : "bg-destructive";
  const hint = !w ? `Starts Monday with a target of ${route.target_pax} PAX.`
    : w.frozen ? "Frozen: no bonus, no reputation change, streak kept."
    : f.zone === "MET" ? "Target met. Extra passengers do not raise the bonus."
    : `${f.toTarget} PAX to target${f.toNeutral > 0 ? ` · ${f.toNeutral} PAX to the neutral zone` : ""}`;
  const forecast = !w ? "Nothing yet" : f.zone === "FROZEN" ? "No change (frozen)"
    : f.zone === "MET" ? `${signedPoints(f.delta)} · bonus ≈ ${formatCr(f.bonus)}`
    : f.zone === "NEAR" ? "0 pt · neutral zone" : `${signedPoints(f.delta)} reputation, no bonus`;
  return <div className="flex flex-wrap items-center gap-5 border-b border-border px-4 py-4 last:border-b-0">
    <div className="min-w-[12rem] flex-1">
      <div className="flex flex-wrap items-center gap-2"><span className="readout rounded border border-border bg-[color:var(--fids-face)] px-1.5 py-0.5 text-sm text-[color:var(--fids-board-amber)]">{route.flight_number}</span><span className={`readout rounded px-1.5 py-0.5 text-[11px] uppercase ${chip[status]}`}>{routeStatusLabel[status]}</span></div>
      <p className="readout mt-1 text-xl font-semibold">{pairLabel(route)}</p>
      <p className="text-xs text-muted-foreground">From {route.hub_icao} · {route.distance_nm} NM{route.target_next ? ` · ${route.target_next} PAX from Monday` : ""}</p>
      {route.history.length > 0 && <p className="mt-1 flex flex-wrap gap-1.5 text-[11px]" aria-label="Last weeks">{route.history.map(h => <span key={h.week} className={`readout ${resultChip[h.result]}`} title={`Week of ${fmtDay(h.week)}: ${h.pax}/${h.target} PAX${h.rep_delta ? ` · ${signedPoints(Number(h.rep_delta))}` : ""}${h.bonus_sc ? ` · ${formatCr(h.bonus_sc)}` : ""}`}>{h.result}</span>)}</p>}
    </div>
    <div className="min-w-[18rem] flex-[3]">
      <div className="flex justify-between text-sm"><span><b className="readout">{w?.pax ?? 0}</b> <span className="text-muted-foreground">/ {w?.target ?? route.target_pax} PAX</span></span><span className="text-muted-foreground">{w ? (w.frozen ? "frozen" : `${Math.round(pct * 100)} %`) : "next week"}</span></div>
      <div className="relative mt-1.5 h-3 rounded-full border border-border bg-panel" role="img" aria-label={`${w?.pax ?? 0} of ${w?.target ?? route.target_pax} passengers`}>
        <div className={`absolute inset-y-0 left-0 rounded-full ${barTone}`} style={{ width: `${Math.min(100, (pct / BAR_MAX) * 100)}%` }} />
        <span title={`${Math.round(neutral * 100)} % — neutral zone starts`} className="absolute -inset-y-1 w-0.5 bg-amber" style={{ left: `${(neutral / BAR_MAX) * 100}%` }} />
        <span title="100 % — target" className="absolute -inset-y-1 w-0.5 bg-foreground" style={{ left: `${(1 / BAR_MAX) * 100}%` }} />
      </div>
      <div className="readout relative mt-1 h-4 text-[11px] text-muted-foreground"><span className="absolute left-0">0</span><span className="absolute -translate-x-1/2" style={{ left: `${(neutral / BAR_MAX) * 100}%` }}>{Math.round(neutral * 100)}%</span><span className="absolute -translate-x-1/2" style={{ left: `${(1 / BAR_MAX) * 100}%` }}>target</span><span className="absolute right-0">120%</span></div>
      <p className="mt-1 text-sm text-foreground/85">{hint}</p>
    </div>
    <div className="min-w-[15rem] flex-1 space-y-2">
      <div className="rounded border border-border bg-panel px-3 py-2 text-xs">
        <p className="readout text-[11px] uppercase text-muted-foreground">If the week ended now</p>
        <p className="mt-0.5">{forecast}</p>
        <p className="text-muted-foreground">Streak {route.streak} wk · stake {route.stake.toFixed(1)} pt</p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {route.ends_after ? <Button size="sm" variant="outline" disabled={busy} onClick={() => onAction("restore", "Route restored")}><Undo2 className="h-3 w-3" />Restore route</Button> : <>
          <Button size="sm" variant="outline" disabled={busy} onClick={onEdit}><Pencil className="h-3 w-3" />Edit target</Button>
          {w?.can_freeze_now
            ? <Button size="sm" variant="outline" disabled={busy} onClick={() => onAction("freeze_now", "Frozen for this week")} title="Possible only before the first flight of the week"><Snowflake className="h-3 w-3" />Freeze this week</Button>
            : null}
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onAction(route.freeze_next ? "unfreeze" : "freeze", route.freeze_next ? "Unfrozen from Monday" : "Frozen from Monday")} title="Applies from next Monday 00:00 UTC"><Snowflake className="h-3 w-3" />{route.freeze_next ? "Unfreeze from Monday" : "Freeze from Monday"}</Button>
          <Button size="sm" variant="outline" className="border-destructive/50 text-destructive hover:text-destructive" disabled={busy} onClick={onDelete}><Trash2 className="h-3 w-3" />Delete</Button>
        </>}
      </div>
    </div>
  </div>;
}

function NewRouteForm({ board, busy, onCreate }: { board: RoutePledgeBoard; busy: boolean; onCreate: (from: string, to: string, num: string, target: number) => Promise<boolean> }) {
  const free = board.hubs.filter(h => h.used < h.slots && !h.closing);
  const [from, setFrom] = useState(free[0]?.icao ?? "");
  const [to, setTo] = useState("");
  const [num, setNum] = useState("");
  const [target, setTarget] = useState(String(Math.max(board.rules.min_target, 40)));
  const t = Number(target);
  const source = free.some(h => h.icao === from) ? from : free[0]?.icao ?? "";
  // A route already covers both directions: warn before the server refuses the reverse pair or a reused number.
  const pairTaken = to.length >= 3 ? board.routes.find(r => (r.hub_icao === source && r.other_icao === to) || (r.hub_icao === to && r.other_icao === source)) : undefined;
  const numTaken = num.length >= 3 ? board.routes.find(r => r.flight_number === num) : undefined;
  const valid = !!source && /^[A-Z0-9]{3,4}$/.test(to) && to !== source && !pairTaken && !numTaken && /^[A-Z][A-Z0-9]{2,7}$/.test(num) && Number.isInteger(t) && t >= board.rules.min_target && t <= board.rules.max_target;
  return <form className="instrument space-y-3 p-4" onSubmit={async e => { e.preventDefault(); if (valid && await onCreate(source, to, num, t)) { setTo(""); setNum(""); } }}>
    <h3 className="flex items-center gap-2 font-semibold"><CalendarClock className="h-4 w-4 text-amber" />New scheduled route</h3>
    {free.length === 0 ? <p className="flex items-start gap-2 text-sm text-muted-foreground"><Info className="mt-0.5 h-4 w-4 shrink-0" />All route slots are in use. Delete a route or open another FBO to start a new one.</p> : <>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <label className="text-xs text-muted-foreground">From (your FBO)
        <Select value={source} onValueChange={setFrom}><SelectTrigger aria-label="From" className="mt-1"><SelectValue /></SelectTrigger>
          <SelectContent>{free.map(h => <SelectItem key={h.icao} value={h.icao}>{h.icao} · {h.base_type === "MAIN" ? "main" : "sat"} {h.used}/{h.slots}</SelectItem>)}</SelectContent></Select></label>
      <label className="text-xs text-muted-foreground">To (ICAO)<Input className="readout mt-1" value={to} maxLength={4} onChange={e => setTo(e.target.value.toUpperCase().trim())} placeholder="BIAR" /></label>
      <label className="text-xs text-muted-foreground">Flight number<Input className="readout mt-1" value={num} maxLength={8} onChange={e => setNum(e.target.value.toUpperCase().trim())} placeholder="SSK101" /></label>
      <label className="text-xs text-muted-foreground">Weekly PAX target<Input className="readout mt-1" inputMode="numeric" value={target} onChange={e => setTarget(e.target.value.replace(/\D/g, ""))} /></label>
    </div>
    {pairTaken && <p role="alert" className="flex items-start gap-2 text-sm text-amber"><Info className="mt-0.5 h-4 w-4 shrink-0" />{pairTaken.flight_number} already flies {pairTaken.hub_icao} ⇄ {pairTaken.other_icao}. A scheduled route counts both directions, so the return leg is already included.</p>}
    {numTaken && !pairTaken && <p role="alert" className="flex items-start gap-2 text-sm text-amber"><Info className="mt-0.5 h-4 w-4 shrink-0" />Flight number {num} is already used by {numTaken.hub_icao} ⇄ {numTaken.other_icao}.</p>}
    <p className="text-xs text-muted-foreground">Uses 1 slot of the first airport. At least {board.rules.min_target} PAX and {board.rules.min_nm} NM. Starts next Monday 00:00 UTC. One route covers both directions (⇄), so each pair and each flight number is used once.</p>
    <div className="flex justify-end"><Button type="submit" disabled={busy || !valid}><Plus className="h-4 w-4" />Publish route</Button></div></>}
  </form>;
}

function TargetDialog({ route, board, busy, onClose, onSave }: { route: ScheduledRoute | null; board: RoutePledgeBoard; busy: boolean; onClose: () => void; onSave: (r: ScheduledRoute, t: number) => void }) {
  const [value, setValue] = useState("");
  const t = Number(value);
  const ok = Number.isInteger(t) && t >= board.rules.min_target && t <= board.rules.max_target;
  return <Dialog open={!!route} onOpenChange={o => { if (!o && !busy) { onClose(); setValue(""); } }}>
    <DialogContent>
      <DialogTitle>Weekly target · {route?.flight_number}</DialogTitle>
      <DialogDescription>{route?.week ? `This week stays at ${route.week.target} PAX. The new target applies from next Monday 00:00 UTC.` : "The route has not started yet: the new target applies from its first week."}</DialogDescription>
      <label className="text-sm">PAX per week ({board.rules.min_target}–{board.rules.max_target})<Input className="readout mt-2" inputMode="numeric" autoFocus placeholder={String(route?.target_next ?? route?.target_pax ?? "")} value={value} onChange={e => setValue(e.target.value.replace(/\D/g, ""))} /></label>
      <div className="flex justify-end gap-3"><Button variant="outline" disabled={busy} onClick={() => { onClose(); setValue(""); }}>Cancel</Button><Button disabled={busy || !ok || !route} onClick={() => { if (route) { onSave(route, t); setValue(""); } }}>Save target</Button></div>
    </DialogContent>
  </Dialog>;
}

const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const fmtDay = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
