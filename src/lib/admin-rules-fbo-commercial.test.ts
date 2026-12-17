import { describe, expect, it } from "vitest";
import { validateEconomyValue } from "./admin-rules";

describe("CR-45 admin settings validation", () => {
  it("accepts the switch as a boolean (the admin toggle sends one)", () => {
    expect(validateEconomyValue("fbo_commercial_enabled", true)).toBe(true);
    expect(() => validateEconomyValue("fbo_commercial_enabled", 1)).toThrow();
  });
  it("accepts tier arrays of three numbers and rejects other shapes", () => {
    expect(validateEconomyValue("fbo_commercial_upkeep", [1500, 3500, 7000])).toEqual([1500, 3500, 7000]);
    expect(() => validateEconomyValue("fbo_commercial_upkeep", [1500, 3500])).toThrow();
    expect(() => validateEconomyValue("fbo_commercial_upkeep", 1500)).toThrow();
  });
  it("caps shares at 50 % and levels to integers", () => {
    expect(() => validateEconomyValue("fbo_commercial_rate", [0.1, 0.15, 0.6])).toThrow();
    expect(() => validateEconomyValue("fbo_commercial_min_airport_level", [1, 2.5, 3])).toThrow();
    expect(validateEconomyValue("fbo_commercial_min_airport_level", [1, 2, 3])).toEqual([1, 2, 3]);
  });
  it("validates the plain numbers", () => {
    expect(validateEconomyValue("fbo_commercial_hold_hours", 48)).toBe(48);
    expect(() => validateEconomyValue("fbo_commercial_max_hosts", 0)).toThrow();
  });
});
