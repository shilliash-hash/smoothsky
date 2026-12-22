import { describe, expect, it, vi } from "vitest";
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
import { keySection } from "./admin-sections";
import { routeBonus, routeForecast, routeForPair, routeStake, type RoutePledgeBoard, type RoutePledgeRules, type ScheduledRoute } from "./route-pledges";

const rules = { bonus_pct: 0.1, rep_base: 0.5, rep_step: 0.1, rep_streak_cap: 5, neutral_pct: 0.8 } as unknown as RoutePledgeRules;
const route = (pax: number, target = 100, streak = 0, frozen = false) => ({
  id: "r1", hub_icao: "ENVA", other_icao: "BIAR", flight_number: "SSK101", streak,
  week: { target, frozen, pax, flights: 1, revenue: 10000, neutral_floor: Math.ceil(target * 0.8), bonus_now: 0, can_freeze_now: false },
}) as unknown as ScheduledRoute;

describe("CR-100 scheduled routes", () => {
  it("stake grows with the streak and stops at the cap", () => {
    expect(routeStake(rules, 0)).toBe(0.5);
    expect(routeStake(rules, 1)).toBe(0.6);
    expect(routeStake(rules, 9)).toBe(1);
  });
  it("bonus is scaled down when carrying more than promised (anti-sandbagging)", () => {
    expect(routeBonus(0.1, 100, 100, 10000)).toBe(1000);
    expect(routeBonus(0.1, 100, 200, 10000)).toBe(500);
    expect(routeBonus(0.1, 100, 99, 10000)).toBe(0);
  });
  it("forecast zones match the SQL settlement", () => {
    expect(routeForecast(route(100), rules).zone).toBe("MET");
    expect(routeForecast(route(80), rules)).toMatchObject({ zone: "NEAR", delta: 0, toTarget: 20 });
    expect(routeForecast(route(79), rules)).toMatchObject({ zone: "MISSED", delta: -0.5 });
    expect(routeForecast(route(0, 100, 0, true), rules).zone).toBe("FROZEN");
  });
  it("matches a route in both directions only when the feature is on", () => {
    const board = { enabled: true, routes: [route(0)] } as unknown as RoutePledgeBoard;
    expect(routeForPair(board, "BIAR", "ENVA")?.id).toBe("r1");
    expect(routeForPair({ ...board, enabled: false }, "ENVA", "BIAR")).toBeNull();
  });
  it("admin keys land in the Scheduled routes section", () => {
    expect(keySection("route_pledges_enabled")).toBe("scheduled-routes");
    expect(keySection("route_pledge_bonus_pct")).toBe("scheduled-routes");
  });
});
