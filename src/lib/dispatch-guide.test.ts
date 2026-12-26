import { describe, expect, it } from "vitest";
import { DISPATCH_GUIDE_STEPS, cargoAdvice, guideStepBlock, parseDispatchGuide, placeGuideCard, reachableGuideStep } from "./dispatch-guide";
import type { Quote } from "./operations";

const at = (s: (typeof DISPATCH_GUIDE_STEPS)[number]) => DISPATCH_GUIDE_STEPS.indexOf(s);
const q: Quote = {
  distance_nm: 100, minutes: 60, passengers: 8, cargo_kg: 0,
  revenue: 800, ticket_revenue: 800, fuel_gal: 100, fuel_cost: 580,
  landing_fee: 20, handling_fee: 80, maintenance: 10, net: 110,
  rules: { fare_per_nm: 0.18, charter_by_tier: [65, 50, 35, 20, 0, 0, 0] },
  payload_limits: { max_passengers: 8, max_cargo_kg: 350, ticket_unit_revenue: 100, cargo_unit_revenue: 0.6, handling_rate_effective: 0.1 },
  weight_budget: { empty_weight_kg: 1000, mtow_kg: 2200, planned_fuel_gal: 100, planned_fuel_kg: 300, fuel_kg_per_gal: 3, available_payload_kg: 900, passenger_weight_kg: 80, fuel_capacity_gal: 400, trip_fuel_gal: 80, reserve_fuel_gal: 20, min_safe_fuel_gal: 100, fuel_billing_floor_pct: 0.8, landing_fee_per_ton_mtow: 2.5 },
};

describe("dispatch guide", () => {
  it("is on until switched off", () => {
    expect([parseDispatchGuide(null), parseDispatchGuide("on"), parseDispatchGuide("off")]).toEqual([true, true, false]);
  });
  it("waits for an aircraft, then for a destination", () => {
    expect(reachableGuideStep(at("cargo"), false, false)).toBe(at("aircraft"));
    expect(reachableGuideStep(at("cargo"), true, false)).toBe(at("board"));
    expect(reachableGuideStep(at("signals"), true, false)).toBe(at("signals"));
    expect(reachableGuideStep(at("cargo"), true, true)).toBe(at("cargo"));
    expect(guideStepBlock(at("aircraft"), false, false)).toMatch(/aircraft/);
    expect(guideStepBlock(at("board"), true, false)).toBeNull();
    expect(guideStepBlock(at("signals"), true, false)).toMatch(/route/);
    expect(guideStepBlock(at("signals"), true, true)).toBeNull();
  });
  it("prices an empty hold: 260 kg × 0.6 less 10% handling", () => {
    expect(cargoAdvice(q, "commercial", 8, 0, null)).toEqual({ cargoKg: 0, bestCargoKg: 260, bestPassengers: 8, gain: expect.closeTo(140.4, 2) });
    expect(cargoAdvice(q, "commercial", 8, 260, null)?.gain).toBe(0);
    expect(cargoAdvice(q, "ferry", 0, 0, null)).toBeNull();
    expect(cargoAdvice(null, "commercial", null, 0, null)).toBeNull();
  });
  it("puts the card beside the target and always inside the window", () => {
    const card = { width: 360, height: 300 }, view = { width: 1600, height: 900 };
    expect(placeGuideCard({ top: 100, left: 100, width: 700, height: 500 }, card, view)).toEqual({ top: 100, left: 814 });
    expect(placeGuideCard({ top: 100, left: 850, width: 700, height: 500 }, card, view)).toEqual({ top: 100, left: 476 });
    expect(placeGuideCard({ top: 200, left: 20, width: 1560, height: 90 }, card, view)).toEqual({ top: 304, left: 20 });
    expect(placeGuideCard({ top: 0, left: 0, width: 1600, height: 900 }, card, view)).toEqual({ top: 588, left: 12 });
    expect(placeGuideCard(null, card, view)).toEqual({ top: 588, left: 1228 });
  });
});
