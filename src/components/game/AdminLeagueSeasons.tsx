import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { LEAGUE_META, type SpecializationLeague } from "@/lib/specialization-leagues";
import {
  closeBetaSeason, excludeFromLeague, fetchLeagueSeasonsOverview, finalizeSeason, holdHoursLeft, isUuid, leagueSeasonsAdminKey,
  revokeExclusion, revokeTrophy, revokeVoid, voidFlight, type AdminBoardRow, type AdminSeason,
} from "@/lib/league-seasons";

/**
 * CR-64: Admin → Seasons. Mounted only while the tab is open; one read (≈ 12 seasons + TOP-5 per league of the running seasons),
 * staleTime 60 s, no polling, no refetch on focus. Every write is an admin RPC with a reason; trophies are never deleted.
 */
type Pending =
  | { kind: "exclude"; season: string; row: AdminBoardRow }
  | { kind: "void" }
  | { kind: "revoke-trophy"; id: number; label: string }
  | { kind: "finalize"; season: AdminSeason }
  | { kind: "close-beta" };

const fmtDate = (v: string | null) => (v ? new Date(v).toISOString().slice(0, 16).replace("T", " ") + "Z" : "—");

export function AdminLeagueSeasons() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: leagueSeasonsAdminKey, queryFn: fetchLeagueSeasonsOverview, staleTime: 60_000, refetchOnWindowFocus: false, refetchInterval: false });
  const [pending, setPending] = useState<Pending | null>(null);
  const [reason, setReason] = useState("");
  const [flightId, setFlightId] = useState("");
  const [allLeagues, setAllLeagues] = useState(false);
  const [liveAt, setLiveAt] = useState("");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const d = q.data;

  const done = async (msg: string) => { toast.success(msg); setPending(null); setReason(""); setTyped(""); setAllLeagues(false); await qc.invalidateQueries({ queryKey: leagueSeasonsAdminKey }); await qc.invalidateQueries({ queryKey: ["specialization-leaderboard"] }); };
  async function run(fn: () => Promise<unknown>, msg: string) {
    if (busy) return;
    setBusy(true);
    try { await fn(); await done(msg); } catch (e) { toast.error(e instanceof Error ? e.message : "Action failed"); } finally { setBusy(false); }
  }

  const needsReason = pending?.kind === "exclude" || pending?.kind === "void" || pending?.kind === "revoke-trophy";
  const needsTyped = pending?.kind === "finalize" ? "FINALIZE" : pending?.kind === "close-beta" ? "CLOSE BETA" : null;
  const canConfirm = !busy && (!needsReason || reason.trim().length > 0) && (!needsTyped || typed === needsTyped)
    && (pending?.kind !== "void" || isUuid(flightId));

  function confirm() {
    if (!pending || !canConfirm) return;
    switch (pending.kind) {
      case "exclude": return void run(() => excludeFromLeague(pending.season, pending.row.company_id, allLeagues ? null : pending.row.league, reason.trim()), `${pending.row.company_name} excluded`);
      case "void": return void run(() => voidFlight(flightId.trim(), reason.trim()), "Flight voided in the leagues");
      case "revoke-trophy": return void run(() => revokeTrophy(pending.id, reason.trim()), "Trophy revoked");
      case "finalize": return void run(() => finalizeSeason(pending.season.id), `${pending.season.name} finalised`);
      case "close-beta": return void run(() => closeBetaSeason(liveAt ? new Date(liveAt).toISOString() : null), "Beta Season closed — first Live season opened");
    }
  }

  if (q.error) return <p className="mt-4 text-sm text-amber">League seasons appear after migration 0154 is deployed.</p>;
  if (q.isPending || !d) return <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading seasons…</p>;
  const beta = d.seasons.find(s => s.code === "BETA");
  const hold = 48; // display hint only; the server uses economy_config.league_season_finalize_hours

  return <div className="space-y-8">
    <section>
      <h2 className="text-xl font-semibold">League seasons</h2>
      <p className="mt-1 text-sm text-muted-foreground">Seasons are opened and closed automatically. Rewards are cosmetic. Void exploits <em>before</em> a season is finalised — trophies are frozen afterwards (they can only be revoked).</p>
      <div className="mt-3 divide-y divide-border border-y border-border">
        {d.seasons.map(s => <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
          <div><span className="readout text-primary">{s.code}</span> <span className="font-semibold">{s.name}</span>
            <span className="readout ml-2 text-xs text-muted-foreground">{fmtDate(s.starts_at)} → {s.ends_at ? fmtDate(s.ends_at) : "no end date"} · {s.status}{s.status === "CLOSED" ? ` · ${s.trophies} trophies` : ""}{s.status === "CLOSING" ? ` · trophies in ≤ ${holdHoursLeft(s.ends_at, hold) ?? "?"} h` : ""}</span></div>
          <div className="flex gap-2">
            {s.status === "OPEN" && s.code === "BETA" && <Button size="sm" variant="destructive" onClick={() => { setTyped(""); setLiveAt(""); setPending({ kind: "close-beta" }); }}>Close Beta Season (Live starts)</Button>}
            {s.status === "CLOSING" && <Button size="sm" variant="outline" onClick={() => { setTyped(""); setPending({ kind: "finalize", season: s }); }}>Finalise now</Button>}
          </div>
        </div>)}
      </div>
      {beta?.status === "OPEN" && <p className="mt-2 text-xs text-muted-foreground">Closing the Beta Season ends it now (or at the chosen time), opens the first Live season and, after the hold, hands out the Beta Season trophies and the Beta Pilot badge.</p>}
    </section>

    {d.boards.map(b => {
      const byLeague = new Map<SpecializationLeague, AdminBoardRow[]>();
      b.rows.forEach(r => byLeague.set(r.league, [...(byLeague.get(r.league) ?? []), r]));
      return <section key={b.season_id}>
        <h3 className="readout text-xs uppercase text-amber">Top 5 per league · {b.code} · {b.status}</h3>
        <div className="mt-2 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {[...byLeague.entries()].map(([lg, rows]) => <div key={lg} className="border border-border bg-panel p-2">
            <p className="readout text-xs uppercase text-muted-foreground">{LEAGUE_META[lg]?.icon} {LEAGUE_META[lg]?.title ?? lg}</p>
            <ul className="mt-1 space-y-1">
              {rows.map(r => <li key={r.company_id} className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0 truncate"><span className="readout mr-1 text-muted-foreground">#{r.rank}</span>{r.company_name} <span className="readout text-xs text-primary">{r.icao_code}</span> <span className="readout text-xs text-muted-foreground">{Number(r.value).toLocaleString("en-US")} · {r.flights} fl.</span></span>
                <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => { setReason(""); setAllLeagues(false); setPending({ kind: "exclude", season: b.season_id, row: r }); }}>Exclude</Button>
              </li>)}
            </ul>
          </div>)}
          {byLeague.size === 0 && <p className="text-sm text-muted-foreground">No ranked companies yet.</p>}
        </div>
      </section>;
    })}

    <section>
      <h3 className="readout text-xs uppercase text-amber">Exclusions (running seasons)</h3>
      {d.exclusions.length === 0 ? <p className="mt-1 text-sm text-muted-foreground">None.</p> : <ul className="mt-2 divide-y divide-border border-y border-border">
        {d.exclusions.map(x => <li key={x.id} className="flex items-center justify-between gap-2 py-1.5 text-sm">
          <span><strong>{x.company_name}</strong> · {x.league ? LEAGUE_META[x.league]?.title : "all leagues"} · <span className="text-muted-foreground">{x.reason}</span></span>
          <Button size="sm" variant="outline" onClick={() => void run(() => revokeExclusion(x.id), "Exclusion revoked")}>Revoke</Button>
        </li>)}
      </ul>}
    </section>

    <section>
      <h3 className="readout text-xs uppercase text-amber">Voided flights</h3>
      <p className="mt-1 text-xs text-muted-foreground">A voided flight leaves every league ranking (season and all-time). PIREP clawbacks void automatically. Does not move money.</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Input className="max-w-sm" placeholder="Flight ID (uuid)" value={flightId} onChange={e => setFlightId(e.target.value)} aria-label="Flight ID" />
        <Button size="sm" variant="outline" disabled={!isUuid(flightId)} onClick={() => { setReason(""); setPending({ kind: "void" }); }}>Void flight…</Button>
      </div>
      {d.voids.length > 0 && <ul className="mt-2 divide-y divide-border border-y border-border">
        {d.voids.map(v => <li key={v.flight_id} className="flex items-center justify-between gap-2 py-1.5 text-sm">
          <span><span className="readout text-primary">{v.flight_number ?? v.flight_id.slice(0, 8)}</span> · {v.source} · <span className="text-muted-foreground">{v.reason ?? "—"}</span></span>
          <Button size="sm" variant="outline" onClick={() => void run(() => revokeVoid(v.flight_id), "Void revoked")}>Restore</Button>
        </li>)}
      </ul>}
    </section>

    <section>
      <h3 className="readout text-xs uppercase text-amber">Trophies (latest 60)</h3>
      {d.trophies.length === 0 ? <p className="mt-1 text-sm text-muted-foreground">No trophies yet.</p> : <ul className="mt-2 divide-y divide-border border-y border-border">
        {d.trophies.map(t => <li key={t.id} className={`flex items-center justify-between gap-2 py-1.5 text-sm ${t.revoked_at ? "opacity-50 line-through" : ""}`}>
          <span>{["", "🥇", "🥈", "🥉"][t.place]} {LEAGUE_META[t.league]?.title ?? t.league} · {t.season} · {t.company_name} <span className="readout text-xs text-primary">{t.icao_code}</span></span>
          {!t.revoked_at && <Button size="sm" variant="outline" onClick={() => { setReason(""); setPending({ kind: "revoke-trophy", id: t.id, label: `${t.company_name} · ${LEAGUE_META[t.league]?.title ?? t.league} · ${t.season}` }); }}>Revoke</Button>}
        </li>)}
      </ul>}
    </section>

    <Dialog open={pending !== null} onOpenChange={o => { if (!o && !busy) setPending(null); }}>
      <DialogContent>
        {pending && <>
          <DialogTitle>{pending.kind === "exclude" ? `Exclude ${pending.row.company_name}` : pending.kind === "void" ? "Void flight in the leagues" : pending.kind === "revoke-trophy" ? "Revoke trophy" : pending.kind === "finalize" ? `Finalise ${pending.season.name}` : "Close the Beta Season"}</DialogTitle>
          <DialogDescription>
            {pending.kind === "exclude" && "Removes the company from the season ranking now (this league or all leagues). Reversible until the season is finalised."}
            {pending.kind === "void" && "The flight stops counting in every league ranking. Reversible with Restore. No money moves."}
            {pending.kind === "revoke-trophy" && `${pending.label}. The trophy stays in the history, flagged as revoked, and disappears from the dossier. Other places do not move up.`}
            {pending.kind === "finalize" && "Skips the remaining hold: the final ranking is computed now and the TOP-3 trophies are handed out. Cannot be undone."}
            {pending.kind === "close-beta" && "Ends the Beta Season, opens the first Live season and starts the hold before trophies and Beta Pilot badges are handed out. Leave the date empty for now."}
          </DialogDescription>
          {pending.kind === "close-beta" && <Input type="datetime-local" aria-label="Live start (optional, not in the future)" value={liveAt} onChange={e => setLiveAt(e.target.value)} />}
          {pending.kind === "exclude" && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={allLeagues} onChange={e => setAllLeagues(e.target.checked)} /> All leagues of this season (otherwise only {LEAGUE_META[pending.row.league]?.title})</label>}
          {needsReason && <Input aria-label="Reason (required)" maxLength={300} placeholder="Reason (required, stored in the audit trail)" value={reason} onChange={e => setReason(e.target.value)} />}
          {needsTyped && <Input aria-label={`Type ${needsTyped}`} placeholder={`Type ${needsTyped} to confirm`} value={typed} onChange={e => setTyped(e.target.value)} />}
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setPending(null)}>Cancel</Button>
            <Button variant={pending.kind === "close-beta" || pending.kind === "finalize" ? "destructive" : "default"} disabled={!canConfirm} onClick={confirm}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}Confirm</Button>
          </div>
        </>}
      </DialogContent>
    </Dialog>
  </div>;
}
