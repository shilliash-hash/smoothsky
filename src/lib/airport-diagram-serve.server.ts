// CR-44 — Cloudflare Worker side of the Airport Diagram: edge Cache API → R2 (AIRPORT_DIAGRAMS) → anchor RPC → Overpass.
// R2 is optional: without the binding the diagram still works (edge cache + browser localStorage), it is just re-baked more often.
import { bakeDiagram, ICAO_RE, type AnchorRow, type BakeResult } from "./airport-diagram-bake";
import type { OverpassElement } from "./airport-diagram-geo";

type R2Like = { get(key: string): Promise<{ text(): Promise<string> } | null>; put(key: string, value: string, o?: { httpMetadata?: { contentType?: string } }): Promise<unknown> };
type CacheLike = { match(r: Request): Promise<Response | undefined>; put(r: Request, res: Response): Promise<void> };
const DEFAULT_OVERPASS = ["https://overpass.private.coffee/api/interpreter", "https://overpass-api.de/api/interpreter"];
const inflight = new Map<string, Promise<BakeResult>>();

async function workerEnv(): Promise<Record<string, unknown>> {
  try { const spec = "cloudflare:workers"; const mod = await import(/* @vite-ignore */ spec) as { env?: Record<string, unknown> }; return mod.env ?? {}; } catch { return {}; }
}
const edgeCache = (): CacheLike | null => (typeof caches !== "undefined" ? ((caches as unknown as { default?: CacheLike }).default ?? null) : null);

async function anchorFromCatalogue(icao: string): Promise<AnchorRow | null> {
  const url = process.env["SUPABASE_URL"], anon = process.env["SUPABASE_PUBLISHABLE_KEY"];
  if (!url || !anon) throw new Error("Supabase is not configured");
  const res = await fetch(`${url.replace(/\/+$/, "")}/rest/v1/rpc/airport_diagram_anchor`, { method: "POST", headers: { apikey: anon, "content-type": "application/json" }, body: JSON.stringify({ p_icao: icao }) });
  if (!res.ok) throw new Error(`anchor rpc ${res.status}`);
  return (await res.json()) as AnchorRow | null;
}
async function overpassRequest(query: string): Promise<OverpassElement[]> {
  const urls = (process.env["OVERPASS_URLS"] ?? "").split(",").map(u => u.trim()).filter(u => u.startsWith("https://"));
  let last: unknown = new Error("no overpass endpoint");
  for (const url of urls.length ? urls : DEFAULT_OVERPASS) {
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", "user-agent": "SmoothSky-airport-diagrams/1.0 (server-side, one request per airport)" }, body: `data=${encodeURIComponent(query)}`, signal: AbortSignal.timeout(22_000) });
      if (!res.ok) throw new Error(`overpass ${res.status}`);
      const json = (await res.json()) as { elements?: OverpassElement[]; remark?: string };
      if (!Array.isArray(json.elements)) throw new Error("overpass: no elements");
      if (json.elements.length === 0 && /error|timed out|out of memory|too many/i.test(json.remark ?? "")) throw new Error(`overpass remark: ${json.remark}`);
      return json.elements;
    } catch (e) { last = e; }
  }
  throw last;
}

const headers = (cacheSeconds: number, source: string) => ({ "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${Math.min(cacheSeconds, 86_400)}, s-maxage=${cacheSeconds}`, "x-diagram-source": source });

export async function serveAirportDiagram(request: Request, rawIcao: string): Promise<Response> {
  const icao = rawIcao.trim().toUpperCase();
  if (!ICAO_RE.test(icao)) return Response.json({ error: "invalid airport code" }, { status: 400 });
  const cache = edgeCache(), cacheKey = new Request(`${new URL(request.url).origin}/api/public/airport-diagram/${icao}`);
  const hit = await cache?.match(cacheKey).catch(() => undefined);
  if (hit) return hit;
  const env = await workerEnv(), bucket = (env["AIRPORT_DIAGRAMS"] ?? null) as R2Like | null, r2Key = `diagrams/v1/${icao}.json`;
  if (bucket) {
    try {
      const obj = await bucket.get(r2Key);
      if (obj) {
        const stored = JSON.parse(await obj.text()) as { exp?: number; d?: { src?: string } };
        if (stored.d && (typeof stored.exp !== "number" || stored.exp > Date.now())) {
          const res = new Response(JSON.stringify(stored.d), { headers: headers(stored.d.src === "osm" ? 90 * 86_400 : 7 * 86_400, "r2") });
          await cache?.put(cacheKey, res.clone()).catch(() => undefined);
          return res;
        }
      }
    } catch { /* unreadable object → re-bake */ }
  }
  let job = inflight.get(icao);
  if (!job) {
    job = bakeDiagram({ anchor: anchorFromCatalogue, overpass: overpassRequest }, icao).finally(() => inflight.delete(icao));
    inflight.set(icao, job);
  }
  const result = await job;
  const res = new Response(JSON.stringify(result.body), { status: result.status, headers: headers(result.cacheSeconds, "baked") });
  if (result.persist && bucket) {
    const d = result.body as { src?: string };
    await bucket.put(r2Key, JSON.stringify({ exp: d.src === "osm" ? undefined : Date.now() + 30 * 86_400_000, d: result.body }), { httpMetadata: { contentType: "application/json" } }).catch(() => undefined);
  }
  await cache?.put(cacheKey, res.clone()).catch(() => undefined);
  return res;
}
