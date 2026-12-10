// CR-44 — pure geometry for the Airport Diagram: Overpass JSON → compact local-metre diagram (no network, no DOM).
// Used by the Cloudflare route that "bakes" a diagram once per airport; unit-tested without any network access.
export type Pt = [number, number];
/** All coordinates are integer metres east (x) / north (y) of the airport reference point; the renderer flips y. */
export type DiagramRunway = { ref: string | null; ends: [string | null, string | null]; a: [number, number, number, number]; w: number; l: number; s: string | null };
export type DiagramTaxiway = { r: string | null; w: number; p: number[] };
export type Diagram = {
  v: 1; icao: string; src: "osm" | "schematic" | "empty" | "none"; baked_at?: string;
  bbox: [number, number, number, number];
  rwy: DiagramRunway[]; twy: DiagramTaxiway[]; apr: number[][]; heli: Pt[];
  n: { twy: number; gate: number; stand: number };
};
export type OverpassElement = { type: "way" | "node" | "relation"; id?: number; lat?: number; lon?: number; tags?: Record<string, string>; geometry?: { lat: number; lon: number }[] };
export type DiagramAnchor = { icao: string; lat: number; lon: number; size?: number | null; longest_runway_ft?: number | null; longest_paved_ft?: number | null; longest_unpaved_ft?: number | null };

const M_PER_DEG_LAT = 110_540, M_PER_DEG_LON = 111_320;
export const FT_TO_M = 0.3048;
const MAX_RADIUS_M = 12_000, MAX_TWY = 600, MAX_APR = 300, POINT_BUDGET = 9_000;

/** Overpass QL: a plain bounding box around the catalogue position. Indexed and cheap (the `around:` operator and `area` look-ups
 *  time out with 504 on the free public instances). Geometry comes inline (`out geom`), so no recursion `>;` is needed. */
export function overpassBboxQuery(lat: number, lon: number, radiusM: number): string {
  const r = Math.min(7000, Math.max(1500, radiusM));
  const dLat = r / M_PER_DEG_LAT, dLon = r / (M_PER_DEG_LON * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  const bb = [Math.max(-90, lat - dLat), Math.max(-180, lon - dLon), Math.min(90, lat + dLat), Math.min(180, lon + dLon)].map(v => v.toFixed(5)).join(",");
  return `[out:json][timeout:12][bbox:${bb}];(way["aeroway"~"^(runway|taxiway|apron|helipad)$"];node["aeroway"~"^(gate|parking_position)$"];);out tags geom qt;`;
}
export const aroundRadiusM = (longestRunwayFt: number | null | undefined) => Math.min(6000, Math.max(2000, 0.6 * (longestRunwayFt ?? 3000) * FT_TO_M + 1500));

export function makeProjector(lat0: number, lon0: number) {
  const k = Math.cos((lat0 * Math.PI) / 180) * M_PER_DEG_LON;
  return (lat: number, lon: number): Pt => [(lon - lon0) * k, (lat - lat0) * M_PER_DEG_LAT];
}
const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Douglas–Peucker, iterative (long taxiways must not overflow the stack). */
export function simplify(points: Pt[], tol: number): Pt[] {
  if (points.length < 3) return points.slice();
  const keep = new Uint8Array(points.length); keep[0] = 1; keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let max = 0, idx = -1;
    const [ax, ay] = points[s]!, [bx, by] = points[e]!, dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    for (let i = s + 1; i < e; i++) {
      const [px, py] = points[i]!;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (d > max) { max = d; idx = i; }
    }
    if (idx >= 0 && max > tol) { keep[idx] = 1; stack.push([s, idx], [idx, e]); }
  }
  return points.filter((_, i) => keep[i] === 1);
}

