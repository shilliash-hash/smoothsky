/**
 * CR-100 (docs/sql/0195): Scheduled routes — a weekly PAX promise on one airport pair.
 * One read (my_route_pledges) is shared by /bases, the Dashboard card, the Debrief and the operations board. No polling:
 * the week changes on Monday 00:00 UTC and the numbers change only after the player's own landing, which invalidates the key
 * (dashboardRefreshKeys). Every rule and every SC is decided in SQL; this file only formats and mirrors the forecast.
 */
import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export type RoutePledgeRules = {
  bonus_pct: number;
  slots_main: number;
  slots_satellite: number;
  min_target: number;
  max_target: number;
  min_nm: number;
  neutral_pct: number;
  rep_base: number;
  rep_step: number;
  rep_streak_cap: number;
  rep_week_cap: number;
  bonus_week_cap_sc: number;
  pay_delay_hours: number;
  max_frozen_weeks: number;
};
export type RouteWeek = {
  target: number;
  frozen: boolean;
  pax: number;
  flights: number;
  revenue: number;
  neutral_floor: number;
  /** Bonus if the week ended now (before the company weekly cap). */
  bonus_now: number;
  can_freeze_now: boolean;
};
export type RouteResult = "MET" | "NEAR" | "MISSED" | "FROZEN" | "VOID";
export type RouteHistory = { week: string; result: RouteResult; pax: number; target: number; rep_delta: number | null; bonus_status: "NONE" | "PENDING" | "PAID"; bonus_sc: number };
export type ScheduledRoute = {
  id: string;
  hub_icao: string;
  other_icao: string;
  flight_number: string;
  distance_nm: number;
  target_pax: number;
  target_next: number | null;
  freeze_next: boolean;
  streak: number;
  stake: number;
  starts_week: string;
  ends_after: string | null;
  created_at: string;
  /** null = the route starts next Monday. */
  week: RouteWeek | null;
  history: RouteHistory[];
};
export type RouteHub = { icao: string; base_type: "MAIN" | "SATELLITE"; slots: number; used: number; closing: boolean };
export type RoutePledgeBoard = {
  enabled: boolean;
  /** false = freelancer or no airline: the feature is not offered. */
  eligible: boolean;
  week_start: string;
  week_end: string;
  rules: RoutePledgeRules;
  hubs: RouteHub[];
  routes: ScheduledRoute[];
  last_week?: { flight_number: string; result: RouteResult; rep_delta: number | null; bonus_status: string; bonus_sc: number }[];
  server_time: number;
};
export type PublicRoute = { flight_number: string; hub_icao: string; other_icao: string; streak: number; since: string; started: boolean; frozen: boolean; ending: boolean };

export const ROUTE_PLEDGES_KEY = ["route-pledges"] as const;
const missingFn = (e: { code?: string; message?: string }) =>
  e.code === "PGRST202" || e.code === "42883" || /could not find the function/i.test(e.message ?? "");

/** null before migration 0195 is on the server: every place that uses it then shows nothing. */
export const routePledgesQuery = queryOptions({
  queryKey: ROUTE_PLEDGES_KEY,
  queryFn: async () => {
    const { data, error } = await supabase.rpc("my_route_pledges" as never);
    if (error) {
      if (missingFn(error)) return null;
      throw new Error(error.message);
    }
    return data as unknown as RoutePledgeBoard;
  },
  staleTime: 10 * 60_000,
  gcTime: 60 * 60_000,
  refetchInterval: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
});

