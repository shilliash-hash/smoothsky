import { describe, expect, it } from "vitest";
import { drawAircraft } from "./aircraft-art";
import { AIRCRAFT_ART, LINE_UP_PREFERRED } from "./aircraft-art-types";

describe("aircraft side profiles (CR-105)", () => {
  it.each(Object.keys(AIRCRAFT_ART))("%s draws finite markup inside its box", (id) => {
    const spec = AIRCRAFT_ART[id]!;
    const d = drawAircraft(spec, "t");
    expect(spec.id).toBe(id);
    expect(d.svg).not.toMatch(/NaN|undefined|Infinity/);
    expect(d.svg).toContain('class="hull"');
    expect(d.svg).toContain('id="t"');
    // The tip of the fin and the wheels span the real height, the hull starts at the nose.
    expect(d.box[1]).toBeLessThanOrEqual(d.ground - d.H);
    expect(d.box[1] + d.box[3]).toBeGreaterThanOrEqual(d.ground);
    expect(d.box[2]).toBeGreaterThanOrEqual(d.L);
  });

  it("keeps the tallest and the smallest type in proportion", () => {
    expect(AIRCRAFT_ART["A388"]!.L / AIRCRAFT_ART["C172"]!.L).toBeGreaterThan(8);
  });

  it("uses only known types in the line-up", () => {
    for (const id of LINE_UP_PREFERRED) expect(AIRCRAFT_ART[id]).toBeDefined();
  });
});
