import { infiniteQueryOptions, keepPreviousData, queryOptions } from "@tanstack/react-query";
import { getCoopContract, getMyCoop, getRelayBoard } from "./coop.functions";
import type { FuelQuote } from "./mission-fuel";

// CR-32 Relay Freight. No polling: long staleTime, no focus/reconnect refetch.
// Invalidate only after the player's own reserve / release / dispatch, or with the manual Refresh button.
const NO_REFETCH = {
  refetchInterval: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const;

export type CoopState = "AVAILABLE" | "RESERVED" | "IN_FLIGHT" | "ROFR";

export type CoopBoardRow = {
  id: string;
  cargo_category: string;
  cargo_kg: number;
  origin_icao: string;
  final_dest_icao: string;
  current_icao: string;
  total_distance_nm: number;
  remaining_nm: number;
  rate_per_nm: number;
  total_reward: number;
  legs_count: number;
  legs_left: number;
  min_leg_nm: number;
  cargo_condition: "INTACT" | "DAMAGED" | "DESTROYED";
  state: CoopState;
  mine: boolean;
  rofr_mine: boolean;
  rofr_until: string | null;
  expires_at: string;
  my_progress_nm: number;
  board_at: string;
  /** CR-47: "USGS M6.2 · 42 NM from UHPP" on humanitarian tranches, null otherwise. */
  crisis_tag?: string | null;
  /** CR-65: level of the developed airport that published this Airport Special Ops shipment, null for ordinary relay. */
  special_ops_level?: number | null;
  /** CR-94 (docs/sql/0189): lowest tier with an aircraft able to lift the load. Information only, never a limit. */
  lift_tier?: number | null;
};

/** CR-94: "Lifts from T5" — a relay label of its own; the CR-71 mission pills mean a tier limit, this one does not. */
export const liftLabel = (tier: number | null | undefined) => (tier ? `Lifts from T${tier}` : null);
export type RelayFilter = { tier: number | null; fits: boolean };

/** One keyset page of get_relay_board; counters and my_lift_tier come with the first page only. */
export type RelayBoardPage = {
  rows: CoopBoardRow[];
  open?: number;
  counts?: Record<string, number>;
  my_lift_tier?: number | null;
};
/** Filter chips: tiers present on the board plus the selected one, ascending. */
export function relayTierChips(
  counts: Record<string, number> | undefined,
  selected: number | null,
) {
  const tiers = new Set(Object.keys(counts ?? {}).map(Number));
  if (selected !== null) tiers.add(selected);
  return [...tiers].sort((a, b) => a - b).map((tier) => ({ tier, n: counts?.[tier] ?? 0 }));
}
export const RELAY_PAGE_SIZE = 25;
export type RelayCursor = { cursorAt: string | null; cursorId: string | null };
export function nextRelayCursor(last: RelayBoardPage): RelayCursor | undefined {
  const tail = last.rows.length >= RELAY_PAGE_SIZE ? last.rows[last.rows.length - 1] : undefined;
  return tail ? { cursorAt: tail.board_at, cursorId: tail.id } : undefined;
}

export type CoopSector = {
  sector_no: number;
  from_icao: string;
  to_icao: string;
  status: string;
  progress_nm: number;
  touchdown_fpm: number | null;
  touchdown_rating: string | null;
  payout: number;
  escrow: number;
};
export type CoopLeg = {
  leg_no: number;
  company: string | null;
  company_icao: string | null;
  from_icao: string;
  planned_to_icao: string;
  status: string;
  progress_nm: number;
  payout: number;
  hub_fee_refund: number;
  escrow: number;
  escrow_status: string | null;
  sectors: CoopSector[];
};
export type CoopContractDetail = {
  id: string;
  cargo_category: string;
  cargo_kg: number;
  origin_icao: string;
  final_dest_icao: string;
  current_icao: string;
  total_distance_nm: number;
  remaining_nm: number;
  paid_progress_nm: number;
  total_reward: number;
  rate_per_nm: number;
  status: string;
  cargo_condition: string;
  created_at: string;
  legs: CoopLeg[];
};
export type CoopActiveLeg = {
  leg_id: string;
  contract_id: string;
  leg_no: number;
  status: "RESERVED" | "DISPATCHED";
  from_icao: string;
  planned_to_icao: string;
  current_icao: string;
  final_dest_icao: string;
  cargo_kg: number;
  cargo_category: string;
  remaining_nm: number;
  rate_per_nm: number;
  sectors_count: number;
  max_sectors: number;
  reserved_until: string;
  planned_progress_nm: number;
  progress_nm: number;
};
export type CoopMine = { active: CoopActiveLeg | null; escrow_held: number };
/** CR-110: tank, fuel_market and weight_budget arrive with docs/sql/0207; without them the fuel panel stays hidden. */
export type CoopSectorPreview = FuelQuote & {
  distance_nm: number;
  minutes: number;
  fuel_cost: number;
  landing_fee: number;
  handling_fee: number;
  maintenance: number;
  net: number;
  cargo_kg: number;
  coop: {
    progress_nm: number;
    estimated_payout: number;
    estimated_immediate: number;
    final: boolean;
    distance_to_dest_after_nm: number;
    planned_to_icao: string;
  };
};

/** CR-94: filters run in SQL, so every filter has its own cached keyset list (["coop-board"] still invalidates them all). */
export const relayBoardQuery = ({ tier, fits }: RelayFilter) =>
  infiniteQueryOptions({
    queryKey: ["coop-board", tier, fits],
    queryFn: ({ pageParam }) => getRelayBoard({ data: { ...pageParam, tier, fits } }),
    initialPageParam: { cursorAt: null, cursorId: null } as RelayCursor,
    getNextPageParam: nextRelayCursor,
    placeholderData: keepPreviousData,
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000,
    ...NO_REFETCH,
  });

export const coopContractQuery = (id: string) =>
  queryOptions({
    queryKey: ["coop-contract", id],
    queryFn: () => getCoopContract({ data: { id } }),
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000,
    ...NO_REFETCH,
  });

export const myCoopQuery = queryOptions({
  queryKey: ["coop-my"],
  queryFn: () => getMyCoop(),
  staleTime: 5 * 60_000,
  gcTime: 30 * 60_000,
  ...NO_REFETCH,
});

/** CR-107: Airport Special Ops shipments are relay contracts, so every relay action refreshes both boards. */
export const COOP_KEYS = [["coop-board"], ["coop-my"], ["special-ops-board"], ["special-ops-detail"]] as const;

export const cargoLabel: Record<string, string> = {
  MINING_OFFSHORE: "Mining & offshore equipment",
  ELECTRONICS: "Electronics",
  AEROSPACE_AUTO: "Aerospace & auto parts",
  ECOMMERCE_LUXURY: "E-commerce & luxury goods",
  HUMANITARIAN: "Humanitarian relief",
};