const pad2 = (n: number) => String(n).padStart(2, "0");
/** "10/28", "09L/27R", "9" → two designators; a single designator gets its opposite end. */
export function parseRunwayRef(ref: string | null | undefined): [string, string] | null {
  if (!ref) return null;
  const parts = ref.split(/[/;,\-\s]+/).map(p => p.trim().toUpperCase()).filter(Boolean);
  const parsed = parts.map(p => /^(\d{1,2})([LRCW]?)$/.exec(p)).filter((m): m is RegExpExecArray => m !== null && Number(m[1]) >= 1 && Number(m[1]) <= 36).map(m => ({ n: Number(m[1]), side: m[2] ?? "" }));
  const first = parsed[0], second = parsed[1];
  if (!first) return null;
  const fmt = (x: { n: number; side: string }) => `${pad2(x.n)}${x.side}`;
  if (second) return [fmt(first), fmt(second)];
  const opp = ((first.n + 17) % 36) + 1, side = first.side === "L" ? "R" : first.side === "R" ? "L" : first.side;
  return [fmt(first), `${pad2(opp)}${side}`];
}
const bearingDeg = (a: Pt, b: Pt) => (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180 / Math.PI + 360) % 360;
const angDiff = (a: number, b: number) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
/** Which designator sits at end P (the runway number is the heading you fly when starting the roll at that end). */
export function labelRunwayEnds(p: Pt, q: Pt, ref: string | null | undefined): [string | null, string | null] {
  const r = parseRunwayRef(ref);
  if (!r) return [null, null];
  const b = bearingDeg(p, q), h0 = Number(r[0].slice(0, 2)) * 10, h1 = Number(r[1].slice(0, 2)) * 10;
  return angDiff(b, h0) <= angDiff(b, h1) ? [r[0], r[1]] : [r[1], r[0]];
}

const num = (v: string | undefined) => { const n = v ? parseFloat(v.replace(",", ".")) : NaN; return Number.isFinite(n) && n > 0 && n < 400 ? n : null; };
const isClosed = (p: Pt[]) => p.length >= 4 && dist(p[0]!, p[p.length - 1]!) < 1;
/** Runway mapped as an area: centre-line = principal axis through the polygon, width = extent across it. */
function areaRunway(ring: Pt[]): { a: [Pt, Pt]; w: number } {
  // sample the outline evenly so the principal axis is not biased by where the mapper happened to put vertices (or the repeated closing node)
  const p: Pt[] = [];
  for (let i = 0; i + 1 < ring.length; i++) { const a = ring[i]!, b = ring[i + 1]!, k = Math.max(1, Math.ceil(dist(a, b) / 20)); for (let j = 0; j < k; j++) p.push([a[0] + ((b[0] - a[0]) * j) / k, a[1] + ((b[1] - a[1]) * j) / k]); }
  const n = p.length, cx = p.reduce((s, q) => s + q[0], 0) / n, cy = p.reduce((s, q) => s + q[1], 0) / n;
  let sxx = 0, syy = 0, sxy = 0;
  for (const [x, y] of p) { sxx += (x - cx) ** 2; syy += (y - cy) ** 2; sxy += (x - cx) * (y - cy); }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(th), uy = Math.sin(th);
  let lo = Infinity, hi = -Infinity, wl = Infinity, wh = -Infinity;
  for (const [x, y] of p) { const t = (x - cx) * ux + (y - cy) * uy, s = -(x - cx) * uy + (y - cy) * ux; lo = Math.min(lo, t); hi = Math.max(hi, t); wl = Math.min(wl, s); wh = Math.max(wh, s); }
  const mid = (wl + wh) / 2;
  const at = (t: number): Pt => [cx + t * ux - mid * uy, cy + t * uy + mid * ux];
  // order the two ends west → east (south → north when vertical) so output is stable
  const a = at(lo), b = at(hi);
  return { a: a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]) ? [a, b] : [b, a], w: wh - wl };
}
const centroid = (p: Pt[]): Pt => [p.reduce((s, q) => s + q[0], 0) / p.length, p.reduce((s, q) => s + q[1], 0) / p.length];
const flat = (p: Pt[]) => p.flatMap(([x, y]) => [Math.round(x), Math.round(y)]);

/** OSM often splits one runway into several ways (stopways, threshold sections, split at taxiway junctions). Collinear segments that touch
 *  (gap ≤ 30 m, lateral offset ≤ 30 m, bearing within 8°) are joined into one runway; parallel runways (09L/09R) and crossings stay separate. Idempotent. */
