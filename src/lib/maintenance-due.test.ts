import { describe, expect, it } from "vitest";
import { dueLabel, maintenanceDue, maintenanceDueConfig, reliabilityAfter, warnWindow } from "./maintenance";

const cfg = maintenanceDueConfig({ maintenance_a_check_interval_hours: 100, maintenance_c_check_interval_hours: 600, maintenance_d_check_interval_hours: 2400 });
const row = (id: string, a: number, c = 0, d = 0, extra: Record<string, unknown> = {}) => ({
  id, company_id: "co", registration: `SP-${id}`, ownership: "LEASED", status: "AVAILABLE", location_icao: "EPKT",
  hours_since_a_check: a, hours_since_c_check: c, hours_since_d_check: d, maintenance_status: "OPERATIONAL",
  type: { id: "B738", model: "737-800" }, ...extra,
});

describe("CR-53 maintenanceDue", () => {
  it("uses max(5 FH, 5 % of the interval) and economy overrides", () => {
    expect([warnWindow(cfg, "A"), warnWindow(cfg, "C"), warnWindow(cfg, "D")]).toEqual([5, 30, 120]);
    const custom = maintenanceDueConfig({ maintenance_due_warn_hours: 8, maintenance_due_warn_pct: 0 });
    expect(warnWindow(custom, "D")).toBe(8);
    expect(maintenanceDueConfig(undefined).interval.A).toBe(100);
  });

  it("flags A inside 5 FH and ignores aircraft outside the window", () => {
    const due = maintenanceDue([row("1", 96), row("2", 94)], "co", cfg);
    expect(due.map((d) => [d.id, d.kind, d.remaining, d.tone])).toEqual([["1", "A", 4, "amber"]]);
  });

  it("C beats A, D beats C (higher check resets lower ones)", () => {
    expect(maintenanceDue([row("1", 99, 580)], "co", cfg)[0]!.kind).toBe("C");
    expect(maintenanceDue([row("1", 99, 599, 2290)], "co", cfg)[0]!.kind).toBe("D");
  });

  it("includes owned, excludes Spot Rental, other companies and returned aircraft", () => {
    const due = maintenanceDue([
      row("own", 99, 0, 0, { ownership: "OWNED" }), row("rent", 99, 0, 0, { ownership: "RENTAL" }),
      row("other", 99, 0, 0, { company_id: "x" }), row("gone", 99, 0, 0, { returned_at: "2026-12-01" }),
    ], "co", cfg);
    expect(due.map((d) => d.id)).toEqual(["own"]);
    expect(maintenanceDue([row("1", 99)], null, cfg)).toEqual([]);
  });

  it("projects the leg in progress (counters grow only at settlement)", () => {
    const legs = [{ aircraft_id: "1", destination_icao: "EPWA", estimated_minutes: 180, status: "EN_ROUTE" }];
    const [d] = maintenanceDue([row("1", 93, 0, 0, { status: "EN_ROUTE" })], "co", cfg, legs);
    expect(d).toMatchObject({ kind: "A", remaining: 7, remainingAfterLeg: 4, legHours: 3, nextIcao: "EPWA", tone: "amber" });
    expect(dueLabel(d!)).toBe("A-check in 4 FH after landing");
    expect(maintenanceDue([row("1", 93)], "co", cfg, [{ ...legs[0]!, status: "COMPLETED" }])).toEqual([]);
  });

  it("red for overdue, AOG and major defect; defect without timer proposes A; red first", () => {
    const due = maintenanceDue([
      row("amber", 97), row("over", 130), row("aog", 10, 0, 0, { maintenance_status: "AOG" }),
      row("minor", 10, 0, 0, { maintenance_status: "MINOR_DEFECT" }),
    ], "co", cfg);
    expect(due.map((d) => [d.id, d.tone])).toEqual([["over", "red"], ["aog", "red"], ["amber", "amber"], ["minor", "amber"]]);
    expect(dueLabel(due[0]!)).toBe("A-check overdue 30 FH · ferry only");
    expect(dueLabel(due[1]!)).toBe("AOG · A-check");
  });

  it("CR-122: a minor defect far from any check is a defect, not a check due (LN-VAF)", () => {
    const [d] = maintenanceDue([row("vaf", 8.61, 86.42, 86.42, { maintenance_status: "MINOR_DEFECT", reliability_pct: 46.69 })], "co", cfg);
    expect(d).toMatchObject({ reason: "DEFECT", tone: "amber", remaining: 91.4, reliability: 46.7 });
    expect(dueLabel(d!)).toBe("Minor defect · reliability 46.7%");
    const [c] = maintenanceDue([row("a", 97, 0, 0, { maintenance_status: "MINOR_DEFECT" })], "co", cfg);
    expect(c!.reason).toBe("CHECK");
    expect(dueLabel(c!)).toBe("A-check in 3 FH");
    expect((["A", "MECHANIC", "C", "D"] as const).map((k) => reliabilityAfter(k, 46.7))).toEqual([56.7, 50, 95, 100]);
  });
});
