import { describe, expect, it } from "vitest";
import { chartModel, fmtDir, mismatchReason, nearestPoint, type WeatherOps } from "./weather-ops";

const base: WeatherOps = {
  match: "MATCH", level: 2, conditions: ["CROSSWIND", "GUSTS"], airport: "EPWA", station: "EPWA", station_nm: 0,
  metar: { wdir: 240, wspd: 20, wgst: 30, raw: "EPWA 191530Z 24020G30KT" }, flight_cat: "VFR", touchdown_at: null,
  final_track: 330, xwind_kt: 20, headwind_kt: 0, sim_wdir: 240, sim_wspd: 21, sim_vis_m: null, drift_err_kt: 0.4,
  rep_mult: 1.2, punct_exempt: true, bonus_sc: 1200, bonus_note: null, is_record: true,
  samples: [[-120, 1440, 240, 24], [-60, 720, 240, 22], [0, 0, 240, 20], [5, 0, 240, 20]], sim: "MSFS",
};

describe("CR-85 chart model", () => {
  it("one kt axis covering gusts + tolerance, time ends at touchdown", () => {
    const m = chartModel(base);
    expect(m.maxKt).toBe(40);
    expect(m.minT).toBe(-120);
    expect(m.x(0)).toBe(m.width - m.pad.r);
    expect(m.points).toHaveLength(3);                       // rollout sample (t > 0) left out
    expect(m.simPath?.startsWith("M")).toBe(true);
    expect(m.bandTop! < m.metarY! && m.metarY! < m.bandBottom!).toBe(true);
  });
  it("no samples = no path, no crash; no METAR = no band", () => {
    const m = chartModel({ ...base, samples: [], metar: null });
    expect(m.simPath).toBeNull();
    expect(m.metarY).toBeNull();
    expect(m.minT).toBe(-60);
  });
  it("nearest point for the crosshair", () => {
    const m = chartModel(base);
    expect(nearestPoint(m, m.x(-55))?.t).toBe(-60);
  });
  it("direction format", () => {
    expect(fmtDir(5)).toBe("005°");
    expect(fmtDir(null)).toBe("VRB");
  });
});

describe("CR-85c mismatch reason", () => {
  const mis: WeatherOps = { ...base, match: "MISMATCH", level: 0, conditions: [], metar: { wdir: 100, vfrom: 70, vto: 140, wspd: 12 }, sim_wdir: 165, sim_wspd: 12 };
  it("names the direction, the limit and the variable sector", () => {
    expect(mismatchReason(mis)).toBe("Wind direction differs by 65° (limit 30°): METAR 100°, variable 070°–140°, simulator 165°.");
  });
  it("names a speed gap first", () => {
    expect(mismatchReason({ ...mis, sim_wspd: 0, sim_wdir: null })).toContain("more than 10 kt below the METAR (12 kt)");
    expect(mismatchReason({ ...mis, sim_wspd: 40 })).toContain("far above");
  });
  it("only for a plain mismatch", () => {
    expect(mismatchReason({ ...mis, match: "MATCH" })).toBeNull();
    expect(mismatchReason({ ...mis, metar: null })).toBeNull();
  });
});

import { pirepSchema } from "./acars-gateway";
describe("CR-85 PIREP schema", () => {
  const base = { fuel_used_gal: 120, landing_rate_fpm: -140, flight_time_hours: 1.2 };
  it("keeps ACARS 1.6.0 approach samples", () => {
    const wx = { v: 1, sim: "MSFS", touchdown_at: 1766000400, samples: [[-10, 52.1, 20.9, 300, 132.5, 331, 240, 19.5, 9000], [-5, 52.11, 20.9, 150, 131, 331, null, null, null]] };
    expect(pirepSchema.parse({ ...base, wx }).wx).toEqual(wx);
  });
  it("old clients and malformed evidence never fail the PIREP", () => {
    expect(pirepSchema.parse(base).wx).toBeUndefined();
    expect(pirepSchema.parse({ ...base, wx: { samples: "x" } }).wx).toBeUndefined();
    expect(pirepSchema.parse({ ...base, wx: { samples: Array.from({ length: 61 }, () => [0, 0, 0, 0, 0, 0]) } }).wx).toBeUndefined();
    expect(pirepSchema.safeParse({ ...base, wx: { samples: [[1, 2]] } }).success).toBe(true);
  });
});
