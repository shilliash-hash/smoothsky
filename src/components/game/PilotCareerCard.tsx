import { useQuery } from "@tanstack/react-query";
import { Award } from "lucide-react";
import { GRADE_META, formatVs, gradeShares, pilotCareerQuery } from "@/lib/career";

/**
 * docs/sql/0128: the signed-in pilot's own flying record (every airline flown for, freelance included).
 * One ~0.4 KB request per /profile visit, cached 30 min, no polling or focus refetch.
 * Hours and flights include every settled flight; touchdowns, grades, countries and records are ACARS only.
 */
export function PilotCareerCard() {
  const { data: c, isPending, error } = useQuery(pilotCareerQuery);
  const shares = gradeShares(c?.grades);
  return <section aria-label="Pilot career" className="instrument p-5">
    <p className="flex items-center gap-2 text-xs uppercase text-muted-foreground"><Award className="h-4 w-4" /> Pilot career</p>
    {isPending && <p className="mt-3 text-sm text-muted-foreground">Loading flight record…</p>}
    {error && <p role="alert" className="mt-3 text-sm text-destructive">Flight record unavailable</p>}
    {c && c.flights === 0 && <p className="mt-3 text-sm text-muted-foreground">No completed flights yet. Your record starts with the first settled flight.</p>}
    {c && c.flights > 0 && <>
      <dl className="readout mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div><dt className="text-[11px] uppercase text-muted-foreground">Block hours</dt><dd className="text-xl">{Number(c.hours).toLocaleString("en-US", { maximumFractionDigits: 1 })}</dd></div>
        <div><dt className="text-[11px] uppercase text-muted-foreground">Flights (ACARS)</dt><dd className="text-xl">{c.flights} <span className="text-sm text-muted-foreground">({c.acars_flights})</span></dd></div>
        <div><dt className="text-[11px] uppercase text-muted-foreground">Countries · airports</dt><dd className="text-xl">{c.countries} · {c.airports}</dd></div>
        <div><dt className="text-[11px] uppercase text-muted-foreground">Distance</dt><dd className="text-xl">{Number(c.distance_nm).toLocaleString("en-US")} <span className="text-sm">NM</span></dd></div>
      </dl>
      <dl className="readout mt-4 grid gap-x-4 gap-y-1 border-t border-border pt-3 text-xs sm:grid-cols-2">
        <div className="flex justify-between gap-3"><dt>Average touchdown</dt><dd>{formatVs(c.avg_vs)}</dd></div>
        <div className="flex justify-between gap-3"><dt>Best touchdown</dt><dd className="text-amber">{c.best_vs !== null ? `🧈 ${formatVs(c.best_vs)}` : "—"}</dd></div>
        <div className="flex justify-between gap-3"><dt>Favourite type</dt><dd className="truncate">{c.favourite_type ? `${c.favourite_type.name} · ${Number(c.favourite_type.hours).toFixed(1)} h` : "—"}</dd></div>
        <div className="flex justify-between gap-3"><dt>Longest ACARS leg</dt><dd>{c.longest_leg ? `${c.longest_leg.origin} → ${c.longest_leg.destination} · ${Number(c.longest_leg.distance_nm).toLocaleString("en-US")} NM` : "—"}</dd></div>
        {c.last && <div className="flex justify-between gap-3 sm:col-span-2"><dt>Last landing</dt><dd className={c.last.grade ? GRADE_META[c.last.grade].text : "text-muted-foreground"}>{c.last.flight_number ?? "—"} {c.last.destination} · {c.last.grade ? `${GRADE_META[c.last.grade].icon} ${GRADE_META[c.last.grade].label} ${formatVs(c.last.landing_vs)}` : "no ACARS touchdown"}</dd></div>}
      </dl>
      {shares.length > 0 && <div className="mt-3 space-y-1">
        <div className="flex h-1.5 w-full overflow-hidden rounded-sm bg-panel" role="img" aria-label={shares.map(s => `${GRADE_META[s.grade].label} ${s.count}`).join(", ")}>
          {shares.filter(s => s.count > 0).map(s => <span key={s.grade} className={GRADE_META[s.grade].bar} style={{ width: `${Math.max(s.pct, 2)}%` }} />)}
        </div>
        <p className="readout flex flex-wrap gap-x-3 text-[11px]">{shares.map(s => <span key={s.grade} className={GRADE_META[s.grade].text}>{GRADE_META[s.grade].icon} {GRADE_META[s.grade].label} {s.count} ({s.pct}%)</span>)}</p>
      </div>}
      <p className="mt-3 text-[11px] text-muted-foreground">Touchdown grades, countries and records count ACARS flights only. Readings under 5 fpm are ignored.</p>
    </>}
  </section>;
}
