import { describe, expect, it } from "vitest";
import { loadLines, type LoadChoice } from "./warehouse";

const c = (category: LoadChoice["category"], stock: number, kg = "", on = true): LoadChoice => ({ category, stock, kg, on });

describe("warehouse load (Ship window)", () => {
  it("fills the hold with blank amounts in the order shown", () => {
    expect(loadLines([c("ELECTRONICS", 1500), c("MINING_OFFSHORE", 2500)], 3000)).toEqual({
      lines: [{ category: "ELECTRONICS", kg: 1500 }, { category: "MINING_OFFSHORE", kg: 1500 }], total: 3000, error: null });
  });
  it("respects typed amounts first and skips goods that are off, empty or squeezed out", () => {
    const r = loadLines([c("ELECTRONICS", 1500), c("MINING_OFFSHORE", 2500, "2000"), c("PERISHABLE", 100, "", false), c("PHARMA_COLD", 0)], 2000);
    expect(r).toEqual({ lines: [{ category: "MINING_OFFSHORE", kg: 2000 }], total: 2000, error: null });
  });
  it("reports more than the stock and more than the hold", () => {
    expect(loadLines([c("ELECTRONICS", 100, "101")], 5000).error).toMatch(/Only 100 kg/);
    expect(loadLines([c("ELECTRONICS", 4000, "3001")], 3000).error).toMatch(/hold takes at most 3 000 kg/);
  });
});