export function mergeRunways(list: DiagramRunway[]): DiagramRunway[] {
  let rw = list.map(r => ({ ...r, ends: [...r.ends] as [string | null, string | null] }));
  const axisOf = (r: DiagramRunway) => { const dx = r.a[2] - r.a[0], dy = r.a[3] - r.a[1], len = Math.hypot(dx, dy) || 1; return { ux: dx / len, uy: dy / len }; };
  const joinable = (A: DiagramRunway, B: DiagramRunway): boolean => {
    const L = A.l >= B.l ? A : B, S = L === A ? B : A, { ux, uy } = axisOf(L);
    const br = (v: { ux: number; uy: number }) => ((((Math.atan2(v.ux, v.uy) * 180) / Math.PI) % 180) + 180) % 180, dB = Math.abs(br({ ux, uy }) - br(axisOf(S)));
    if (Math.min(dB, 180 - dB) > 8) return false;
    const along = (x: number, y: number) => (x - L.a[0]) * ux + (y - L.a[1]) * uy, across = (x: number, y: number) => Math.abs(-(x - L.a[0]) * uy + (y - L.a[1]) * ux);
    if (across(S.a[0], S.a[1]) > 30 || across(S.a[2], S.a[3]) > 30) return false;
    const lo = Math.min(along(L.a[0], L.a[1]), along(L.a[2], L.a[3])), hi = Math.max(along(L.a[0], L.a[1]), along(L.a[2], L.a[3]));
    const slo = Math.min(along(S.a[0], S.a[1]), along(S.a[2], S.a[3])), shi = Math.max(along(S.a[0], S.a[1]), along(S.a[2], S.a[3]));
    return Math.max(lo, slo) - Math.min(hi, shi) <= 30;
  };
  for (let again = true; again;) {
    again = false;
    outer: for (let i = 0; i < rw.length; i++) for (let j = i + 1; j < rw.length; j++) {
      const A = rw[i]!, B = rw[j]!;
      if (!joinable(A, B)) continue;
      const L = A.l >= B.l ? A : B, { ux, uy } = axisOf(L), pts: Pt[] = [[A.a[0], A.a[1]], [A.a[2], A.a[3]], [B.a[0], B.a[1]], [B.a[2], B.a[3]]];
      const t = (p: Pt) => (p[0] - L.a[0]) * ux + (p[1] - L.a[1]) * uy;
      const first = pts.reduce((m, p) => (t(p) < t(m) ? p : m)), last = pts.reduce((m, p) => (t(p) > t(m) ? p : m));
      const ref = [L, L === A ? B : A].map(r => r.ref).find(r => r && parseRunwayRef(r)) ?? L.ref ?? (L === A ? B : A).ref;
      const merged: DiagramRunway = { ref: ref ?? null, ends: [null, null], a: [Math.round(first[0]), Math.round(first[1]), Math.round(last[0]), Math.round(last[1])], w: Math.max(A.w, B.w), l: Math.round(dist(first, last)), s: L.s ?? (L === A ? B : A).s };
      merged.ends = labelRunwayEnds(first, last, merged.ref);
      rw = rw.filter((_, k) => k !== i && k !== j); rw.push(merged); again = true; break outer;
    }
  }
  return rw.sort((x, y) => y.l - x.l);
}

