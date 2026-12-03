import { describe, expect, it } from "vitest";
import { boardBlockHours, boardCountdownLabel, msUntilNextUtcHour, sortRouteBoard } from "./route-board";

describe("route board", () => {
  it("block hours = 0.4 h + NM / (cruise × 0.95)", () => expect(boardBlockHours(190, 200)).toBeCloseTo(1.4));
  it("refreshes at the next full UTC hour", () => {
    const t = Date.UTC(2026, 11, 3, 14, 59, 30);
    expect(msUntilNextUtcHour(t)).toBe(30_000);
    expect(boardCountdownLabel(t)).toBe("00:30 (15:00 UTC)");
  });
  it("puts company network first, then highest SC/BH, unpriced last", () => {
    const rows = [
      { icao: "AAA", is_fbo: false, distance_nm: 190, estimated_margin: 1000 },
      { icao: "BBB", is_fbo: false, distance_nm: 570, estimated_margin: 1500 },
      { icao: "FBO", is_fbo: true, distance_nm: 190, estimated_margin: 10 },
      { icao: "ERR", is_fbo: false, distance_nm: 100, estimated_margin: null },
    ];
    expect(sortRouteBoard(rows, 200).map(r => r.icao)).toEqual(["FBO", "AAA", "BBB", "ERR"]);
  });
  it("caps network slots at 3 and the board at 30", () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ icao: `X${i}`, is_fbo: i < 5, distance_nm: 200, estimated_margin: i }));
    const out = sortRouteBoard(rows, 200);
    expect(out).toHaveLength(30);
    expect(out.slice(0, 4).filter(r => r.is_fbo)).toHaveLength(3);
  });
});
