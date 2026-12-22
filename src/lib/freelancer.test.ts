import { describe, expect, it } from "vitest";
import { isFreelancer, progressPct } from "./freelancer";
import { keySection } from "./admin-sections";
import { dashboardRefreshKeys } from "./dashboard-operations";

describe("CR-97 freelancer helpers", () => {
  it("recognises only a freelancer business; older rows without the column are airlines", () => {
    expect(isFreelancer({ business_type: "FREELANCER" })).toBe(true);
    expect(isFreelancer({ business_type: "AIRLINE" })).toBe(false);
    expect(isFreelancer({})).toBe(false);
    expect(isFreelancer(null)).toBe(false);
  });
  it("clamps progress and never shows 100 % too early", () => {
    expect(progressPct(9_999, 10_000)).toBe(99);
    expect(progressPct(-50, 10_000)).toBe(0);
    expect(progressPct(20_000, 10_000)).toBe(100);
  });
  it("puts the settings in their own admin section and refreshes the status after a landing", () => {
    expect(keySection("freelancer_enabled")).toBe("freelancer");
    expect(dashboardRefreshKeys("c")).toContainEqual(["freelancer"]);
  });
});
