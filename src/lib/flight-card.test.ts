// @vitest-environment node
import { describe, expect, it, vi, afterEach } from "vitest";
import { cardRoute, fitView, flightCardDescription, flightCardTitle, formatBlock, formatCardDate, greatCircle, isFlightShareSlug, parseFlightShare, shareErrorMessage, unwrapLon, type FlightShare } from "./flight-card";
import { buildFlightCardSvg, fitText, textWidth } from "./flight-card-svg";
import { loadFlightShare, renderFlightCardPage, serveFlightCardImage, serveFlightCardPage } from "./flight-card-serve.server";

const raw = {
  v: 2, callsign: "NLR101", airline: "Bluegrass Relief Air", airline_icao: "BRA", flight_number: "BRA412", registration: "N732BR",
  mission: "★ Crisis relief · on time", weather: "Real METAR match · 22 kt crosswind",
  origin: { icao: "ksme", name: "Lake Cumberland Regional", lat: 37.0536, lon: -84.6154 }, dest: { icao: "MNBL", name: "Bluefields", lat: 11.991, lon: -83.7741 },
  aircraft: "Boeing 737-200 Advanced", minutes: 221, distance_nm: 1505, passengers: 120, completed_at: "2026-12-20T18:00:00+00:00", acars: true, vs: 74, grade: "BUTTER", route_src: "GREAT_CIRCLE", route: null,
};
const share = (o: Record<string, unknown> = {}): FlightShare => { const r = parseFlightShare({ ...raw, ...o }); if (r.kind !== "ok") throw new Error("parse"); return r.share; };

describe("parseFlightShare", () => {
  it("accepts the SQL payload and normalises", () => {
    const s = share();
    expect(s.origin.icao).toBe("KSME");
    expect(s.v).toBe(2);
    expect(s.grade).toBe("BUTTER");
  });
  it("revoked / missing / malformed", () => {
    expect(parseFlightShare({ revoked: true }).kind).toBe("revoked");
    expect(parseFlightShare(null).kind).toBe("missing");
    expect(parseFlightShare({ ...raw, origin: null }).kind).toBe("missing");
    expect(parseFlightShare({ ...raw, completed_at: "nope" }).kind).toBe("missing");
  });
  it("strips markup characters, clamps length and drops unknown grades", () => {
    const s = share({ airline: "<img src=x onerror=alert(1)>" + "A".repeat(100), grade: "LEGENDARY" });
    expect(s.airline).not.toMatch(/[<>]/);
    expect(s.airline!.length).toBeLessThanOrEqual(40);
    expect(s.grade).toBeNull();
    expect(s.vs).toBeNull();
  });
  it("keeps a SimBrief route only when it has >= 2 valid points", () => {
    expect(share({ route_src: "SIMBRIEF", route: [[1, 2]] }).route_src).toBe("GREAT_CIRCLE");
    expect(share({ route_src: "SIMBRIEF", route: [[1, 2], [3, 4], [99, 4], ["x", 1]] }).route).toEqual([[1, 2], [3, 4]]);
  });
});

describe("text helpers", () => {
  it("slug", () => { expect(isFlightShareSlug("aB3dE5gH7k")).toBe(true); expect(isFlightShareSlug("short")).toBe(false); expect(isFlightShareSlug("aB3dE5gH7k/../")).toBe(false); });
  it("block time and date", () => { expect(formatBlock(221)).toBe("3h 41m"); expect(formatBlock(45)).toBe("45m"); expect(formatBlock(0)).toBeNull(); expect(formatCardDate("2026-12-20T23:59:00Z")).toBe("20 Dec 2026"); });
  it("title / description never contain money and respect hidden callsign", () => {
    expect(flightCardTitle(share())).toBe("KSME → MNBL · Boeing 737-200 Advanced · BUTTER \u221274 fpm");
    expect(flightCardDescription(share())).toContain("Flown by NLR101");
    expect(flightCardDescription(share({ callsign: null }))).not.toContain("NLR101");
    expect(flightCardTitle(share()) + flightCardDescription(share())).not.toMatch(/\bSC\b|earn|revenue/i);
  });
  it("share errors map to readable text", () => {
    expect(shareErrorMessage("NOT_PILOT")).toMatch(/pilot who flew/);
    expect(shareErrorMessage("boom")).toMatch(/Could not create/);
  });
});

