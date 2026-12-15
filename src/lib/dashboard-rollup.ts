/**
 * CR-75: pure helpers for the Dashboard. Everything is derived from the 30 daily rows that `companyResultsQuery`
 * already holds (company_daily_results) and from `bases.health`; no request, no SQL.
 * "Net" is the operating result: aircraft purchases and lease deposits are assets, so they never appear here.
 */
export type DayRow = { day: string; net: number; revenue: number; expenses: number };
export type WeekBlock = { label: string; days: number; net: number; revenue: number; expenses: number };

const LABELS = ["−3 w", "−2 w", "−1 w", "last 7 d"];

/** Up to 4 blocks of 7 days ending with the newest row (the oldest days that do not fill a block are dropped). */
export function weeklyRollup(rows: DayRow[]): WeekBlock[] {
  const sorted = [...rows].sort((a, b) => a.day.localeCompare(b.day));
  const blocks: WeekBlock[] = [];
  for (let i = 0; i < 4; i++) {
    const end = sorted.length - i * 7;
    if (end <= 0) break;
    const part = sorted.slice(Math.max(0, end - 7), end);
    blocks.unshift({
      label: LABELS[3 - i] ?? "",
      days: part.length,
      net: part.reduce((n, r) => n + r.net, 0),
      revenue: part.reduce((n, r) => n + r.revenue, 0),
      expenses: part.reduce((n, r) => n + r.expenses, 0),
    });
  }
  return blocks;
}

/** Week-on-week change of the net result in %, null when the previous week was not positive (no meaningful ratio). */
export function weekChangePct(blocks: WeekBlock[]): number | null {
  if (blocks.length < 2) return null;
  const prev = blocks[blocks.length - 2]?.net ?? 0;
  const cur = blocks[blocks.length - 1]?.net ?? 0;
  return prev > 0 ? ((cur - prev) / prev) * 100 : null;
}

/** Running net result with the deepest peak-to-trough fall of that curve. */
export function cumulativeNet(rows: DayRow[]) {
  const sorted = [...rows].sort((a, b) => a.day.localeCompare(b.day));
  let sum = 0, peak = 0, maxDrawdown = 0;
  let troughDay = null as string | null;
  const points = sorted.map((r) => {
    sum += r.net;
    peak = Math.max(peak, sum);
    if (peak - sum > maxDrawdown) { maxDrawdown = peak - sum; troughDay = r.day; }
    return { day: r.day, cum: sum };
  });
  return { points, maxDrawdown, troughDay };
}

export function dayStats(rows: DayRow[]) {
  const best = rows.reduce<DayRow | null>((b, r) => (!b || r.net > b.net ? r : b), null);
  return { best: best && best.net > 0 ? best : null, profitable: rows.filter((r) => r.net > 0).length, total: rows.length };
}

/** Weeks of already-committed obligations (leases, FBOs) that the balance covers. Not a forecast of all costs. */
export function obligationsCovered(balance: number, weeklyObligations: number): number | null {
  if (!(weeklyObligations > 0) || !(balance > 0)) return null;
  return balance / weeklyObligations;
}
