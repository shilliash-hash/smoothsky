/**
 * CR-105: aircraft side profiles drawn from real length / height (metres).
 * Nose left, y up from the fuselage centreline; SVG output is y down, in metres.
 * The markup is built only from the specs in aircraft-art-types.ts, never from player text
 * (a registration is rendered by the React component, so it is always escaped).
 */
export type Pt = [number, number];
/** CSS class suffix, outline points, 1 = smooth curve. */
export type Layer = [string, Pt[], 1?];
type Opt<T> = T | null | undefined;

export interface JetSpec {
  x: number;
  y: number;
  /** Diameter and length of the nacelle. */
  d: number;
  l: number;
  /** Height where the pylon meets the wing. */
  py?: Opt<number>;
  /** Propeller radius: makes it a turboprop / piston nacelle. */
  p?: Opt<number>;
  push?: Opt<number>;
}
export interface FinSpec {
  x?: Opt<number>;
  y?: Opt<number>;
  c?: Opt<number>;
  s?: Opt<number>;
  t?: Opt<number>;
  d?: Opt<number>;
  back?: Opt<number>;
  mk?: Opt<number>;
}
export interface WingSpec {
  x: number;
  c: number;
  y?: Opt<number>;
  s?: Opt<number>;
  u?: Opt<number>;
  t?: Opt<number>;
  th?: Opt<number>;
  hi?: Opt<boolean | number>;
}
export interface GearSpec {
  r?: Opt<number>;
  nr?: Opt<number>;
  m?: Opt<number>;
  n?: Opt<number>;
  m2?: Opt<number>;
  b?: Opt<number>;
  b2?: Opt<number>;
  my?: Opt<number>;
  nk?: Opt<number>;
  nt?: Opt<number>;
}
export interface WindowRow {
  a: number;
  b: number;
  p: number;
  y: number;
  h?: Opt<number>;
  w?: Opt<number>;
  skip?: Opt<Pt[]>;
}
export interface NoseSpec {
  t: Pt[];
  b: Pt[];
  w: Pt[];
}
export type NoseName = "airbus" | "b737" | "b787" | "b777" | "crj" | "biz" | "tp";
export interface TextSpec {
  x?: Opt<number>;
  y?: Opt<number>;
  s?: Opt<number>;
  /** No "Cargo" after the wordmark. */
  nc?: Opt<number>;
}

export interface AircraftArtSpec {
  id: string;
  /** Real length and height in metres; shown to players as dimensions. */
  L: number;
  H: number;
  /** Fuselage diameter. */
  D: number;
  w: WingSpec;
  kind?: Opt<"ga">;
  pts?: Opt<Pt[]>;
  glass?: Opt<Pt[][]>;
  bellyK?: Opt<number>;
  g?: Opt<number>;
  nose?: Opt<NoseName>;
  hump?: Opt<NoseSpec>;
  fair?: Opt<Pt>;
  tl?: Opt<number>;
  ty?: Opt<number>;
  tail?: Opt<"conv" | "T" | "cruci" | "V">;
  fin?: Opt<FinSpec>;
  finFront?: Opt<number>;
  sc?: Opt<number>;
  ss?: Opt<number>;
  sx?: Opt<number>;
  sy?: Opt<number>;
  su?: Opt<number>;
  wl?: Opt<{ h: number; k?: "split" | "fence" }>;
  eng?: Opt<JetSpec[]>;
  engBack?: Opt<number>;
  nprop?: Opt<{ x: number; y: number; r: number; h: number }>;
  gear?: Opt<GearSpec>;
  win?: Opt<WindowRow | WindowRow[]>;
  doors?: Opt<[number, number, number, number][]>;
  strut?: Opt<[number, number, number, number]>;
  front?: Opt<Layer[]>;
  back?: Opt<Layer[]>;
  cargo?: Opt<number>;
  txt?: Opt<TextSpec>;
  /** Registration anchor (right end) and size. */
  rx?: Opt<number>;
  ry?: Opt<number>;
  rs?: Opt<number>;
  trace?: Opt<{ b?: number; e?: number }>;
}

export interface AircraftDrawing {
  svg: string;
  box: [number, number, number, number];
  ground: number;
  L: number;
  H: number;
  reg: { x: number; y: number; size: number };
}

