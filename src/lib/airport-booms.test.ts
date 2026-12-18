import { describe, expect, it } from "vitest";
import { boomState, boomText, boomTimeLabel, type AirportBoom } from "./airport-booms";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const h = (n: number) => new Date(NOW + n * 3600_000).toISOString();
const boom = (s: number, e: number): AirportBoom => ({ icao: "KATL", name: "Atlanta", lat: 33.6, lon: -84.4, size: 7, starts_at: h(s), expires_at: h(e), category: null });

describe("CR-82 boom state", () => {
  it("is building before starts_at, active between, none after expiry", () => {
    expect(boomState(boom(12, 60), NOW)).toBe(1);
    expect(boomState(boom(-1, 47), NOW)).toBe(2);
    expect(boomState(boom(-60, -1), NOW)).toBe(0);
    expect(boomState(undefined, NOW)).toBe(0);
  });
  it("boundary: starts exactly now = active, expires exactly now = none", () => {
    expect(boomState(boom(0, 48), NOW)).toBe(2);
    expect(boomState(boom(-48, 0), NOW)).toBe(0);
  });
  it("time labels round up and switch to hours at 90 min", () => {
    expect(boomTimeLabel(h(0.5), NOW)).toBe("30 min");
    expect(boomTimeLabel(h(5), NOW)).toBe("5 h");
    expect(boomTimeLabel(h(0), NOW)).toBe("1 min");
  });
  it("text says what happens and the configured bonus", () => {
    expect(boomText(boom(12, 60), 0.3, NOW)).toBe("Production Boom starts in 12 h · up to +30% on matched exports");
    expect(boomText(boom(-1, 47), 0.3, NOW)).toBe("Production Boom active · up to +30% on matched exports · 47 h left");
    expect(boomText(boom(-60, -1), 0.3, NOW)).toBe("");
  });
});
