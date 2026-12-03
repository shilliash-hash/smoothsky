import { describe, expect, it } from "vitest";
import { shiftDueDate, vacationDaysCharged, vacationDaysRemaining, vacationRequestError } from "./vacation";

const d = (s: string) => new Date(s);
describe("CR-30 vacation pool", () => {
  it("gives 60 days per calendar year and resets on a new year", () => {
    expect(vacationDaysRemaining(0, 2026, 2026)).toBe(60);
    expect(vacationDaysRemaining(45, 2026, 2026)).toBe(15);
    expect(vacationDaysRemaining(60, 2026, 2027)).toBe(60);
  });
  it("charges real days rounded up, minimum 1", () => {
    expect(vacationDaysCharged(d("2026-01-01T00:00Z"), d("2026-01-01T02:00Z"), 60)).toBe(1);
    expect(vacationDaysCharged(d("2026-01-01T00:00Z"), d("2026-01-04T01:00Z"), 60)).toBe(4);
    expect(vacationDaysCharged(d("2026-01-01T00:00Z"), d("2026-01-11T00:00Z"), 5)).toBe(5);
  });
  it("rejects lengths outside 1..remaining and active flights", () => {
    expect(vacationRequestError(0, 60, 0)).not.toBeNull();
    expect(vacationRequestError(61, 60, 0)).not.toBeNull();
    expect(vacationRequestError(10, 60, 1)).toMatch(/active flights/);
    expect(vacationRequestError(10, 60, 0)).toBeNull();
  });
  it("shifts due dates by the real vacation duration", () => {
    expect(shiftDueDate(d("2026-01-05T00:00Z"), d("2026-01-01T00:00Z"), d("2026-01-08T12:00Z")).toISOString()).toBe("2026-01-12T12:00:00.000Z");
  });
});