export function normalizeOverpass(elements: OverpassElement[], anchor: DiagramAnchor, bakedAt = new Date().toISOString().slice(0, 10)): Diagram {
  const proj = makeProjector(anchor.lat, anchor.lon), size = anchor.size ?? 3;
  const defRwyW = size <= 2 ? 18 : size === 3 ? 30 : 45, defTwyW = size <= 3 ? 12 : 20;
  const geom = (e: OverpassElement): Pt[] => (e.geometry ?? []).map(g => proj(g.lat, g.lon));
  const near = (p: Pt[]) => p.length > 0 && dist(centroid(p), [0, 0]) <= MAX_RADIUS_M;
  const rwy: DiagramRunway[] = [], twyRaw: { r: string | null; w: number; p: Pt[] }[] = [], aprRaw: Pt[][] = [], heli: Pt[] = [];
  let gates = 0, stands = 0;
  for (const e of elements) {
    const aero = e.tags?.["aeroway"];
    if (e.type === "node") {
      if (typeof e.lat !== "number" || typeof e.lon !== "number" || !near([proj(e.lat, e.lon)])) continue;
      if (aero === "gate") gates++; else if (aero === "parking_position") stands++;
      continue;
    }
    if (e.type !== "way") continue;
    const p = geom(e);
    if (!near(p)) continue;
    if (aero === "runway" && p.length >= 2) {
      let a: [Pt, Pt], w = num(e.tags?.["width"]) ?? defRwyW;
      if (isClosed(p)) { const r = areaRunway(p); a = r.a; w = num(e.tags?.["width"]) ?? Math.max(10, r.w); } else a = [p[0]!, p[p.length - 1]!];
      const l = dist(a[0], a[1]);
      if (l < 100) continue;
      const ref = e.tags?.["ref"]?.trim() || null;
      rwy.push({ ref, ends: labelRunwayEnds(a[0], a[1], ref), a: [Math.round(a[0][0]), Math.round(a[0][1]), Math.round(a[1][0]), Math.round(a[1][1])], w: Math.round(w), l: Math.round(l), s: e.tags?.["surface"] ?? null });
    } else if (aero === "taxiway" && p.length >= 2) twyRaw.push({ r: e.tags?.["ref"]?.trim() || e.tags?.["name"]?.trim() || null, w: Math.round(num(e.tags?.["width"]) ?? defTwyW), p });
    else if (aero === "apron" && p.length >= 3) aprRaw.push(p);
    else if (aero === "helipad" && p.length >= 1) heli.push(centroid(isClosed(p) ? p.slice(0, -1) : p).map(Math.round) as Pt);
  }
  const rwyMerged = mergeRunways(rwy);
  const refs = new Set(twyRaw.map(t => t.r).filter((r): r is string => Boolean(r)));
  const nTwy = refs.size > 0 ? refs.size : twyRaw.length;
  // longest taxiways first when we have to cut; simplify harder until the payload fits the point budget
  twyRaw.sort((a, b) => b.p.length - a.p.length);
  const twyCut = twyRaw.slice(0, MAX_TWY), aprCut = aprRaw.sort((a, b) => b.length - a.length).slice(0, MAX_APR);
  let tol = 3, twy: DiagramTaxiway[] = [], apr: number[][] = [];
  for (let i = 0; i < 5; i++, tol *= 1.8) {
    twy = twyCut.map(t => ({ r: t.r, w: t.w, p: flat(simplify(t.p, tol)) }));
    apr = aprCut.map(p => flat(simplify(p, tol * 1.3)));
    if (twy.reduce((s, t) => s + t.p.length, 0) / 2 + apr.reduce((s, p) => s + p.length, 0) / 2 <= POINT_BUDGET) break;
  }
  const xs: number[] = [], ys: number[] = [];
  const add = (x: number, y: number) => { xs.push(x); ys.push(y); };
  rwyMerged.forEach(r => { add(r.a[0], r.a[1]); add(r.a[2], r.a[3]); });
  twy.forEach(t => { for (let i = 0; i < t.p.length; i += 2) add(t.p[i]!, t.p[i + 1]!); });
  apr.forEach(p => { for (let i = 0; i < p.length; i += 2) add(p[i]!, p[i + 1]!); });
  const bbox: Diagram["bbox"] = xs.length ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] : [-500, -500, 500, 500];
  const empty = rwyMerged.length === 0 && twy.length === 0 && apr.length === 0 && heli.length === 0;
  return { v: 1, icao: anchor.icao, src: empty ? "empty" : "osm", baked_at: bakedAt, bbox, rwy: rwyMerged, twy, apr, heli, n: { twy: nTwy, gate: gates, stand: stands } };
}
