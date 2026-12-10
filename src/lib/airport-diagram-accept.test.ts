import { describe, expect, it, vi } from "vitest";
import { acceptClientDiagram, type AcceptDeps, type BucketLike } from "./airport-diagram-accept";
import type { AnchorRow } from "./airport-diagram-bake";
import { normalizeOverpass, type OverpassElement } from "./airport-diagram-geo";
import { MAX_DIAGRAM_BYTES } from "./airport-diagram-validate";

const anchorRow = (o: Partial<AnchorRow> = {}): AnchorRow => ({ icao: "ENVA", lat: 63.457, lon: 10.924, size: 5, longest_runway_ft: 9022, eligible: true, ...o });
const k = Math.cos((63.457 * Math.PI) / 180) * 111_320;
const rwy: OverpassElement = { type: "way", tags: { aeroway: "runway", ref: "09/27" }, geometry: [{ lat: 63.457, lon: 10.924 - 1375 / k }, { lat: 63.457, lon: 10.924 + 1375 / k }] };
const body = (icao = "ENVA") => JSON.stringify(normalizeOverpass([rwy], { icao, lat: 63.457, lon: 10.924, size: 5 }));

/** R2 fake with real create-if-absent semantics for `onlyIf: { etagDoesNotMatch: "*" }`. */
function fakeBucket(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  const bucket: BucketLike & { store: Map<string, string>; puts: unknown[] } = {
    store, puts: [],
    get: async key => (store.has(key) ? { text: async () => store.get(key)! } : null),
    put: async (key, value, o) => { bucket.puts.push(o); if (o?.onlyIf?.etagDoesNotMatch === "*" && store.has(key)) return null; store.set(key, value); return {}; },
  };
  return bucket;
}
const deps = (o: Partial<AcceptDeps> & { bucket?: ReturnType<typeof fakeBucket> | null } = {}): AcceptDeps => ({ verifyUser: async () => true, anchor: async () => anchorRow(), bucket: fakeBucket(), now: () => new Date("2026-12-10T10:00:00Z"), ...o });

describe("acceptClientDiagram", () => {
  it("stores a valid diagram once, create-if-absent, tagged as client-baked", async () => {
    const bucket = fakeBucket(), r = await acceptClientDiagram(deps({ bucket }), "enva", "tok", body());
    expect(r).toMatchObject({ status: 201, purge: true, body: { ok: true, created: true } });
    const saved = JSON.parse(bucket.store.get("diagrams/v1/ENVA.json")!);
    expect(saved).toMatchObject({ by: "client", d: { src: "osm", icao: "ENVA", baked_at: "2026-12-10" } });
    expect(bucket.puts[0]).toMatchObject({ onlyIf: { etagDoesNotMatch: "*" } });
  });
  it("never overwrites an airport that is already baked", async () => {
    const existing = JSON.stringify({ d: { v: 1, icao: "ENVA", src: "osm", rwy: [{ l: 1 }] } });
    const bucket = fakeBucket({ "diagrams/v1/ENVA.json": existing });
    const r = await acceptClientDiagram(deps({ bucket }), "ENVA", "tok", body());
    expect(r).toMatchObject({ status: 200, body: { created: false } });
    expect(bucket.store.get("diagrams/v1/ENVA.json")).toBe(existing);
    expect(bucket.puts).toHaveLength(0);
  });
  it("handles a lost race: the first writer wins", async () => {
    const bucket = fakeBucket(), winner = JSON.stringify({ d: { v: 1, icao: "ENVA", src: "osm", rwy: [] } });
    const origGet = bucket.get; let first = true;
    bucket.get = async key => { if (first) { first = false; return origGet(key); } return origGet(key); };
    const origPut = bucket.put; bucket.put = async (key, value, o) => { bucket.store.set(key, winner); return origPut(key, value, o); }; // another player wrote between our check and put
    const r = await acceptClientDiagram(deps({ bucket }), "ENVA", "tok", body());
    expect(r).toMatchObject({ status: 200, body: { created: false } });
    expect(bucket.store.get("diagrams/v1/ENVA.json")).toBe(winner);
  });
  it("replaces an old negative result (empty/expired) but not a baked one", async () => {
    const bucket = fakeBucket({ "diagrams/v1/ENVA.json": JSON.stringify({ exp: 1, d: { v: 1, icao: "ENVA", src: "empty" } }) });
    expect((await acceptClientDiagram(deps({ bucket }), "ENVA", "tok", body())).status).toBe(201);
    expect(JSON.parse(bucket.store.get("diagrams/v1/ENVA.json")!).d.src).toBe("osm");
  });
  it("requires a signed-in user", async () => {
    expect((await acceptClientDiagram(deps(), "ENVA", null, body())).status).toBe(401);
    expect((await acceptClientDiagram(deps({ verifyUser: async () => false }), "ENVA", "bad", body())).status).toBe(401);
    expect((await acceptClientDiagram(deps({ verifyUser: async () => { throw new Error("auth down"); } }), "ENVA", "t", body())).status).toBe(401);
  });
  it("accepts airports with an active FBO only", async () => {
    const bucket = fakeBucket();
    expect((await acceptClientDiagram(deps({ bucket, anchor: async () => anchorRow({ eligible: false }) }), "ENVA", "tok", body())).status).toBe(403);
    expect((await acceptClientDiagram(deps({ bucket, anchor: async () => null }), "ENVA", "tok", body())).status).toBe(404);
    expect((await acceptClientDiagram(deps({ bucket, anchor: async () => { throw new Error("db"); } }), "ENVA", "tok", body())).status).toBe(502);
    expect(bucket.store.size).toBe(0);
  });
  it("rejects oversized, malformed, mismatching and implausible uploads without touching the bucket", async () => {
    const bucket = fakeBucket(), at = (b: string, icao = "ENVA") => acceptClientDiagram(deps({ bucket }), icao, "tok", b);
    expect((await at("x".repeat(MAX_DIAGRAM_BYTES + 1))).status).toBe(413);
    expect((await at("{nope")).status).toBe(400);
    expect((await at(body("ENGM"))).status).toBe(422);
    const short = JSON.parse(body()); short.rwy[0].a = [-500, 0, 500, 0]; short.rwy[0].l = 1000;
    expect(await at(JSON.stringify(short))).toMatchObject({ status: 422, body: { reason: expect.stringContaining("catalogue") } });
    expect((await at(body(), "../x")).status).toBe(400);
    expect(bucket.store.size).toBe(0);
  });
  it("reports missing R2 and storage faults as 503 (the browser keeps its own copy)", async () => {
    expect((await acceptClientDiagram(deps({ bucket: null }), "ENVA", "tok", body())).status).toBe(503);
    const broken = fakeBucket(); broken.put = vi.fn(async () => { throw new Error("r2"); });
    expect((await acceptClientDiagram(deps({ bucket: broken }), "ENVA", "tok", body())).status).toBe(503);
  });
});
