// Dispatch 2.0 Route Board helpers (pure, browser-safe).
export const ROUTE_BOARD_SIZE = 30;
export const MAX_NETWORK_SLOTS = 3;

export function utcHourBucket(nowMs: number) { return Math.floor(nowMs / 3_600_000); }
export function msUntilNextUtcHour(nowMs: number) { return 3_600_000 - (nowMs % 3_600_000); }

/** "MM:SS (HH:00 UTC)" countdown to the next board rotation. */
export function boardCountdownLabel(nowMs: number) {
  const left = Math.ceil(msUntilNextUtcHour(nowMs) / 1000);
  const mm = String(Math.floor(left / 60)).padStart(2, "0"), ss = String(left % 60).padStart(2, "0");
  const next = String((new Date(nowMs).getUTCHours() + 1) % 24).padStart(2, "0");
  return `${mm}:${ss} (${next}:00 UTC)`;
}

/** Board block time: 0.4 h ground + distance at 95% of cruise. */
export function boardBlockHours(distanceNm: number, cruiseKts: number) {
  return cruiseKts > 0 ? 0.4 + distanceNm / (cruiseKts * 0.95) : null;
}
export function boardScPerBlockHour(margin: number | null, distanceNm: number, cruiseKts: number) {
  const bh = boardBlockHours(distanceNm, cruiseKts);
  return margin === null || bh === null ? null : margin / bh;
}

type BoardRow = { icao: string; is_fbo: boolean; distance_nm: number; estimated_margin: number | null };
/** Company network (max 3) on top, then real SC/BH descending; unpriced routes last. */
export function sortRouteBoard<T extends BoardRow>(rows: readonly T[], cruiseKts: number): T[] {
  const score = (r: T) => boardScPerBlockHour(r.estimated_margin, r.distance_nm, cruiseKts) ?? Number.NEGATIVE_INFINITY;
  const network = rows.filter(r => r.is_fbo).slice(0, MAX_NETWORK_SLOTS);
  const rest = rows.filter(r => !network.includes(r)).sort((a, b) => score(b) - score(a) || a.icao.localeCompare(b.icao));
  return [...network.sort((a, b) => score(b) - score(a)), ...rest].slice(0, ROUTE_BOARD_SIZE);
}
