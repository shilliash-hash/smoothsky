// CR-44 client-assisted bake — strict server-side validation of a diagram uploaded by a browser.
// Nothing from the upload is trusted: the object is rebuilt field by field (unknown keys dropped), bbox is recomputed,
// baked_at is set by the server, and the longest runway must plausibly match the airports catalogue.
import { FT_TO_M, type Diagram, type DiagramRunway, type DiagramTaxiway } from "./airport-diagram-geo";

export const MAX_DIAGRAM_BYTES = 150_000;
const LIM = 15_000, MAX_RWY = 12, MAX_TWY = 600, MAX_APR = 300, MAX_HELI = 40, MAX_PAIRS = 12_000;
export type ValidationAnchor = { icao: string; longest_runway_ft?: number | null; longest_paved_ft?: number | null; longest_unpaved_ft?: number | null };
export type Validation = { ok: true; diagram: Diagram } | { ok: false; reason: string };

const isInt = (v: unknown, lo = -LIM, hi = LIM): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
const END_RE = /^(0[1-9]|[12]\d|3[0-6])[LRCW]?$/, REF_RE = /^[0-9A-Za-z/;,\- ]{0,24}$/, SURF_RE = /^[A-Za-z_;:\- ]{1,24}$/, NAME_RE = /^[\p{L}\p{N} \-/.,()]{1,32}$/u;
const intArray = (v: unknown, minLen: number, maxLen: number): number[] | null => Array.isArray(v) && v.length >= minLen && v.length <= maxLen && v.length % 2 === 0 && v.every(n => isInt(n)) ? (v as number[]) : null;

export function validateClientDiagram(input: unknown, anchor: ValidationAnchor, bakedAt: string): Validation {
  const bad = (reason: string): Validation => ({ ok: false, reason });
  if (!input || typeof input !== "object" || Array.isArray(input)) return bad("not an object");
  const d = input as Record<string, unknown>;
  if (d["v"] !== 1) return bad("unsupported version");
  if (d["src"] !== "osm") return bad("src must be osm");
  if (d["icao"] !== anchor.icao) return bad("icao mismatch");
  if (!Array.isArray(d["rwy"]) || d["rwy"].length < 1 || d["rwy"].length > MAX_RWY) return bad("runways: 1–12 required");
  const rwy: DiagramRunway[] = [];
  for (const r of d["rwy"] as Record<string, unknown>[]) {
    if (!r || typeof r !== "object") return bad("runway shape");
    const a = r["a"], ends = r["ends"];
    if (!Array.isArray(a) || a.length !== 4 || !a.every(n => isInt(n, -8000, 8000))) return bad("runway endpoints");
    if (!isInt(r["w"], 5, 150) || !isInt(r["l"], 100, 6500)) return bad("runway size");
    const [x0, y0, x1, y1] = a as number[] as [number, number, number, number], len = Math.hypot(x1 - x0, y1 - y0);
    if (Math.abs(len - (r["l"] as number)) > Math.max(5, 0.03 * len)) return bad("runway length does not match its endpoints");
    if (!Array.isArray(ends) || ends.length !== 2 || !ends.every(e => e === null || (typeof e === "string" && END_RE.test(e)))) return bad("runway designators");
    const ref = r["ref"], s = r["s"];
    if (!(ref === null || (typeof ref === "string" && REF_RE.test(ref))) || !(s === null || (typeof s === "string" && SURF_RE.test(s)))) return bad("runway labels");
    rwy.push({ ref: ref as string | null, ends: [ends[0] as string | null, ends[1] as string | null], a: [x0, y0, x1, y1], w: r["w"] as number, l: r["l"] as number, s: s as string | null });
  }
  let pairs = 0;
  if (!Array.isArray(d["twy"]) || d["twy"].length > MAX_TWY) return bad("taxiways");
  const twy: DiagramTaxiway[] = [];
  for (const t of d["twy"] as Record<string, unknown>[]) {
    const p = t && typeof t === "object" ? intArray(t["p"], 4, 4000) : null;
    if (!p || !isInt(t["w"], 1, 80) || !(t["r"] === null || (typeof t["r"] === "string" && NAME_RE.test(t["r"])))) return bad("taxiway shape");
    pairs += p.length / 2; twy.push({ r: t["r"] as string | null, w: t["w"] as number, p });
  }
  if (!Array.isArray(d["apr"]) || d["apr"].length > MAX_APR) return bad("aprons");
  const apr: number[][] = [];
  for (const a of d["apr"] as unknown[]) { const p = intArray(a, 6, 4000); if (!p) return bad("apron shape"); pairs += p.length / 2; apr.push(p); }
  if (pairs > MAX_PAIRS) return bad("too many points");
  if (!Array.isArray(d["heli"]) || d["heli"].length > MAX_HELI) return bad("helipads");
  const heli: [number, number][] = [];
  for (const h of d["heli"] as unknown[]) { if (!Array.isArray(h) || h.length !== 2 || !isInt(h[0]) || !isInt(h[1])) return bad("helipad shape"); heli.push([h[0], h[1]]); }
  const n = d["n"] as Record<string, unknown> | undefined;
  if (!n || typeof n !== "object" || !isInt(n["twy"], 0, 5000) || !isInt(n["gate"], 0, 5000) || !isInt(n["stand"], 0, 5000)) return bad("counters");
  const catFt = anchor.longest_runway_ft ?? anchor.longest_paved_ft ?? anchor.longest_unpaved_ft;
  if (catFt && catFt > 0) {
    const cat = catFt * FT_TO_M, longest = Math.max(...rwy.map(r => r.l));
    if (longest < cat * 0.55 || longest > cat * 1.6) return bad("longest runway does not match the airport catalogue");
  }
  const xs: number[] = [], ys: number[] = [];
  rwy.forEach(r => { xs.push(r.a[0], r.a[2]); ys.push(r.a[1], r.a[3]); });
  const add = (p: number[]) => { for (let i = 0; i < p.length; i += 2) { xs.push(p[i]!); ys.push(p[i + 1]!); } };
  twy.forEach(t => add(t.p)); apr.forEach(add);
  rwy.sort((a, b) => b.l - a.l);
  return { ok: true, diagram: { v: 1, icao: anchor.icao, src: "osm", baked_at: bakedAt, bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], rwy, twy, apr, heli, n: { twy: n["twy"] as number, gate: n["gate"] as number, stand: n["stand"] as number } } };
}
