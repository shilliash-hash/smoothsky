import { describe, expect, it } from "vitest";
import { clampTarget, fuelErrorHint, maxFuelWithoutMarketCargo, tankWithTarget, type FuelQuote } from "./mission-fuel";

const tank = { persistent: true, current_fuel_gal: 260, min_target_gal: 1537.6, target_fuel_gal: 1537.6, max_target_gal: 1883.4, added_fuel_gal: 1277.6, uplift_cost: 7371.75, fuel_price_effective_per_gal: 5.77 };

describe("CR-110 mission fuel", () => {
  it("keeps the server plan until the player chooses", () => {
    expect(tankWithTarget(tank, null)).toEqual(tank);
  });
  it("prices the uplift, not the whole tank", () => {
    const t = tankWithTarget(tank, 1800);
    expect(t.added_fuel_gal).toBe(1540);
    expect(t.uplift_cost).toBe(8885.8);
  });
  it("stays between trip + reserve and the MTOW / tank limit", () => {
    expect(clampTarget(tank, 10)).toBe(1538);
    expect(clampTarget(tank, 99999)).toBe(1883);
    expect(tankWithTarget(tank, 99999).target_fuel_gal).toBe(1883);
  });
  it("keeps the quoted fuel when no whole gallon fits (full tanks)", () => {
    const full = { ...tank, current_fuel_gal: 1883.4, min_target_gal: 1883.4, target_fuel_gal: 1883.4, added_fuel_gal: 0, uplift_cost: 0 };
    expect(tankWithTarget(full, 1883).target_fuel_gal).toBe(1883.4);
    expect(tankWithTarget(full, 1883).uplift_cost).toBe(0);
  });
  it("spot rental: nothing is paid at dispatch", () => {
    const t = tankWithTarget({ ...tank, persistent: false, current_fuel_gal: 0, uplift_cost: 0 }, 1700);
    expect(t.added_fuel_gal).toBe(1700);
    expect(t.uplift_cost).toBe(0);
  });
  it("warehouse: fuel may replace market cargo, never goods", () => {
    const q = { tank: { ...tank, max_target_gal: 1537.6 }, weight_budget: { empty_weight_kg: 10000, mtow_kg: 20000, fuel_kg_per_gal: 3, fuel_capacity_gal: 5000, payload_kg: 5387.2 } } as unknown as FuelQuote;
    expect(maxFuelWithoutMarketCargo(q, 0)).toBeCloseTo(1537.6);
    expect(maxFuelWithoutMarketCargo(q, 1200)).toBeCloseTo(1937.6);
    expect(maxFuelWithoutMarketCargo(q, 99999)).toBeLessThanOrEqual(5000);
  });
  it("explains an MTOW refusal", () => {
    expect(fuelErrorHint("Relay payload exceeds MTOW with trip fuel and reserve")).toContain("cannot be unloaded");
    expect(fuelErrorHint("Aircraft not found")).toBe("Aircraft not found");
  });
});
