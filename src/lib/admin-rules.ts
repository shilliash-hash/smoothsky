import { z } from "zod";
import { recruitmentSchema } from "./recruitment-rules";

export const DEFAULT_SHORT_HOP_THRESHOLDS_BY_TIER = [90, 150, 240, 320, 350, 450, 600];

export const freightMarketFields: Record<string, { label: string; min: number; max: number; step: number; integer?: boolean }> = {
  freight_cycle_hours: { label: "Freight Market Cycle (hours)", min: 4, max: 48, step: 1, integer: true },
  freight_supply_min_pct: { label: "Minimum Specialist Supply (fraction)", min: 0, max: 1, step: 0.01 },
  freight_supply_max_pct: { label: "Maximum Specialist Supply (fraction)", min: 0, max: 1, step: 0.01 },
  freight_high_demand_bonus: { label: "Maximum Industry Match Bonus (fraction)", min: 0, max: 0.4, step: 0.01 },
  freight_boom_rate_bonus: { label: "Maximum Production Boom Bonus (fraction)", min: 0, max: 0.5, step: 0.01 },
  freight_boom_duration_hours: { label: "Production Boom Duration (hours)", min: 12, max: 168, step: 1, integer: true },
  freight_boom_delay_hours: { label: "Production Boom Delay after delivery (hours, 0 = immediate)", min: 0, max: 72, step: 1, integer: true },
  freight_boom_window_hours: { label: "Production Boom Delivery Window (hours)", min: 1, max: 168, step: 1, integer: true },
  freight_boom_min_kg_pct: { label: "Production Boom Threshold (share of airport cargo capacity)", min: 0, max: 0.5, step: 0.01 },
  freight_boom_min_kg_cap: { label: "Production Boom Threshold Cap (kg)", min: 0, max: 5000, step: 10 },
  freight_boom_min_kg_floor: { label: "Production Boom Threshold Floor (kg)", min: 0, max: 5000, step: 10 },
  freight_max_multiplier: { label: "Maximum Dynamic Bonus Multiplier", min: 1, max: 2, step: 0.05 },
  freight_multiplier_air_mail: { label: "Air Mail Rate Multiplier", min: 0.8, max: 1.5, step: 0.05 },
  freight_multiplier_perishable: { label: "Perishables Rate Multiplier", min: 1, max: 2, step: 0.05 },
  freight_multiplier_mining: { label: "Heavy Industry Rate Multiplier", min: 1, max: 2.5, step: 0.05 },
  freight_multiplier_electronics: { label: "Electronics Rate Multiplier", min: 1, max: 2.5, step: 0.05 },
  freight_multiplier_aerospace: { label: "Aero & Auto Rate Multiplier", min: 1, max: 2, step: 0.05 },
  freight_multiplier_pharma: { label: "Pharma Rate Multiplier", min: 1, max: 3, step: 0.05 },
  freight_multiplier_ecommerce: { label: "E-Commerce Rate Multiplier", min: 1, max: 2, step: 0.05 },
};
export const isFreightMarketKey = (key: string) => key in freightMarketFields;
export const freightEconomyDefaults: Record<string, number> = {
  freight_cycle_hours: 12, freight_supply_min_pct: 0.30, freight_supply_max_pct: 0.95,
  freight_high_demand_bonus: 0.20, freight_boom_rate_bonus: 0.30, freight_boom_duration_hours: 48,
  freight_boom_delay_hours: 12, freight_boom_window_hours: 24, freight_boom_min_kg_pct: 0.05, freight_boom_min_kg_cap: 300, freight_boom_min_kg_floor: 100,
  freight_max_multiplier: 1.50, freight_multiplier_air_mail: 1, freight_multiplier_perishable: 1.25,
  freight_multiplier_mining: 1.35, freight_multiplier_electronics: 1.40, freight_multiplier_aerospace: 1.30,
  freight_multiplier_pharma: 1.50, freight_multiplier_ecommerce: 1.20,
};
export const freightEconomySettings = Object.entries(freightEconomyDefaults).map(([key, value]) => ({
  key, value, description: freightMarketFields[key]?.label ?? key,
}));
export function validateFreightSupplyRange(min: number, max: number) {
  if (min > max) throw new Error("Minimum specialist supply cannot exceed maximum");
  return [min, max];
}

