import { describe, expect, it } from "vitest";
import { loadRadarLayers, radarNeedsCells, RADAR_LAYER_DEFAULTS, RADAR_LAYERS_KEY, saveRadarLayers } from "./radar-layers";

const mem = (init?: string) => {
  const m = new Map<string, string>(init ? [[RADAR_LAYERS_KEY, init]] : []);
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

describe("CR-82 radar layers", () => {
  it("opens clean: no tiles, no airport dots, no live flights", () => {
    const l = loadRadarLayers(mem());
    expect(l.tiles).toBe(false);
    expect(l.dots).toBe(false);
    expect(l.flights).toBe(false);
    expect(l.boom).toBe(true);
    expect(l.hub).toBe(true);
    expect(radarNeedsCells(l)).toBe(false);
  });
  it("remembers the pilot's choice", () => {
    const s = mem();
    saveRadarLayers(s, { ...RADAR_LAYER_DEFAULTS, tiles: true, flights: true });
    const l = loadRadarLayers(s);
    expect(l.tiles && l.flights).toBe(true);
    expect(l.dots).toBe(false);
    expect(radarNeedsCells(l)).toBe(true);
  });
  it("ignores garbage and unknown keys", () => {
    expect(loadRadarLayers(mem("not json"))).toEqual(RADAR_LAYER_DEFAULTS);
    expect(loadRadarLayers(mem('{"tiles":"yes","x":1,"dots":true}'))).toEqual({ ...RADAR_LAYER_DEFAULTS, dots: true });
  });
  it("works without storage", () => {
    expect(loadRadarLayers(undefined)).toEqual(RADAR_LAYER_DEFAULTS);
    expect(() => saveRadarLayers(undefined, RADAR_LAYER_DEFAULTS)).not.toThrow();
  });
});
