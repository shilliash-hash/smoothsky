// CR-87 — Cloudflare Worker side of the Shareable Flight Card.
//   GET /f/<slug>        small static HTML page (Open Graph + Twitter tags, the card, a "join the beta" button) — noindex
//   GET /og/<slug>.png   the 1200x630 card: edge Cache API → R2 (flight-cards/v1/<slug>-<version>.png) → render once from the frozen snapshot
// Data: ONE anonymous RPC (get_flight_share, docs/sql/0183) per cache miss; the snapshot has no ids and no SC amounts. Never a client-supplied image.
// R2 reuses the existing AIRPORT_DIAGRAMS bucket under its own prefix (no new binding); without R2 the image is just re-rendered on edge-cache misses.
import { esc, buildFlightCardSvg } from "./flight-card-svg";
import { FLIGHT_CARD_ORIGIN, flightCardDescription, flightCardImageUrl, flightCardImagePath, flightCardPageUrl, flightCardTitle, isFlightShareSlug, parseFlightShare, type FlightShare, type FlightShareResult } from "./flight-card";

type R2Like = {
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  put(key: string, value: Uint8Array, o?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  list(o: { prefix: string }): Promise<{ objects: { key: string }[] }>;
  delete(keys: string | string[]): Promise<unknown>;
};
type CacheLike = { match(r: Request): Promise<Response | undefined>; put(r: Request, res: Response): Promise<void> };
type AssetsLike = { fetch(r: Request): Promise<Response> };

const DISCORD_URL = "https://discord.gg/Ptepd4dVNF";
const PAGE_CACHE = "public, max-age=60, s-maxage=300";
const IMAGE_CACHE = "public, max-age=600, s-maxage=3600";
const edgeCache = (): CacheLike | null => (typeof caches !== "undefined" ? ((caches as unknown as { default?: CacheLike }).default ?? null) : null);
async function workerEnv(): Promise<Record<string, unknown>> {
  try { const spec = "cloudflare:workers"; const mod = (await import(/* @vite-ignore */ spec)) as { env?: Record<string, unknown> }; return mod.env ?? {}; } catch { return {}; }
}

/** One anonymous read of the frozen snapshot. Throws on a transport error (→ 503, never cached). */
export async function loadFlightShare(slug: string, fetcher: typeof fetch = fetch): Promise<FlightShareResult> {
  const url = process.env["SUPABASE_URL"], anon = process.env["SUPABASE_PUBLISHABLE_KEY"];
  if (!url || !anon) throw new Error("Supabase is not configured");
  const res = await fetcher(`${url.replace(/\/+$/, "")}/rest/v1/rpc/get_flight_share`, {
    method: "POST", headers: { apikey: anon, "content-type": "application/json" }, body: JSON.stringify({ p_slug: slug }),
  });
  if (!res.ok) throw new Error(`get_flight_share ${res.status}`);
  return parseFlightShare(await res.json());
}

const HTML_HEADERS = (cache: string) => ({
  "content-type": "text/html; charset=utf-8", "cache-control": cache, "x-robots-tag": "noindex, nofollow",
  "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
  "referrer-policy": "no-referrer",
});
const PAGE_CSS = `*{box-sizing:border-box}body{margin:0;background:#08190f;color:#e9f3ee;font:16px/1.5 Inter,system-ui,sans-serif}main{max-width:1200px;margin:0 auto;padding:24px 16px 48px}
img{display:block;width:100%;height:auto;border-radius:14px;border:1px solid #1f4a3b;background:#0c231c}.cta{margin-top:24px;display:flex;flex-wrap:wrap;gap:16px;align-items:center;justify-content:space-between}
h1{font-size:22px;margin:0 0 4px}p{margin:0;color:#a9cbbd;max-width:640px}.btns{display:flex;gap:12px;flex-wrap:wrap}a.b{display:inline-block;padding:11px 18px;border-radius:10px;text-decoration:none;font-weight:600;border:1px solid #2f5d4d;color:#cfe7dc}
a.p{background:#f2b134;border-color:#f2b134;color:#1b1405}`;
const shell = (title: string, head: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title>${head}<style>${PAGE_CSS}</style></head><body><main>${body}</main></body></html>`;

export function renderFlightCardPage(share: FlightShare, slug: string): string {
  const title = flightCardTitle(share), desc = flightCardDescription(share), img = flightCardImageUrl(slug, share.v), url = flightCardPageUrl(slug);
  const alt = `Flight card: ${title}`;
  const head = [
    `<link rel="canonical" href="${esc(url)}">`,
    `<meta property="og:type" content="website"><meta property="og:site_name" content="SmoothSky"><meta property="og:url" content="${esc(url)}">`,
    `<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">`,
    `<meta property="og:image" content="${esc(img)}"><meta property="og:image:type" content="image/png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="${esc(alt)}">`,
    `<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(desc)}"><meta name="twitter:image" content="${esc(img)}">`,
  ].join("");
  const body = `<img src="${esc(flightCardImagePath(slug, share.v))}" width="1200" height="630" alt="${esc(alt)}">
<div class="cta"><div><h1>Fly this route in SmoothSky</h1><p>A persistent aviation world for MSFS and X-Plane: real airports, a living economy, your own airline. SmoothSky is in closed beta; join the Discord to get in.</p></div>
<div class="btns"><a class="b p" href="${esc(DISCORD_URL)}" rel="noopener">Join the beta on Discord</a><a class="b" href="${esc(FLIGHT_CARD_ORIGIN)}/">About SmoothSky</a></div></div>`;
  return shell(`${title} · SmoothSky`, head, body);
}
const messagePage = (text: string) => shell("SmoothSky flight card", "", `<div class="cta"><div><h1>${esc(text)}</h1><p>SmoothSky is a persistent aviation world for MSFS and X-Plane.</p></div><div class="btns"><a class="b p" href="${esc(FLIGHT_CARD_ORIGIN)}/">About SmoothSky</a></div></div>`);

