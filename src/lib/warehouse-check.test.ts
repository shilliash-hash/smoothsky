import { describe, expect, it } from "vitest";
import { checkMessage, cleanIcao, validIcao, warehouseCheckQuery } from "./warehouse";

const head = { icao: "EPOK", name: "Oksywie", nm: 581, runway_ft: 8190, surface: "CON" };

describe("CR-148 warehouse check by ICAO", () => {
  it("cleans and validates the code", () => {
    expect(cleanIcao(" ep ok!")).toBe("EPOK");
    expect(cleanIcao("us-0123")).toBe("US-0123");
    expect(validIcao("E")).toBe(false);
    expect(validIcao("EPOK")).toBe(true);
  });
  it("names the reason", () => {
    expect(checkMessage({ status: "NOT_FOUND" }, "ZZZZ")).toBe("No airport with the code ZZZZ.");
    expect(checkMessage({ status: "NO_MATCH", ...head, imports: ["PERISHABLE", "ELECTRONICS"] }, "EPOK")).toMatch(/^EPOK imports .+ and .+\. You have none of these in stock\.$/);
    expect(checkMessage({ status: "TOO_CLOSE", ...head, nm: 12, min_nm: 50, imports: [] }, "EPOK")).toBe("EPOK is 12 NM away. Warehouse goods need at least 50 NM.");
    expect(checkMessage({ status: "OK", ...head, imports: ["ELECTRONICS"], needs: ["ELECTRONICS"], demand_pct: 1, market_pct: 0.2, bonus_pct: 0.2, boom: false, est_per_kg: 1 }, "EPOK")).toBeNull();
  });
  it("reads nothing before Check and never polls", () => {
    const q = warehouseCheckQuery("ENVA", null, []);
    expect(q.enabled).toBe(false);
    expect(q.refetchInterval).toBe(false);
    expect(q.refetchOnWindowFocus).toBe(false);
    expect(warehouseCheckQuery("ENVA", "EPOK", ["PERISHABLE", "ELECTRONICS"]).queryKey).toEqual(warehouseCheckQuery("ENVA", "EPOK", ["ELECTRONICS", "PERISHABLE"]).queryKey);
  });
});
