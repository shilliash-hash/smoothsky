import { describe, expect, it } from "vitest";
import { fuelProjection, fuelCapacity, validateEconomyValue, aircraftSchema, DEFAULT_SHORT_HOP_THRESHOLDS_BY_TIER, validateFreightSupplyRange } from "./admin-rules";
describe("airport fuel and admin validation", () => {
  it("accepts 75% dispatch range and configurable 5% steps, rejecting invalid fractions", () => {
    expect(validateEconomyValue("dispatch_usable_range_pct", 0.75)).toBe(0.75);
    expect(validateEconomyValue("dispatch_usable_range_pct", 0.70)).toBe(0.70);
    expect(validateEconomyValue("dispatch_usable_range_pct", 1)).toBe(1);
    for (const value of [0, -1, 1.01, "0.75", NaN, Infinity]) expect(() => validateEconomyValue("dispatch_usable_range_pct", value)).toThrow();
  });
  it("accepts a configurable 0.20 spot rental multiplier", () => {
    expect(validateEconomyValue("spot_rental_multiplier", 0.20)).toBe(0.20);
    expect(validateEconomyValue("spot_rental_multiplier", 0.25)).toBe(0.25);
  });
  it("limits the spot rental multiplier to 0.01–1.00", () => {
    for (const value of [0, -0.2, 1.01, NaN, Infinity, "0.20"]) expect(() => validateEconomyValue("spot_rental_multiplier", value)).toThrow();
    expect(validateEconomyValue("spot_rental_multiplier", 0.01)).toBe(0.01);
    expect(validateEconomyValue("spot_rental_multiplier", 1)).toBe(1);
  });
  it("FOB discounts cannot exceed 100%", () => {
    for (const key of ["fob_fuel_discount", "fob_handling_discount", "fob_maintenance_discount"]) {
      expect(() => validateEconomyValue(key, 1.1)).toThrow();
      expect(validateEconomyValue(key, 0.2)).toBe(0.2);
    }
  });
  it("accepts all seven configured charter rates", () =>
    expect(validateEconomyValue("charter_by_tier", [65, 50, 35, 20, 0, 0, 0])).toEqual([65, 50, 35, 20, 0, 0, 0]));
  it("rejects the obsolete four-tier charter configuration", () =>
    expect(() => validateEconomyValue("charter_by_tier", [65, 50, 35, 20])).toThrow());
  it("keeps the T5–7 charter rate shared", () =>
    expect(() => validateEconomyValue("charter_by_tier", [65, 50, 35, 20, 0, 1, 0])).toThrow());
  it("100LL refills 10% of capacity per hour", () =>
    expect(fuelProjection(200, 1000, 1, 0.1)).toBe(300));
  it("Jet-A1 refills 10% of capacity per hour", () =>
    expect(fuelProjection(1000, 5000, 1, 0.1)).toBe(1500));
  it("fuel refill caps at full", () => expect(fuelProjection(950, 1000, 1, 0.1)).toBe(1000));
  it("development scales configured fuel capacity", () =>
    expect(fuelCapacity(1000, 3, 0.25)).toBe(1500));
  it("airport fee multipliers have seven size entries", () =>
    expect(() => validateEconomyValue("airport_fee_multipliers", [1, 2, 3])).toThrow());
  it("lease rates cannot be negative", () =>
    expect(aircraftSchema.shape.weekly_rate.safeParse(-1).success).toBe(false));
  it("purchase prices cannot be negative", () =>
    expect(aircraftSchema.shape.purchase_price.safeParse(-1).success).toBe(false));
  it("a configured purchase price of 50000 SC is accepted", () =>
    expect(aircraftSchema.shape.purchase_price.parse(50000)).toBe(50000));
});

describe("per-tier short-hop thresholds", () => {
  it("accepts the seven configured defaults 90/150/240/320/350/450/600 NM", () => {
    expect(validateEconomyValue("short_hop_threshold_by_tier", DEFAULT_SHORT_HOP_THRESHOLDS_BY_TIER)).toEqual([90, 150, 240, 320, 350, 450, 600]);
  });
  it("requires exactly seven integer thresholds between 10 and 2000 NM", () => {
    for (const value of [[90, 150], [9, 150, 240, 320, 350, 450, 600], [90, 150, 240, 320, 350, 450, 2001], [90, 150.5, 240, 320, 350, 450, 600]]) {
      expect(() => validateEconomyValue("short_hop_threshold_by_tier", value)).toThrow();
    }
    expect(validateEconomyValue("short_hop_threshold_by_tier", [10, 20, 30, 40, 50, 60, 2000])).toHaveLength(7);
  });
});

describe("dynamic freight admin rules", () => {
  it("accepts the 12-hour cycle and rejects values outside 4–48 hours", () => {
    expect(validateEconomyValue("freight_cycle_hours", 12)).toBe(12);
    for (const value of [3, 49, 12.5, "12"]) expect(() => validateEconomyValue("freight_cycle_hours", value)).toThrow();
  });
  it("keeps specialist supply inside 0–100% and minimum at or below maximum", () => {
    expect(validateEconomyValue("freight_supply_min_pct", 0.30)).toBe(0.30);
    expect(validateEconomyValue("freight_supply_max_pct", 0.95)).toBe(0.95);
    expect(validateFreightSupplyRange(0.30, 0.95)).toEqual([0.30, 0.95]);
    expect(() => validateFreightSupplyRange(0.96, 0.95)).toThrow("Minimum specialist supply cannot exceed maximum");
    expect(() => validateEconomyValue("freight_supply_max_pct", 1.25)).toThrow();
  });
  it("allows 20% match and 25% boom caps but rejects excessive bonuses", () => {
    expect(validateEconomyValue("freight_high_demand_bonus", 0.20)).toBe(0.20);
    expect(validateEconomyValue("freight_boom_rate_bonus", 0.25)).toBe(0.25);
    expect(() => validateEconomyValue("freight_high_demand_bonus", 0.41)).toThrow();
    expect(() => validateEconomyValue("freight_boom_rate_bonus", 0.51)).toThrow();
  });
});

describe("hub-and-spoke economy arrays", () => {
  it("accepts 7 demand factors within 0–1 and rejects above 1", () => {
    expect(validateEconomyValue("demand_factor_by_size", [0.65, 0.85, 0.85, 1, 1, 1, 1])).toHaveLength(7);
    expect(() => validateEconomyValue("demand_factor_by_size", [1.2, 1, 1, 1, 1, 1, 1])).toThrow();
  });
  it("requires exactly 7 hub bonuses", () => {
    expect(() => validateEconomyValue("hub_fare_bonus_by_size", [0, 0.35])).toThrow();
  });
});

import { assertAircraftMasses } from "./admin-rules";
import { describe as d2, it as i2, expect as e2 } from "vitest";
d2("aircraft masses", () => {
  i2("rejects MTOW not above empty weight", () => {
    e2(() => assertAircraftMasses({ empty_weight_kg: 830, mtow_kg: 830 })).toThrow();
    e2(() => assertAircraftMasses({ empty_weight_kg: 830, mtow_kg: 1157 })).not.toThrow();
  });
});
