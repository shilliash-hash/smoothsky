import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { SpecializationLeaderboard } from "./specialization-leagues";

export const getLeaderboard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const rows = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await context.supabase.rpc("get_public_leaderboard").range(offset, offset + 999);
      if (error) throw new Error(error.message);
      rows.push(...(data ?? []));
      if ((data?.length ?? 0) < 1000) break;
    }
    return rows;
  });
export const getPublicCompanyProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { icao: string }) => ({ icao: String(d.icao).slice(0, 8) }))
  .handler(async ({ context, data }) => {
    const { data: row, error } = await context.supabase.rpc("get_public_company_profile", { p_icao_code: data.icao });
    if (error) throw new Error(error.message);
    return row as unknown as PublicCompanyProfile | null;
  });

type Pt = { icao: string; name: string; lat: number; lon: number };
export type PublicCompanyProfile = {
  name: string; icao_code: string; is_supporter: boolean; owner: string; is_me: boolean; hub: Pt;
  bases: (Pt & { base_type: string; fuel: boolean; handling: boolean; maintenance: boolean; warehouse?: boolean })[];
  fleet: { registration: string; model: string; ownership: string; status: string; location: string; flight: { origin: string; destination: string; status: string } | null }[];
  /** docs/sql/0128: TOP-3 placements from the CR-41 snapshot (read only, never triggers a refresh). Absent before 0128. */
  league_badges?: { league: string; rank: number }[];
  butter_tiers?: number[];
  leagues_as_of?: string | null;
  /** docs/sql/0154 (CR-64): TOP-3 season trophies, newest first, at most 50, revoked ones excluded. Absent before 0154. */
  season_trophies?: { season: string; season_name: string; league: string; place: number }[];
  /** docs/sql/0174 (CR-81): alliance name + tag once alliances are open to everyone; null/absent otherwise. */
  alliance?: { name: string; tag: string } | null;
  /** docs/sql/0154: "Beta Pilot" badge of the CEO. */
  beta_pilot?: boolean;
  /** docs/sql/0133: Airlift badges (participant / Pioneer top 3), newest first, at most 12. Absent before 0133. */
  airlift_badges?: { kind: "PARTICIPANT" | "PIONEER"; rank: number | null; title: string; date: string }[];
  /** docs/sql/0139 (CR-55): public score + band + area bands only (no component numbers). Absent before 0139. */
  reputation?: import("@/lib/reputation").PublicReputation;
  flights: { flight_number: string | null; origin: string; destination: string; olat: number; olon: number; dlat: number; dlon: number; distance_nm: number; registration: string; model: string; pax: number; cargo_kg: number; seats: number; minutes: number; status: string; date: string }[];
};

// CR-41: one league per call (TOP 25 + own position). Never fetch all eight at once.
const LEAGUE_KEYS = ["bush", "globetrotter", "ga", "bizjet", "regional", "longhaul", "cargo", "butter", "freighters", "contracts", "coop"] as const;
export const getSpecializationLeaderboard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { league: string; scope?: string }) => {
    const league = String(d?.league ?? "");
    if (!(LEAGUE_KEYS as readonly string[]).includes(league)) throw new Error("Unknown league");
    return { league: league as (typeof LEAGUE_KEYS)[number], scope: d?.scope === "alltime" ? ("alltime" as const) : ("season" as const) };
  })
  .handler(async ({ context, data }) => {
    // CR-64: p_scope is sent only for all-time; the SQL default is the season, so this also works before 0154 is run.
    const args = data.scope === "alltime" ? { p_league: data.league, p_scope: "alltime" } : { p_league: data.league };
    const { data: payload, error } = await context.supabase.rpc("get_specialization_leaderboard" as never, args as never);
    if (error) throw new Error(error.message);
    return payload as unknown as SpecializationLeaderboard;
  });
