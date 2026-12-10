import { describe, expect, it } from "vitest";
import { formatVs, gradeShares, landingNote, pilotCareerQuery, type PilotCareer } from "./career";
import { dashboardRefreshKeys } from "./dashboard-operations";

const career = (last: PilotCareer["last"]): PilotCareer => ({
  flights: 3, acars_flights: 2, hours: 4.2, distance_nm: 380, countries: 1, airports: 3, avg_vs: 120, best_vs: 84,
  grades: { butter: 1, smooth: 1, normal: 0, hard: 0 }, favourite_type: null, longest_leg: null, last,
});

describe("0128 career helpers", () => {
  it("adds a landing note only for the flight that just arrived", () => {
    const c = career({ flight_id: "f1", flight_number: "SSK1", origin: "EPGD", destination: "EPWA", landing_vs: 84, grade: "BUTTER", completed_at: "2026-12-10T10:00:00Z" });
    expect(landingNote(c, "f1")).toBe("🧈 Butter · 84 fpm");
    expect(landingNote(c, "other")).toBeNull();
    expect(landingNote(null, "f1")).toBeNull();
  });
  it("omits the note for flights without an ACARS touchdown", () => {
    const c = career({ flight_id: "f1", flight_number: null, origin: "EPGD", destination: "EPWA", landing_vs: null, grade: null, completed_at: "2026-12-10T10:00:00Z" });
    expect(landingNote(c, "f1")).toBeNull();
  });
  it("computes grade shares and hides the bar without graded landings", () => {
    expect(gradeShares({ butter: 1, smooth: 1, normal: 2, hard: 0 }).map(s => s.pct)).toEqual([25, 25, 50, 0]);
    expect(gradeShares({ butter: 0, smooth: 0, normal: 0, hard: 0 })).toEqual([]);
    expect(gradeShares(undefined)).toEqual([]);
  });
  it("formats touchdowns", () => {
    expect(formatVs(84.4)).toBe("84 fpm");
    expect(formatVs(null)).toBe("—");
  });
  it("caches the career for 30 min without polling or focus refetch", () => {
    expect(pilotCareerQuery.staleTime).toBe(30 * 60_000);
    expect(pilotCareerQuery.refetchInterval).toBe(false);
    expect(pilotCareerQuery.refetchOnWindowFocus).toBe(false);
  });
  it("arrival refresh marks the career stale but never the polled board", () => {
    const keys = dashboardRefreshKeys("c1");
    expect(keys).toContainEqual(["pilot-career"]);
    expect(keys).not.toContainEqual(["operational-board", "c1"]);
  });
});
