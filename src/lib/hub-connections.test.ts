import { describe, expect, it } from "vitest";
import { hubAircraft, hubBonusLine, hubFlightHint, hubRowState, hubSectors, pctLabel, type HubBoard, type HubConnection } from "./hub-connections";
import { distanceNm } from "./dispatch-engine";

const now = Date.parse("2026-12-21T12:00:00Z");
const EGLL = { icao: "EGLL", lat: 51.47, lon: -0.46 }, LTFM = { icao: "LTFM", lat: 41.26, lon: 28.74 }, LOWW = { icao: "LOWW", lat: 48.11, lon: 16.57 }, EGKK = { icao: "EGKK", lat: 51.15, lon: -0.19 };
const total = distanceNm(EGLL, LTFM);
const conn = (over: Partial<HubConnection> = {}): HubConnection => ({
  id: "c1", hub_icao: "EGLL", hub_name: "Heathrow", hub_country: "GB", hub_lat: EGLL.lat, hub_lon: EGLL.lon, dest_icao: "LTFM", dest_name: "Istanbul", dest_country: "TR",
  dest_lat: LTFM.lat, dest_lon: LTFM.lon, dest_runway_ft: 12000, hub_level: 3, pct: 0.3, distance_nm: total, status: "OPEN",
  open_to_all_at: "2026-12-21T15:20:00Z", expires_at: "2026-12-22T03:20:00Z", mine: false, priority: false, claim: null, ...over,
});
const mine = conn({ mine: true, status: "CLAIMED", claim: { aircraft_id: "a1", registration: "SP-ABC", aircraft_icao: "EGLL", current_icao: "EGLL", remaining_nm: total,
  min_progress_nm: total * 0.2, sectors: 0, in_flight: false, deadline_at: null, pending_sc: 0, paid_sc: null, late: false } });
const board = (connections: HubConnection[] = []): HubBoard => ({ enabled: true, bonus_enabled: true, connections, need_flights: 3, active_days: 30, min_level: 2, max_sectors: 3,
  deadline_hours: 48, late_factor: 0.5, used_today: false, server_time: now,
  my_hubs: [{ icao: "EGLL", level: 3, pct: 0.02, flights: 5, active: true }, { icao: "LOWW", level: 2, pct: 0.01, flights: 1, active: false }] });
const flight = { aircraftId: "a1", origin: "EGLL", revenue: 10_000, ferry: false };

describe("CR-96 hub connections", () => {
  it("shows who may take an offer", () => {
    expect(hubRowState(conn(), now)).toBe("LOCKED");
    expect(hubRowState(conn({ priority: true }), now)).toBe("PRIORITY");
    expect(hubRowState(conn(), Date.parse("2026-12-21T15:20:00Z"))).toBe("OPEN");
    expect(hubRowState(mine, now)).toBe("MINE");
  });
  it("counts flights like the SQL reach check", () => {
    expect(hubSectors(1500, 1500, 3)).toBe(1);
    expect(hubSectors(1501, 1500, 3)).toBe(2);
    expect(hubSectors(2228, 825, 3)).toBeNull();
    expect(hubSectors(2227, 825, 3)).toBe(3);
    expect(hubSectors(100, 0, 3)).toBeNull();
  });
  it("offers only aircraft that can be assigned", () => {
    const f = (id: string, over = {}) => ({ id, registration: id, location_icao: "EGLL", returned_at: null, status: "AVAILABLE", ownership: "OWNED", type: { range_nm: 2000 }, ...over });
    expect(hubAircraft([f("ok"), f("rent", { ownership: "RENTAL" }), f("away", { location_icao: "EPWA" }), f("busy", { status: "EN_ROUTE" }), f("short", { type: { range_nm: 300 } }), f("long", { type: { range_nm: 5000 } })], conn(), 3).map((x) => x.id)).toEqual(["long", "ok"]);
  });
  it("final flight, stopover, detour and no progress", () => {
    const b = board([mine]);
    const final = hubFlightHint(b, { ...flight, destination: LTFM, distance: total });
    expect(final).toMatchObject({ kind: "CONNECTION", state: "FINAL" }); expect(final!.amount).toBeCloseTo(3000, 0);
    const d = distanceNm(EGLL, LOWW), stop = hubFlightHint(b, { ...flight, destination: LOWW, distance: d });
    expect(stop).toMatchObject({ state: "STOP" }); expect(stop!.amount).toBeLessThanOrEqual(3000);
    expect(hubFlightHint(b, { ...flight, destination: LOWW, distance: d * 2 })!.amount).toBeCloseTo(stop!.amount / 2, 5);
    expect(hubFlightHint(b, { ...flight, destination: EGKK, distance: 22 })).toMatchObject({ state: "NO_PROGRESS" });
  });
  it("hub bonus for other flights, never for ferry", () => {
    expect(hubFlightHint(board(), { ...flight, destination: LOWW, distance: 700 })).toMatchObject({ kind: "HUB", amount: 200 });
    expect(hubFlightHint(board([mine]), { ...flight, aircraftId: "a2", destination: LTFM, distance: total })).toMatchObject({ kind: "HUB" });
    expect(hubFlightHint(board(), { ...flight, ferry: true, destination: LOWW, distance: 700 })).toBeNull();
    expect(hubFlightHint(null, { ...flight, destination: LOWW, distance: 700 })).toBeNull();
  });
  it("labels", () => {
    expect(pctLabel(0.25)).toBe("+25 %"); expect(pctLabel(0.025)).toBe("+2.5 %");
    expect(hubBonusLine(board(), "EGLL")).toBe("Hub bonus +2 % on your flights here");
    expect(hubBonusLine(board(), "LOWW")).toBe("Hub bonus +1 % after 2 more flights here (1/3 in 30 days)");
    expect(hubBonusLine(board(), "EPWA")).toBeNull();
  });
});
