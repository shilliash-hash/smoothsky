import { describe, expect, it } from "vitest";
import { dispatchMaintenanceBlock, dueLabel, graceWindow, groundedInfo, maintenanceDue, maintenanceDueConfig, overdueEnforced, overdueZone } from "./maintenance";

const on = { mx_overdue_enforce_from: 1000 };
const cfg = maintenanceDueConfig({ maintenance_a_check_interval_hours: 100, maintenance_c_check_interval_hours: 600, maintenance_d_check_interval_hours: 2400, ...on });
const NOW = 2_000_000; // ms, after enforce_from (1000 s)
const ac = (a: number, c = 0, d = 0, extra: Record<string, unknown> = {}) => ({ hours_since_a_check: a, hours_since_c_check: c, hours_since_d_check: d, ownership: "LEASED", ...extra });

describe("CR-54 overdue zones", () => {
  it("grace = max(10 FH, 5 %) → A 10 / C 30 / D 120", () => {
    expect([graceWindow(cfg, "A"), graceWindow(cfg, "C"), graceWindow(cfg, "D")]).toEqual([10, 30, 120]);
  });
  it("zone boundaries", () => {
    expect(overdueZone(cfg, "A", 0)).toBe("OK");
    expect(overdueZone(cfg, "A", 0.1)).toBe("OVERDUE");
    expect(overdueZone(cfg, "A", 10)).toBe("OVERDUE");
    expect(overdueZone(cfg, "A", 10.1)).toBe("GROUNDED");
  });
  it("amnesty: nothing is enforced before mx_overdue_enforce_from", () => {
    expect(overdueEnforced(cfg, 500)).toBe(false);
    expect(groundedInfo(ac(500), cfg, 500)).toBeNull();
    expect(groundedInfo(ac(500), cfg, NOW)).toEqual({ kind: "A", over: 400 });
  });
  it("highest grounded check wins; rental is exempt; within grace is not grounded", () => {
    expect(groundedInfo(ac(105, 700), cfg, NOW)?.kind).toBe("C");
    expect(groundedInfo(ac(110.1, 0, 2600), cfg, NOW)?.kind).toBe("D");
    expect(groundedInfo(ac(105), cfg, NOW)).toBeNull();
    expect(groundedInfo(ac(500, 0, 0, { ownership: "RENTAL" }), cfg, NOW)).toBeNull();
  });
  it("dispatch block text", () => {
    expect(dispatchMaintenanceBlock("AOG")).toMatch(/AOG/);
    expect(dispatchMaintenanceBlock("OPERATIONAL", { kind: "C", over: 40 })).toMatch(/C-check overdue by 40 FH/);
    expect(dispatchMaintenanceBlock("OPERATIONAL", null)).toBeNull();
  });
  it("maintenanceDue marks overdue / grounded rows red", () => {
    const row = (id: string, a: number) => ({ id, company_id: "co", registration: id, ownership: "OWNED", status: "AVAILABLE", location_icao: "EPKT", hours_since_a_check: a, hours_since_c_check: 0, hours_since_d_check: 0, maintenance_status: "OPERATIONAL", type: { id: "B738", model: "737-800" } });
    const due = maintenanceDue([row("o", 105), row("g", 120)], "co", cfg, [], NOW);
    expect(due.map((d) => [d.id, d.zone, d.tone])).toEqual([["g", "GROUNDED", "red"], ["o", "OVERDUE", "red"]]);
    expect(dueLabel(due[0]!)).toMatch(/ferry only/);
  });
});