describe("geometry", () => {
  it("great circle keeps its end points", () => {
    const g = greatCircle([37, -84], [12, -83], 20);
    expect(g).toHaveLength(21); expect(g[0]![0]).toBeCloseTo(37); expect(g[20]![1]).toBeCloseTo(-83);
  });
  it("SimBrief route is framed by the airports; great circle otherwise", () => {
    const sb = cardRoute(share({ route_src: "SIMBRIEF", route: [[36, -85], [20, -84]] }))!;
    expect(sb).toHaveLength(4); expect(sb[0]).toEqual([37.0536, -84.6154]); expect(sb[3]).toEqual([11.991, -83.7741]);
    expect(cardRoute(share())!.length).toBe(65);
    expect(cardRoute(share({ origin: { icao: "KSME", name: null, lat: null, lon: null } }))).toBeNull();
  });
  it("route over the antimeridian stays continuous and fits the focus box", () => {
    const pts = greatCircle([35.76, 140.39], [33.94, -118.41], 64);
    const u = unwrapLon(pts);
    for (let i = 1; i < u.length; i++) expect(Math.abs(u[i]![1] - u[i - 1]![1])).toBeLessThan(20);
    const focus = { x: 710, y: 80, w: 420, h: 450 };
    const v = fitView(pts, focus);
    for (const [la, lo] of pts) { const [x, y] = v.project(la, lo); expect(x).toBeGreaterThanOrEqual(focus.x - 1); expect(x).toBeLessThanOrEqual(focus.x + focus.w + 1); expect(y).toBeGreaterThanOrEqual(focus.y - 1); expect(y).toBeLessThanOrEqual(focus.y + focus.h + 1); }
  });
  it("a very short hop does not zoom past ~4 degrees", () => {
    const v = fitView([[37.05, -84.6], [38.03, -84.6]], { x: 0, y: 0, w: 400, h: 400 });
    expect(v.scale).toBeLessThanOrEqual(400 / 4 + 1e-6);
  });
});

describe("SVG card", () => {
  it("has the card size, no NaN, no money and shows what the pilot allowed", () => {
    const svg = buildFlightCardSvg(share());
    expect(svg).toContain('width="1200" height="630"');
    expect(svg).not.toMatch(/NaN|Infinity|undefined/);
    expect(svg).not.toMatch(/\bSC\b|earned|revenue/i);
    expect(svg).toContain("Flown by"); expect(svg).toContain("NLR101"); expect(svg).toContain("BUTTER"); expect(svg).toContain("N732BR");
  });
  it("hidden callsign / details leave no trace in the SVG", () => {
    const svg = buildFlightCardSvg(share({ callsign: null, airline: null, airline_icao: null, flight_number: null, registration: null, mission: null, weather: null, vs: null, grade: null }));
    for (const w of ["NLR101", "Flown by", "Bluegrass", "BRA412", "N732BR", "Crisis", "METAR", "BUTTER"]) expect(svg).not.toContain(w);
    expect(svg).toContain("ACARS-verified flight");
  });
  it("escapes markup that reaches the builder", () => {
    const s = share(); s.airline = `Evil "<tag>" & Co`;
    const svg = buildFlightCardSvg(s);
    expect(svg).not.toContain("<tag>"); expect(svg).toContain("&lt;tag&gt;"); expect(svg).toContain("&amp;");
  });
  it("fitText respects the width", () => {
    const t = fitText("The Extremely Long Named Regional Airlines Company", 200, 17, 600);
    expect(textWidth(t, 17, 600)).toBeLessThanOrEqual(200); expect(t.endsWith("…")).toBe(true);
  });
  it("draws on every longitude (no crash at the date line or in the south)", () => {
    for (const [o, d] of [[[35.7, 140.4], [33.9, -118.4]], [[-37, 174.8], [51.5, -0.4]], [[-77.8, 166.7], [-45, 170]]] as [number, number][][])
      expect(buildFlightCardSvg(share({ origin: { icao: "AAAA", name: "A", lat: o![0], lon: o![1] }, dest: { icao: "BBBB", name: "B", lat: d![0], lon: d![1] } }))).not.toMatch(/NaN/);
  });
});

