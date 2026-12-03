import { describe, expect, it, vi } from "vitest";
import { loadDispatchWhenOpen, shiftDueDate, vacationDaysCharged, vacationDaysRemaining, vacationRequestError, type VacationStatus } from "./vacation";

const d = (s: string) => new Date(s);
describe("CR-30 vacation pool", () => {
  const paused: VacationStatus = { pool_days: 60, year: 2026, days_used: 0, days_remaining: 60, active: true, starts_at: "2026-12-03T00:00Z", ends_at: "2026-12-10T00:00Z" };
  it("starts zero operational reads while the whole company is paused", async () => {
    const read = vi.fn(async () => undefined);
    await loadDispatchWhenOpen(paused, read);
    expect(read).not.toHaveBeenCalled();
  });
  it("allows operational reads after the company returns", async () => {
    const read = vi.fn(async () => undefined);
    await loadDispatchWhenOpen({ ...paused, active: false }, read);
    expect(read).toHaveBeenCalledTimes(1);
  });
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
