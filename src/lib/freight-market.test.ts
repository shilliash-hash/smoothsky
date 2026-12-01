import { describe, expect, it } from "vitest";
import { freightCycleSignal, freightLoadRevenue, freightMarketHash, priceFreightLoad, type FreightLoad, type FreightMarket } from "./freight-market";

const market: FreightMarket = {
  version: 1, pricing: "FROZEN_AT_DISPATCH", origin_icao: "ORIG", destination_icao: "DEST",
  supply_pct: 0.35, demand_pct: 0.9, supply_min_pct: 0.3, supply_max_pct: 0.95, cycle_hours: 12,
  supply_cycle_start: "2026-12-01T00:00:00Z", supply_cycle_end: "2026-12-01T12:00:00Z", supply_seconds_remaining: 3600,
  demand_cycle_start: "2026-12-01T00:00:00Z", demand_cycle_end: "2026-12-01T12:00:00Z", demand_seconds_remaining: 3600,
  origin_stock_kg: 3000, destination_stock_kg: 1000, destination_capacity_kg: 4000, destination_full: false,
  specialist_available_kg: 1050, specialist_category: "MINING_OFFSHORE", category_multiplier: 1.35,
  air_mail_multiplier: 1, match_categories: ["MINING_OFFSHORE"], selected_match: true, boom_active: false, demand_bonus_pct: 0.18,
};
const load: FreightLoad = {
  specialist_kg: 0, air_mail_kg: 0, category: "MINING_OFFSHORE", category_multiplier: 1.35,
  demand_bonus_pct: 0.18, specialist_unit_revenue: 2, air_mail_unit_revenue: 1,
  specialist_revenue: 0, air_mail_revenue: 0,
};

describe("CR-18 dynamic freight market", () => {
  it("uses exactly 35% of a 3000 kg actual pool: 1050 kg specialist plus Air Mail top-up", () => {
    const priced = priceFreightLoad(1400, market, load);
    expect(priced.specialist_kg).toBe(1050);
    expect(priced.air_mail_kg).toBe(350);
    expect(freightLoadRevenue(priced)).toBe(2450);
  });
  it("never prices more than the requested load or available specialist pool", () => {
    expect(priceFreightLoad(400, market, load)).toMatchObject({ specialist_kg: 400, air_mail_kg: 0 });
    expect(priceFreightLoad(3000, market, load)).toMatchObject({ specialist_kg: 1050, air_mail_kg: 1950 });
  });
  it("keeps FNV-1a hashes deterministic", () => {
    expect(freightMarketHash("ESNU|supply|phase")).toBe(freightMarketHash("ESNU|supply|phase"));
    expect(freightMarketHash("ESNU|supply|phase")).not.toBe(freightMarketHash("ESNU|demand|phase"));
  });
  it("uses independent 12-hour ICAO phases instead of a global 00:00/12:00 UTC reset", () => {
    const at = new Date("2026-12-01T12:00:00Z");
    const origin = freightCycleSignal("ESNU", "supply", 12, at);
    const destination = freightCycleSignal("ENVA", "demand", 12, at);
    expect(origin.phaseOffsetSeconds).toBeGreaterThan(0);
    expect(origin.phaseOffsetSeconds).toBeLessThan(43200);
    expect(origin.phaseOffsetSeconds).not.toBe(destination.phaseOffsetSeconds);
    expect(origin.cycleEnd.getTime() - origin.cycleStart.getTime()).toBe(43200000);
  });
  it("repeats the same signal inside a window and changes it in the next window", () => {
    const start = new Date("2026-12-01T12:00:00Z");
    const first = freightCycleSignal("ESNU", "supply", 12, start);
    expect(freightCycleSignal("ESNU", "supply", 12, new Date(first.cycleEnd.getTime() - 1000)).ratio).toBe(first.ratio);
    expect(freightCycleSignal("ESNU", "supply", 12, first.cycleEnd).ratio).not.toBe(first.ratio);
  });
});
