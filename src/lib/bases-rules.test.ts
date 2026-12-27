import { describe, expect, it } from "vitest";
import { canOpenBase, canInvest, baseActionSchema } from "./bases-rules";
describe("FOB ownership and recovery", () => {
  it("allows one Main FOB", () => { expect(canOpenBase("MAIN", [])).toBe(true); expect(canOpenBase("MAIN", [{ base_type: "MAIN" }])).toBe(false); });
  it("allows at most two Satellite FOBs", () => { expect(canOpenBase("SATELLITE", [{ base_type: "MAIN" }, { base_type: "SATELLITE" }])).toBe(true); expect(canOpenBase("SATELLITE", [{ base_type: "MAIN" }, { base_type: "SATELLITE" }, { base_type: "SATELLITE" }])).toBe(false); });
  it("requires the Main FOB before satellites", () => expect(canOpenBase("SATELLITE", [])).toBe(false));
  it("blocks investments with overdue debt", () => { expect(canInvest("DELINQUENT")).toBe(false); expect(canInvest("INSOLVENT")).toBe(false); expect(canInvest("CONSTRAINED")).toBe(true); });
  it("requires explicit restructuring confirmation", () => { expect(baseActionSchema.safeParse({ action: "restructure", confirmation: "" }).success).toBe(false); expect(baseActionSchema.safeParse({ action: "restructure", confirmation: "RESTRUCTURE" }).success).toBe(true); });
});
import { fboScaledCost as scaledCost, fboWeeklyUpkeep } from "./bases-rules";
describe("FBO size multipliers", () => {
  const m = [0.7, 0.85, 1, 1.25, 1.6, 2, 2.5];
  it("Size 3 keeps the base price", () => expect(scaledCost(5000, m, 3)).toBe(5000));
  it("Size 1 is 30% cheaper", () => expect(scaledCost(5000, m, 1)).toBe(3500));
  it("Size 7 costs 2.5x", () => expect(scaledCost(250, m, 7)).toBe(625));
});

describe("CR-46 decommission countdown and actions", () => {
  it("computes the remaining time locally and clamps at zero", async () => {
    const { decommissionMsLeft, formatCountdown } = await import("./bases-rules");
    const now = Date.parse("2026-12-10T12:00:00Z");
    expect(decommissionMsLeft(null, now)).toBeNull();
    expect(decommissionMsLeft("2026-12-14T12:00:00Z", now)).toBe(96 * 3_600_000);
    expect(decommissionMsLeft("2026-12-09T12:00:00Z", now)).toBe(0);
    expect(formatCountdown(96 * 3_600_000)).toBe("4d 0h");
    expect(formatCountdown(5 * 3_600_000 + 31 * 60_000)).toBe("5h 31m");
    expect(formatCountdown(61_000)).toBe("2m");
  });
  it("validates the new action payloads", async () => {
    const { baseActionSchema } = await import("./bases-rules");
    const uuid = "00000000-0000-4000-8000-000000000001";
    expect(baseActionSchema.safeParse({ action: "decommission", base: uuid }).success).toBe(true);
    expect(baseActionSchema.safeParse({ action: "cancel_decommission", base: "x" }).success).toBe(false);
    expect(baseActionSchema.safeParse({ action: "relocate", airport: " epgd " }).success).toBe(true);
    expect(baseActionSchema.safeParse({ action: "relocate", airport: "" }).success).toBe(false);
  });
});

import { hqRelocationBlock, hqRelocationHint } from "./bases-rules";
describe("CR-44/46 HQ relocation hints", () => {
  const NOW = Date.parse("2026-12-10T12:00:00Z");
  const ok = { invest: true, vacationStartsAt: null, vacationEndsAt: null, hqRelocatedAt: null, cooldownDays: 14, now: NOW };
  const main = { airport_icao: "EPWA", base_type: "MAIN", decommission_requested_at: null };
  const sat = (icao: string, closing = false) => ({ airport_icao: icao, base_type: "SATELLITE", decommission_requested_at: closing ? "2026-12-10T00:00:00Z" : null });
  it("reports blockers in the same order as the SQL (vacation, finances, cooldown)", () => {
    expect(hqRelocationBlock(ok)).toBeNull();
    expect(hqRelocationBlock({ ...ok, invest: false, vacationStartsAt: "2026-12-01T00:00:00Z", vacationEndsAt: "2026-12-20T00:00:00Z" })?.kind).toBe("vacation");
    expect(hqRelocationBlock({ ...ok, invest: false })?.kind).toBe("invest");
    expect(hqRelocationBlock({ ...ok, vacationStartsAt: "2026-12-15T00:00:00Z", vacationEndsAt: "2026-12-20T00:00:00Z" })).toBeNull(); // not started yet
    const cd = hqRelocationBlock({ ...ok, hqRelocatedAt: "2026-12-01T12:00:00Z" });
    expect(cd?.kind).toBe("cooldown"); expect(cd?.reason).toContain("12/15/2026");
    expect(hqRelocationBlock({ ...ok, hqRelocatedAt: "2026-11-26T12:00:00Z" })).toBeNull(); // exactly 14 days ago
  });
  it("tells a Main-only company to open a Satellite first", () => {
    expect(hqRelocationHint(main, "EPWA", [main], null)).toBe("Open a Satellite FBO at your target airport first. HQ can only be relocated to an existing Satellite FBO.");
    expect(hqRelocationHint(main, "EPWA", [main, sat("EPGD", true)], null)).toContain("being decommissioned");
  });
  it("explains the flow when satellites exist, and surfaces cooldown/finance blocks on HQ and targets", () => {
    const bases = [main, sat("EPGD")], block = { kind: "cooldown" as const, reason: "cooldown text" };
    expect(hqRelocationHint(main, "EPWA", bases, null)).toContain("Relocate HQ here");
    expect(hqRelocationHint(main, "EPWA", bases, block)).toBe("cooldown text");
    expect(hqRelocationHint(sat("EPGD"), "EPWA", bases, block)).toBe("cooldown text");
    expect(hqRelocationHint(sat("EPGD"), "EPWA", bases, null)).toBeNull();
    expect(hqRelocationHint(sat("EPGD", true), "EPWA", bases, null)).toContain("decommissioned");
    expect(hqRelocationHint(sat("EPKK"), "EPKK", bases, block)).toBeNull(); // HQ moved onto a satellite airport: nothing to explain
  });
});

describe("CR-123 fboWeeklyUpkeep", () => {
  const rules = { fob_main_upkeep: 250, fob_satellite_upkeep: 125, fob_fuel_upkeep: 50, fob_handling_upkeep: 35, fob_maintenance_upkeep: 25, fob_warehouse_upkeep: 50, fob_size_multipliers: [0.7, 0.85, 1, 1.25, 1.6, 2, 3] };
  it("scales the base part with airport size, as fob_weekly_cost does", () => {
    expect([1, 3, 4, 7].map((size) => fboWeeklyUpkeep(rules, { base_type: "MAIN" }, size))).toEqual([175, 250, 312.5, 750]);
    expect(fboWeeklyUpkeep(rules, { base_type: "SATELLITE" }, 6)).toBe(250);
  });
  it("adds modules at a flat price", () => {
    expect(fboWeeklyUpkeep(rules, { base_type: "MAIN", has_fuel_contract: true, has_handling_desk: true, has_maintenance_bay: true, has_warehouse: true }, 7)).toBe(910);
  });
});
