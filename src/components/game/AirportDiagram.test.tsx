// @vitest-environment node
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AirportDiagram } from "@/components/game/AirportDiagram";
import type { Diagram } from "@/lib/airport-diagram";

const d: Diagram = { v: 1, icao: "ENVA", src: "osm", bbox: [-1500, -300, 1500, 300], rwy: [{ ref: "09/27", ends: ["09", "27"], a: [-1250, 0, 1250, 0], w: 45, l: 2500, s: "asphalt" }], twy: [], apr: [], heli: [], n: { twy: 0, gate: 0, stand: 0 } };
const labels = (html: string) => [...html.matchAll(/<text[^>]*>(09|27)<\/text>/g)].map(m => m[0]);

describe("AirportDiagram threshold labels", () => {
  const html = renderToStaticMarkup(<AirportDiagram diagram={d} />), found = labels(html);
  it("renders both numbers in amber with a dark outline painted underneath", () => {
    expect(found).toHaveLength(2);
    for (const t of found) { expect(t).toContain('fill="#f59e0b"'); expect(t).toContain('stroke="#050a08"'); expect(t).toMatch(/paint-order="stroke"/); expect(t).toContain('stroke-linejoin="round"'); }
  });
  it("places each number beyond its runway end, in the approach axis, clear of the surface", () => {
    const x = (t: string) => Number(/ x="(-?[\d.]+)"/.exec(t)![1]), y = (t: string) => Number(/ y="(-?[\d.]+)"/.exec(t)![1]);
    const w = found.find(t => t.includes(">09<"))!, e = found.find(t => t.includes(">27<"))!;
    expect(x(w)).toBeLessThan(-1250 - 40); expect(x(e)).toBeGreaterThan(1250 + 40); // outside both thresholds
    expect(y(w)).toBeCloseTo(0, 5); expect(y(e)).toBeCloseTo(0, 5); // on the centre-line extension
  });
});
