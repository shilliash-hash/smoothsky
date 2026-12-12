// CR-44 — Cloudflare Worker side of the Airport Diagram: edge Cache API → R2 (AIRPORT_DIAGRAMS) → anchor RPC → Overpass.
// R2 is optional: without the binding the diagram still works (edge cache + browser localStorage), it is just re-baked more often.
import { acceptClientDiagram, type BucketLike } from "./airport-diagram-accept";
import { bakeDiagram, ICAO_RE, type AnchorRow, type BakeResult } from "./airport-diagram-bake";
import { MAX_DIAGRAM_BYTES } from "./airport-diagram-validate";
import type { OverpassElement } from "./airport-diagram-geo";
import { parseOverpassReply } from "./overpass-reply";
import { mirrorsFor, queryMirrors } from "./overpass-mirrors";

type R2Like = { get(key: string): Promise<{ text(): Promise<string> } | null>; put(key: string, value: string, o?: { httpMetadata?: { contentType?: string } }): Promise<unknown> };
type CacheLike = { match(r: Request): Promise<Response | undefined>; put(r: Request, res: Response): Promise<void>; delete?(r: Request): Promise<boolean> };
const USER_AGENT = "SmoothSky/1.0 (https://smoothsky.shilliash.workers.dev)";
const inflight = new Map<string, Promise<BakeResult>>();
/** After a failed server-side Overpass bake we stop asking for 3 min and let browsers bake (Cloudflare egress IPs are often blocked). */
const PAUSE_MS = 3 * 60_000;
let pausedUntil = 0;
/** "Retry" (?retry=1) skips the edge cache and the pause, but at most once per airport per 15 s so it cannot be used to hammer Overpass. */
const lastRetry = new Map<string, number>();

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
/** Asks the mirrors for this airport in order (continent extract first, then the global instances; 15 s each). One error names every mirror and why it failed. */
async function overpassRequest(query: string, at: { lat: number; lon: number }): Promise<OverpassElement[]> {
  try {
    return await queryMirrors(mirrorsFor(at.lat, at.lon, process.env["OVERPASS_URLS"]), async (url) => {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", "user-agent": USER_AGENT }, body: `data=${encodeURIComponent(query)}`, signal: AbortSignal.timeout(15_000) });
      return parseOverpassReply(res.status, await res.text());
    });
  } catch (e) { console.error("airport-diagram overpass failed", e instanceof Error ? e.message : String(e)); throw e; }
}

const headers = (cacheSeconds: number, source: string, ok = true) => ({ "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${ok ? Math.min(cacheSeconds, 86_400) : 0}, s-maxage=${cacheSeconds}`, "x-diagram-source": source });

export async function serveAirportDiagram(request: Request, rawIcao: string): Promise<Response> {
  const icao = rawIcao.trim().toUpperCase();
  if (!ICAO_RE.test(icao)) return Response.json({ error: "invalid airport code" }, { status: 400 });
  const cache = edgeCache(), cacheKey = new Request(`${new URL(request.url).origin}/api/public/airport-diagram/${icao}`);
  const wantsRetry = new URL(request.url).searchParams.get("retry") === "1" && Date.now() - (lastRetry.get(icao) ?? 0) > 15_000;
  if (wantsRetry) lastRetry.set(icao, Date.now());
  const hit = wantsRetry ? undefined : await cache?.match(cacheKey).catch(() => undefined);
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
    const skipOverpass = process.env["OVERPASS_SERVER_BAKE"] === "off" || (!wantsRetry && Date.now() < pausedUntil);
    job = bakeDiagram({ anchor: anchorFromCatalogue, overpass: overpassRequest, skipOverpass }, icao).finally(() => inflight.delete(icao));
    inflight.set(icao, job);
  }
  const result = await job;
  if (result.status === 502 && "anchor" in result.body && result.body.detail !== "server-side Overpass paused") pausedUntil = Date.now() + PAUSE_MS;
  const res = new Response(JSON.stringify(result.body), { status: result.status, headers: headers(result.cacheSeconds, result.status === 502 ? "client-bake" : "baked", result.status === 200) });
  if (result.persist && bucket) {
    const d = result.body as { src?: string };
    await bucket.put(r2Key, JSON.stringify({ exp: d.src === "osm" ? undefined : Date.now() + 30 * 86_400_000, d: result.body }), { httpMetadata: { contentType: "application/json" } }).catch((e) => { console.error("airport-diagram r2 put failed", icao, e instanceof Error ? e.message : String(e)); });
  }
  await cache?.put(cacheKey, res.clone()).catch(() => undefined);
  return res;
}

async function verifySupabaseUser(token: string): Promise<boolean> {
  const url = process.env["SUPABASE_URL"], anon = process.env["SUPABASE_PUBLISHABLE_KEY"];
  if (!url || !anon) return false;
  const res = await fetch(`${url.replace(/\/+$/, "")}/auth/v1/user`, { headers: { apikey: anon, authorization: `Bearer ${token}` } });
  return res.ok && Boolean(((await res.json().catch(() => null)) as { id?: string } | null)?.id);
}

/** POST: a signed-in browser uploads a diagram it baked itself (see airport-diagram-accept.ts for the rules). */
export async function acceptAirportDiagram(request: Request, rawIcao: string): Promise<Response> {
  const icao = rawIcao.trim().toUpperCase(), noStore = { "cache-control": "no-store" };
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_DIAGRAM_BYTES) return Response.json({ error: "diagram too large" }, { status: 413, headers: noStore });
  const token = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? null;
  const env = await workerEnv();
  const result = await acceptClientDiagram({ verifyUser: verifySupabaseUser, anchor: anchorFromCatalogue, bucket: (env["AIRPORT_DIAGRAMS"] ?? null) as BucketLike | null }, icao, token, await request.text());
  if (result.purge) await edgeCache()?.delete?.(new Request(`${new URL(request.url).origin}/api/public/airport-diagram/${icao}`)).catch(() => undefined);
  return Response.json(result.body, { status: result.status, headers: noStore });
}
