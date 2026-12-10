import { GRADE_META, formatVs, gradeShares, type AircraftHistory as History } from "@/lib/career";

const utcDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString("en-GB", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" }) : "—";
const hm = (minutes: number) => `${Math.floor(minutes / 60)}:${String(Math.round(minutes % 60)).padStart(2, "0")}`;

/**
 * docs/sql/0128: airframe logbook inside the aircraft details modal.
 * Data comes from aircraft_finance.history (already loaded by the modal): no extra query.
 * "Since new" covers the whole airframe anonymously; the list and grades show this airline's flights only.
 */
export function AircraftHistory({ history }: { history: History }) {
  const { since_new: all, in_fleet: mine, recent } = history;
  const shares = gradeShares(history.grades);
  return <section aria-label="Airframe logbook" className="space-y-3 border-t border-border pt-4">
    <p className="readout text-xs uppercase text-amber">Airframe logbook</p>
    <dl className="readout grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
      <dt className="col-span-2 text-muted-foreground">Since new · all operators</dt>
      <dt>Airframe hours</dt><dd className="text-right">{Number(all.hours).toLocaleString("en-US", { maximumFractionDigits: 1 })} h</dd>
      <dt>Landings (ACARS)</dt><dd className="text-right">{all.landings} ({all.acars_landings})</dd>
      <dt>Best / average touchdown</dt><dd className="text-right">{formatVs(all.best_vs)} / {formatVs(all.avg_vs)}</dd>
      <dt>Countries visited</dt><dd className="text-right">{all.countries}</dd>
      <dt className="col-span-2 mt-2 text-muted-foreground">In your fleet{mine.since ? ` · since ${utcDate(mine.since)}` : ""}</dt>
      <dt>Flights · hours</dt><dd className="text-right">{mine.flights} · {Number(mine.hours).toFixed(1)} h</dd>
      <dt>Distance</dt><dd className="text-right">{Number(mine.distance_nm).toLocaleString("en-US")} NM</dd>
      <dt>Best / average touchdown</dt><dd className="text-right">{formatVs(mine.best_vs)} / {formatVs(mine.avg_vs)}</dd>
    </dl>
    {shares.length > 0 && <div className="space-y-1">
      <div className="flex h-1.5 w-full overflow-hidden rounded-sm bg-panel" role="img" aria-label={shares.map(s => `${GRADE_META[s.grade].label} ${s.count}`).join(", ")}>
        {shares.filter(s => s.count > 0).map(s => <span key={s.grade} className={GRADE_META[s.grade].bar} style={{ width: `${Math.max(s.pct, 2)}%` }} />)}
      </div>
      <p className="readout flex flex-wrap gap-x-3 text-[11px]">{shares.map(s => <span key={s.grade} className={GRADE_META[s.grade].text}>{GRADE_META[s.grade].icon} {GRADE_META[s.grade].label} {s.count}</span>)}</p>
    </div>}
    {recent.length > 0 ? <ul className="readout divide-y divide-border text-xs">
      {recent.map((r, i) => <li key={`${r.completed_at}-${i}`} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-1.5">
        <span className="min-w-0">{r.flight_number ?? "—"} · {r.origin} → {r.destination}</span>
        <span className="text-muted-foreground">{utcDate(r.completed_at)} · {hm(Number(r.minutes))} · {Number(r.distance_nm).toLocaleString("en-US")} NM</span>
        <span className={r.grade ? GRADE_META[r.grade].text : "text-muted-foreground"}>{r.grade ? `${GRADE_META[r.grade].icon} ${formatVs(r.landing_vs)}` : "no ACARS touchdown"}</span>
      </li>)}
    </ul> : <p className="text-xs text-muted-foreground">No completed flights in your fleet yet.</p>}
  </section>;
}