const f = (n: number) => (Math.round(n * 100) / 100).toString();
const polygon = (pts: Pt[]) =>
  pts.map((p, i) => (i ? "L" : "M") + f(p[0]) + " " + f(-p[1])).join("") + "Z";

/** Closed centripetal curve through the points. */
function smooth(pts: Pt[]) {
  const n = pts.length;
  const at = (i: number) => pts[(i + n) % n]!;
  const dist = (a: Pt, b: Pt) => Math.sqrt(Math.hypot(a[0] - b[0], a[1] - b[1])) || 1e-6;
  let d = "M" + f(at(0)[0]) + " " + f(-at(0)[1]);
  for (let i = 0; i < n; i++) {
    const a = at(i - 1);
    const b = at(i);
    const c = at(i + 1);
    const e = at(i + 2);
    const t1 = dist(a, b);
    const t2 = dist(b, c);
    const t3 = dist(c, e);
    const q: Pt = [0, 0];
    const r: Pt = [0, 0];
    for (const k of [0, 1] as const) {
      const m1 = t2 * ((b[k] - a[k]) / t1 - (c[k] - a[k]) / (t1 + t2) + (c[k] - b[k]) / t2);
      const m2 = t2 * ((c[k] - b[k]) / t2 - (e[k] - b[k]) / (t2 + t3) + (e[k] - c[k]) / t3);
      q[k] = b[k] + m1 / 3;
      r[k] = c[k] - m2 / 3;
    }
    d += `C${f(q[0])} ${f(-q[1])} ${f(r[0])} ${f(-r[1])} ${f(c[0])} ${f(-c[1])}`;
  }
  return d + "Z";
}

/** Polygon with slightly rounded corners (glazing). */
function rounded(p: Pt[]) {
  const n = p.length;
  const r = 0.16;
  return (
    p
      .map((b, i) => {
        const a = p[(i - 1 + n) % n]!;
        const c = p[(i + 1) % n]!;
        const q: Pt = [b[0] + (a[0] - b[0]) * r, b[1] + (a[1] - b[1]) * r];
        const s: Pt = [b[0] + (c[0] - b[0]) * r, b[1] + (c[1] - b[1]) * r];
        return `${i ? "L" : "M"}${f(q[0])} ${f(-q[1])}Q${f(b[0])} ${f(-b[1])} ${f(s[0])} ${f(-s[1])}`;
      })
      .join("") + "Z"
  );
}

/** Nose presets in fuselage heights: top line, bottom line, windscreen. */
// prettier-ignore
const NOSE: Record<NoseName, NoseSpec> = {
  airbus: { t: [[0, -.13], [.025, -.05], [.1, .03], [.28, .14], [.48, .28], [.72, .4], [1, .47], [1.4, .5]], b: [[1.5, -.5], [.85, -.455], [.4, -.35], [.12, -.24], [.025, -.18]], w: [[.33, .155], [.5, .28], [.88, .285], [.88, .15]] },
  b737: { t: [[0, -.14], [.1, -.02], [.36, .1], [.6, .31], [.95, .45], [1.4, .497]], b: [[1.7, -.5], [1, -.45], [.45, -.33], [.1, -.21]], w: [[.42, .13], [.62, .3], [1.0, .29], [.96, .14]] },
  b787: { t: [[0, -.16], [.03, -.08], [.12, .01], [.3, .13], [.52, .255], [.8, .375], [1.15, .46], [1.6, .5]], b: [[1.6, -.5], [.95, -.46], [.45, -.37], [.15, -.27], [.03, -.21]], w: [[.36, .145], [.57, .265], [.96, .275], [.93, .14]] },
  b777: { t: [[0, -.14], [.03, -.06], [.12, .02], [.3, .125], [.5, .265], [.75, .39], [1.05, .465], [1.45, .5]], b: [[1.5, -.5], [.85, -.45], [.42, -.36], [.14, -.255], [.03, -.195]], w: [[.35, .14], [.52, .265], [.88, .28], [.86, .145]] },
  crj: { t: [[0, -.18], [.15, -.04], [.55, .1], [.9, .33], [1.25, .46], [1.7, .5]], b: [[1.9, -.5], [1.1, -.45], [.5, -.35], [.13, -.25]], w: [[.62, .13], [.93, .33], [1.42, .31], [1.36, .13]] },
  biz: { t: [[0, -.2], [.2, -.06], [.75, .09], [1.15, .34], [1.5, .47], [2, .5]], b: [[2.1, -.5], [1.3, -.45], [.6, -.35], [.15, -.26]], w: [[.83, .11], [1.17, .34], [1.72, .33], [1.62, .12]] },
  tp: { t: [[0, -.16], [.12, -.03], [.45, .1], [.7, .33], [1.05, .46], [1.5, .5]], b: [[1.7, -.5], [1, -.45], [.45, -.33], [.1, -.23]], w: [[.5, .13], [.72, .32], [1.15, .32], [1.1, .13]] },
};

