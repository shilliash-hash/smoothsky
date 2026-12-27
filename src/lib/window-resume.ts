import type { Query } from "@tanstack/react-query";
import { dashboardRefreshKeys } from "./dashboard-operations";

/**
 * CR-119: what a return to the window (alt-tab from the simulator, reconnect) may refetch.
 * Every query keeps its own staleTime; the exceptions below cover data that changes when the player's flight lands.
 */
export const RESUME_MIN_AGE_MS = 30_000;
export const RESUME_LIVE_MIN_AGE_MS = 10_000;
export const RESUME_LANDING_MIN_AGE_MS = 2 * 60_000;

/** Small flight status reads. The dispatch gate has staleTime Infinity, so it must be named here. */
const LIVE_KEYS = new Set<unknown>(["dispatch-active-flight", "operational-board", "active-flight-details", "divert-quote"]);

/** Data settled by a landing: the Dashboard list plus the same kind of data on other pages. */
const LANDING_KEYS = new Set<unknown>([
  ...dashboardRefreshKeys("").map(key => key[0]),
  "financial-report", "pilot-ops", "coop-my",
]);

/** Shared offers another player can take first: re-read on every return (at most once per RESUME_MIN_AGE_MS). */
const SHARED_OFFER_KEYS = new Set<unknown>(["missions", "coop-board", "special-ops-board", "used-market", "stake-market"]);

/** `boardActive`: the Dashboard board is mounted and refreshes landing data itself once a flight changes status. */
export function shouldRefetchOnResume(query: Query, now: number, boardActive: boolean): boolean {
  const { data, dataUpdatedAt, isInvalidated, status } = query.state;
  if (data === undefined || status === "error" || isInvalidated) return true;
  const age = now - dataUpdatedAt;
  const key = query.queryKey[0];
  if (LIVE_KEYS.has(key)) return age >= RESUME_LIVE_MIN_AGE_MS;
  if (age < RESUME_MIN_AGE_MS) return false;
  if (SHARED_OFFER_KEYS.has(key)) return true;
  if (!boardActive && LANDING_KEYS.has(key) && age >= RESUME_LANDING_MIN_AGE_MS) return true;
  return query.isStale();
}

/**
 * Supabase repeats SIGNED_IN for the same user on every return to the tab and broadcasts it to the other open tabs.
 * Only a real change of account (or edited user data) makes the cache outdated.
 * `previousUserId` is undefined until the first auth event.
 */
export function authCacheAction(event: string, previousUserId: string | null | undefined, userId: string | null): "clear" | "invalidate" | "none" {
  if (event === "SIGNED_OUT") return "clear";
  if (event === "USER_UPDATED") return "invalidate";
  if (event === "SIGNED_IN" && previousUserId !== userId) return "invalidate";
  return "none";
}
