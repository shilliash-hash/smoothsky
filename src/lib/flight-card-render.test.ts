// @vitest-environment node
// Real rasterisation (resvg-wasm + the shipped fonts) of the awkward cases: resvg once panicked on a blur filter inside a clipped group with a vertical route.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { buildFlightCardSvg } from "./flight-card-svg";
import { parseFlightShare } from "./flight-card";

const root = new URL("../../", import.meta.url);
const fonts = ["Inter-Regular.otf", "Inter-SemiBold.otf", "Inter-Bold.otf", "DejaVuSansMono-Bold.ttf"].map((f) => new Uint8Array(readFileSync(new URL(`public/fonts/${f}`, root))));
const base = {
  v: 1, callsign: "NLR101", airline: "Bluegrass Relief Air", airline_icao: "BRA", flight_number: "BRA412", registration: "N732BR", mission: "★ Crisis relief · 1h 12m before the deadline", weather: "Real METAR match · 22 kt crosswind",
  origin: { icao: "KSME", name: "Lake Cumberland Regional", lat: 37.0536, lon: -84.6154 }, dest: { icao: "MNBL", name: "Bluefields", lat: 11.991, lon: -83.7741 },
  aircraft: "Boeing 737-200 Advanced", minutes: 221, distance_nm: 1505, passengers: 120, completed_at: "2026-12-20T18:00:00Z", acars: true, vs: 74, grade: "BUTTER", route_src: "GREAT_CIRCLE", route: null,
};
function png(over: Record<string, unknown>) {
  const r = parseFlightShare({ ...base, ...over });
  if (r.kind !== "ok") throw new Error("parse");
  return new Resvg(buildFlightCardSvg(r.share), { font: { fontBuffers: fonts, loadSystemFonts: false, defaultFontFamily: "Inter" } }).render();
}
describe("flight card rasterisation", () => {
  beforeAll(async () => { await initWasm(readFileSync(new URL("node_modules/@resvg/resvg-wasm/index_bg.wasm", root))); });
  it.each([
    ["full", {}],
    ["minimal", { callsign: null, airline: null, airline_icao: null, flight_number: null, registration: null, mission: null, weather: null, vs: null, grade: null, passengers: null }],
    ["exactly vertical route (resvg panic regression)", { dest: { icao: "KLEX", name: "Blue Grass", lat: 38.0365, lon: -84.6154 }, distance_nm: 62 }],
    ["date line", { origin: { icao: "RJAA", name: "Narita", lat: 35.76, lon: 140.39 }, dest: { icao: "KLAX", name: "LAX", lat: 33.94, lon: -118.41 } }],
    ["south pole region", { origin: { icao: "NZCH", name: "Christchurch", lat: -43.49, lon: 172.53 }, dest: { icao: "NZSP", name: "Pole", lat: -90, lon: 0 } }],
    ["long names", { airline: "The Extremely Long Named Regional Airlines Company", aircraft: "Boeing 777-200LR Worldliner Extended Range", origin: { icao: "EGLL", name: "London Heathrow International Airport Terminal Complex", lat: 51.47, lon: -0.45 } }],
  ] as [string, Record<string, unknown>][])("%s", (_n, over) => {
    const r = png(over);
    expect([r.width, r.height]).toEqual([1200, 630]);
    const bytes = r.asPng();
    expect(bytes.length).toBeGreaterThan(20_000);
    expect(Array.from(bytes.slice(0, 4))).toEqual([137, 80, 78, 71]);
  });
});