export const aircraftSchema = z.object({
  id: z.string().regex(/^[A-Z0-9_-]{2,20}$/),
  tier: z.number().int().min(1).max(7),
  manufacturer: z.string().trim().min(1).max(100),
  model: z.string().trim().min(1).max(100),
  pax: z.number().int().min(1).max(1000),
  cargo_kg: z.number().int().min(0),
  range_nm: z.number().int().positive(),
  cruise_kts: z.number().int().positive(),
  engine: z.string().trim().min(1),
  security_deposit: z.number().nonnegative(),
  weekly_rate: z.number().nonnegative(),
  purchase_price: z.number().nonnegative(),
  fuel_type: z.enum(["100LL", "Jet-A"]),
  fuel_burn_gph: z.number().positive(),
  fuel_capacity_gal: z.number().positive(),
  minimum_runway_ft: z.number().int().nonnegative(),
  active: z.boolean(),
  unpaved_capable: z.boolean().default(false),
  empty_weight_kg: z.number().positive(),
  mtow_kg: z.number().positive(),
});
export function assertAircraftMasses(a: { empty_weight_kg: number; mtow_kg: number }) {
  if (!(a.mtow_kg > a.empty_weight_kg)) throw new Error("MTOW must exceed empty weight");
}
export type AircraftEdit = z.infer<typeof aircraftSchema>;
export const routeSaturationFields: Record<string, { label: string; min: number; max: number; step: number }> = {
  route_saturation_window_hours: { label: "Corridor Window (hours)", min: 1, max: 168, step: 1 },
  route_saturation_decay_lambda: { label: "PAX Decay per Aircraft Capacity", min: 0, max: 5, step: 0.01 },
  route_saturation_cargo_decay_lambda: { label: "Cargo Decay per Aircraft Capacity", min: 0, max: 5, step: 0.01 },
  route_saturation_feeder_credit_ratio: { label: "Inbound Feeder Credit (fraction)", min: 0, max: 1, step: 0.01 },
  route_saturation_pax_floor_pct: { label: "Minimum PAX Demand (fraction)", min: 0, max: 1, step: 0.01 },
  route_saturation_cargo_floor_pct: { label: "Minimum Cargo Demand (fraction)", min: 0, max: 1, step: 0.01 },
};
export const specialMissionFields: Record<string, { label: string; min: number; max: number; step: number }> = {
  special_mission_open_target: { label: "Open Special Missions on Board", min: 0, max: 100, step: 1 },
  special_mission_aog_multiplier: { label: "AOG Payout Multiplier", min: 0, max: 10, step: 0.1 },
  special_mission_medevac_multiplier: { label: "MEDEVAC Payout Multiplier", min: 0, max: 10, step: 0.1 },
  special_mission_aog_base_fee: { label: "AOG Mobilization Fee (SC)", min: 0, max: 100000, step: 100 },
  special_mission_medevac_base_fee: { label: "MEDEVAC Mobilization Fee (SC)", min: 0, max: 100000, step: 100 },
  charter_payout_multiplier: { label: "Charter Payout Multiplier", min: 1.1, max: 2, step: 0.05 },
  charter_vip_base_fee: { label: "VIP Charter Mobilization Fee (SC)", min: 0, max: 100000, step: 100 },
  charter_group_base_fee: { label: "Group Charter Mobilization Fee (SC)", min: 0, max: 200000, step: 100 },
  charter_mission_share: { label: "Charter Share of New Missions", min: 0, max: 1, step: 0.01 },
};
export const maintenanceTierFields: Record<string, string> = {
  maintenance_a_check_by_tier: "A-Check cost by tier T1–T7 (SC)",
  maintenance_c_check_by_tier: "C-Check cost by tier T1–T7 (SC)",
  maintenance_d_check_by_tier: "D-Check cost by tier T1–T7 (SC)",
};
export const maintenanceFields: Record<string, { label: string; min: number; max: number; step: number }> = {
  maintenance_a_check_interval_hours: { label: "A-Check interval (FH)", min: 10, max: 1000, step: 10 },
  maintenance_c_check_interval_hours: { label: "C-Check interval (FH)", min: 50, max: 5000, step: 50 },
  maintenance_d_check_interval_hours: { label: "D-Check interval (FH)", min: 200, max: 20000, step: 100 },
  maintenance_wear_optimal: { label: "Reliability wear per FH at 90–100%", min: 0, max: 5, step: 0.01 },
  maintenance_wear_good: { label: "Reliability wear per FH at 70–90%", min: 0, max: 5, step: 0.01 },
  maintenance_wear_worn: { label: "Reliability wear per FH at 50–70%", min: 0, max: 5, step: 0.01 },
  maintenance_wear_critical: { label: "Reliability wear per FH below 50%", min: 0, max: 5, step: 0.01 },
  maintenance_fly_in_mechanic_multiplier: { label: "Fly-in Mechanic multiplier", min: 1, max: 10, step: 0.1 },
  maintenance_fbo_bay_discount: { label: "FBO Maintenance Bay discount (fraction)", min: 0, max: 0.9, step: 0.01 },
  spot_rental_hard_landing_fpm: { label: "Spot Rental hard landing (fpm, absolute)", min: 100, max: 3000, step: 10 },
  spot_rental_severe_landing_fpm: { label: "Spot Rental severe landing – deposit forfeit (fpm, absolute)", min: 100, max: 5000, step: 10 },
  spot_rental_hard_landing_penalty_pct: { label: "Spot Rental hard landing surcharge (fraction)", min: 0, max: 2, step: 0.01 },
};
export const isMaintenanceKey = (key: string) => key in maintenanceTierFields || key in maintenanceFields;
// CR-55 (docs/sql/0139): ranges mirror SQL reputation_config_ok(); the database CHECK is authoritative.
export const reputationSwitches: Record<string, string> = {
  reputation_enabled: "Reputation system (quotes + rating updates)",
  reputation_freelancer_enabled: "Freelancer / roster pilots of other accounts affect the airline rating",
  reputation_mission_short_exempt: "Missions (board, Local Ops, Crisis, Relay) may raise the rating even when shorter than the minimum",
};
export const reputationFields: Record<string, { label: string; min: number; max: number; step: number; integer?: boolean }> = {
  reputation_alpha: { label: "Rating step per flight (EWMA α)", min: 0.005, max: 0.5, step: 0.005 },
  reputation_w_landing: { label: "Weight · landing", min: 0, max: 1, step: 0.05 },
  reputation_w_punctuality: { label: "Weight · punctuality", min: 0, max: 1, step: 0.05 },
  reputation_w_completion: { label: "Weight · completion", min: 0, max: 1, step: 0.05 },
  reputation_w_mx: { label: "Weight · MRO state at dispatch", min: 0, max: 1, step: 0.05 },
  reputation_landing_butter: { label: "Landing score · BUTTER", min: 0, max: 100, step: 1 },
  reputation_landing_smooth: { label: "Landing score · SMOOTH", min: 0, max: 100, step: 1 },
  reputation_landing_normal: { label: "Landing score · NORMAL", min: 0, max: 100, step: 1 },
  reputation_landing_hard: { label: "Landing score · HARD", min: 0, max: 100, step: 1 },
  reputation_punct_block_factor: { label: "Scheduled block = cruise estimate × factor", min: 1, max: 3, step: 0.05 },
  reputation_punct_taxi_min: { label: "Scheduled block + taxi/climb minutes", min: 0, max: 240, step: 1 },
  reputation_punct_grace_min: { label: "On-time window after scheduled block (min)", min: 0, max: 240, step: 1 },
  reputation_punct_zero_factor: { label: "Punctuality reaches 0 at block × factor", min: 1.05, max: 5, step: 0.05 },
  reputation_early_cutoff_pct: { label: "Early-arrival guard (fraction of cruise estimate)", min: 0, max: 1, step: 0.05 },
  reputation_cap_hard: { label: "Flight rating cap · HARD landing", min: 0, max: 100, step: 1 },
  reputation_cap_overdue: { label: "Flight rating cap · dispatched OVERDUE", min: 0, max: 100, step: 1 },
  reputation_cap_late: { label: "Flight rating cap · very late", min: 0, max: 100, step: 1 },
  reputation_divert_completion: { label: "Completion score after a divert", min: 0, max: 100, step: 1 },
  reputation_mx_overdue: { label: "MRO component when OVERDUE", min: 0, max: 100, step: 1 },
  reputation_min_block_minutes: { label: "Minimum planned minutes to raise the rating", min: 0, max: 240, step: 1, integer: true },
  reputation_daily_positive_cap: { label: "Rating-raising flights per 24 h", min: 1, max: 500, step: 1, integer: true },
  reputation_weight_min: { label: "Flight weight · minimum", min: 0.05, max: 5, step: 0.01 },
  reputation_weight_max: { label: "Flight weight · maximum", min: 0.05, max: 5, step: 0.01 },
  reputation_abandon_r: { label: "Abandoned divert · rating", min: 0, max: 100, step: 1 },
  reputation_abandon_w: { label: "Abandoned divert · weight", min: 0, max: 3, step: 0.1 },
  reputation_airborne_cancel_r: { label: "Cancel after departure · rating", min: 0, max: 100, step: 1 },
  reputation_airborne_cancel_w: { label: "Cancel after departure · weight", min: 0, max: 3, step: 0.1 },
  reputation_invalidated_r: { label: "ACARS invalidation · rating", min: 0, max: 100, step: 1 },
  reputation_invalidated_w: { label: "ACARS invalidation · weight", min: 0, max: 3, step: 0.1 },
  reputation_stale_r: { label: "CR-51 stale auto-cancel · rating", min: 0, max: 100, step: 1 },
  reputation_stale_w: { label: "CR-51 stale auto-cancel · weight", min: 0, max: 3, step: 0.1 },
  reputation_noshow_r: { label: "Dispatch timeout (no-show) · rating", min: 0, max: 100, step: 1 },
  reputation_noshow_w: { label: "Dispatch timeout (no-show) · weight", min: 0, max: 3, step: 0.1 },
  reputation_pax_fare_pct: { label: "Ticket price effect at 0/100 (±fraction)", min: 0, max: 0.5, step: 0.01 },
  reputation_pax_load_pct: { label: "Passenger demand effect at 0/100 (±fraction)", min: 0, max: 0.5, step: 0.01 },
  reputation_cargo_rate_pct: { label: "Cargo rate effect at 0/100 (±fraction)", min: 0, max: 0.5, step: 0.01 },
  reputation_cargo_load_pct: { label: "Cargo demand effect at 0/100 (±fraction)", min: 0, max: 0.5, step: 0.01 },
  reputation_new_company_lookback_days: { label: "New company inherits lowest rating from last N days", min: 0, max: 365, step: 1, integer: true },
  reputation_leaderboard_min_flights: { label: "Rated flights to appear in the reputation ranking", min: 1, max: 100, step: 1, integer: true },
};
export const isReputationKey = (key: string) => key in reputationFields || key in reputationSwitches;
// CR-56 (docs/sql/0141): ranges mirror SQL supply_config_ok(); the database CHECK is authoritative.
export const supplySwitches: Record<string, string> = {
  supply_enabled: "Global demand wave on new quotes",
  crisis_impact_enabled: "Crisis zones (CR-47 events) lower demand on new quotes",
};
export const supplyFields: Record<string, { label: string; min: number; max: number; step: number }> = {
  supply_base: { label: "Wave centre (mean load multiplier)", min: 0.1, max: 1, step: 0.01 },
  supply_amp_week: { label: "Weekly sine amplitude (fraction of centre)", min: 0, max: 0.3, step: 0.01 },
  supply_period_week_days: { label: "Short sine period (days)", min: 1, max: 365, step: 1 },
  supply_amp_season: { label: "Seasonal sine amplitude (fraction of centre)", min: 0, max: 0.3, step: 0.01 },
  supply_period_season_days: { label: "Long sine period (days)", min: 1, max: 365, step: 1 },
  supply_min: { label: "Wave lower clamp", min: 0.1, max: 1, step: 0.01 },
  supply_max: { label: "Wave upper clamp", min: 0.1, max: 1, step: 0.01 },
  supply_cargo_weight: { label: "Cargo / freighter sensitivity to the wave", min: 0, max: 1, step: 0.05 },
  crisis_impact_global_cap: { label: "Maximum network-wide crisis penalty", min: 0, max: 0.3, step: 0.005 },
  crisis_impact_ramp_in_hours: { label: "Hours to full strength after an event appears", min: 0, max: 336, step: 1 },
  crisis_impact_recovery_hours: { label: "Recovery hours after an event ends", min: 0, max: 336, step: 1 },
  crisis_impact_core_pct: { label: "Core radius (fraction of zone radius)", min: 0, max: 1, step: 0.05 },
  crisis_impact_ash_route_factor: { label: "Demand on routes across a volcanic ash core", min: 0, max: 1, step: 0.05 },
  crisis_impact_floor: { label: "Lowest local demand factor", min: 0.01, max: 1, step: 0.01 },
};
// CR-65 (docs/sql/0155): ranges mirror SQL airport_dev_config_ok(); the database CHECK is authoritative.
export const airportDevSwitches: Record<string, string> = {
  airport_dev_enabled: "Airport development (counting, levels, Special Ops)",
  airport_dev_decay_enabled: "Development decay without traffic",
  hub_dev_bonus_enabled: "Hub bonus on flight revenue (CR-96)",
  hub_conn_enabled: "Daily Hub Connections (CR-96)",
};
export const airportDevFields: Record<string, { label: string; min: number; max: number; step: number; integer?: boolean }> = {
  airport_dev_max_level: { label: "Highest airport level", min: 2, max: 10, step: 1, integer: true },
  airport_dev_step_pct: { label: "Extra bar per level (0.25 = L3 needs 125 %)", min: 0, max: 2, step: 0.05 },
  airport_dev_target_mult: { label: "Bar size multiplier (new levels only)", min: 0.05, max: 10, step: 0.05 },
  airport_dev_owner_daily_pct: { label: "One airline (all its pilots) per airport per UTC day (bar share, default 0.2)", min: 0.01, max: 1, step: 0.01 },
  airport_dev_web_weight: { label: "Weight of web/manual flights", min: 0, max: 1, step: 0.05 },
  airport_dev_min_nm: { label: "Shortest counted flight (NM)", min: 0, max: 500, step: 1, integer: true },
  airport_dev_decay_grace_days: { label: "Decay: days without traffic before the bar drains", min: 1, max: 365, step: 1, integer: true },
  airport_dev_decay_pct_per_day: { label: "Decay: bar share lost per day", min: 0, max: 1, step: 0.005 },
  airport_dev_fbo_l2_min_level: { label: "Airport level for public Maintenance Bay L2", min: 1, max: 10, step: 1, integer: true },
  airport_dev_ops_min_level: { label: "Special Ops: lowest airport level", min: 2, max: 10, step: 1, integer: true },
  airport_dev_ops_daily_chance: { label: "Special Ops: daily chance per eligible airport", min: 0, max: 1, step: 0.01 },
  airport_dev_ops_max_per_day: { label: "Special Ops: new ops per day, world-wide", min: 0, max: 50, step: 1, integer: true },
  airport_dev_ops_expiry_days: { label: "Special Ops: board life (days)", min: 1, max: 60, step: 1, integer: true },
  airport_dev_ops_shipments: { label: "Special Ops: shipments per op", min: 1, max: 6, step: 1, integer: true },
  airport_dev_ops_range_min_pct: { label: "Special Ops: shortest distance (share of type range)", min: 0.1, max: 1, step: 0.01 },
  airport_dev_ops_range_max_pct: { label: "Special Ops: longest distance (share of type range)", min: 0.1, max: 1, step: 0.01 },
  airport_dev_ops_cargo_pct: { label: "Special Ops: shipment mass (share of type cargo capacity)", min: 0.05, max: 1, step: 0.05 },
  airport_dev_ops_base_fee: { label: "Special Ops: fixed fee per shipment (SC)", min: 0, max: 100000, step: 100, integer: true },
  airport_dev_ops_reward_mult: { label: "Special Ops: reward multiplier", min: 0, max: 5, step: 0.05 },
  airport_dev_ops_cooldown_base_days: { label: "Special Ops: cooldown at the lowest eligible level (days)", min: 0, max: 60, step: 1, integer: true },
  airport_dev_ops_cooldown_step_days: { label: "Special Ops: cooldown shorter per level (days)", min: 0, max: 30, step: 1, integer: true },
  airport_dev_ops_cooldown_min_days: { label: "Special Ops: shortest cooldown (days)", min: 1, max: 60, step: 1, integer: true },
  // CR-96 (docs/sql/0191): ranges mirror SQL hub_dev_config_ok().
  special_ops_bulk_sc_per_t_nm: { label: "Special Ops: base rate above the relay load limit (SC per tonne per NM)", min: 0, max: 20, step: 0.1 },
  hub_dev_bonus_pct_per_level: { label: "Hub bonus per level above L1 (0.01 = 1 %)", min: 0, max: 0.05, step: 0.005 },
  hub_dev_active_flights: { label: "Hub bonus: flights at the hub needed in the active window", min: 1, max: 50, step: 1, integer: true },
  hub_dev_active_days: { label: "Hub activity window (days)", min: 1, max: 90, step: 1, integer: true },
  hub_conn_min_level: { label: "Hub Connection: lowest airport level", min: 2, max: 10, step: 1, integer: true },
  hub_conn_base_pct: { label: "Hub Connection: premium at L2 (0.25 = 25 % of revenue)", min: 0, max: 1, step: 0.01 },
  hub_conn_step_pct: { label: "Hub Connection: extra premium per level above L2", min: 0, max: 0.25, step: 0.01 },
  hub_conn_max_per_day: { label: "Hub Connection: new connections per day, world-wide", min: 0, max: 60, step: 1, integer: true },
  hub_conn_priority_hours: { label: "Hub Connection: hours reserved for airlines that developed the hub", min: 0, max: 24, step: 1, integer: true },
  hub_conn_reserve_hours: { label: "Hub Connection: hours to dispatch the first flight", min: 1, max: 48, step: 1, integer: true },
  hub_conn_deadline_hours: { label: "Hub Connection: hours to reach the destination", min: 6, max: 168, step: 1, integer: true },
  hub_conn_late_factor: { label: "Hub Connection: premium share paid when late", min: 0, max: 1, step: 0.05 },
  hub_conn_max_sectors: { label: "Hub Connection: most flights (3 = two stopovers)", min: 1, max: 5, step: 1, integer: true },
  hub_conn_min_hours: { label: "Hub Connection: shortest route (cruise hours)", min: 0.5, max: 12, step: 0.5 },
  hub_conn_max_hours: { label: "Hub Connection: longest route (cruise hours)", min: 1, max: 16, step: 0.5 },
};
// CR-45 (docs/sql/0173): ranges for the commercial FBO settings (tier arrays = T1 / T2 / T3).
export const fboCommercialTierFields: Record<string, { min: number; max: number; integer?: boolean }> = {
  fbo_commercial_setup: { min: 0, max: 5_000_000 },
  fbo_commercial_upkeep: { min: 0, max: 500_000 },
  fbo_commercial_rate: { min: 0, max: 0.5 },
  fbo_commercial_fuel_rate: { min: 0, max: 0.5 },
  fbo_commercial_weight: { min: 0, max: 10 },
  fbo_commercial_weekly_cap: { min: 0, max: 5_000_000 },
  fbo_commercial_min_airport_level: { min: 1, max: 10, integer: true },
};
export const fboCommercialNumberFields: Record<string, { min: number; max: number }> = {
  fbo_commercial_min_nm: { min: 0, max: 500 },
  fbo_commercial_hold_hours: { min: 0, max: 168 },
  fbo_commercial_tier_cooldown_days: { min: 0, max: 60 },
  fbo_commercial_max_hosts: { min: 1, max: 10 },
};
export const isAirportDevKey = (key: string) => key in airportDevFields || key in airportDevSwitches;
export const crisisImpactKinds = ["VOLCANO", "EARTHQUAKE", "STORM", "WILDFIRE", "FLOOD"] as const;
const tierTriple = (max: number) => z.array(z.number().finite().min(0).max(max)).length(3);
const crisisImpactKindSchema = z.object({
  radius: tierTriple(1500), out: tierTriple(1), in: tierTriple(1), cargo: tierTriple(1), global: tierTriple(0.2), ash: z.boolean(),
});
export const crisisImpactKindsSchema = z.object({
  VOLCANO: crisisImpactKindSchema, EARTHQUAKE: crisisImpactKindSchema, STORM: crisisImpactKindSchema,
  WILDFIRE: crisisImpactKindSchema, FLOOD: crisisImpactKindSchema,
});
export type CrisisImpactKinds = z.infer<typeof crisisImpactKindsSchema>;
export const isSupplyKey = (key: string) => key in supplyFields || key in supplySwitches || key === "crisis_impact_kinds";
const ICAO_CODE = /^[A-Z0-9]{3,7}$/;
/**
 * CR-95: a setting without its own rule keeps the kind of value it already has, so a number can never replace a list, an
 * object or a switch (the mission generator would silently fall back to defaults). Objects keep their exact keys.
 */
