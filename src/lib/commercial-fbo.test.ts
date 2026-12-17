import { describe, expect, it } from "vitest";
import { commercialUpkeep, paybackWeeks, tierValue, upgradeBlock, upgradeCost } from "./commercial-fbo";

const tiers = [
  { tier: 1 as const, setup_step: 60000, weekly_upkeep: 4000, rate: 0.1, fuel_rate: 0, weekly_cap: 25000, weight: 1, blocked: null },
  { tier: 2 as const, setup_step: 90000, weekly_upkeep: 9000, rate: 0.15, fuel_rate: 0.02, weekly_cap: 60000, weight: 2, blocked: "Tier 2 needs the Fuel Contract" },
  { tier: 3 as const, setup_step: 150000, weekly_upkeep: 18000, rate: 0.2, fuel_rate: 0.03, weekly_cap: 120000, weight: 3, blocked: "Tier 3 needs a public Maintenance Bay (L2)" },
];
describe("CR-45 commercial FBO helpers", () => {
  it("reads tier values from config arrays", () => {
    expect(tierValue([4000, 9000, 18000], 2)).toBe(9000);
    expect(tierValue([4000, 9000, 18000], 0)).toBe(0);
    expect(tierValue("broken", 1)).toBe(0);
  });
  it("scales upkeep by FBO size like cr45_upkeep", () => {
    const rules = { fbo_commercial_upkeep: [4000, 9000, 18000], fob_size_multipliers: [0.7, 0.85, 1, 1.25, 1.6, 2, 2.5] };
    expect(commercialUpkeep(rules, 1, 3)).toBe(4000);
    expect(commercialUpkeep(rules, 3, 7)).toBe(45000);
    expect(commercialUpkeep(rules, 0, 7)).toBe(0);
  });
  it("sums the steps from the current tier", () => {
    expect(upgradeCost({ tier: 0, tiers }, 2)).toBe(150000);
    expect(upgradeCost({ tier: 1, tiers }, 3)).toBe(240000);
  });
  it("reports the first blocked step", () => {
    expect(upgradeBlock({ tier: 0, tiers }, 1)).toBeNull();
    expect(upgradeBlock({ tier: 0, tiers }, 3)).toBe("Tier 2 needs the Fuel Contract");
  });
  it("payback only when the estimate beats upkeep", () => {
    expect(paybackWeeks(60000, 4000, 4000)).toBeNull();
    expect(paybackWeeks(60000, 9000, 4000)).toBe(12);
  });
});
