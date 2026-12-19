import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/**
 * CR-55 Airline reputation (docs/sql/0139). Ratings, multipliers and bands are computed in SQL only;
 * this file formats them. Quotes carry `reputation` (frozen at dispatch), the Dossier carries bands.
 */
export type ReputationBand = "POOR" | "FAIR" | "GOOD" | "EXCELLENT" | "ELITE";

export type QuoteReputation = {
  score: number; m: number; applied: boolean; excluded: "DISABLED" | "MISSION" | null;
  fare_mult: number; load_mult: number; cargo_rate_mult: number; cargo_load_mult: number;
};

export type PublicReputation = {
  score: number; band: ReputationBand; rated_flights: number; provisional: boolean;
  areas: { landing: ReputationBand; punctuality: ReputationBand; reliability: ReputationBand; maintenance: ReputationBand };
};

/** Mirror of SQL reputation_band(): display only. */
export function reputationBand(score: number): ReputationBand {
  if (score < 35) return "POOR";
  if (score < 55) return "FAIR";
  if (score < 70) return "GOOD";
  if (score < 85) return "EXCELLENT";
  return "ELITE";
}

export const bandLabel: Record<ReputationBand, string> = { POOR: "Poor", FAIR: "Fair", GOOD: "Good", EXCELLENT: "Excellent", ELITE: "Elite" };
export const bandTone: Record<ReputationBand, string> = {
  POOR: "border-destructive/50 bg-destructive/10 text-destructive",
  FAIR: "border-amber/50 bg-amber/10 text-amber",
  GOOD: "border-primary/40 bg-primary/10 text-primary",
  EXCELLENT: "border-primary/60 bg-primary/15 text-primary",
  ELITE: "border-success/60 bg-success/10 text-success",
};
export const areaLabel = { landing: "Landings", punctuality: "Punctuality", reliability: "Reliability", maintenance: "Maintenance" } as const;

/** "+2.5%" / "−1.0%" / "±0%" from a multiplier. */
export function multiplierLabel(mult: number) {
  const pct = Math.round((Number(mult) - 1) * 1000) / 10;
  if (pct === 0) return "±0%";
  return `${pct > 0 ? "+" : "−"}${Math.abs(pct).toFixed(1)}%`;
}

export const eventKindLabel: Record<string, string> = {
  FLIGHT: "Rated flight", WEB: "Not rated (no simulator evidence)", ABANDON: "Abandoned divert",
  CANCEL_AIRBORNE: "Cancelled after departure", INVALIDATED: "Invalidated by ACARS checks", STALE: "Auto-cancelled (no ACARS signal)",
  NO_SHOW: "Auto-cancelled (not departed)", CANCEL_GROUND: "Cancelled before departure (neutral)", ADMIN: "Administrative cancellation (neutral)",
};
export const eventNoteLabel: Record<string, string> = {
  SHORT: "Short hop: can lower but not raise the rating", DAILY_CAP: "Daily cap of rating-raising flights reached",
  FREELANCER_OFF: "Freelancer flights do not affect the rating", EARLY: "Punctuality not rated (arrived far ahead of plan)",
  DIVERT: "Punctuality not rated after a divert",
  WEATHER: "Punctuality not rated: landed in real bad weather (METAR match)",
  PILOT_OFF: "Pilot flight: the owner has not enabled this pilot's influence on the rating",
  NOT_MEMBER: "Pilot left or was dismissed after dispatch: not rated",
};

export type CompanyReputationRow = {
  score: number; c_landing: number; c_punctuality: number; c_reliability: number; c_mx: number; counted_flights: number; last_event_at: string | null;
};

/** One PK row. No polling: refreshed by dashboardRefreshKeys after an observed arrival. */
export function companyReputationQuery(companyId: string) {
  return queryOptions({
    queryKey: ["reputation", companyId],
    enabled: !!companyId,
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("company_reputation")
        .select("score,c_landing,c_punctuality,c_reliability,c_mx,counted_flights,last_event_at")
        .eq("company_id", companyId)
        .maybeSingle();
      if (error) {
        if (/company_reputation/.test(error.message)) return null; // 0139 not deployed yet
        throw error;
      }
      return data as CompanyReputationRow | null;
    },
  });
}

export type ReputationEvent = {
  kind: string; note: string | null; r: number | null; weight: number; delta: number; score_after: number;
  c_landing: number | null; c_punctuality: number | null; c_completion: number | null; c_mx: number | null;
};

/** Settled flights are immutable: the event is read once when the debrief opens. */
export function flightReputationEventQuery(flightId: string) {
  return queryOptions({
    queryKey: ["reputation-event", flightId],
    staleTime: 60 * 60_000,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("company_reputation_events")
        .select("kind,note,r,weight,delta,score_after,c_landing,c_punctuality,c_completion,c_mx")
        .eq("flight_id", flightId)
        .maybeSingle();
      if (error) return null; // optional section; never blocks the debrief
      return data as ReputationEvent | null;
    },
  });
}

export type ReputationLeaderboardRow = {
  rank: number; company_name: string; icao_code: string; home_base_icao: string; is_supporter: boolean;
  score: number; band: ReputationBand; rated_flights: number; is_me: boolean;
};

/** CR-55b (docs/sql/0140): TOP 50 + own row, loaded only when the tab opens; no polling. */
export const reputationLeaderboardQuery = queryOptions({
  queryKey: ["reputation-leaderboard"],
  staleTime: 15 * 60_000,
  refetchInterval: false,
  refetchOnWindowFocus: false,
  queryFn: async () => {
    const { data, error } = await supabase.rpc("get_reputation_leaderboard" as never, { p_limit: 50 } as never);
    if (error) {
      if (/get_reputation_leaderboard/.test(error.message)) return [] as ReputationLeaderboardRow[]; // 0140 not deployed yet
      throw error;
    }
    return (data ?? []) as ReputationLeaderboardRow[];
  },
});