/** Dossier: read only when the dossier opens; routes change at most once a week. */
export const publicRoutesQuery = (icao: string, enabled: boolean) =>
  queryOptions({
    queryKey: ["public-routes", icao],
    enabled,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("company_routes_public" as never, { p_icao: icao } as never);
      if (error) {
        if (missingFn(error)) return [] as PublicRoute[];
        throw new Error(error.message);
      }
      return (data ?? []) as unknown as PublicRoute[];
    },
    staleTime: 60 * 60_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

export async function createRoutePledge(from: string, to: string, flightNumber: string, target: number) {
  const { error } = await supabase.rpc("route_pledge_create" as never, { p_from: from, p_to: to, p_flight_number: flightNumber, p_target: target } as never);
  if (error) throw new Error(error.message);
}
export type RouteAction = "target" | "freeze" | "unfreeze" | "freeze_now" | "delete" | "restore";
export async function updateRoutePledge(id: string, action: RouteAction, target?: number) {
  const { data, error } = await supabase.rpc("route_pledge_update" as never, { p_id: id, p_action: action, p_target: target ?? null } as never);
  if (error) throw new Error(error.message);
  return data as unknown as { ok: boolean; ended?: boolean };
}

/** Your scheduled route between two airports, in either direction (the pair is unique per airline). */
export const routeBetween = (routes: ScheduledRoute[] | undefined, a: string, b: string) =>
  routes?.find(r => (r.hub_icao === a && r.other_icao === b) || (r.hub_icao === b && r.other_icao === a)) ?? null;

/** Mirrors rp_stake(): 0.5 + 0.1 × min(streak, 5). */
export const routeStake = (rules: Pick<RoutePledgeRules, "rep_base" | "rep_step" | "rep_streak_cap">, streak: number) =>
  Math.round((rules.rep_base + rules.rep_step * Math.min(Math.max(streak, 0), rules.rep_streak_cap)) * 100) / 100;

/** Mirrors rp_bonus_calc(): bonus % × revenue × min(1, target / carried); 0 below the target. */
export const routeBonus = (pct: number, target: number, pax: number, revenue: number) =>
  pax >= target && target > 0 && revenue > 0 ? Math.round(pct * revenue * Math.min(1, target / pax) * 100) / 100 : 0;

export type RouteZone = "MET" | "NEAR" | "MISSED" | "FROZEN" | "PENDING";
/** What the week would score if it ended now (mirrors rp_settle_company_week, without the vacation rule and the company cap). */
export function routeForecast(r: ScheduledRoute, rules: RoutePledgeRules): { zone: RouteZone; delta: number; bonus: number; toTarget: number; toNeutral: number } {
  const w = r.week;
  if (!w) return { zone: "PENDING", delta: 0, bonus: 0, toTarget: 0, toNeutral: 0 };
  if (w.frozen) return { zone: "FROZEN", delta: 0, bonus: 0, toTarget: 0, toNeutral: 0 };
  const stake = routeStake(rules, r.streak);
  const toTarget = Math.max(0, w.target - w.pax);
  const toNeutral = Math.max(0, w.neutral_floor - w.pax);
  if (w.pax >= w.target) return { zone: "MET", delta: stake, bonus: routeBonus(rules.bonus_pct, w.target, w.pax, w.revenue), toTarget, toNeutral };
  if (w.pax >= w.neutral_floor) return { zone: "NEAR", delta: 0, bonus: 0, toTarget, toNeutral };
  return { zone: "MISSED", delta: -stake, bonus: 0, toTarget, toNeutral };
}

/** The route this flight counts for (same pair, either direction). Advisory only: SQL decides at dispatch. */
export function routeForPair(board: RoutePledgeBoard | null | undefined, a: string, b: string) {
  if (!board?.enabled || !a || !b || a === b) return null;
  return board.routes.find((r) => (r.hub_icao === a && r.other_icao === b) || (r.hub_icao === b && r.other_icao === a)) ?? null;
}

export type RouteStatus = "ACTIVE" | "STARTS_MONDAY" | "FROZEN_NOW" | "FREEZE_FROM_MONDAY" | "ENDING";
export function routeStatus(r: ScheduledRoute): RouteStatus {
  if (r.ends_after) return "ENDING";
  if (!r.week) return "STARTS_MONDAY";
  if (r.week.frozen) return "FROZEN_NOW";
  if (r.freeze_next) return "FREEZE_FROM_MONDAY";
  return "ACTIVE";
}
export const routeStatusLabel: Record<RouteStatus, string> = {
  ACTIVE: "Active",
  STARTS_MONDAY: "Starts Monday",
  FROZEN_NOW: "Frozen this week",
  FREEZE_FROM_MONDAY: "Freeze from Monday",
  ENDING: "Ends after this week",
};

/** "4d 09h" until Monday 00:00 UTC. */
export function untilWeekEnd(weekEnd: string, now: number) {
  const ms = Math.max(0, Date.parse(weekEnd) - now);
  const d = Math.floor(ms / 86_400_000);
  const h = Math.floor((ms % 86_400_000) / 3_600_000);
  return d > 0 ? `${d}d ${String(h).padStart(2, "0")}h` : `${h}h ${String(Math.floor((ms % 3_600_000) / 60_000)).padStart(2, "0")}m`;
}

export const signedPoints = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)} pt`;
export const pairLabel = (r: Pick<ScheduledRoute, "hub_icao" | "other_icao">) => `${r.hub_icao} ⇄ ${r.other_icao}`;
