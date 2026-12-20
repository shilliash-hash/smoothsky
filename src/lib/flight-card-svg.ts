// CR-87 — builds the 1200x630 flight card as an SVG string from the frozen snapshot. Pure (no wasm, no fetch): the Worker rasterises it with
// resvg (flight-card-image.server.ts) and the tests render it in Node. Fonts (public/fonts): Inter 400/600/700 and DejaVu Sans Mono Bold.
import { LAND_RINGS_X10 } from "./flight-card-land";
import { INTER_ADVANCE } from "./flight-card-metrics";
import { cardRoute, fitView, formatBlock, formatCardDate, formatNm, type FlightShare, type LatLon } from "./flight-card";

export const CARD_W = 1200, CARD_H = 630;
const C = { bg0: "#123a2e", bg1: "#0c231c", bg2: "#08190f", text: "#e9f3ee", dim: "#8fb3a4", label: "#79a08f", mint: "#9fe3c4", amber: "#f2b134", cream: "#f6efe0",
  sea0: "#071820", sea1: "#0a2230", grat: "#123040", land: "#3a5a45", coast: "#6f9a7c", border: "#2f5d4d" };

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const r1 = (n: number) => (Math.round(n * 10) / 10).toString();

/** Text width in px for Inter at the given weight and size (+ letter spacing per glyph). */
export function textWidth(text: string, size: number, weight: 400 | 600 | 700 = 400, spacing = 0): number {
  const m = INTER_ADVANCE[weight];
  let w = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    w += cp >= 32 && cp <= 126 ? m.a[cp - 32]! : (m.x[cp.toString(16)] ?? 560);
    w += spacing * 1000 / size;
  }
  return (w * size) / 1000;
}
/** Shortens with an ellipsis until it fits maxW. */
export function fitText(text: string, maxW: number, size: number, weight: 400 | 600 | 700 = 400, spacing = 0): string {
  if (textWidth(text, size, weight, spacing) <= maxW) return text;
  let t = text;
  while (t.length > 1 && textWidth(t + "…", size, weight, spacing) > maxW) t = t.slice(0, -1);
  return t.trimEnd() + "…";
}
const MONO = 0.602;   // DejaVu Sans Mono advance (em)

type Ring = LatLon[];
function landPaths(view: ReturnType<typeof fitView>, panel: { x: number; y: number; w: number; h: number }): string {
  const out: string[] = [];
  for (const flat of LAND_RINGS_X10) {
    // unwrap this ring's own longitudes so rings that cross the antimeridian (Russia, Antarctica) stay in one piece
    const ring: Ring = [];
    let prev: number | null = null;
    for (let i = 0; i < flat.length; i += 2) {
      let lo = flat[i]! / 10; const la = flat[i + 1]! / 10;
      if (prev !== null) { while (lo - prev > 180) lo -= 360; while (lo - prev < -180) lo += 360; }
      prev = lo; ring.push([la, lo]);
    }
    for (const off of [-360, 0, 360]) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      const pts = ring.map(([la, lo]) => { const p = view.raw(la, lo + off); minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); return p; });
      if (maxX < panel.x - 20 || minX > panel.x + panel.w + 20 || maxY < panel.y - 20 || minY > panel.y + panel.h + 20) continue;
      out.push("M" + pts.map((p) => `${r1(Math.max(-5000, Math.min(6000, p[0])))},${r1(Math.max(-5000, Math.min(6000, p[1])))}`).join("L") + "Z");
    }
  }
  return out.join(" ");
}
function graticule(view: ReturnType<typeof fitView>, panel: { x: number; y: number; w: number; h: number }): string {
  const spanLo = panel.w / (view.kx * view.scale), spanLa = panel.h / view.scale;
  const step = [1, 2, 5, 10, 15, 30].find((s) => Math.max(spanLo, spanLa) / s <= 9) ?? 30;
  const d: string[] = [];
  const la0 = Math.floor((view.lat0 - spanLa / 2) / step) * step, la1 = view.lat0 + spanLa / 2;
  for (let la = la0; la <= la1; la += step) { const y = view.raw(la, 0)[1]; d.push(`M${panel.x},${r1(y)}H${panel.x + panel.w}`); }
  const lo0 = Math.floor((view.lon0 - spanLo / 2) / step) * step, lo1 = view.lon0 + spanLo / 2;
  for (let lo = lo0; lo <= lo1; lo += step) { const x = view.raw(0, lo)[0]; d.push(`M${r1(x)},${panel.y}V${panel.y + panel.h}`); }
  return d.join(" ");
}

