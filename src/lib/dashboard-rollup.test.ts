// @vitest-environment node
import { describe, expect, it } from "vitest";
import { cumulativeNet, dayStats, obligationsCovered, weekChangePct, weeklyRollup, type DayRow } from "./dashboard-rollup";

const days = (nets: number[]): DayRow[] => nets.map((n, i) => ({ day: `2026-11-${String(i + 1).padStart(2, "0")}`, net: n, revenue: Math.max(n, 0) + 10, expenses: 10 }));

describe("CR-75 dashboard rollup", () => {
  it("builds 4 blocks of 7 days ending with the newest day and drops the oldest remainder", () => {
    const rows = days(Array.from({ length: 30 }, (_, i) => (i < 2 ? 1000 : 1)));
    const w = weeklyRollup(rows);
    expect(w.map((b) => b.label)).toEqual(["−3 w", "−2 w", "−1 w", "last 7 d"]);
    expect(w.every((b) => b.days === 7)).toBe(true);
    expect(w.reduce((n, b) => n + b.net, 0)).toBe(28); // the two 1000 days fell out
  });
  it("copes with fewer than 28 days and with no rows", () => {
    expect(weeklyRollup(days([1, 2, 3, 4, 5, 6, 7, 8, 9])).map((b) => b.days)).toEqual([2, 7]);
    expect(weeklyRollup([])).toEqual([]);
  });
  it("week-on-week change needs a positive previous week", () => {
    expect(weekChangePct([{ label: "a", days: 7, net: 100, revenue: 0, expenses: 0 }, { label: "b", days: 7, net: 147, revenue: 0, expenses: 0 }])).toBeCloseTo(47);
    expect(weekChangePct([{ label: "a", days: 7, net: -5, revenue: 0, expenses: 0 }, { label: "b", days: 7, net: 10, revenue: 0, expenses: 0 }])).toBeNull();
  });
  it("cumulative curve and deepest drawdown", () => {
    const c = cumulativeNet(days([10, 20, -50, 5, 30]));
    expect(c.points.map((p) => p.cum)).toEqual([10, 30, -20, -15, 15]);
    expect(c.maxDrawdown).toBe(50);
    expect(c.troughDay).toBe("2026-11-03");
    expect(cumulativeNet(days([5, 5])).maxDrawdown).toBe(0);
  });
  it("day stats and obligations cover", () => {
    expect(dayStats(days([10, -3, 0, 7]))).toMatchObject({ profitable: 2, total: 4, best: { net: 10 } });
    expect(dayStats(days([-1])).best).toBeNull();
    expect(obligationsCovered(80159.22, 4604.06)).toBeCloseTo(17.41, 2);
    expect(obligationsCovered(-5, 100)).toBeNull();
    expect(obligationsCovered(100, 0)).toBeNull();
  });
});
