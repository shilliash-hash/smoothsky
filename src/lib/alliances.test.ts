import { describe, expect, it } from "vitest";
import { allianceColumns, allianceDot, cooldownLabel, crewActive, validateCommission, fmtPoints, normalizeTag, showAllianceNav, validateAllianceForm } from "./alliances";

describe("CR-81 alliance helpers", () => {
  it("normalizes tags to 2-4 upper-case alphanumerics", () => {
    expect(normalizeTag("sk-y!x9z")).toBe("SKYX");
    expect(normalizeTag("")).toBe("");
  });
  it("mirrors the SQL name and tag limits", () => {
    expect(validateAllianceForm("ab", "AB")).toMatch(/Name/);
    expect(validateAllianceForm("x".repeat(33), "AB")).toMatch(/Name/);
    expect(validateAllianceForm("Sky Club", "S")).toMatch(/Tag/);
    expect(validateAllianceForm("Sky Club", "SKY")).toBeNull();
  });
  it("describes the cooldown in whole days and hides it once over", () => {
    const now = Date.UTC(2026, 11, 18, 12);
    expect(cooldownLabel(new Date(now + 3 * 86_400_000 - 1000).toISOString(), now)).toContain("3 days");
    expect(cooldownLabel(new Date(now + 3_600_000).toISOString(), now)).toContain("1 day.");
    expect(cooldownLabel(new Date(now - 1).toISOString(), now)).toBeNull();
    expect(cooldownLabel(null, now)).toBeNull();
  });
  it("shows the nav link only to admins, invitees or notified airlines before go-live", () => {
    expect(showAllianceNav({})).toBe(false);
    expect(showAllianceNav({ isAdmin: true })).toBe(true);
    expect(showAllianceNav({ pending: 1 })).toBe(true);
    expect(showAllianceNav({ notice: "removed" })).toBe(true);
  });
  it("counts the dot from columns already loaded", () => {
    expect(allianceDot(2, "x")).toBe(3);
    expect(allianceDot(null, null)).toBe(0);
    expect(allianceColumns({ alliance_pending: 2, alliance_notice: "n" })).toEqual({ pending: 2, notice: "n" });
    expect(allianceColumns(undefined)).toEqual({ pending: 0, notice: null });
  });
  it("formats points", () => { expect(fmtPoints(1234.56)).toBe("1,234.6"); expect(fmtPoints(null)).toBe("—"); });
});

describe("CR-81b helpers", () => {
  it("validateCommission respects the server maximum", () => {
    expect(validateCommission("10", 30)).toBe(10);
    expect(validateCommission("12,5", 30)).toBe(12.5);
    expect(validateCommission("31", 30)).toBeNull();
    expect(validateCommission("-1", 30)).toBeNull();
    expect(validateCommission("abc", 30)).toBeNull();
  });
  it("crewActive is false for finished flights", () => {
    expect(crewActive("COMPLETED")).toBe(false);
    expect(crewActive("CANCELLED")).toBe(false);
    expect(crewActive("EN_ROUTE")).toBe(true);
  });
});
