import { describe, expect, it } from "vitest";
import { arrivingRows, stockRows, type WarehouseLot, type WarehouseOrder } from "./warehouse";

const now = Date.parse("2026-12-23T16:00:00Z");
const at = (h: number) => new Date(now + h * 3_600_000).toISOString();
const lot = (category: WarehouseLot["category"], h: number, kg_left = 250, more: Partial<WarehouseLot> = {}) =>
  ({ id: `${category}${h}`, category, kg: 250, kg_left, kg_reserved: 0, kg_expired: 0, locked_pct: 0.15, expires_at: at(h), status: "STORED", ...more }) as WarehouseLot;

describe("warehouse stock table", () => {
  it("adds up deliveries of the same goods and keeps the earliest expiry with its amount", () => {
    const rows = stockRows([lot("ELECTRONICS", 334, 300), lot("MINING_OFFSHORE", 330), lot("ELECTRONICS", 330), lot("MINING_OFFSHORE", 334)], now);
    expect(rows).toHaveLength(2);
    expect(rows.find(r => r.category === "ELECTRONICS")).toMatchObject({ kg: 550, lots: 2, firstKg: 250, firstAt: at(330), lastAt: at(334) });
  });
  it("keeps a different locked bonus in its own row", () => {
    expect(stockRows([lot("ELECTRONICS", 10), lot("ELECTRONICS", 20, 250, { locked_pct: 0.1 })], now).map(r => r.locked_pct)).toEqual([0.15, 0.1]);
  });
  it("skips expired lots, and takes the expiry from goods still in the warehouse, not on board", () => {
    const rows = stockRows([lot("ELECTRONICS", -1), lot("ELECTRONICS", 5, 0, { kg_reserved: 250 }), lot("ELECTRONICS", 9)], now);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kg: 250, reserved: 250, lots: 1, firstAt: at(9) });
  });
  it("adds up running orders and shows the nearest delivery", () => {
    const o = (h: number, status = "ACTIVE") => ({ category: "ELECTRONICS", kg_ordered: 1500, kg_delivered: 500, tranches: 6, tranches_done: 2, next_at: at(h), status }) as WarehouseOrder;
    expect(arrivingRows([o(4), o(2), o(1, "DONE")])).toEqual([{ category: "ELECTRONICS", kg: 2000, left: 8, nextAt: at(2) }]);
  });
});
