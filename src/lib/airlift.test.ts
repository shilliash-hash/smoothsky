import { describe, expect, it } from "vitest";
import { airliftBoardQuery, airliftDispatchHint, airliftPayoutPct, airliftProgress, airliftSoloFactor, airliftUnits, type AirliftBoard } from "./airlift";

const board = (over: Partial<AirliftBoard> = {}): AirliftBoard => ({
  id: "a", kind: "EARTHQUAKE", direction: "SUPPLY_KG", title: "M 7.3", headline: null, status: "ACTIVE",
  goal: 4000, delivered: 1000, reserved: 1000, opens_at: "2026-12-11T00:00:00Z", deadline_at: new Date(Date.now() + 3_600_000).toISOString(),
  extended: false, goal_reached_at: null, finalized_at: null, payout_pct: null, bonus_paid: null, bonus_pool_estimate: 0,
  epi_lat: 54, epi_lon: 18, zone_radius_nm: 150, min_nm: 100,
  rules: { reservation_pct: 0.25, min_load_kg: 300, min_load_pax: 4, min_load_pct: 0.5, cluster_nm: 30, decay_step_pct: 25, decay_floor_pct: 25,
    bonus_pool_pct: 0.25, solo_free_share: 0.4, solo_min_factor: 0.5, extension_hours: 24, extension_min_pct: 0.75 },
  pilots: 1, flights: 1, zone: [{ icao: "ZSTR", name: "Strip", role: "STRIP", credit_factor: 1.5, nm: 10, lat: 54.1, lon: 18, runway_ft: 3000 }],
  web: [], me: { flights: 0, credit: 0, bonus: null, badges: [], rows: [] }, ...over,
});
const far = { icao: "FAR1", lat: 57, lon: 18 };       // ~180 NM north of the epicentre
const strip = { icao: "ZSTR", lat: 54.1, lon: 18 };
const load = { cargoKg: 1200, passengers: 0, capacityKg: 1500, seats: 0 };

describe("CR-49 airlift helpers", () => {
  it("caches the board 5 min without polling", () => {
    expect(airliftBoardQuery.staleTime).toBe(5 * 60_000);
    expect(airliftBoardQuery.refetchInterval).toBe(false);
    expect(airliftBoardQuery.refetchOnWindowFocus).toBe(false);
  });
  it("follows the D1 curve and D4 thresholds", () => {
    expect([0.2, 0.4, 0.7, 1].map((s) => airliftSoloFactor(s))).toEqual([1, 1, 0.75, 0.5]);
    expect([0.49, 0.5, 0.8, 1].map(airliftPayoutPct)).toEqual([0, 0.25, 0.5, 1]);
  });
  it("formats units and progress", () => {
    expect(airliftUnits(850, "SUPPLY_KG")).toBe("850 kg");
    expect(airliftUnits(12400, "SUPPLY_KG")).toBe("12.4 t");
    expect(airliftUnits(120, "EVAC_PAX")).toBe("120 PAX");
    expect(airliftProgress({ goal: 4000, delivered: 1000, reserved: 1000 })).toEqual({ delivered: 0.25, reserved: 0.25, pct: 25 });
  });
  it("predicts enlisting with the strip factor and the 25 % cap", () => {
    const h = airliftDispatchHint(board(), far, strip, load, { ferry: false, acars: true });
    expect(h).toMatchObject({ state: "enlist", credit: 1000, capped: true });
  });
  it("explains why a zone flight will not count", () => {
    expect(airliftDispatchHint(board(), { icao: "IN", lat: 55, lon: 18 }, strip, load, { ferry: false, acars: true })).toMatchObject({ state: "blocked", reason: "INSIDE_ZONE" });
    expect(airliftDispatchHint(board(), far, strip, { ...load, cargoKg: 100 }, { ferry: false, acars: true })).toMatchObject({ reason: "LOAD_TOO_SMALL" });
    expect(airliftDispatchHint(board({ delivered: 3000 }), far, strip, load, { ferry: false, acars: true })).toMatchObject({ reason: "GOAL_RESERVED" });
    expect(airliftDispatchHint(board(), far, { icao: "ELSE", lat: 50, lon: 10 }, load, { ferry: false, acars: true })).toBeNull();
  });
});
