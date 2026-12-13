import { useQuery } from "@tanstack/react-query";
import { Medal } from "lucide-react";
import { useState } from "react";
import { SupporterBadge } from "@/components/game/SupporterBadge";
import { LEAGUE_GROUPS, LEAGUE_META, seasonCountdown, specializationLeaderboardQuery, type GridLeader, type LeagueRow, type LeagueScope, type SpecializationLeague } from "@/lib/specialization-leagues";

/**
 * CR-41 Specialization Leagues. Only the selected league is fetched (lazy, one RPC per tab, 15-min cache).
 * Rows come pre-ranked from SQL (TOP 25 + own position); the client only filters by the search box.
 */
export function SpecializationLeagues({ search, onOpenDossier }: { search: string; onOpenDossier: (icao: string) => void }) {
  const [league, setLeague] = useState<SpecializationLeague>("bush");
  const [scope, setScope] = useState<LeagueScope>("season");
  const { data, isPending, isError, error } = useQuery(specializationLeaderboardQuery(league, scope));
  // CR-64: before docs/sql/0154 the payload has no `season`; then it is simply the all-time ranking.
  const season = scope === "season" ? data?.season : undefined;
  const countdown = seasonCountdown(season?.ends_at);
  const meta = LEAGUE_META[league];
  const q = search.trim().toLowerCase();
  const rows = (data?.rows ?? []).filter(r => !q || `${r.company_name} ${r.icao_code} ${r.home_base_icao}`.toLowerCase().includes(q));
  const me = data?.me ?? null;
  const meOutsideTop = !!me && !(data?.rows ?? []).some(r => r.is_me);
  // CR-41b: generic leader grid; Butter falls back to the CR-41 `tiers` field.
  const grid: GridLeader[] = data?.grid ?? (data?.tiers ?? []).map(t => ({ slot: `T${t.tier}`, company_name: t.company_name, icao_code: t.icao_code, is_supporter: t.is_supporter, value: t.avg_vs, flights: t.flights, is_me: t.is_me }));

  const row = (r: LeagueRow, key: string, pinned = false) => <tr key={key} tabIndex={0} title="Open public dossier" onClick={() => onOpenDossier(r.icao_code)} onKeyDown={e => { if (e.key === "Enter") onOpenDossier(r.icao_code); }} className={`cursor-pointer border-t border-border transition-colors hover:bg-primary/10 ${r.is_me ? "bg-primary/5" : ""} ${pinned ? "border-t-2 border-dashed" : ""}`}>
    <td className="readout p-3 text-lg">{r.rank ?? "—"}</td>
    <td className="p-3"><div className="font-semibold">{r.company_name}</div><div className="mt-1 flex flex-wrap items-center gap-2"><span className="readout text-xs text-primary">{r.icao_code}</span>{r.is_supporter && <SupporterBadge />}{r.is_me && <span className="text-xs text-muted-foreground">Your company</span>}</div></td>
    <td className="p-3"><span className="readout">{r.home_base_icao}</span></td>
    <td className="readout whitespace-nowrap p-3 text-right">{r.rank == null || r.value == null ? "—" : meta.formatValue(Number(r.value))}</td>
    <td className="readout whitespace-nowrap p-3 text-right">{r.rank == null ? "—" : meta.formatSecondary(Number(r.secondary))}</td>
  </tr>;

  return <div className="mt-4">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border border-border bg-panel p-3">
      <div role="tablist" aria-label="Ranking period" className="flex gap-2">
        {([["season", "Season"], ["alltime", "All-time"]] as const).map(([k, label]) => <button key={k} role="tab" aria-selected={scope === k} onClick={() => setScope(k)} className={`readout rounded-sm border px-3 py-1 text-xs uppercase ${scope === k ? "border-primary text-primary" : "border-border text-muted-foreground"}`}>{label}</button>)}
      </div>
      <p className="readout text-xs uppercase text-muted-foreground" aria-live="polite">
        {scope === "alltime" ? "All-time ranking · no reset" : season ? <><span className="text-amber">🏆 {season.name}</span>{countdown ? ` · ${countdown}` : " · runs until Live"}{season.status === "CLOSING" ? " · closing" : ""}{me ? ` · your rank ${me.rank != null ? `#${me.rank}` : "—"}` : ""}</> : "Season ranking"}
      </p>
    </div>
    <div className="space-y-2">
      {LEAGUE_GROUPS.map(g => <div key={g.id} className="flex flex-wrap items-center gap-2" role="tablist" aria-label={`${g.label} leagues`}>
        <span className="readout w-full text-[10px] uppercase text-muted-foreground sm:w-44">{g.label}</span>
        {g.leagues.map(l => <button key={l} role="tab" aria-selected={league === l} onClick={() => setLeague(l)} className={`readout rounded-sm border px-3 py-1 text-xs uppercase ${league === l ? "border-primary text-primary" : "border-border text-muted-foreground"}`}><span aria-hidden="true" className="mr-1">{LEAGUE_META[l].icon}</span>{LEAGUE_META[l].label}</button>)}
      </div>)}
    </div>

    <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
      <div><p className="readout flex items-center gap-2 text-xs uppercase text-amber"><Medal className="h-4 w-4" />{meta.icon} {meta.title}{data ? ` · ${data.total} ranked` : ""}</p><p className="mt-1 max-w-3xl text-xs text-muted-foreground">{meta.rule}</p></div>
      {data?.refreshed_at && <span className="readout text-[10px] uppercase text-muted-foreground">Snapshot {new Date(data.refreshed_at).toISOString().slice(11, 16)} UTC</span>}
    </div>

    {meta.grid && grid.length > 0 && <div className="mt-4 border border-border bg-panel p-3">
      <p className="readout text-xs uppercase text-amber">{meta.grid.icon} {meta.grid.title}</p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {grid.map(t => <button key={t.slot} type="button" onClick={() => onOpenDossier(t.icao_code)} className={`rounded-sm border px-3 py-2 text-left transition-colors hover:bg-primary/10 ${t.is_me ? "border-primary bg-primary/5" : "border-border"}`}>
          <div className="flex items-center justify-between gap-2"><span className="readout text-xs text-primary">{t.slot}</span><span aria-hidden="true">{meta.grid!.icon}</span></div>
          <div className="mt-1 truncate text-sm font-semibold">{t.company_name}</div>
          <div className="readout mt-1 text-xs text-muted-foreground">{meta.grid!.format(Number(t.value), Number(t.flights))}</div>
        </button>)}
      </div>
      <p className="mt-2 text-[11px] text-muted-foreground">{meta.grid.note}</p>
    </div>}

    <div className="mt-4 overflow-x-auto border-y border-border">
      <table className="w-full min-w-[640px] text-left text-sm"><thead className="bg-panel text-muted-foreground"><tr><th className="p-3">Rank</th><th className="p-3">Company</th><th className="p-3">Home base</th><th className="p-3 text-right">{meta.valueLabel}</th><th className="p-3 text-right">{meta.secondaryLabel}</th></tr></thead>
      <tbody>
        {rows.map(r => row(r, r.icao_code))}
        {meOutsideTop && me && !q && row(me, "me", true)}
      </tbody></table>
      {isPending && <p className="py-10 text-center text-muted-foreground">Loading league…</p>}
      {isError && <p className="py-10 text-center text-destructive">{error instanceof Error ? error.message : "League unavailable."}</p>}
      {!isPending && !isError && rows.length === 0 && <p className="py-10 text-center text-muted-foreground">{data?.rows.length ? "No matching companies." : "No ranked companies yet."}</p>}
    </div>
    {scope === "season" && <p className="mt-4 max-w-3xl text-xs leading-relaxed text-muted-foreground">Season rankings reset each season; the top three of every league earn a permanent trophy on their dossier. To keep them fair, only a few flights per route and day count, Smooth Landing needs a minimum number of landings, and a medal needs a minimum number of flights in that league. Rewards are cosmetic only.</p>}
    <p className="mt-4 max-w-3xl text-xs leading-relaxed text-muted-foreground">Leagues count completed ACARS flights of airline companies only; web test flights do not count and ferry flights count only for Smooth Landing. Co-op legs need a settled payout; contracts count only when delivered on time. Rankings refresh at most every 15 minutes and show the top 25 plus your own position.</p>
  </div>;
}
