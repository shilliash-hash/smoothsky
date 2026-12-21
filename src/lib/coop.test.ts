import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { liftLabel, nextRelayCursor, RELAY_PAGE_SIZE, relayTierChips, relayBoardQuery, type CoopBoardRow } from "./coop";

const row = (i: number) => ({ id: `id-${i}`, board_at: `2026-12-21T00:00:${i}Z` }) as CoopBoardRow;
const rows = (n: number) => Array.from({ length: n }, (_, i) => row(i));

describe("CR-94 relay board", () => {
  it("continues from the last row of a full page and stops on a short one", () => {
    expect(nextRelayCursor({ rows: rows(RELAY_PAGE_SIZE) })).toEqual({ cursorAt: row(24).board_at, cursorId: "id-24" });
    expect(nextRelayCursor({ rows: rows(3) })).toBeUndefined();
    expect(nextRelayCursor({ rows: [] })).toBeUndefined();
  });
  it("labels the lowest lifting tier and lists only tiers on the board, plus the selected one", () => {
    expect(liftLabel(5)).toBe("Lifts from T5");
    expect(liftLabel(null)).toBeNull();
    expect(relayTierChips({ "5": 2, "2": 9 }, null)).toEqual([{ tier: 2, n: 9 }, { tier: 5, n: 2 }]);
    expect(relayTierChips({ "2": 9 }, 7)).toEqual([{ tier: 2, n: 9 }, { tier: 7, n: 0 }]);
    expect(relayTierChips(undefined, null)).toEqual([]);
  });
  it("caches each filter separately under the shared key and never polls", () => {
    const q = relayBoardQuery({ tier: 5, fits: true });
    expect(q.queryKey).toEqual(["coop-board", 5, true]);
    expect(q.refetchInterval).toBe(false);
    expect(q.refetchOnWindowFocus).toBe(false);
    expect(q.staleTime).toBe(600_000);
  });
  it("keeps Leaflet panes inside the map so dialogs open on top", () => {
    expect(readFileSync("src/styles.css", "utf8")).toMatch(/\.leaflet-container \{[^}]*isolation: isolate/);
    expect(readFileSync("src/components/game/RadarMap.tsx", "utf8")).toContain('className="relative isolate"');
  });
});