export async function serveFlightCardPage(request: Request, rawSlug: string): Promise<Response> {
  if (!isFlightShareSlug(rawSlug)) return new Response(messagePage("This flight card does not exist."), { status: 404, headers: HTML_HEADERS("public, max-age=60") });
  const cache = edgeCache(), key = new Request(new URL(`/f/${rawSlug}`, request.url).toString());
  const hit = await cache?.match(key).catch(() => undefined);
  if (hit) return hit;
  let result: FlightShareResult;
  try { result = await loadFlightShare(rawSlug); } catch (e) { console.error("flight-card page", e instanceof Error ? e.message : String(e)); return new Response(messagePage("Flight card unavailable. Try again in a moment."), { status: 503, headers: HTML_HEADERS("no-store") }); }
  if (result.kind === "revoked") return new Response(messagePage("This flight card was withdrawn by the pilot."), { status: 410, headers: HTML_HEADERS("public, max-age=60, s-maxage=60") });
  if (result.kind === "missing") return new Response(messagePage("This flight card does not exist."), { status: 404, headers: HTML_HEADERS("public, max-age=60, s-maxage=60") });
  const res = new Response(renderFlightCardPage(result.share, rawSlug), { status: 200, headers: HTML_HEADERS(PAGE_CACHE) });
  await cache?.put(key, res.clone()).catch(() => undefined);
  return res;
}

// ---- image ----------------------------------------------------------------------------------------------------------------------
const inflight = new Map<string, Promise<Uint8Array>>();
let renderStamps: number[] = [];
const RENDERS_PER_MINUTE = 40;   // safety valve for the isolate: a render is ~100-300 ms CPU and normally happens once per card version
const r2Key = (slug: string, v: number) => `flight-cards/v1/${slug}-${v}.png`;

