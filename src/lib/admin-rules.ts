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
  freight_high_demand_bonus: 0.20, freight_boom_rate_bonus: 0.25, freight_boom_duration_hours: 48,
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
  maintenance_fly_in_mechanic_multiplier: { label: "Fly-in Mechanic multiplier", min: 1, max: 10, step: 0.1 },
  maintenance_fbo_bay_discount: { label: "FBO Maintenance Bay discount (fraction)", min: 0, max: 0.9, step: 0.01 },
  spot_rental_hard_landing_fpm: { label: "Spot Rental hard landing (fpm, absolute)", min: 100, max: 3000, step: 10 },
  spot_rental_severe_landing_fpm: { label: "Spot Rental severe landing – deposit forfeit (fpm, absolute)", min: 100, max: 5000, step: 10 },
  spot_rental_hard_landing_penalty_pct: { label: "Spot Rental hard landing surcharge (fraction)", min: 0, max: 2, step: 0.01 },
};
export const isMaintenanceKey = (key: string) => key in maintenanceTierFields || key in maintenanceFields;
export function validateEconomyValue(key: string, value: unknown) {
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
  const number = z.number().finite().nonnegative().parse(value);
  if (
    [
      "handling_rate",
      "hourly_rate",
      "initial_stock",
      "natural_cap",
      "dissolve_min",
      "dissolve_max",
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
