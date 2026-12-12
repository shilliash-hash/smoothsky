import { describe, expect, it, vi } from "vitest";
import { bakeOne, parseCsv, rowsFromCsv } from "./airport-diagram-batch";
import type { AnchorRow } from "./airport-diagram-bake";
import type { OverpassElement } from "./airport-diagram-geo";

const now = () => new Date("2026-12-12T10:00:00Z");
const row = (o: Partial<AnchorRow> = {}): AnchorRow => ({ icao: "ENVA", lat: 63.457, lon: 10.924, size: 5, longest_runway_ft: 9022, eligible: true, ...o });
const k = Math.cos((63.457 * Math.PI) / 180) * 111_320;
const rwy: OverpassElement = { type: "way", tags: { aeroway: "runway", ref: "09/27" }, geometry: [{ lat: 63.457, lon: 10.924 - 1375 / k }, { lat: 63.457, lon: 10.924 + 1375 / k }] };

describe("parseCsv / rowsFromCsv", () => {
  it("reads quotes, CRLF and blank lines", () => {
    expect(parseCsv('a,b\r\n"x,1","he said ""hi"""\r\n\r\n')).toEqual([["a", "b"], ["x,1", 'he said "hi"']]);
  });
  it("selects tiers by column name, dedupes nothing silently and reports unreadable rows", () => {
    const csv = "size,icao,lat,lon,longest_runway_ft\n1,AAAA,1,1,2000\n2,bbbb,2,2,\n7,CCCC,3,3,12000\n3,D,4,4,1\n4,EEEE,abc,4,1\n";
    const { rows, skipped } = rowsFromCsv(csv, [2, 7]);
    expect(rows.map(r => r.icao)).toEqual(["BBBB", "CCCC"]);
    expect(rows[0]).toMatchObject({ lat: 2, lon: 2, size: 2, longest_runway_ft: null, eligible: true });
    expect(skipped).toEqual(["D", "EEEE"]);
    expect(() => rowsFromCsv("icao,lat\nA,1")).toThrow(/"lon"/);
  });
});

describe("bakeOne", () => {
  it("stores an osm record without expiry, in the format the Worker reads from R2", async () => {
    const r = await bakeOne(row(), async () => [rwy], now);
    expect(r).toMatchObject({ status: "ok", src: "osm", record: { by: "batch", d: { icao: "ENVA", src: "osm", baked_at: "2026-12-12" } } });
    if (r.status === "ok") expect(r.record.exp).toBeUndefined();
  });
  it("stores 'OSM has nothing' for 30 days, never a failure", async () => {
    const empty = await bakeOne(row(), async () => [], now);
    expect(empty).toMatchObject({ status: "ok", src: "empty" });
    if (empty.status === "ok") expect(empty.record.exp).toBe(now().getTime() + 30 * 86_400_000);
    const failed = await bakeOne(row(), vi.fn(async () => { throw new Error("g1: HTTP 504"); }), now);
    expect(failed).toMatchObject({ status: "failed", error: expect.stringContaining("504") });
  });
  it("rejects a diagram whose longest runway does not fit the catalogue (same gate as a browser upload)", async () => {
    const r = await bakeOne(row({ longest_runway_ft: 20_000 }), async () => [rwy], now);
    expect(r).toMatchObject({ status: "rejected" });
  });
});