type Cell = { label: string; extra?: string | undefined; value: string; small?: string; stamp?: string };

export function buildFlightCardSvg(s: FlightShare): string {
  const panel = { x: 520, y: 0, w: CARD_W - 520, h: CARD_H };
  const focus = { x: 710, y: 80, w: 420, h: 450 };
  const route = cardRoute(s);
  const view = route ? fitView(route, focus) : fitView([[20, -30], [40, 10]], focus);
  const parts: string[] = [];
  const text = (x: number, y: number, t: string, o: { size: number; weight?: 400 | 600 | 700; fill?: string; anchor?: "start" | "middle" | "end"; spacing?: number; family?: string }) =>
    `<text x="${r1(x)}" y="${r1(y)}" font-family="${o.family ?? "Inter"}" font-size="${o.size}" font-weight="${o.weight ?? 400}" fill="${o.fill ?? C.text}"${o.anchor ? ` text-anchor="${o.anchor}"` : ""}${o.spacing ? ` letter-spacing="${o.spacing}"` : ""}>${esc(t)}</text>`;

  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_W}" height="${CARD_H}" viewBox="0 0 ${CARD_W} ${CARD_H}">`);
  parts.push(`<defs>
<radialGradient id="bg" cx="0" cy="0" r="1.3" gradientUnits="objectBoundingBox"><stop offset="0" stop-color="${C.bg0}"/><stop offset=".55" stop-color="${C.bg1}"/><stop offset="1" stop-color="${C.bg2}"/></radialGradient>
<linearGradient id="sea" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="${C.sea0}"/><stop offset="1" stop-color="${C.sea1}"/></linearGradient>
<linearGradient id="fade" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="${C.bg1}" stop-opacity="1"/><stop offset=".64" stop-color="${C.bg1}" stop-opacity="1"/><stop offset="1" stop-color="${C.bg1}" stop-opacity="0"/></linearGradient>
<linearGradient id="flap" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#1b1f1d"/><stop offset=".49" stop-color="#1b1f1d"/><stop offset=".5" stop-color="#0e110f"/><stop offset="1" stop-color="#161a18"/></linearGradient>
<clipPath id="panel"><rect x="${panel.x}" y="0" width="${panel.w}" height="${CARD_H}"/></clipPath>
<filter id="glow" filterUnits="userSpaceOnUse" x="${panel.x}" y="0" width="${panel.w}" height="${CARD_H}"><feGaussianBlur stdDeviation="5"/></filter>
</defs>`);
  parts.push(`<rect width="${CARD_W}" height="${CARD_H}" fill="url(#bg)"/>`);

  // ---- map (right) ----
  parts.push(`<g clip-path="url(#panel)"><rect x="${panel.x}" y="0" width="${panel.w}" height="${CARD_H}" fill="url(#sea)"/>`);
  parts.push(`<path d="${graticule(view, panel)}" stroke="${C.grat}" stroke-width="1" fill="none"/>`);
  parts.push(`<path d="${landPaths(view, panel)}" fill="${C.land}" stroke="${C.coast}" stroke-width="1.2" fill-rule="evenodd" stroke-linejoin="round"/>`);
  parts.push(`</g>`);
  // route, dots and labels stay inside the focus area, so they need no clip (resvg panics on a blur filter nested in a clipped group)
  if (route) {
    const d = "M" + route.map(([la, lo]) => view.project(la, lo).map(r1).join(",")).join("L");
    parts.push(`<path d="${d}" stroke="${C.amber}" stroke-width="7" fill="none" opacity=".45" filter="url(#glow)" stroke-linejoin="round"/>`);
    parts.push(`<path d="${d}" stroke="${C.amber}" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`);
    const o = s.origin, dd = s.dest;
    if (o.lat !== null && o.lon !== null && dd.lat !== null && dd.lon !== null) {
      const [ox, oy] = view.project(o.lat, o.lon), [dx, dy] = view.project(dd.lat, dd.lon);
      parts.push(`<circle cx="${r1(ox)}" cy="${r1(oy)}" r="7" fill="${C.bg1}" stroke="${C.cream}" stroke-width="3"/>`);
      parts.push(`<circle cx="${r1(dx)}" cy="${r1(dy)}" r="9" fill="${C.amber}" stroke="${C.bg1}" stroke-width="3"/>`);
      for (const [x, y, code, r] of [[ox, oy, o.icao, 7], [dx, dy, dd.icao, 9]] as [number, number, string, number][]) {
        const w = code.length * 15 * MONO, left = x + r + 8 + w > CARD_W - 20;
        parts.push(text(left ? x - r - 8 : x + r + 8, y + 5, code, { size: 15, weight: 700, fill: C.cream, family: "DejaVu Sans Mono", anchor: left ? "end" : "start" }));
      }
    }
  }
  parts.push(`<rect x="0" y="0" width="820" height="${CARD_H}" fill="url(#fade)"/>`);

  // ---- left column ----
  const L = 56;
  // airline row
  let x = L; const baseline = 66;
  if (s.airline) {
    const name = fitText(s.airline, 330, 17, 600);
    parts.push(text(x, baseline, name, { size: 17, weight: 600 }));
    x += textWidth(name, 17, 600) + 12;
    if (s.airline_icao) {
      const w = s.airline_icao.length * 13 * MONO + 14;
      parts.push(`<rect x="${r1(x)}" y="${baseline - 18}" width="${r1(w)}" height="24" rx="4" fill="none" stroke="${C.border}" stroke-width="1"/>`);
      parts.push(text(x + w / 2, baseline - 1, s.airline_icao, { size: 13, fill: C.mint, family: "DejaVu Sans Mono", weight: 700, anchor: "middle" }));
      x += w + 12;
    }
  }
  if (s.flight_number) parts.push(text(x, baseline, `Flight ${s.flight_number}`, { size: 17, fill: "#a9cbbd" }));

  // route tiles
  const tileW = 54, tileH = 74, gap = 5, top = 92;
  const group = (code: string, gx: number) => {
    const g: string[] = [];
    [...code].slice(0, 4).forEach((ch, i) => {
      const tx = gx + i * (tileW + gap);
      g.push(`<rect x="${tx}" y="${top + 2}" width="${tileW}" height="${tileH}" rx="6" fill="#050806"/>`);
      g.push(`<rect x="${tx}" y="${top}" width="${tileW}" height="${tileH}" rx="6" fill="url(#flap)"/>`);
      g.push(`<rect x="${tx}" y="${top + tileH / 2 - 0.5}" width="${tileW}" height="1.2" fill="#050806"/>`);
      g.push(text(tx + tileW / 2, top + 55, ch, { size: 50, weight: 700, fill: C.cream, family: "DejaVu Sans Mono", anchor: "middle" }));
    });
    return { svg: g.join(""), width: Math.min(4, [...code].length) * tileW + (Math.min(4, [...code].length) - 1) * gap };
  };
  const o = group(s.origin.icao, L);
  const arrowX = L + o.width + 18;
  const dStart = arrowX + 34 + 18;
  const d = group(s.dest.icao, dStart);
  parts.push(o.svg);
  parts.push(`<path d="M${arrowX + 2},${top + 41} h22 m-7,-8 l9,8 l-9,8" stroke="${C.amber}" stroke-width="3.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`);
  parts.push(d.svg);
  const dEnd = dStart + d.width;
  const nameMax = Math.max(120, (dEnd - L) / 2 - 12);
  if (s.origin.name) parts.push(text(L, top + tileH + 28, fitText(s.origin.name, nameMax, 15), { size: 15, fill: C.dim }));
  if (s.dest.name) parts.push(text(dEnd, top + tileH + 28, fitText(s.dest.name, nameMax, 15), { size: 15, fill: C.dim, anchor: "end" }));

  // stats grid
  const cells: Cell[] = [];
  if (s.aircraft) cells.push({ label: "AIRCRAFT", extra: s.registration ?? undefined, value: s.aircraft });
  const block = formatBlock(s.minutes);
  if (block) cells.push({ label: "BLOCK TIME", value: block });
  const nm = formatNm(s.distance_nm);
  if (nm) cells.push({ label: "DISTANCE", value: nm, small: "NM" });
  if (s.grade && s.vs !== null) cells.push({ label: "TOUCHDOWN", value: `\u2212${Math.abs(Math.round(s.vs))}`, small: "fpm", stamp: s.grade });
  cells.push({ label: "DATE", value: formatCardDate(s.completed_at) });
  if (s.passengers && s.passengers > 0) cells.push({ label: "PASSENGERS", value: String(Math.round(s.passengers)) });
  const colX = [L, 330, 536], rowY = [241, 313];
  cells.slice(0, 6).forEach((c, i) => {
    const cx = colX[i % 3]!, cy = rowY[Math.floor(i / 3)]!;
    const maxW = i % 3 === 0 ? 250 : i % 3 === 1 ? 190 : 150;
    parts.push(text(cx, cy, c.label, { size: 12, fill: C.label, spacing: 1.6 }));
    if (c.extra) parts.push(text(cx + textWidth(c.label, 12, 400, 1.6) + 10, cy, c.extra, { size: 12, fill: "#a9cbbd", family: "DejaVu Sans Mono", weight: 700 }));
    let vx = cx; const vy = cy + 32;
    if (c.stamp) {
      const sw = textWidth(c.stamp, 15, 700, 1.5) + 18;
      parts.push(`<g transform="rotate(-3 ${r1(vx + sw / 2)} ${vy - 8})"><rect x="${r1(vx)}" y="${vy - 25}" width="${r1(sw)}" height="28" rx="5" fill="${C.amber}"/>${text(vx + sw / 2, vy - 5, c.stamp, { size: 15, weight: 700, fill: "#1b1405", anchor: "middle", spacing: 1.5 })}</g>`);
      vx += sw + 12;
    }
    let size = 26;
    while (size > 17 && textWidth(c.value, size, 600) > maxW) size -= 1;
    const value = fitText(c.value, maxW, size, 600);
    parts.push(text(vx, vy, value, { size, weight: 600, fill: C.text }));
    if (c.small) parts.push(text(vx + textWidth(value, size, 600) + 6, vy, c.small, { size: 15, weight: 600, fill: "#9fbdb0" }));
  });

  // chips (the second one wraps to a new row when the first row is full)
  let chipX = L, chipY = 381; const chipMax = 640;
  for (const [label, amber] of [[s.mission, true], [s.weather, false]] as [string | null, boolean][]) {
    if (!label) continue;
    const w = textWidth(label, 14) + 26;
    if (chipX > L && chipX + w > chipMax) { chipX = L; chipY += 42; }
    parts.push(`<rect x="${r1(chipX)}" y="${chipY}" width="${r1(Math.min(w, chipMax - L))}" height="32" rx="16" fill="${amber ? "rgba(242,177,52,0.10)" : "rgba(159,227,196,0.08)"}" stroke="${amber ? "#6b5320" : "#2a5546"}" stroke-width="1"/>`);
    parts.push(text(chipX + 13, chipY + 21, fitText(label, chipMax - L - 26, 14), { size: 14, fill: amber ? "#f5d48e" : "#cfe7dc" }));
    chipX += w + 10;
  }

  // footer: pilot (only when chosen) + brand
  const foot = (() => {
    const verified = s.acars ? "ACARS-verified" : "";
    if (s.callsign) {
      const a = "Flown by ", b = fitText(s.callsign, 220, 15, 600);
      const rest = verified ? ` \u00b7 ${verified}` : "";
      return text(L, 592, "", { size: 15 }).replace("></text>", `>${esc(a)}<tspan font-weight="600" fill="${C.text}">${esc(b)}</tspan>${esc(rest)}</text>`).replace('fill="#e9f3ee"', `fill="${C.dim}"`);
    }
    return verified ? text(L, 592, `${verified} flight`, { size: 15, fill: C.dim }) : "";
  })();
  if (foot) parts.push(foot);
  const brandW = 22 + 10 + textWidth("SmoothSky", 15, 700) + 12 + textWidth("smoothsky.net", 15) + 28;
  const bx = CARD_W - 48 - brandW, by = CARD_H - 34 - 38;
  parts.push(`<rect x="${r1(bx)}" y="${by}" width="${r1(brandW)}" height="38" rx="10" fill="rgba(8,25,15,0.78)" stroke="#1f4a3b" stroke-width="1"/>`);
  parts.push(`<g transform="translate(${r1(bx + 14)} ${by + 8}) scale(0.92)"><path d="M2 15c5-1 9-4 12-9l2 1-3 6 7-1 1 2-8 3-9 1z" fill="${C.mint}"/></g>`);
  const tx = bx + 14 + 22 + 10;
  parts.push(text(tx, by + 25, "SmoothSky", { size: 15, weight: 700, fill: "#cfe7dc" }));
  parts.push(text(tx + textWidth("SmoothSky", 15, 700) + 12, by + 25, "smoothsky.net", { size: 15, fill: C.label }));
  parts.push(`</svg>`);
  return parts.join("\n");
}
