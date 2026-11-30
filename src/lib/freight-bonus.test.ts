import { describe, expect, it } from "vitest";
import { freightBonusPct } from "./freight-matrix";
const cfg = { highDemand: 0.2, boomRate: 0.25, maxMultiplier: 1.5 };
describe("CR-18 freight bonus", () => {
  it("no match and no boom pays standard rate", () => expect(freightBonusPct(false, false, cfg)).toBe(0));
  it("industry match adds +20%", () => expect(freightBonusPct(true, false, cfg)).toBe(0.2));
  it("active boom adds +25%", () => expect(freightBonusPct(false, true, cfg)).toBe(0.25));
  it("match + boom capped at 1.5x", () => expect(freightBonusPct(true, true, { ...cfg, highDemand: 0.4 })).toBe(0.5));
});
