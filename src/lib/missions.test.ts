import { describe, expect, it } from "vitest";
import { missionPayout } from "./missions";
describe("missionPayout", () => {
  const deadline = "2026-01-01T12:00:00Z";
  it("pays the full fixed payout on time", () => {
    expect(missionPayout(5000, deadline, Date.parse("2026-01-01T11:59:00Z"))).toEqual({ amount: 5000, late: false });
  });
  it("cuts the payout by 50% after the deadline", () => {
    expect(missionPayout(5000, deadline, Date.parse("2026-01-01T12:01:00Z"))).toEqual({ amount: 2500, late: true });
  });
});

import { missionFleetFit } from "./missions";
describe("missionFleetFit", () => {
  const ac = (cargo: number, at: string, returned: string | null = null) => ({ returned_at: returned, location_icao: at, type: { cargo_kg: cargo } });
  it("blocks a 2,377 kg mission when the fleet maximum is 320 kg All-Cargo", () => {
    expect(missionFleetFit([ac(213, "EPGD")], 2377, "EPGD", 0.5)).toMatchObject({ capable: false, fleetMaxKg: 319, atOrigin: false, elsewhereIcao: null });
  });
  it("counts the All-Cargo bonus: 1,000 kg belly fits a 1,500 kg mission with +50%", () => {
    expect(missionFleetFit([ac(1000, "EPGD")], 1500, "EPGD", 0.5).capable).toBe(true);
  });
  it("flags repositioning when the capable aircraft is parked elsewhere", () => {
    expect(missionFleetFit([ac(2000, "EPWA")], 1500, "EPGD", 0.5)).toMatchObject({ capable: true, atOrigin: false, elsewhereIcao: "EPWA" });
  });
  it("ignores returned aircraft", () => {
    expect(missionFleetFit([ac(5000, "EPGD", "2026-01-01")], 1500, "EPGD", 0.5).capable).toBe(false);
  });
  it("can accept only with a capable aircraft available at the origin", () => {
    const fit = missionFleetFit([{ ...ac(1200, "LJPO"), registration: "SP-KMA", status: "AVAILABLE" }], 1500, "LJPO", 0.5);
    expect(fit).toMatchObject({ atOrigin: true, readyRegistration: "SP-KMA", readyKg: 1800 });
  });
  it("an aircraft at the origin that is busy does not allow accepting", () => {
    expect(missionFleetFit([{ ...ac(1200, "LJPO"), status: "IN_FLIGHT" }], 1500, "LJPO", 0.5).atOrigin).toBe(false);
  });
  it("a too-small aircraft at the origin does not allow accepting", () => {
    expect(missionFleetFit([ac(213, "LJPO"), ac(2000, "EPGD")], 1500, "LJPO", 0.5)).toMatchObject({ capable: true, atOrigin: false, elsewhereIcao: "EPGD" });
  });
});

