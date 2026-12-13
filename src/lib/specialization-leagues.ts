import { queryOptions } from "@tanstack/react-query";
import { getSpecializationLeaderboard } from "./leaderboard.functions";
import { formatCr } from "./rules";

/** CR-41: the eight Specialization Leagues. Keys must match get_specialization_leaderboard(p_league). */
export const SPECIALIZATION_LEAGUES = ["bush", "globetrotter", "ga", "bizjet", "regional", "longhaul", "cargo", "butter", "freighters", "contracts", "coop"] as const;
export type SpecializationLeague = (typeof SPECIALIZATION_LEAGUES)[number];

/** CR-41b: the tab bar is split into two groups; only the selected league is ever fetched. */
export const LEAGUE_GROUPS: { id: "flying" | "community"; label: string; leagues: SpecializationLeague[] }[] = [
  { id: "flying", label: "Flying", leagues: ["bush", "globetrotter", "ga", "bizjet", "regional", "longhaul", "cargo", "butter"] },
  { id: "community", label: "Business & Community", leagues: ["freighters", "contracts", "coop"] },
];

export const isSpecializationLeague = (v: unknown): v is SpecializationLeague =>
  typeof v === "string" && (SPECIALIZATION_LEAGUES as readonly string[]).includes(v);

export type LeagueRow = {
  rank: number | null; company_name: string; icao_code: string; home_base_icao: string; is_supporter: boolean;
  value: number | null; secondary: number; flights: number; is_me: boolean;
};
export type ButterTierLeader = { tier: number; company_name: string; icao_code: string; is_supporter: boolean; avg_vs: number; flights: number; is_me: boolean };
/** Leader per slot: tier ("T2") or mission kind ("MEDEVAC"). */
export type GridLeader = { slot: string; company_name: string; icao_code: string; is_supporter: boolean; value: number; flights: number; is_me: boolean };
/** CR-64 (docs/sql/0154): season ranking is the default view, all-time stays one click away. */
export type LeagueScope = "season" | "alltime";
export type SeasonInfo = { code: string; name: string; starts_at: string; ends_at: string | null; status: "OPEN" | "CLOSING" | "CLOSED" };
export type SpecializationLeaderboard = {
  league: SpecializationLeague; refreshed_at: string | null; total: number;
  rows: LeagueRow[]; me: LeagueRow | null; tiers: ButterTierLeader[]; grid?: GridLeader[];
  /** Absent before 0154 (then the payload is the all-time ranking). */
  scope?: LeagueScope; season?: SeasonInfo;
};

/** "41 days left" from the season end, computed in the browser (no timer, no polling). Null for the endless Beta Season. */
export function seasonCountdown(endsAt: string | null | undefined, now: number = Date.now()): string | null {
  if (!endsAt) return null;
  const ms = new Date(endsAt).getTime() - now;
  if (!Number.isFinite(ms)) return null;
  if (ms <= 0) return "season ended · final results soon";
  const days = Math.ceil(ms / 86_400_000);
  return days <= 1 ? "last day" : `${days} days left`;
}

const n = (v: number | string | null | undefined) => Number(v ?? 0);
const int = (v: number | string | null | undefined) => Math.round(n(v)).toLocaleString("en-US");
const hours = (v: number | string | null | undefined) => n(v).toFixed(1);

