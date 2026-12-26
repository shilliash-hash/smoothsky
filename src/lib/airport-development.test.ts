// @vitest-environment node
import { describe, expect, it } from "vitest";
import { devCapRoom, devLevelLabel, devProgressLabel, opsOpenShipments, opsShipmentsSummary, specialOpsBoardQuery, timeLeft } from "./airport-development";
import { radarImportance } from "./radar-cells";
import { readFileSync } from "node:fs";

const card = { enabled: true, level: 2, max_level: 5, progress_pct: 45.9, frozen: false };

describe("CR-65 airport development helpers", () => {
  it("labels levels from L1", () => {
    expect(devLevelLabel(null)).toBe("L1");
    expect(devLevelLabel(0)).toBe("L1");
    expect(devLevelLabel(3)).toBe("L3");
  });
  it("describes progress, max, hold and off", () => {
    expect(devProgressLabel(card)).toBe("L2 · 45 % to L3");
    expect(devProgressLabel({ ...card, level: 5 })).toBe("L5 · max");
    expect(devProgressLabel({ ...card, frozen: true })).toBe("L2 · on hold");
    expect(devProgressLabel({ ...card, enabled: false })).toBe("L2");
  });
  it("CR-70: shows what is left of the airline's daily cap", () => {
    const base = { target_pax: 840, target_cargo_kg: 9000 };
    expect(devCapRoom({ ...base, my_today_pct: null, cap_pct: 20 })).toBeNull();
    expect(devCapRoom({ ...base, my_today_pct: 8, cap_pct: 20 })).toMatchObject({ used: 8, cap: 20, roomPct: 12, full: false, pax: 100, kg: 1080 });
    expect(devCapRoom({ ...base, my_today_pct: 25, cap_pct: 20 })).toMatchObject({ roomPct: 0, full: true, pax: 0, kg: 0 });
  });
  it("counts shipments by state", () => {
    expect(opsShipmentsSummary([{ status: "AVAILABLE" }, { status: "IN_FLIGHT" }, { status: "DELIVERED" }, { status: "RESERVED" }]))
      .toEqual({ open: 1, moving: 2, delivered: 1, total: 4 });
  });
  it("formats time left", () => {
    const now = Date.UTC(2026, 11, 13, 12);
    expect(timeLeft(new Date(now + 76 * 3_600_000).toISOString(), now)).toBe("3 d 4 h");
    expect(timeLeft(new Date(now + 5 * 3_600_000).toISOString(), now)).toBe("5 h");
    expect(timeLeft(new Date(now - 1).toISOString(), now)).toBe("expired");
  });
  it("ranks developed airports higher on the radar, L1 unchanged", () => {
    const base = { ops_7d: 4, parked: 1, fbo_n: 0 };
    expect(radarImportance({ ...base })).toBe(radarImportance({ ...base, dev_level: 1 }));
    expect(radarImportance({ ...base, dev_level: 3 })).toBe(radarImportance(base) + 20);
  });
});

describe("CR-65 migration guards (docs/sql/0155)", () => {
  const sql = readFileSync("docs/sql/0155_cr65_airport_development.sql", "utf8");
  it("ships disabled, with decay off and a daily cron", () => {
    expect(sql).toMatch(/\('airport_dev_enabled',\s*'false'/);
    expect(sql).toMatch(/\('airport_dev_decay_enabled',\s*'false'/);
    expect(sql).toContain("cron.schedule('smoothsky-airport-dev', '15 3 * * *'");
  });
  it("keeps admin RPCs behind is_admin()", () => {
    for (const fn of ["admin_airport_dev_list", "admin_airport_dev_owners", "admin_airport_dev_freeze", "admin_airport_dev_set", "admin_airport_dev_tick"]) {
      const body = sql.slice(sql.indexOf(`FUNCTION public.${fn}(`));
      expect(body.slice(0, 600)).toContain("IF NOT is_admin()");
    }
  });
});

import { myBaseToday, untilUtcMidnight, type MyBasesDev } from "./airport-development";
describe("CR-74 home base panel helpers", () => {
  const dev: MyBasesDev = { enabled: true, max_level: 5, cap_pct: 20, day: "2026-12-15", airports: [] };
  it("shows today's share and segments", () => {
    const t = myBaseToday(dev, { icao: "ENVA", level: 2, progress_pct: 45, frozen: false, my_today_pct: 8, target_pax: 10000, target_cargo_kg: 500000 }, new Date("2026-12-15T18:00:00Z"));
    expect(t).toEqual({ used: 8, cap: 20, full: false, segments: 4, roomPct: 12, pax: 1200, kg: 60000 });
  });
  it("treats a cached value from yesterday as 0 after 00:00 UTC", () => {
    expect(myBaseToday(dev, { icao: "ENVA", level: 2, progress_pct: 45, frozen: false, my_today_pct: 20, target_pax: 1, target_cargo_kg: 1 }, new Date("2026-12-16T00:01:00Z")).used).toBe(0);
  });
  it("marks the cap as used up", () => {
    expect(myBaseToday(dev, { icao: "ENGM", level: 1, progress_pct: 12, frozen: false, my_today_pct: 20, target_pax: 1, target_cargo_kg: 1 }, new Date("2026-12-15T10:00:00Z")).full).toBe(true);
  });
  it("counts down to 00:00 UTC", () => { expect(untilUtcMidnight(new Date("2026-12-15T18:24:00Z"))).toBe("5 h 36 min"); });
});

describe("CR-107 Airport Special Ops tab", () => {
  it("counts only shipments this airline can reserve", () => {
    const rows = [
      { state: "AVAILABLE", rofr_mine: false }, { state: "ROFR", rofr_mine: true }, { state: "ROFR", rofr_mine: false },
      { state: "RESERVED", rofr_mine: false }, { state: "IN_FLIGHT", rofr_mine: false },
    ] as never;
    expect(opsOpenShipments({ contracts: rows })).toHaveLength(2);
  });
  it("reads once and never polls", () => {
    expect(specialOpsBoardQuery.staleTime).toBe(600_000);
    expect(specialOpsBoardQuery.refetchInterval).toBe(false);
    expect(specialOpsBoardQuery.refetchOnWindowFocus).toBe(false);
  });
});