function fuselage(o: AircraftArtSpec) {
  const { L, D } = o;
  const nose = o.hump ?? NOSE[o.nose ?? "airbus"];
  const tl = o.tl ?? 3;
  const ty = o.ty ?? 0.3;
  const X = L - tl * D;
  const scale = (p: Pt): Pt => [p[0] * D, p[1] * D];
  const top = nose.t.map(scale);
  const lastTop = top[top.length - 1]!;
  top.push(
    [X * 0.55 + lastTop[0] * 0.45, 0.5 * D],
    [X, 0.5 * D],
    [L - tl * 0.45 * D, (0.5 + (ty - 0.5) * 0.25) * D],
    [L - 0.25 * D, (ty + 0.02) * D],
    [L, (ty - 0.05) * D],
  );
  const fair = o.fair;
  const belly: Pt[] = fair
    ? [
        [fair[1], -0.5 * D],
        [fair[1] - 0.12 * (fair[1] - fair[0]), -0.55 * D],
        [fair[0] + 0.15 * (fair[1] - fair[0]), -0.55 * D],
        [fair[0], -0.5 * D],
      ]
    : [[X * 0.5 + NOSE[o.nose ?? "airbus"].b[0]![0] * D * 0.5, -0.5 * D]];
  const bottom: Pt[] = [
    [L - 0.22 * D, (ty - 0.14) * D],
    [L - tl * 0.45 * D, -0.17 * D],
    [L - tl * 0.8 * D, -0.42 * D],
    [X - 0.25 * D, -0.5 * D],
    ...belly,
    ...nose.b.map(scale),
  ];
  return { body: [...top, ...bottom], windscreen: nose.w.map(scale) };
}

const blade = (
  x: number,
  y: number,
  c: number,
  sweep: number,
  up: number,
  tip: number,
): [Pt, Pt, Pt, Pt] => [
  [x, y],
  [x + sweep, y + up],
  [x + sweep + tip, y + up],
  [x + c, y - 0.02 * c],
];

const path = (cls: string, d: string, width?: number) =>
  `<path class="${cls}"${width === undefined ? "" : ` stroke-width="${f(width)}"`} d="${d}"/>`;
const layers = (list: Opt<Layer[]>) =>
  (list ?? []).map(([cls, pts, curve]) => path(cls, curve ? smooth(pts) : polygon(pts))).join("");

function jet(e: JetSpec) {
  const { x, y, l } = e;
  const r = e.d / 2;
  const pylon =
    e.py == null
      ? ""
      : path(
          "pyl",
          polygon([
            [x + l * 0.3, y + r * 0.8],
            [x + l * 0.45, e.py],
            [x + l * 1.15, e.py],
            [x + l * 0.95, y + r * 0.3],
          ]),
        );
  return (
    pylon +
    path(
      "nac",
      `M${f(x)} ${f(-y - r * 0.84)}C${f(x + l * 0.12)} ${f(-y - r * 1.05)} ${f(x + l * 0.5)} ${f(-y - r * 1.04)} ${f(x + l)} ${f(-y - r * 0.62)}L${f(x + l)} ${f(-y + r * 0.62)}C${f(x + l * 0.5)} ${f(-y + r * 1.06)} ${f(x + l * 0.12)} ${f(-y + r * 1.02)} ${f(x + 0.02 * l)} ${f(-y + r * 0.84)}Z`,
    ) +
    path(
      "lip",
      `M${f(x)} ${f(-y - r * 0.84)}C${f(x + l * 0.03)} ${f(-y - r * 0.92)} ${f(x + l * 0.07)} ${f(-y - r * 0.97)} ${f(x + l * 0.1)} ${f(-y - r * 0.98)}L${f(x + l * 0.1)} ${f(-y + r * 0.98)}C${f(x + l * 0.06)} ${f(-y + r * 0.95)} ${f(x + l * 0.04)} ${f(-y + r * 0.9)} ${f(x + 0.02 * l)} ${f(-y + r * 0.84)}Z`,
    )
  );
}

