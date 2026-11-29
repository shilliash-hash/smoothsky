import { describe, expect, it } from "vitest";
import { airMailRange, industryMatch, industryProfile } from "./freight-matrix";

describe("freight matrix", () => {
  it("is deterministic for the same airport", () => {
    const a = { icao: "ENVA", lat: 63.45, lon: 10.92, size: 4, country: "NO" };
    expect(industryProfile(a)).toEqual(industryProfile(a));
  });
  it("gives every airport 1-2 exports and imports that never overlap", () => {
    for (const icao of ["EPPO", "KJFK", "PAJN", "SCEL", "FAOR", "YSSY"]) {
      const p = industryProfile({ icao, lat: 40, lon: 0, size: 3 });
      expect(p.exports.length).toBeGreaterThanOrEqual(1);
      expect(p.exports.length).toBeLessThanOrEqual(2);
      expect(p.imports.some(c => p.exports.includes(c))).toBe(false);
    }
  });
  it("scales air mail by airport size", () => {
    expect(airMailRange(1)).toEqual([50, 150]);
    expect(airMailRange(3)).toEqual([300, 1500]);
    expect(airMailRange(5)[0]).toBeGreaterThan(1500);
  });
  it("match only lists origin exports demanded at destination", () => {
    expect(industryMatch({ exports: ["PERISHABLE"], imports: [], airMailKg: [0, 0] }, { exports: [], imports: ["PERISHABLE", "PHARMA_COLD"], airMailKg: [0, 0] })).toEqual(["PERISHABLE"]);
    expect(industryMatch({ exports: ["ELECTRONICS"], imports: [], airMailKg: [0, 0] }, { exports: [], imports: ["PHARMA_COLD"], airMailKg: [0, 0] })).toEqual([]);
  });
});