describe("page", () => {
  it("has Open Graph + Twitter card tags pointing at the versioned PNG, noindex and an escaped title", () => {
    const html = renderFlightCardPage(share({ aircraft: `B <b>"737"</b>` }), "aB3dE5gH7k");
    expect(html).toContain('property="og:image" content="https://smoothsky.net/og/aB3dE5gH7k.png?v=2"');
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toContain('content="noindex,nofollow"');
    expect(html).toContain("og:image:width"); expect(html).toContain("discord.gg/");
    expect(html).not.toMatch(/<b>/);
  });
});

describe("Worker handlers", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  const rpc = (body: unknown, status = 200) => vi.fn(async (_u: string, init?: RequestInit) => { void init; return new Response(JSON.stringify(body), { status }); });
  const req = (path: string) => new Request(`https://smoothsky.net${path}`);
  const png = new Uint8Array([137, 80, 78, 71]);
  const setup = (body: unknown, status = 200) => { vi.stubEnv("SUPABASE_URL", "https://x.supabase.co"); vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "anon"); const f = rpc(body, status); vi.stubGlobal("fetch", f); return f; };

  it("loadFlightShare posts only the slug to the anon RPC", async () => {
    const f = setup(raw);
    const r = await loadFlightShare("aB3dE5gH7k");
    expect(r.kind).toBe("ok");
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("https://x.supabase.co/rest/v1/rpc/get_flight_share");
    expect(JSON.parse(String(init!.body))).toEqual({ p_slug: "aB3dE5gH7k" });
  });
  it("page: 200 / 410 / 404 / invalid slug (no RPC for an invalid slug) / 503 on transport errors", async () => {
    let f = setup(raw);
    expect((await serveFlightCardPage(req("/f/aB3dE5gH7k"), "aB3dE5gH7k")).status).toBe(200);
    f = setup({ revoked: true });
    const gone = await serveFlightCardPage(req("/f/aB3dE5gH7k"), "aB3dE5gH7k");
    expect(gone.status).toBe(410); expect(await gone.text()).toContain("withdrawn");
    f = setup(null);
    expect((await serveFlightCardPage(req("/f/aB3dE5gH7k"), "aB3dE5gH7k")).status).toBe(404);
    f = setup(raw);
    expect((await serveFlightCardPage(req("/f/nope"), "nope")).status).toBe(404);
    expect(f).not.toHaveBeenCalled();
    f = setup({ message: "boom" }, 500);
    expect((await serveFlightCardPage(req("/f/aB3dE5gH7k"), "aB3dE5gH7k")).status).toBe(503);
  });
  it("image: renders once for concurrent requests, strips .png, sends PNG headers", async () => {
    setup(raw);
    const render = vi.fn(async () => { await new Promise((r) => setTimeout(r, 10)); return png; });
    const [a, b] = await Promise.all([serveFlightCardImage(req("/og/aB3dE5gH7k.png?v=2"), "aB3dE5gH7k.png", { render }), serveFlightCardImage(req("/og/aB3dE5gH7k.png?v=2"), "aB3dE5gH7k.png", { render })]);
    expect(render).toHaveBeenCalledTimes(1);
    expect(a.status).toBe(200); expect(b.status).toBe(200);
    expect(a.headers.get("content-type")).toBe("image/png");
    expect(a.headers.get("cache-control")).toContain("s-maxage");
    expect(new Uint8Array(await a.arrayBuffer())).toEqual(png);
  });
  it("image: 410 for a withdrawn card, 404 unknown / invalid, 500 when the renderer fails", async () => {
    setup({ revoked: true });
    expect((await serveFlightCardImage(req("/og/aB3dE5gH7k.png"), "aB3dE5gH7k.png", { render: vi.fn() })).status).toBe(410);
    setup(null);
    expect((await serveFlightCardImage(req("/og/aB3dE5gH7k.png"), "aB3dE5gH7k.png", { render: vi.fn() })).status).toBe(404);
    expect((await serveFlightCardImage(req("/og/x.png"), "x.png", { render: vi.fn() })).status).toBe(404);
    setup({ ...raw, v: 9 });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await serveFlightCardImage(req("/og/aB3dE5gH7k.png?v=9"), "aB3dE5gH7k.png", { render: vi.fn(async () => { throw new Error("wasm"); }) })).status).toBe(500);
  });
});
