/** CR-40: client-side sorting and re-ranking of already-fetched leaderboard rows. */
export type LeaderboardSortKey = "net_worth" | "flight_count" | "flight_hours" | "passengers" | "company_name" | "home_base_icao";
export type SortDir = "asc" | "desc";
export const DEFAULT_SORT: { key: LeaderboardSortKey; dir: SortDir } = { key: "net_worth", dir: "desc" };
const TEXT_KEYS = new Set<LeaderboardSortKey>(["company_name", "home_base_icao"]);

export function nextSort(current: { key: LeaderboardSortKey; dir: SortDir }, key: LeaderboardSortKey): { key: LeaderboardSortKey; dir: SortDir } {
  if (current.key !== key) return { key, dir: TEXT_KEYS.has(key) ? "asc" : "desc" };
  return { key, dir: current.dir === "desc" ? "asc" : "desc" };
}
export function sortLeaderboard<T extends Record<LeaderboardSortKey, unknown>>(rows: readonly T[], sort: { key: LeaderboardSortKey; dir: SortDir }): T[] {
  const mul = sort.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const av = a[sort.key], bv = b[sort.key];
    const c = TEXT_KEYS.has(sort.key) ? String(av ?? "").localeCompare(String(bv ?? "")) : (Number(av) || 0) - (Number(bv) || 0);
    return c * mul;
  });
}
/** Weekly movement only reflects the stored net-worth ranking. */
export function showsWeeklyMovement(sort: { key: LeaderboardSortKey; dir: SortDir }): boolean {
  return sort.key === "net_worth" && sort.dir === "desc";
}
