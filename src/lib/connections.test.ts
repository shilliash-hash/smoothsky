import { describe, expect, it, vi } from "vitest";
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: vi.fn() } }));
import { activeConnections, connectionHub, connectionsQuery, destinationLabel, isUrgent, liveRows, satisfactionTrend, seatSplit, timeLeft, waitingOn, waitingTotal, type ConnectionBoard, type ConnectionRow, type WorldConnection, bestParked, expectedLoad, hubTargets, localPax, worldConnectionsQuery } from "./connections";
import { dashboardRefreshKeys } from "./dashboard-operations";
import { keySection } from "./admin-sections";
import { isPrintable, telexLines, TELEX_WIDTH, type AcarsDailyReport } from "./acars-daily-report";

const now = Date.parse("2026-12-29T12:00:00Z");
const row = (p: Partial<ConnectionRow>): ConnectionRow => ({ from: "ENVA", to: "BIAR", pax: 14, expires_at: "2026-12-30T19:00:00Z", kind: "ROUTE", airline: null, ally: false, flight_number: "NS101", ...p });
const board: ConnectionBoard = { enabled: true, eligible: true, hubs: [{ icao: "ENVA", satisfaction: 72, week_ago: 68, waiting: 20 }], rows: [row({}), row({ to: "EPWA", pax: 6, expires_at: "2026-12-29T21:00:00Z", kind: "FOREIGN", airline: "Baltic Wings", flight_number: null }), row({ to: "EGPH", expires_at: "2026-12-29T11:59:00Z" })] };

describe("connecting passengers", () => {
  it("shows nothing before the migration, when switched off or for freelancers", () => {
    expect(activeConnections(null)).toBeNull();
    expect(liveRows({ ...board, enabled: false }, now)).toEqual([]);
    expect(connectionHub({ ...board, eligible: false }, "ENVA")).toBeNull();
  });
  it("drops rows past their deadline from a cached board", () => {
    expect(liveRows(board, now).map(r => r.to)).toEqual(["BIAR", "EPWA"]);
    expect(waitingTotal(liveRows(board, now))).toBe(20);
    expect(waitingOn(board, "ENVA", "EGPH", now)).toBeNull();
    expect(waitingOn(board, "BIAR", "ENVA", now)).toBeNull();
  });
  it("seats connecting passengers first", () => {
    expect(seatSplit(22, 30, 14)).toEqual({ connecting: 14, local: 8, empty: 8, left: 0 });
    expect(seatSplit(10, 30, 14)).toEqual({ connecting: 10, local: 0, empty: 20, left: 4 });
    expect(seatSplit(0, 30, 14)).toEqual({ connecting: 0, local: 0, empty: 30, left: 14 });
  });
  it("formats time, trend and destinations", () => {
    expect(timeLeft("2026-12-30T19:00:00Z", now)).toBe("31 h");
    expect(timeLeft("2026-12-29T12:40:30Z", now)).toBe("40 min");
    expect(timeLeft("2026-12-29T11:00:00Z", now)).toBe("0 min");
    expect(isUrgent("2026-12-29T21:00:00Z", now)).toBe(true);
    expect(satisfactionTrend({ satisfaction: 72, week_ago: 68 })).toBe("up");
    expect(satisfactionTrend({ satisfaction: 72, week_ago: 71.5 })).toBe("flat");
    expect(destinationLabel(row({}))).toBe("Your route · NS101");
    expect(destinationLabel(row({ kind: "PICKUP", airline: "Baltic Wings", flight_number: null }))).toBe("Pick up at Baltic Wings");
  });
  it("never polls, refreshes after a landing and has its admin section", () => {
    expect(connectionsQuery.refetchInterval).toBe(false);
    expect(connectionsQuery.refetchOnWindowFocus).toBe(false);
    expect(connectionsQuery.staleTime).toBe(600_000);
    expect(dashboardRefreshKeys("c")).toContainEqual(["connections"]);
    expect(keySection("connections_enabled")).toBe("connections");
  });
  it("prints the hub on the ACARS report even without rival traffic", () => {
    const quiet = { traffic: [], more: 0, more_arr: 0, more_dep: 0, relay: [], uplift: [] };
    const r: AcarsDailyReport = { day: "2026-12-28", own_flights: 0, airports: [{ icao: "ENVA", home: true, ...quiet, connections: { arrived: 26, own: 11, missed: 3, satisfaction: 72, before: 68, took: [{ name: "Skylark Air With A Very Long Company Name", to: "EGPH", pax: 7, ally: true }] } }] };
    expect(isPrintable(r)).toBe(true);
    const lines = telexLines(r, { weight: "kg", volume: "gal" });
    expect(lines.every(l => l.length <= TELEX_WIDTH)).toBe(true);
    expect(lines.join("\n")).toContain("HUB SATISFACTION");
    expect(lines.join("\n")).toMatch(/72 UP 4/);
    expect(isPrintable({ ...r, airports: [{ icao: "ENVA", home: true, ...quiet }] })).toBe(false);
  });
});

describe("hubTargets", () => {
  const h = (...codes: string[]) => codes.map(icao => ({ icao }));
  it("names every hub, and falls back to words", () => {
    expect(hubTargets(h())).toBe("your hub");
    expect(hubTargets(h("BIAR"))).toBe("BIAR");
    expect(hubTargets(h("BIAR", "ENVA"))).toBe("BIAR or ENVA");
    expect(hubTargets(h("BIAR", "ENVA", "EPWA"))).toBe("BIAR, ENVA or EPWA");
    expect(hubTargets(h("A", "B", "C", "D"))).toBe("any of your hubs");
  });
});

describe("CR-136 connections of every airline", () => {
  const pair: WorldConnection = { from: "ENVA", to: "BIAR", pax: 2, expires_at: "2026-12-30T19:00:00Z", mine: false, airline: "Nolinor", room: 180, factor: 1, nm: 752, rwy: 7900 };
  const plane = (id: string, pax: number, p: object = {}, type: object = {}) => ({ id, location_icao: "ENVA", status: "AVAILABLE", type: { pax, range_nm: 2000, minimum_runway_ft: 5000, ...type }, ...p });
  it("shows how many local passengers fill the flight", () => {
    expect(localPax(pair)).toBe(178);
    expect(expectedLoad(pair, 100)).toBe(100);
    expect(expectedLoad({ room: 180, factor: 0.85 }, 100)).toBe(85);
    expect(localPax({ ...pair, room: 1 })).toBe(0);
  });
  it("suggests the parked aircraft that fits best", () => {
    expect(bestParked([plane("big", 300), plane("fits", 180), plane("small", 50)], pair)?.id).toBe("fits");
    expect(bestParked([plane("range", 100, {}, { range_nm: 700 }), plane("runway", 100, {}, { minimum_runway_ft: 8000 }), plane("busy", 100, { status: "IN_FLIGHT" }), plane("cargo", 0), plane("away", 100, { location_icao: "EPWA" })], pair)).toBeNull();
  });
  it("reads pages by deadline, never polls and is refreshed with the other connections", () => {
    const q = worldConnectionsQuery(null, true);
    expect(q.queryKey[0]).toBe("connections");
    expect([q.refetchInterval, q.refetchOnWindowFocus, q.staleTime]).toEqual([false, false, 600_000]);
    const next = q.getNextPageParam as (p: { rows: WorldConnection[]; more: boolean }) => unknown;
    expect(next({ rows: [pair], more: true })).toEqual(pair);
    expect(next({ rows: [pair], more: false })).toBeUndefined();
  });
});
