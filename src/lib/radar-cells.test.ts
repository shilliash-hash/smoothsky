// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: vi.fn() } }));
import {
  placeLabels,
  radarBand,
  radarCategoryMatch,
  radarCellQuery,
  radarCells,
  RADAR_MAX_CELLS,
} from "./radar-cells";

describe("CR-57 radar cells", () => {
  it("maps zoom to bands", () => {
    expect([2, 4, 5, 6, 7, 12].map(radarBand)).toEqual([0, 0, 1, 1, 2, 2]);
  });
  it("covers Europe at zoom 5 with a handful of fixed 15° cells", () => {
    const cells = radarCells(1, { south: 35.5, west: -13, north: 63, east: 33 });
    expect(cells.length).toBe(12);
    expect(cells[0]).toEqual({ band: 1, x: 11, y: 8 });
    expect(cells.every((c) => c.x >= 0 && c.x < 24 && c.y >= 0 && c.y < 12)).toBe(true);
  });
  it("wraps the date line and falls back to a coarser band when too many cells are in view", () => {
    const pacific = radarCells(1, { south: 0, west: 170, north: 9, east: 195 });
    expect(pacific.map((c) => c.x)).toEqual([0, 1, 23]);
    const wide = radarCells(2, { south: 30, west: -20, north: 60, east: 40 });
    expect(wide.length).toBeLessThanOrEqual(RADAR_MAX_CELLS);
    expect(wide[0]?.band).toBe(1);
    expect(radarCells(1, { south: -80, west: -180, north: 80, east: 180 })).toEqual([
      { band: 0, x: 0, y: 0 },
    ]);
  });
  it("caches each cell 15 min with no polling and a tier-order independent key", () => {
    const a = radarCellQuery({ band: 1, x: 19, y: 14 }, [3, 1, 2]);
    const b = radarCellQuery({ band: 1, x: 19, y: 14 }, [1, 2, 3, 3]);
    expect(a.queryKey).toEqual(b.queryKey);
    expect(a.staleTime).toBe(15 * 60_000);
    expect(a.refetchInterval).toBe(false);
    expect(a.refetchOnWindowFocus).toBe(false);
  });
  it('puts every airport in one category, so switching "Grass strips" off really hides grass strips', () => {
    expect(radarCategoryMatch(0, ["Civilian"])).toBe(true);
    expect(radarCategoryMatch(1, ["Civilian"])).toBe(false);
    expect(radarCategoryMatch(1, ["Military"])).toBe(true);
    expect(radarCategoryMatch(2, ["Civilian", "Military"])).toBe(false);
    expect(radarCategoryMatch(2, ["Grass strips"])).toBe(true);
    expect(radarCategoryMatch(3, ["Military"])).toBe(true);
    expect(radarCategoryMatch(3, ["Grass strips"])).toBe(false);
  });
  it("places labels by priority without overlaps and respects the limit", () => {
    const many = Array.from({ length: 60 }, (_, i) => ({
      key: `A${i}`,
      x: 100 + (i % 3) * 4,
      y: 100,
      w: 120,
      h: 60,
      priority: i,
    }));
    const placed = placeLabels(many, 40);
    expect(placed.length).toBeLessThanOrEqual(4);
    expect(placed[0]?.key).toBe("A59");
    for (const p of placed)
      for (const q of placed)
        if (p !== q)
          expect(
            p.left + p.w <= q.left ||
              q.left + q.w <= p.left ||
              p.top + p.h <= q.top ||
              q.top + q.h <= p.top,
          ).toBe(true);
    const spread = Array.from({ length: 60 }, (_, i) => ({
      key: `B${i}`,
      x: (i % 10) * 200,
      y: Math.floor(i / 10) * 120,
      w: 60,
      h: 18,
      priority: 1,
    }));
    expect(placeLabels(spread, 40).length).toBe(40);
  });
});