async function fontLoader(request: Request, assets: AssetsLike | null) {
  return async (file: string): Promise<Uint8Array> => {
    const url = new URL(`/fonts/${file}`, request.url).toString();
    const res = assets ? await assets.fetch(new Request(url)) : await fetch(url);
    if (!res.ok) throw new Error(`font ${file} ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  };
}

const pngResponse = (bytes: Uint8Array, cache: string, source: string) =>
  new Response(bytes as unknown as BodyInit, { headers: { "content-type": "image/png", "cache-control": cache, "x-card-source": source } });

export async function serveFlightCardImage(request: Request, rawParam: string, deps: { render?: (svg: string, load: (f: string) => Promise<Uint8Array>) => Promise<Uint8Array> } = {}): Promise<Response> {
  const slug = rawParam.replace(/\.png$/i, "");
  if (!isFlightShareSlug(slug)) return Response.json({ error: "not found" }, { status: 404, headers: { "cache-control": "public, max-age=60" } });
  const cache = edgeCache(), reqUrl = new URL(request.url);
  const key = new Request(`${reqUrl.origin}/og/${slug}.png${reqUrl.search}`);
  const hit = await cache?.match(key).catch(() => undefined);
  if (hit) return hit;

  let result: FlightShareResult;
  try { result = await loadFlightShare(slug); } catch (e) { console.error("flight-card image", e instanceof Error ? e.message : String(e)); return Response.json({ error: "unavailable" }, { status: 503, headers: { "cache-control": "no-store" } }); }
  const env = await workerEnv();
  const bucket = (env["AIRPORT_DIAGRAMS"] ?? null) as R2Like | null;
  if (result.kind === "revoked") {
    // withdrawn: drop every stored version of this card (best effort)
    try { const l = await bucket?.list({ prefix: `flight-cards/v1/${slug}-` }); if (l?.objects.length) await bucket!.delete(l.objects.map((o) => o.key)); } catch { /* ignore */ }
    return Response.json({ error: "withdrawn" }, { status: 410, headers: { "cache-control": "public, max-age=60, s-maxage=60" } });
  }
  if (result.kind === "missing") return Response.json({ error: "not found" }, { status: 404, headers: { "cache-control": "public, max-age=60, s-maxage=60" } });

  const share = result.share, k = r2Key(slug, share.v);
  try {
    const obj = await bucket?.get(k);
    if (obj) { const res = pngResponse(new Uint8Array(await obj.arrayBuffer()), IMAGE_CACHE, "r2"); await cache?.put(key, res.clone()).catch(() => undefined); return res; }
  } catch { /* unreadable object → render again */ }

  let job = inflight.get(k);
  if (!job) {
    const now = Date.now();
    renderStamps = renderStamps.filter((t) => now - t < 60_000);
    if (renderStamps.length >= RENDERS_PER_MINUTE) return Response.json({ error: "busy" }, { status: 429, headers: { "retry-after": "30", "cache-control": "no-store" } });
    renderStamps.push(now);
    const render = deps.render ?? (async (svg: string, load: (f: string) => Promise<Uint8Array>) => (await import("./flight-card-image.server")).renderCardPng(svg, load));
    job = (async () => render(buildFlightCardSvg(share), await fontLoader(request, (env["ASSETS"] ?? null) as AssetsLike | null)))().finally(() => inflight.delete(k));
    inflight.set(k, job);
  }
  let png: Uint8Array;
  try { png = await job; } catch (e) { console.error("flight-card render failed", slug, e instanceof Error ? e.message : String(e)); return Response.json({ error: "render failed" }, { status: 500, headers: { "cache-control": "no-store" } }); }
  await bucket?.put(k, png, { httpMetadata: { contentType: "image/png" } }).catch((e) => { console.error("flight-card r2 put failed", slug, e instanceof Error ? e.message : String(e)); });
  const res = pngResponse(png, IMAGE_CACHE, "rendered");
  await cache?.put(key, res.clone()).catch(() => undefined);
  return res;
}