const propeller = (x: number, y: number, r: number, hub: number) =>
  path("blade", `M${f(x)} ${f(-y - r)}L${f(x)} ${f(-y + r)}`) +
  path(
    "spin",
    `M${f(x + hub * 0.5)} ${f(-y - hub)}Q${f(x - hub * 1.9)} ${f(-y)} ${f(x + hub * 0.5)} ${f(-y + hub)}Z`,
  );

/** Wing nacelle with a propeller. */
function propEngine(e: JetSpec, radius: number) {
  const { x, y, l } = e;
  const r = e.d / 2;
  return (
    path(
      "nac",
      `M${f(x)} ${f(-y - r * 0.55)}C${f(x + l * 0.1)} ${f(-y - r * 1.05)} ${f(x + l * 0.4)} ${f(-y - r)} ${f(x + l)} ${f(-y - r * 0.1)}C${f(x + l * 0.7)} ${f(-y + r * 0.8)} ${f(x + l * 0.3)} ${f(-y + r * 1.15)} ${f(x + l * 0.06)} ${f(-y + r * 0.95)}Q${f(x - 0.02 * l)} ${f(-y + r * 0.7)} ${f(x)} ${f(-y - r * 0.55)}Z`,
    ) +
    (e.push ? propeller(x + l, y, radius, r * 0.35) : propeller(x - r * 0.1, y, radius, r * 0.5))
  );
}

function windowPath(rows: WindowRow[], D: number) {
  let d = "";
  for (const row of rows) {
    const h = row.h ?? 0.1 * D;
    const w = row.w ?? h * 0.68;
    const c = f(w * 0.3);
    const m = f(-w * 0.3);
    for (let x = row.a; x <= row.b + 1e-6; x += row.p) {
      if (row.skip?.some((s) => x > s[0] && x < s[1])) continue;
      d += `M${f(x - w / 2 + w * 0.3)} ${f(-row.y - h / 2)}h${f(w * 0.4)}q${c} 0 ${c} ${c}v${f(h - w * 0.6)}q0 ${c} ${m} ${c}h${f(-w * 0.4)}q${m} 0 ${m} ${m}v${f(-(h - w * 0.6))}q0 ${m} ${c} ${m}`;
    }
  }
  return d;
}

