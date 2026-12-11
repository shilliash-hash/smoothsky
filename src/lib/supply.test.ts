import { describe, expect, it } from "vitest";
import { supplyTrend, supplyWaveAt, zoneImpactLabel, type SupplyZone } from "./supply";

// Values computed by SQL public.supply_wave_at() (docs/sql/0141) on PostgreSQL 16 for the same settings.
const rules = { supply_enabled: true, supply_base: 0.93, supply_amp_week: 0.05, supply_period_week_days: 7, supply_amp_season: 0.07, supply_period_season_days: 29, supply_min: 0.5, supply_max: 1 };
const sql: [number, number][] = [[1765497600, 0.9088], [1766000000, 0.9337], [1767225600, 0.923], [1770000000, 0.8599], [1781000000, 0.8901]];

describe("CR-56 demand wave", () => {
  it("mirrors SQL supply_wave_at()", () => {
    for (const [t, w] of sql) expect(supplyWaveAt(rules, t * 1000)).toBeCloseTo(w, 4);
  });
  it("is 1 when switched off and respects the clamps", () => {
    expect(supplyWaveAt({ ...rules, supply_enabled: false }, Date.now())).toBe(1);
    expect(supplyWaveAt({ ...rules, supply_base: 1, supply_amp_week: 0.3, supply_amp_season: 0.3 }, 1766000000_000)).toBeLessThanOrEqual(1);
    expect(supplyWaveAt({ ...rules, supply_base: 0.1, supply_min: 0.5 }, 1766000000_000)).toBe(0.5);
  });
  it("reports a trend", () => {
    expect(["up", "down", "flat"]).toContain(supplyTrend(rules, 1766000000_000));
    expect(supplyTrend({ ...rules, supply_amp_week: 0, supply_amp_season: 0 }, 1766000000_000)).toBe("flat");
  });
  it("formats a volcano zone for the BREAKING strip", () => {
    const z: SupplyZone = { id: "v", kind: "VOLCANO", tier: 1, title: "Karangtang", headline: null, status: "ACTIVE", lat: 2.78, lon: 125.41,
      radius_nm: 250, core_nm: 100, strength: 1, out: 0.15, in: 0.15, cargo: 0.15, ash: true, ash_route: 0.6, global: 0.04 };
    expect(zoneImpactLabel(z)).toBe("demand −85% within 100 NM, easing to 250 NM · routes across the ash cloud −40% · network −4%");
  });
});