type LeagueMeta = {
  icon: string; label: string; title: string; rule: string;
  valueLabel: string; secondaryLabel: string;
  formatValue: (v: number) => string; formatSecondary: (v: number) => string;
  /** Optional leader grid (Butter by tier, Freighters by tier, Contracts by mission kind). */
  grid?: { title: string; note: string; icon: string; format: (value: number, flights: number) => string };
};
const tonnes = (v: number | string | null | undefined) => (n(v) / 1000).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const LEAGUE_META: Record<SpecializationLeague, LeagueMeta> = {
  bush: { icon: "🛩️", label: "Bush", title: "Bush Master", rule: "Flights from or to unpaved strips without a paved runway of 2,500 ft, runways under 2,500 ft, or ISOLATED airports.", valueLabel: "Bush flights", secondaryLabel: "Hours", formatValue: int, formatSecondary: hours },
  globetrotter: { icon: "🌍", label: "Globetrotter", title: "Globetrotter", rule: "Unique countries visited as origin or destination.", valueLabel: "Countries", secondaryLabel: "Flights", formatValue: int, formatSecondary: int },
  ga: { icon: "🛫", label: "GA", title: "Leader in GA", rule: "Flight hours on T1–T2 aircraft.", valueLabel: "Hours", secondaryLabel: "Flights", formatValue: hours, formatSecondary: int },
  bizjet: { icon: "💼", label: "Bizjet", title: "Leader in Bizjet", rule: "VIP charter revenue (≤ 20 PAX) on T4 business jets; ties by T4 hours.", valueLabel: "VIP revenue", secondaryLabel: "Hours", formatValue: v => formatCr(v), formatSecondary: hours },
  regional: { icon: "🛬", label: "Regional", title: "Leader in Regional", rule: "Passengers carried on T5 regional aircraft.", valueLabel: "Passengers", secondaryLabel: "Flights", formatValue: int, formatSecondary: int },
  longhaul: { icon: "✈️", label: "Longhaul", title: "Leader in Longhaul", rule: "Nautical miles on T6+ airliners or any route over 1,500 NM.", valueLabel: "Distance NM", secondaryLabel: "Flights", formatValue: int, formatSecondary: int },
  cargo: { icon: "📦", label: "Cargo", title: "Leader in Cargo", rule: "Cargo carried on all completed flights.", valueLabel: "Cargo t", secondaryLabel: "Flights", formatValue: tonnes, formatSecondary: int },
  butter: { icon: "🧈", label: "Smooth Landing", title: "Butter Boss", rule: "Lowest average touchdown |V/S| from ACARS; min. 10 landings, readings under 5 fpm are ignored.", valueLabel: "Avg V/S fpm", secondaryLabel: "Landings", formatValue: v => n(v).toFixed(1), formatSecondary: int,
    grid: { title: "Butter Boss by Tier", note: "Lowest average |V/S| per aircraft tier, min. 5 valid landings in that tier.", icon: "🧈", format: (v, f) => `${n(v).toFixed(1)} fpm · ${int(f)} landings` } },
  freighters: { icon: "🚛", label: "Freighters", title: "Freighter Kings", rule: "Cargo delivered on dedicated freighters and Relay Freight sectors (destroyed relay cargo does not count).", valueLabel: "Freight t", secondaryLabel: "Flights", formatValue: tonnes, formatSecondary: int,
    grid: { title: "Freighter leaders by Tier", note: "Most tonnes delivered per aircraft tier.", icon: "🚛", format: (v, f) => `${tonnes(v)} t · ${int(f)} flights` } },
  contracts: { icon: "🎯", label: "Contract Hunter", title: "Contract Hunter", rule: "Mission-board contracts (MEDEVAC, AOG, Relief, VIP and Group charters) delivered on time, plus qualifying Airlift deliveries; late deliveries do not count.", valueLabel: "On-time contracts", secondaryLabel: "Payout", formatValue: int, formatSecondary: v => formatCr(v),
    grid: { title: "Contract leaders by mission type", note: "Most on-time contracts per mission type.", icon: "🎯", format: (v) => `${int(v)} on time` } },
  coop: { icon: "🦍", label: "Apes Strong Together", title: "Apes Strong Together", rule: "Relay Freight legs settled with a payout. Partners = other airlines that flew legs of the same contracts — good people to contact for co-op missions.", valueLabel: "Relay legs", secondaryLabel: "Partners", formatValue: int, formatSecondary: int },
};

/** One league per query; fetched only when its tab is opened. Snapshot refreshes at most every 15 min server-side. */
export const specializationLeaderboardQuery = (league: SpecializationLeague, scope: LeagueScope = "season") => queryOptions({
  queryKey: ["specialization-leaderboard", league, scope],
  queryFn: () => getSpecializationLeaderboard({ data: { league, scope } }),
  staleTime: 15 * 60_000,
  gcTime: 30 * 60_000,
  refetchInterval: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
});
