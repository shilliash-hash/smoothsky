import { queryOptions } from "@tanstack/react-query";
import { getSpecializationLeaderboard } from "./leaderboard.functions";
import { formatCr } from "./rules";

/** CR-41: the eight Specialization Leagues. Keys must match get_specialization_leaderboard(p_league). */
export const SPECIALIZATION_LEAGUES = ["bush", "globetrotter", "ga", "bizjet", "regional", "longhaul", "cargo", "butter"] as const;
export type SpecializationLeague = (typeof SPECIALIZATION_LEAGUES)[number];

export const isSpecializationLeague = (v: unknown): v is SpecializationLeague =>
  typeof v === "string" && (SPECIALIZATION_LEAGUES as readonly string[]).includes(v);

export type LeagueRow = {
  rank: number | null; company_name: string; icao_code: string; home_base_icao: string; is_supporter: boolean;
  value: number | null; secondary: number; flights: number; is_me: boolean;
};
export type ButterTierLeader = { tier: number; company_name: string; icao_code: string; is_supporter: boolean; avg_vs: number; flights: number; is_me: boolean };
export type SpecializationLeaderboard = {
  league: SpecializationLeague; refreshed_at: string | null; total: number;
  rows: LeagueRow[]; me: LeagueRow | null; tiers: ButterTierLeader[];
};

const n = (v: number | string | null | undefined) => Number(v ?? 0);
const int = (v: number | string | null | undefined) => Math.round(n(v)).toLocaleString("en-US");
const hours = (v: number | string | null | undefined) => n(v).toFixed(1);

type LeagueMeta = {
  icon: string; label: string; title: string; rule: string;
  valueLabel: string; secondaryLabel: string;
  formatValue: (v: number) => string; formatSecondary: (v: number) => string;
};

export const LEAGUE_META: Record<SpecializationLeague, LeagueMeta> = {
  bush: { icon: "🛩️", label: "Bush", title: "Bush Master", rule: "Flights from or to unpaved strips without a paved runway of 2,500 ft, runways under 2,500 ft, or ISOLATED airports.", valueLabel: "Bush flights", secondaryLabel: "Hours", formatValue: int, formatSecondary: hours },
  globetrotter: { icon: "🌍", label: "Globetrotter", title: "Globetrotter", rule: "Unique countries visited as origin or destination.", valueLabel: "Countries", secondaryLabel: "Flights", formatValue: int, formatSecondary: int },
  ga: { icon: "🛫", label: "GA", title: "Leader in GA", rule: "Flight hours on T1–T2 aircraft.", valueLabel: "Hours", secondaryLabel: "Flights", formatValue: hours, formatSecondary: int },
  bizjet: { icon: "💼", label: "Bizjet", title: "Leader in Bizjet", rule: "VIP charter revenue (≤ 20 PAX) on T4 business jets; ties by T4 hours.", valueLabel: "VIP revenue", secondaryLabel: "Hours", formatValue: v => formatCr(v), formatSecondary: hours },
  regional: { icon: "🛬", label: "Regional", title: "Leader in Regional", rule: "Passengers carried on T5 regional aircraft.", valueLabel: "Passengers", secondaryLabel: "Flights", formatValue: int, formatSecondary: int },
  longhaul: { icon: "✈️", label: "Longhaul", title: "Leader in Longhaul", rule: "Nautical miles on T6+ airliners or any route over 1,500 NM.", valueLabel: "Distance NM", secondaryLabel: "Flights", formatValue: int, formatSecondary: int },
  cargo: { icon: "📦", label: "Cargo", title: "Leader in Cargo", rule: "Cargo carried on all completed flights.", valueLabel: "Cargo t", secondaryLabel: "Flights", formatValue: v => (n(v) / 1000).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 }), formatSecondary: int },
  butter: { icon: "🧈", label: "Smooth Landing", title: "Butter Boss", rule: "Lowest average touchdown |V/S| from ACARS; min. 10 landings, readings under 5 fpm are ignored.", valueLabel: "Avg V/S fpm", secondaryLabel: "Landings", formatValue: v => n(v).toFixed(1), formatSecondary: int },
};

/** One league per query; fetched only when its tab is opened. Snapshot refreshes at most every 15 min server-side. */
export const specializationLeaderboardQuery = (league: SpecializationLeague) => queryOptions({
  queryKey: ["specialization-leaderboard", league],
  queryFn: () => getSpecializationLeaderboard({ data: { league } }),
  staleTime: 15 * 60_000,
  gcTime: 30 * 60_000,
  refetchInterval: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
});
