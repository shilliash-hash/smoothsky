import { describe, expect, it } from "vitest";
import { OPERATION_FLIGHT_COLUMNS, RADAR_AIRPORT_COLUMNS, RADAR_POOL_COLUMNS } from "./airport-projections";

describe("egress-safe operation projections", () => {
  it("keeps heavy JSONB out of the cyclic 100-flight operations read", () => {
    const columns = OPERATION_FLIGHT_COLUMNS.split(",");
    expect(columns).not.toEqual(expect.arrayContaining(["estimate", "telemetry", "divert_state", "rules_snapshot", "route_waypoints"]));
    expect(columns).toContain("settlement");
  });

  it("uses explicit radar airport and passenger-pool columns", () => {
    expect(RADAR_AIRPORT_COLUMNS).not.toMatch(/data_source|fuel_100ll_available|fuel_jeta_available/);
    expect(RADAR_POOL_COLUMNS).toBe("airport_icao,stock,updated_at,last_departure_at");
  });
});
