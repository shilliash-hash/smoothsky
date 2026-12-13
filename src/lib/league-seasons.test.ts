import { describe, expect, it } from "vitest";
import { holdHoursLeft, isUuid } from "./league-seasons";
import { seasonCountdown } from "./specialization-leagues";

const DAY = 86_400_000;
describe("seasonCountdown", () => {
  const now = Date.parse("2027-02-10T12:00:00Z");
  it("is null for the endless Beta Season", () => { expect(seasonCountdown(null, now)).toBeNull(); expect(seasonCountdown(undefined, now)).toBeNull(); });
  it("counts whole days up", () => { expect(seasonCountdown(new Date(now + 41 * DAY - 1000).toISOString(), now)).toBe("41 days left"); });
  it("says last day inside 24 h", () => { expect(seasonCountdown(new Date(now + 3_600_000).toISOString(), now)).toBe("last day"); });
  it("handles an ended season", () => { expect(seasonCountdown(new Date(now - 1000).toISOString(), now)).toMatch(/ended/); });
  it("ignores garbage", () => { expect(seasonCountdown("nope", now)).toBeNull(); });
});
describe("league admin helpers", () => {
  it("validates uuids", () => { expect(isUuid("f0000000-0000-0000-0000-000000000001")).toBe(true); expect(isUuid("12345")).toBe(false); expect(isUuid("")).toBe(false); });
  it("hold hours left", () => {
    const now = Date.parse("2027-04-02T00:00:00Z");
    expect(holdHoursLeft("2027-04-01T00:00:00Z", 48, now)).toBe(24);
    expect(holdHoursLeft("2027-03-01T00:00:00Z", 48, now)).toBe(0);
    expect(holdHoursLeft(null, 48, now)).toBeNull();
  });
});
