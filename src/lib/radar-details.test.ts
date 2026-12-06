import { describe, expect, it } from "vitest";
import { industryMatch, industryProfile } from "./freight-matrix";
import { etaRemainingLabel, headingLabel, poolRatio, radarBaseSynergy, radarRangeStatus, telemetryAgeLabel, zuluTimeLabel } from "./radar-details";

const airport = (icao: string, lat = 50, lon = 20) => ({ icao, lat, lon, size: 4, country: "PL", elevation_ft: 500 });

describe("radar detail local calculations", () => {
  it("compares both freight directions using only airports already in memory", () => {
    const selected = airport("ESSA");
    const main = airport("EPGD");
    const result = radarBaseSynergy(selected, [
      { airport_icao: "ESSA", base_type: "MAIN" },
      { airport_icao: "EPGD", base_type: "SATELLITE" },
      { airport_icao: "MISSING", base_type: "SATELLITE" },
    ], [selected, main]);
    const expectedToBase = industryMatch(industryProfile(selected), industryProfile(main));
    const expectedFromBase = industryMatch(industryProfile(main), industryProfile(selected));
    if (expectedToBase.length === 0 && expectedFromBase.length === 0) {
      expect(result).toEqual([]);
    } else {
      expect(result).toEqual([{ icao: "EPGD", baseType: "SATELLITE", toBase: expectedToBase, fromBase: expectedFromBase }]);
    }
  });

  it("clamps pool bars and handles an unavailable capacity without division errors", () => {
    expect(poolRatio(25, 100)).toBe(0.25);
    expect(poolRatio(150, 100)).toBe(1);
    expect(poolRatio(-5, 100)).toBe(0);
    expect(poolRatio(10, 0)).toBe(0);
  });

  it("marks the exact catalogue range as reachable and rejects anything beyond it", () => {
    expect(radarRangeStatus(500, 500)).toBe("IN RANGE");
    expect(radarRangeStatus(500.01, 500)).toBe("EXCEEDS RANGE");
    expect(radarRangeStatus(100, 0)).toBeNull();
  });

  it("formats heading and telemetry age from existing flight fields", () => {
    expect(headingLabel(248)).toBe("248° WSW");
    expect(headingLabel(-1)).toBe("359° N");
    expect(headingLabel(null)).toBe("—");
    expect(telemetryAgeLabel("2026-12-06T00:00:00Z", Date.parse("2026-12-06T00:00:12Z"))).toBe("12s ago");
    expect(telemetryAgeLabel(null, Date.now())).toBe("Awaiting GPS");
  });

  it("formats the existing route timestamps without timers or data reads", () => {
    const now = Date.parse("2026-12-06T00:00:00Z");
    expect(zuluTimeLabel("2026-12-06T00:03:45Z")).toBe("00:03Z");
    expect(etaRemainingLabel("2026-12-06T01:24:00Z", now)).toBe("1h 24m remaining");
    expect(etaRemainingLabel(null, now)).toBe("After departure");
  });
});