import { communityBoardNotes, missionBoardFit, missionBlockReason, type Mission } from "./missions";
describe("CR-62 board fit (server verdict from get_mission_board)", () => {
  const base: Mission = {
    id: "m1", category: "MEDEVAC", status: "OPEN", origin_icao: "EGPG", destination_icao: "EGQL", distance_nm: 80, cargo_kg: 200,
    passengers: 0, payout: 5000, deadline_hours: 3, expires_at: "2026-12-13T00:00:00Z", deadline_at: null, accepted_by: null,
    flight_id: null, final_payout: null, delivered_late: false, is_crisis: false, crisis_tag: null, is_local: true,
    local_title: "Blood bank resupply", local_story: null, near_nm: null, near_registration: null, fit_block: "RUNWAY_ORIGIN",
  };
  const fleet = [{ returned_at: null, location_icao: "EGPK", registration: "LN-VAF", type: { cargo_kg: 3000, pax: 50 } }];
  it("explains a pickup runway too short for the whole fleet (EGPG / LN-VAF case)", () => {
    expect(missionBoardFit(base, fleet)).toEqual({ kind: "NONE", reason: "Runway at EGPG too short for your fleet" });
  });
  it("names the destination runway, range and load", () => {
    expect(missionBlockReason({ ...base, fit_block: "RUNWAY_DEST" })).toBe("Runway at EGQL too short for your fleet");
    expect(missionBlockReason({ ...base, fit_block: "RANGE" })).toBe("Beyond your fleet's range (80 NM)");
    expect(missionBlockReason({ ...base, fit_block: "LOAD" })).toBe("No fitting aircraft (req. 200 kg)");
  });
  it("uses the server's nearest fitting aircraft", () => {
    expect(missionBoardFit({ ...base, fit_block: null, near_nm: 35.4, near_registration: "SP-CAR" }, fleet)).toEqual({ kind: "NEAR", nm: 35, registration: "SP-CAR" });
  });
  it("hides offers nothing in the fleet can fly and keeps the nearest flyable first (D2)", () => {
    const ok = (id: string, nm: number): Mission => ({ ...base, id, fit_block: null, near_nm: nm, near_registration: "LN-VAF" });
    const notes = communityBoardNotes([base, ok("far", 140), ok("near", 20), { ...ok("crisis", 1), is_crisis: true }], fleet, 6);
    expect(notes.map((n) => n.mission.id)).toEqual(["near", "far"]);
  });
  it("without an airline fleet keeps every offer as a teaser", () => {
    expect(communityBoardNotes([base], [], 6).map((n) => n.fit.kind)).toEqual(["NO_FLEET"]);
  });
});

// CR-71 (docs/sql/0163): category pills mirror SQL mission_class_tier_ok
import { missionClassAllows, missionFleetFitFor, aircraftFitsMission, MISSION_CLASSES } from "./missions";
describe("CR-71 mission category pills", () => {
  it("tier ranges match the SQL rule", () => {
    expect(missionClassAllows("GA_T1_T3", 1)).toBe(true);
    expect(missionClassAllows("GA_T1_T3", 4)).toBe(false);
    expect(missionClassAllows("CARGO_T2_T3", 1)).toBe(false);
    expect(missionClassAllows("CARGO_T4_T5", 5)).toBe(true);
    expect(missionClassAllows("LONGHAUL_T7", 6)).toBe(false);
    expect(missionClassAllows(null, 7)).toBe(true);
    expect(missionClassAllows("GA_T1_T3", null)).toBe(false);
  });
  it("labels are the player-facing names", () => {
    expect(MISSION_CLASSES.REGIONAL_T5.label).toBe("Regional - T5");
    expect(MISSION_CLASSES.CARGO_T6_T7.label).toBe("Cargo - T6-T7");
  });
  const t7 = { returned_at: null, location_icao: "EGLL", status: "AVAILABLE", registration: "G-T7", type: { cargo_kg: 50000, pax: 350, tier: 7 } };
  const t2 = { returned_at: null, location_icao: "EGLL", status: "AVAILABLE", registration: "G-T2", type: { cargo_kg: 500, pax: 12, tier: 2 } };
  const ga = { category: "CHARTER", cargo_kg: 50, passengers: 2, origin_icao: "EGLL", aircraft_class: "GA_T1_T3" };
  it("a widebody at the origin does not make a GA mission ready", () => {
    expect(missionFleetFitFor([t7], ga, 0.5).atOrigin).toBe(false);
    expect(missionFleetFitFor([t7, t2], ga, 0.5).readyRegistration).toBe("G-T2");
    expect(aircraftFitsMission(t7, ga, 0.5)).toBe(false);
    expect(aircraftFitsMission(t7, { ...ga, aircraft_class: null }, 0.5)).toBe(true);
  });
  it("TIER block names the pill", () => {
    expect(missionBlockReason({ fit_block: "TIER", aircraft_class: "BIZJET_T4" } as never)).toBe("Needs a Bizjet - T4 aircraft");
  });
});