/** `uid` keeps the clip path unique when one page shows the same type more than once. */
export function drawAircraft(o: AircraftArtSpec, uid: string): AircraftDrawing {
  const { L, D, H } = o;
  const R = D / 2;
  const ga = o.kind === "ga";
  const gy = -R * (o.bellyK || 1) - (o.g ?? D * 0.42);
  const top = gy + H;
  const shape = ga ? { body: o.pts ?? [], windscreen: null } : fuselage(o);
  const body = smooth(shape.body);

  const F = o.fin ?? {};
  const fh = top - (F.y ?? (ga ? 0.1 : 0.34) * D);
  const fc = F.c ?? fh * 1.02;
  const ft = F.t ?? fc * 0.36;
  const fs = F.s ?? fh * 0.8;
  const fx = F.x ?? L - fc - (F.back ?? 0.045 * L);
  const fy = top - fh;
  const finEnd = fx + fs + ft;
  const fin =
    path(
      "fin",
      `M${f(fx)} ${f(-fy)}L${f(fx + fs - ft * 0.12)} ${f(-top + fh * 0.04)}Q${f(fx + fs)} ${f(-top)} ${f(fx + fs + ft * 0.2)} ${f(-top)}L${f(finEnd - ft * 0.1)} ${f(-top)}Q${f(finEnd)} ${f(-top)} ${f(finEnd)} ${f(-top + fh * 0.05)}L${f(fx + fc)} ${f(-(fy - 0.1 * D))}Z`,
    ) +
    (F.d
      ? path(
          "fin",
          polygon([
            [fx - F.d, fy - 0.02 * D],
            [fx + fs * 0.22, fy + fh * 0.22],
            [fx + fc * 0.5, fy],
          ]),
        )
      : "") +
    path(
      "rud",
      `M${f(finEnd - ft * 0.32)} ${f(-top + 0.03 * fh)}L${f(fx + fc - fc * 0.27)} ${f(-fy)}`,
    );
  // SmoothSky mark (LogoMark, 32 × 32 grid) on the fin
  const ms = Math.min(fh * (F.mk ?? 0.5), (ft + fc) * 0.5 * 0.72);
  const mx = fx + fs * 0.56 + (fc + ft) * 0.25;
  const my = fy + fh * 0.52;
  const mark = `<g transform="translate(${f(mx - ms / 2)} ${f(-my - ms / 2)}) scale(${(ms / 32).toFixed(4)})"><path class="mk" d="M24 5H13.5a5.5 5.5 0 0 0 0 11h5a5.5 5.5 0 0 1 0 11H8"/><circle class="mk0" cx="24" cy="5" r="2.6"/><circle class="mk1" cx="8" cy="27" r="3"/></g>`;

  const tail = o.tail ?? "conv";
  const sc = o.sc ?? fc * 0.72;
  const st = sc * 0.4;
  const ss = o.ss ?? sc * 0.85;
  const stab =
    tail === "V"
      ? null
      : tail === "T"
        ? blade(fx + fs - ft * 0.15, top - 0.02 * D, ft * 1.25, ft * 0.75, -0.04 * D, ft * 0.62)
        : tail === "cruci"
          ? blade(fx + fs * 0.5 + fc * 0.1, fy + fh * 0.45, sc, ss, 0.06 * D, st)
          : blade(
              o.sx ?? L - sc - 0.06 * L,
              o.sy ?? (ga ? 0.05 : 0.2) * D,
              sc,
              ss,
              (o.su ?? 0.1) * D,
              st,
            );
  const stabiliser = stab ? path("wing", polygon(stab)) : "";

  const W = o.w;
  const wy = W.y ?? (W.hi ? 0.47 : -0.3) * D;
  const [w0, a, b, w3] = blade(W.x, wy, W.c, W.s ?? W.c * 0.9, W.u ?? 0.1 * D, W.t ?? W.c * 0.25);
  const th = (W.th ?? 0.1) * W.c;
  let wing = path(
    "wing",
    `M${f(w0[0])} ${f(-w0[1])}L${f(a[0])} ${f(-a[1])}L${f(b[0])} ${f(-b[1])}L${f(w3[0])} ${f(-w3[1] + th * 0.15)}Q${f(W.x + W.c * 0.35)} ${f(-wy + th)} ${f(W.x)} ${f(-wy)}Z`,
  );
  if (o.wl) {
    const h = o.wl.h;
    const tip = (pts: Pt[]) => path("wl", polygon(pts));
    wing += tip([
      [a[0] + 0.1 * h, a[1] - 0.02],
      [b[0] + h * 0.25, b[1] + h],
      [b[0] + h * 0.62, b[1] + h],
      [b[0] + 0.04, b[1] - 0.02],
    ]);
    if (o.wl.k === "split")
      wing += tip([
        [a[0] + 0.2 * h, a[1]],
        [b[0] + h * 0.1, b[1] - h * 0.45],
        [b[0] + h * 0.35, b[1] - h * 0.45],
        [b[0], b[1]],
      ]);
    if (o.wl.k === "fence")
      wing += tip([
        [a[0], a[1]],
        [b[0] + h * 0.2, b[1] - h * 0.7],
        [b[0] + h * 0.4, b[1] - h * 0.7],
        [b[0], b[1]],
      ]);
  }

  const engines = (o.eng ?? []).map((e) => (e.p ? propEngine(e, e.p) : jet(e))).join("");

  const G = o.gear ?? {};
  const wr = G.r ?? Math.max(0.17, D * 0.13);
  const nr = G.nr ?? wr * 0.78;
  const mainX = G.m ?? W.x + W.c * 0.78;
  const noseX = G.n ?? L * 0.12;
  const wheels = (x: number, r: number, n = 1) => {
    let s = "";
    for (let i = 0; i < n; i++) {
      const cx = f(x + (i - (n - 1) / 2) * r * 2.1);
      s += `<circle class="tyre" cx="${cx}" cy="${f(-gy - r)}" r="${f(r)}"/><circle class="rim" cx="${cx}" cy="${f(-gy - r)}" r="${f(r * 0.42)}"/>`;
    }
    return s;
  };
  const leg = (x: number, x2: number, w: number, y: number) =>
    path("leg", `M${f(x)} ${f(-gy - wr)}L${f(x2)} ${f(-y)}`, w);
  let gear =
    leg(noseX, noseX + (G.nk ?? 0), nr * 0.5, G.nt ?? -R * 0.4) +
    wheels(noseX, nr) +
    leg(mainX, mainX, wr * 0.5, G.my ?? (W.hi ? -R * 0.7 : wy)) +
    wheels(mainX, wr, G.b ?? 1);
  if (G.m2) gear += leg(G.m2, G.m2, wr * 0.5, -R * 0.4) + wheels(G.m2, wr, G.b2 ?? G.b ?? 1);

  const rows = o.win && !o.cargo ? (Array.isArray(o.win) ? o.win : [o.win]) : [];
  const windows = path("pax", windowPath(rows, D));
  const doors = (o.doors ?? [])
    .map(
      (d) =>
        `<rect class="door" x="${f(d[0])}" y="${f(-d[1] - d[3])}" width="${f(d[2])}" height="${f(d[3])}" rx="${f(Math.min(d[2], d[3]) * 0.16)}"/>`,
    )
    .join("");
  const ws = shape.windscreen;
  const glass = ws
    ? path("glass", rounded(ws)) +
      path(
        "post",
        `M${f((ws[0]![0] + ws[3]![0]) / 2 + 0.02 * D)} ${f(-ws[0]![1] + 0.02 * D)}L${f(ws[1]![0] * 0.55 + ws[2]![0] * 0.45)} ${f(-ws[1]![1] - 0.02 * D)}`,
      )
    : (o.glass ?? []).map((q) => path("glass", rounded(q))).join("");

  // Route-trace line that climbs from the belly to the crown ahead of the fin
  const ex = o.trace?.e ?? Math.min(fx + fc * 0.35, L * 0.93);
  const bx = o.trace?.b ?? L * (ga ? 0.5 : 0.56);
  const trace = path(
    "trace",
    `M${f(bx)} ${f(R * 1.5)}C${f(bx + (ex - bx) * 0.3)} ${f(R * 0.75)} ${f(bx + (ex - bx) * 0.62)} ${f(R * 0.35)} ${f(ex)} ${f(-R * 1.25)}`,
    D * 0.045,
  );

  const T = o.txt ?? {};
  const word = `<text class="word" x="${f(T.x ?? 1.75 * D)}" y="${f(-(T.y ?? 0.25 * D))}" font-size="${f(T.s ?? 0.27 * D)}">SmoothSky${o.cargo && !T.nc ? '<tspan class="cg"> Cargo</tspan>' : ""}</text>`;
  const strut = o.strut
    ? path("strut", `M${f(o.strut[0])} ${f(-o.strut[1])}L${f(o.strut[2])} ${f(-o.strut[3])}`, 0.09)
    : "";
  const np = o.nprop;
  const nose = np ? propeller(np.x, np.y, np.r, np.h) : "";
  const shadow = `<ellipse class="shadow" cx="${f(L * 0.5)}" cy="${f(-gy + 0.02 * D)}" rx="${f(L * 0.47)}" ry="${f(Math.max(0.05, D * 0.07))}"/>`;
  const finMark = fin + mark;

  const svg =
    `<clipPath id="${uid}"><path d="${body}"/></clipPath>` +
    shadow +
    layers(o.back) +
    (o.finFront ? "" : finMark) +
    (tail === "T" ? stabiliser : "") +
    gear +
    (o.engBack ? engines : "") +
    path("hull", body) +
    `<g clip-path="url(#${uid})">${trace}</g>` +
    windows +
    doors +
    glass +
    word +
    (tail === "T" ? "" : stabiliser) +
    layers(o.front) +
    strut +
    (o.finFront && !o.engBack ? engines : "") +
    wing +
    (o.finFront ? finMark : o.engBack ? "" : engines) +
    nose;

  const x0 = Math.min(-0.02 * L, np ? np.x - 0.06 * L : 0);
  const x1 = Math.max(L, finEnd, stab ? stab[2][0] : 0) + 0.02 * L;
  return {
    svg,
    box: [x0, -top - 0.02 * H, x1 - x0, H * 1.05],
    ground: -gy,
    L,
    H,
    reg: {
      x: o.rx ?? L - (ga ? 0.3 * D + 0.1 * L : 2.1 * D),
      y: -(o.ry ?? 0.02 * D),
      size: o.rs ?? 0.19 * D,
    },
  };
}
