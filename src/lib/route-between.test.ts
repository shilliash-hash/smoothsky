import { expect, it } from "vitest";
import { routeBetween, type ScheduledRoute } from "./route-pledges";

it("finds a scheduled route in both directions and nothing else", () => {
  const routes = [{ hub_icao: "ENVA", other_icao: "BIAR", flight_number: "SSK101" }] as ScheduledRoute[];
  expect(routeBetween(routes, "ENVA", "BIAR")?.flight_number).toBe("SSK101");
  expect(routeBetween(routes, "BIAR", "ENVA")?.flight_number).toBe("SSK101");
  expect(routeBetween(routes, "ENVA", "ENGM")).toBeNull();
  expect(routeBetween(undefined, "ENVA", "BIAR")).toBeNull();
});