export function validateSameShape(key: string, current: unknown, value: unknown): unknown {
  if (key === "mission_bizjet_hubs")
    return z.array(z.string().regex(ICAO_CODE, "Use airport codes such as LFPB or KTEB")).max(200).refine(list => new Set(list).size === list.length, "Duplicate airport").parse(value);
  if (typeof current === "number") return z.number().finite().nonnegative().parse(value);
  if (typeof current === "boolean") return z.boolean().parse(value);
  if (typeof current === "string") {
    const text = z.string().trim().min(1).max(500).parse(value);
    if (/^\d{4}-\d{2}-\d{2}/.test(current) && !(/^\d{4}-\d{2}-\d{2}/.test(text) && Number.isFinite(Date.parse(text)))) throw new Error("Enter a date such as 2026-12-31");
    return text;
  }
  if (Array.isArray(current)) {
    const list = z.array(z.unknown()).parse(value);
    if (current.length > 0 && current.every(item => typeof item === "string")) return list.map(item => z.string().trim().min(1).max(100).parse(item));
    if (list.length !== current.length) throw new Error(`Exactly ${current.length} values are required`);
    return list.map((item, index) => validateSameShape(`${key}[${index}]`, current[index], item));
  }
  if (current !== null && typeof current === "object") {
    const next = z.record(z.string(), z.unknown()).parse(value);
    const keys = Object.keys(current);
    if (Object.keys(next).length !== keys.length || keys.some(name => !(name in next))) throw new Error("The set of fields cannot change");
    return Object.fromEntries(keys.map(name => [name, validateSameShape(`${key}.${name}`, (current as Record<string, unknown>)[name], next[name])]));
  }
  throw new Error("This setting cannot be edited here");
}
/** `current` = the stored value; it decides the allowed kind of value for settings without a dedicated rule below. */
export function validateEconomyValue(key: string, value: unknown, current?: unknown) {
  if (key in airportDevSwitches) return z.boolean().parse(value);
  const dev = airportDevFields[key];
  if (dev) {
    const schema = z.number().finite().min(dev.min).max(dev.max);
    return (dev.integer ? schema.int() : schema).parse(value);
  }
  if (key in supplySwitches) return z.boolean().parse(value);
  const supply = supplyFields[key];
  if (supply) return z.number().finite().min(supply.min).max(supply.max).parse(value);
  if (key === "crisis_impact_kinds") return crisisImpactKindsSchema.parse(value);
  if (key in reputationSwitches) return z.boolean().parse(value);
  const reputation = reputationFields[key];
  if (reputation) {
    const schema = z.number().finite().min(reputation.min).max(reputation.max);
    return (reputation.integer ? schema.int() : schema).parse(value);
  }
  const freight = freightMarketFields[key];
  if (freight) {
    const schema = z.number().finite().min(freight.min).max(freight.max);
    return (freight.integer ? schema.int() : schema).parse(value);
  }
  if (maintenanceTierFields[key]) return z.array(z.number().finite().nonnegative()).length(7).parse(value);
  const mx = maintenanceFields[key];
  if (mx) return z.number().finite().min(mx.min).max(mx.max).parse(value);
  const mission = specialMissionFields[key];
  if (mission) {
    const schema = z.number().finite().min(mission.min).max(mission.max);
    return (key === "special_mission_open_target" ? schema.int() : schema).parse(value);
  }
  if (key === 'spot_rental_deposit_ratio') return z.number().finite().min(0).max(5).parse(value);
  if (key === 'secondary_hub_rental_warmup_hours') return z.number().int().min(0).max(168).parse(value);
  const saturation = routeSaturationFields[key];
  if (saturation) {
    const schema = z.number().finite().min(saturation.min).max(saturation.max);
    return (key === "route_saturation_window_hours" ? schema.int() : schema).parse(value);
  }
  if (key === "fuel_price_volatility_pct") return z.number().finite().min(0).max(0.5).multipleOf(0.01).parse(value);
  if (key === "passenger_weight_kg") return z.number().finite().positive().parse(value);
  if (key === "fuel_billing_floor_pct") return z.number().finite().min(0).max(1).parse(value);
  if (key === "dispatch_usable_range_pct") return z.number().finite().min(0.05).max(1).parse(value);
  if (key === "recruitment_commissions") return recruitmentSchema.parse(value);
  if (key === "spot_rental_multiplier") return z.number().finite().min(0.01).max(1).parse(value);
  if (key === "dispatch_timeout_hours") return z.number().int().min(1).max(168).parse(value);
  if (key === "dispatch_telemetry_grace_minutes") return z.number().int().min(5).max(120).parse(value);
  if (key === "short_hop_threshold_nm") return z.number().int().min(10).max(2000).parse(value);
  if (key === "short_hop_threshold_by_tier") return z.array(z.number().int().min(10).max(2000)).length(7).parse(value);
  // CR-61 (0150): remote strip fallback and gravel-kit wear.
  if (key === "unpaved_fallback_max_tier") return z.number().int().min(0).max(7).parse(value);
  if (key === "gravel_wear_pct_of_a_check") return z.number().finite().min(0).max(0.5).parse(value);
  if (key === "bush_league_max_tier") return z.number().int().min(1).max(7).parse(value);
  if (key === "gravel_kit_min_tier") return z.number().int().min(1).max(8).parse(value);
  if (key === "short_hop_min_multiplier") return z.number().finite().min(0).max(1).parse(value);
  if (key === "web_simulation_enabled") return z.boolean().parse(value);
  if (key === "demand_factor_by_size") return z.array(z.number().finite().min(0).max(1)).length(7).parse(value);
  if (key === "fob_size_multipliers") return z.array(z.number().finite().min(0.1).max(10)).length(7).parse(value);
  if (key === "hub_fare_bonus_by_size") return z.array(z.number().finite().min(0).max(2)).length(7).parse(value);
  if (["airport_capacities", "airport_fee_multipliers", "charter_by_tier"].includes(key)) {
    return z
      .array(key === "airport_capacities" ? z.number().positive() : z.number().nonnegative())
      .length(7)
      .refine((values) => key !== "charter_by_tier" || (values[4] === values[5] && values[5] === values[6]), "Tiers 5–7 must share the same charter surcharge")
      .parse(value);
  }
  // CR-45 (docs/sql/0173): commercial FBO settings. Arrays hold tier 1, 2, 3; the SQL readers clamp too (shares never above 50 %).
  if (key === "fbo_commercial_enabled") return z.boolean().parse(value);
  const fboTier = fboCommercialTierFields[key];
  if (fboTier) {
    const item = z.number().finite().min(fboTier.min).max(fboTier.max);
    return z.array(fboTier.integer ? item.int() : item).length(3).parse(value);
  }
  const fboNumber = fboCommercialNumberFields[key];
  if (fboNumber) return z.number().int().min(fboNumber.min).max(fboNumber.max).parse(value);
  if (key === "mission_bizjet_hub_share") return z.number().finite().min(0).max(1).parse(value);
  if (key === "mission_bizjet_hubs" || (current !== undefined && typeof current !== "number")) return validateSameShape(key, current, value);
  const number = z.number().finite().nonnegative().parse(value);
  if (
    [
      "handling_rate",
      "hourly_rate",
      "initial_stock",
      "natural_cap",
      "dissolve_min",
      "dissolve_max",
      "cargo_transit_keep_min",
      "cargo_transit_keep_max",
      "cargo_transit_web_factor",
      "freighter_transit_keep_min",
      "freighter_transit_keep_max",
      "cargo_transit_ceiling_pct",
      "freighter_transit_ceiling_pct",
      "fob_fuel_discount",
      "fob_handling_discount",
      "fob_maintenance_discount",
    ].includes(key) &&
    number > 1
  )
    throw new Error("Fraction must be between 0 and 1");
  if (
    ["max_active_leases", "simulation_time_scale", "liquidity_buffer_weeks"].includes(key) &&
    (!Number.isInteger(number) || number < 1)
  )
    throw new Error("A positive integer is required");
  return number;
}
export const fuelRuleSchema = z.object({
  size: z.number().int().min(1).max(7),
  fuel_type: z.enum(["100LL", "Jet-A"]),
  capacity_gal: z.number().nonnegative(),
  development_multiplier: z.number().nonnegative(),
  refill_per_hour: z.number().min(0).max(1),
});
export function fuelProjection(stock: number, capacity: number, hours: number, rate: number) {
  return Math.max(0, Math.min(capacity, stock + capacity * rate * Math.max(0, hours)));
}
export function fuelCapacity(base: number, development: number, multiplier: number) {
  return base * (1 + multiplier * Math.max(0, development - 1));
}
