/**
 * CR-64 (docs/sql/0154): Admin read/write helpers for league seasons. Formatting + RPC calls only —
 * rankings, trophies and exclusions are decided in SQL (SECURITY DEFINER, is_admin()).
 */
import { supabase } from "@/integrations/supabase/client";
import type { SpecializationLeague } from "./specialization-leagues";

export type AdminSeason = { id: string; code: string; name: string; starts_at: string; ends_at: string | null; status: "OPEN" | "CLOSING" | "CLOSED"; refreshed_at: string | null; trophies: number };
export type AdminBoardRow = { league: SpecializationLeague; rank: number; company_id: string; company_name: string; icao_code: string; value: number; secondary: number; flights: number };
export type AdminBoard = { season_id: string; code: string; status: "OPEN" | "CLOSING"; rows: AdminBoardRow[] };
export type AdminExclusion = { id: number; season_id: string; company_id: string; company_name: string; league: SpecializationLeague | null; reason: string; created_at: string };
export type AdminVoid = { flight_id: string; flight_number: string | null; source: "CLAWBACK" | "ADMIN"; reason: string | null; created_at: string };
export type AdminTrophy = { id: number; season: string; league: SpecializationLeague; place: number; company_name: string; icao_code: string | null; awarded_at: string; revoked_at: string | null };
export type AdminLeagueOverview = { now: string; seasons: AdminSeason[]; boards: AdminBoard[]; exclusions: AdminExclusion[]; voids: AdminVoid[]; trophies: AdminTrophy[] };

export const leagueSeasonsAdminKey = ["admin-league-seasons"] as const;

export async function fetchLeagueSeasonsOverview(): Promise<AdminLeagueOverview> {
  const r = await supabase.rpc("admin_league_season_overview" as never);
  if (r.error) throw r.error;
  return r.data as unknown as AdminLeagueOverview;
}

async function call(fn: string, args?: Record<string, unknown>) {
  const r = await supabase.rpc(fn as never, (args ?? {}) as never);
  if (r.error) throw r.error;
  return r.data as unknown;
}

export const excludeFromLeague = (season: string, company: string, league: SpecializationLeague | null, reason: string) =>
  call("admin_league_exclude", { p_season: season, p_company: company, p_league: league, p_reason: reason });
export const revokeExclusion = (id: number) => call("admin_league_exclude_revoke", { p_id: id });
export const voidFlight = (flight: string, reason: string) => call("admin_league_void_flight", { p_flight: flight, p_reason: reason });
export const revokeVoid = (flight: string) => call("admin_league_void_revoke", { p_flight: flight });
export const revokeTrophy = (id: number, reason: string) => call("admin_trophy_revoke", { p_id: id, p_reason: reason });
export const finalizeSeason = (season: string) => call("admin_league_season_finalize", { p_season: season, p_confirm: "FINALIZE" });
export const closeBetaSeason = (liveAt: string | null) => call("admin_close_beta_season", { p_live_at: liveAt, p_confirm: "CLOSE BETA" });

export const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v.trim());

/** Hours left in the 48 h hold (or whatever the config says) before a CLOSING season is finalised; null if unknown. */
export function holdHoursLeft(endsAt: string | null, holdHours: number, now: number = Date.now()): number | null {
  if (!endsAt) return null;
  const left = (new Date(endsAt).getTime() + holdHours * 3_600_000 - now) / 3_600_000;
  return Number.isFinite(left) ? Math.max(0, Math.ceil(left)) : null;
}
