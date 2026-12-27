import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));

import { acarsDailyReportQuery, isPrintable, markReportRead, previousUtcDay, readReportDay, telexLines, TELEX_WIDTH, type AcarsDailyReport } from "./acars-daily-report";
import { dashboardRefreshKeys } from "./dashboard-operations";

const units = { weight: "kg", volume: "gal" } as const;
const quiet = { icao: "EPRZ", home: false, traffic: [], more: 0, more_arr: 0, more_dep: 0, relay: [], uplift: [] };
const busy: AcarsDailyReport = { day: "2026-12-26", own_flights: 1, airports: [
  { icao: "EPKK", home: true, traffic: [{ code: "WWW", name: "A Very Long Airline Name International", arr: 12, dep: 10 }, { code: "PRIVATE", name: null, arr: 1, dep: 0 }],
    more: 2, more_arr: 3, more_dep: 4, relay: [{ code: "WWW", kind: "handoff", kg: 1200 }, { code: "WWW", kind: "final", kg: 123456 }],
    uplift: [{ code: "WWW", pool: "Jet-A", qty: 850 }, { code: "WWW", pool: "FREIGHTER", qty: 9000 }] }, quiet] };
const fetchWith = (day: string) => new QueryClient().fetchQuery(acarsDailyReportQuery("c1", day));

beforeEach(() => { localStorage.clear(); rpc.mockReset(); });

describe("ACARS daily report", () => {
  it("reports the previous UTC day, across a year change", () => {
    expect(previousUtcDay(new Date("2027-01-01T00:00:00Z"))).toBe("2026-12-31");
    expect(previousUtcDay(new Date("2026-12-27T23:59:59Z"))).toBe("2026-12-26");
  });
  it("asks the database once per UTC day, also after a reload and after tearing off", async () => {
    rpc.mockResolvedValue({ data: busy, error: null });
    await fetchWith("2026-12-26");
    markReportRead("c1", "2026-12-26");
    expect(await fetchWith("2026-12-26")).toEqual(busy);
    expect(rpc).toHaveBeenCalledTimes(1);
    await fetchWith("2026-12-27");
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(readReportDay("c1")).toBe("2026-12-26");
    expect(readReportDay("c2")).toBeNull();
  });
  it("stays idle before the migration and does not remember that", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "x" } });
    expect(await fetchWith("2026-12-26")).toBeNull();
    expect(localStorage.length).toBe(0);
  });
  it("survives broken storage content", async () => {
    localStorage.setItem("ss:acars-daily:v1:c1", "{oops");
    rpc.mockResolvedValue({ data: busy, error: null });
    expect(await fetchWith("2026-12-26")).toEqual(busy);
  });
  it("prints own traffic only when nobody else flew, and nothing at 0 / 0", () => {
    const own = { day: "2026-12-26", own_flights: 2, airports: [quiet] };
    expect(telexLines(own, units)).toEqual(["OWN TRAFFIC: 2 FLIGHTS"]);
    expect(isPrintable(own)).toBe(true);
    expect(isPrintable({ ...own, own_flights: 0 })).toBe(false);
    expect(isPrintable({ ...busy, own_flights: 0 })).toBe(true);
    expect(isPrintable(null)).toBe(false);
  });
  it("lists rivals, relay and large uplift within the paper width", () => {
    const lines = telexLines(busy, units);
    expect(lines.every((l) => l.length <= TELEX_WIDTH)).toBe(true);
    expect(lines).toContain(" RELAY HANDOFF WWW          1,200 KG");
    expect(lines).toContain(" UPLIFT WWW JET-A            850 GAL");
    expect(lines).toContain(" OTHER (2)" + " ".repeat(13) + " 3 ARR  4 DEP");
    expect(lines).toContain(" NO OTHER TRAFFIC");
    expect(lines.at(-1)).toBe("OWN TRAFFIC: 1 FLIGHT");
  });
  it("is not refetched after the player's own landing", () => {
    expect(dashboardRefreshKeys("c1").map((k) => k[0])).not.toContain("acars-daily");
  });
});
