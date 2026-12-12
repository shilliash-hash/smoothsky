import { queryOptions } from "@tanstack/react-query";
import { getOperations } from "./operations.functions";
import type { CharterSnapshot, DemandSnapshot } from "./dispatch-engine";
import type { FreightLoad, FreightMarket } from "./freight-market";
export const operationsQuery = queryOptions({
  queryKey: ["operations"],
  queryFn: async () => {
    const r = await getOperations();
    if (!r) throw new Error("Operations data unavailable");
    return r;
  },
  staleTime: 60_000,
  refetchInterval: (query) =>
    query.state.data?.flights?.some((f) =>
      ["DISPATCHED", "EN_ROUTE", "DIVERTED"].includes(f.status),
    )
      ? 30_000
      : false,
  refetchIntervalInBackground: false,
});

export type Operations = Awaited<ReturnType<typeof getOperations>>;
export type Airport = Operations["airports"][number];
export type Flight = Operations["flights"][number];
export type CorridorSaturation = {
  version: number;
  applied?: boolean;
  window_hours: number;
  pax: {
    factor: number;
    corridor_flown: number;
    feeder_credit: number;
    effective_excess: number;
    floor_pct: number;
    floor_reached: boolean;
  };
  cargo: {
    factor: number;
    corridor_flown_kg: number;
    feeder_credit_kg: number;
    effective_excess_kg: number;
    floor_pct: number;
    floor_reached: boolean;
  };
};
export type Quote = {
  distance_nm: number;
  minutes: number;
  passengers: number;
  payload_limits?: { max_passengers: number; max_cargo_kg: number; ticket_unit_revenue: number; cargo_unit_revenue: number; handling_rate_effective: number; freighter?: boolean; degressive_threshold_kg?: number | null; degressive_factor?: number | null };
  revenue: number;
  short_hop_charter?: CharterSnapshot;
  demand?: DemandSnapshot;
  saturation?: CorridorSaturation;
  /** CR-55: rating multipliers frozen into this quote (docs/sql/0139). */
  reputation?: import("@/lib/reputation").QuoteReputation;
  /** CR-56: demand wave + crisis zones frozen into this quote (docs/sql/0141). */
  supply?: import("@/lib/supply").QuoteSupply;
  runway_unpaved?: boolean;
  /** CR-61 (0150): gravel-kit aircraft (T4+ unpaved_capable) on a gravel end of the sector; wear frozen in the quote. */
  runway_gravel?: boolean;
  gravel_cycles?: number;
  gravel_wear?: number;
  /** CR-38: frozen Remote Booster (ISOLATED destination). */
  remote_boost?: boolean;
  remote_boost_pct?: number;
  remote_bonus?: number;
  rules: { fare_per_nm: number; charter_by_tier: number[] };
  fuel_gal: number;
  fuel_cost: number;
  fuel_market?: { utc_date: string; pricing_model?: string; priced_at?: string; departure_trend?: { fuel_trend: 'up' | 'down' | 'flat'; delta_pct_24h: number; delta_pct_48h: number }; destination_trend?: { fuel_trend: 'up' | 'down' | 'flat'; delta_pct_24h: number; delta_pct_48h: number }; fuel_type: string; departure_icao: string; destination_icao: string; departure_price: number; destination_price: number; departure_deviation_pct: number; destination_deviation_pct: number; departure_fbo_discount: number; destination_fbo_discount: number; destination_fuel_available: boolean; destination_stock_gal: number; tankering_savings_per_gal: number };
  landing_fee: number;
  handling_fee: number;
  maintenance: number;
  net: number;
  /** CR-48: ownership terms frozen in the quote (absent on pre-CR-48 estimates). */
  ownership?: 'OWNED' | 'LEASED' | 'RENTAL';
  lease_insurance?: number;
  retrofit_fuel_discount?: number;
  retrofit_fuel_saving?: number;
  cargo_kg?: number;
  cargo_capacity_kg?: number;
  cargo_revenue?: number;
  ticket_revenue?: number;
  freight_market?: FreightMarket;
  freight_load?: FreightLoad;
  freight_match?: boolean;
  freight_bonus_pct?: number;
  freight_bonus?: number;
  all_cargo?: boolean;
  /** CR-43: quote priced for a dedicated freighter from the airport freighter terminal. */
  freighter?: boolean;
  cargo_pool?: "FREIGHTER";
  freighter_rate?: { ratio: number; base_fare: number; short_hop_multiplier: number; unit_revenue: number; effective_kg: number; degressive_scale: number; degressive_threshold_kg: number; degressive_factor: number };
  mission_category?: string;
  weight_budget?: { empty_weight_kg: number; mtow_kg: number; trip_fuel_gal: number; reserve_fuel_gal: number; planned_fuel_kg: number; available_payload_kg: number; passenger_weight_kg: number; fuel_billing_floor_pct: number; landing_fee_per_ton_mtow: number; payload_kg?: number; takeoff_weight_kg?: number; remaining_payload_kg?: number; planned_fuel_gal?: number; min_safe_fuel_gal?: number; fuel_capacity_gal?: number; fuel_kg_per_gal?: number };
  tank?: { persistent: boolean; current_fuel_gal: number; min_target_gal: number; target_fuel_gal: number; max_target_gal: number; added_fuel_gal: number; uplift_cost: number; fuel_price_effective_per_gal: number };
   fob_discounts?: { fuel: number; landing: number; handling_origin: number; handling_destination: number; handling_discount?: number; handling_savings?: number; maintenance: number; savings: number };
};
