import { describe, expect, it } from "vitest";
import { biggestLoss, formatMedian, funnelRows } from "./admin-funnel";
import type { FunnelStep } from "./admin-funnel.functions";

const steps = (...n: number[]): FunnelStep[] =>
  (["registered", "career", "dispatch", "acars", "pirep1", "pirep2"] as const).map((id, i) => ({ id, accounts: n[i] ?? 0, median_hours: null }));

describe("CR-118 activation funnel", () => {
  it("computes the share of all accounts and the loss per step", () => {
    const rows = funnelRows(steps(20, 18, 15, 8, 7, 5));
    expect(rows.map(r => r.ofAll)).toEqual([100, 90, 75, 40, 35, 25]);
    expect(rows.map(r => r.lost)).toEqual([0, 2, 3, 7, 1, 2]);
    expect(biggestLoss(rows)?.id).toBe("acars");
  });
  it("handles a window without accounts", () => {
    const rows = funnelRows(steps(0, 0, 0, 0, 0, 0));
    expect(rows.every(r => r.ofAll === 0 && r.lost === 0)).toBe(true);
    expect(biggestLoss(rows)).toBeNull();
  });
  it("formats medians", () => {
    expect([null, 0.001, 0.5, 5, 72].map(formatMedian)).toEqual(["—", "1 min", "30 min", "5.0 h", "3.0 days"]);
  });
});
