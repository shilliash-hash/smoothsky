/**
 * CR-105: one entry per aircraft_types.id. L and H are real length / height in metres (checked
 * against the FAA Aircraft Characteristics Database and published specifications); the rest is
 * a simplified layout. An id without an entry simply has no picture.
 */
import type { AircraftArtSpec, FinSpec, GearSpec, JetSpec, Layer, NoseName, NoseSpec, Pt, TextSpec, WindowRow, WingSpec } from "./aircraft-art";

type Extra = Partial<AircraftArtSpec>;
type Winglet = NonNullable<AircraftArtSpec["wl"]>;
type LinerOpts = Omit<Extra, "gear"> & { wx?: number; wc?: number; ed: number; el?: number; sp?: number; up?: number; sw?: number; edy?: number; ex?: number; quad?: number; ex2?: number; ey2?: number; mid?: number; we?: number; wyl?: number; wt?: number; p?: number; wr?: number; b?: number; b2?: number; m2?: number; gm?: number; gn?: number; gear?: GearSpec };
type RearOpts = Extra & { wx?: number; wc?: number; sp?: number; swk?: number; up?: number; ed: number; el?: number; ex: number; ey?: number; wa?: number; wg?: number; p?: number; wh?: number; ww?: number; dx?: number; gn?: number };
type TpropOpts = Extra & { hi?: number; wx: number; wc: number; sk?: number; u?: number; ed: number; el: number; ef?: number; ey?: number; pr: number; push?: number; wa?: number; we?: number; p?: number; wh?: number; ww?: number; dx?: number; cx?: number; cw?: number; wr?: number; gm?: number; gn?: number; my?: number };
type GaOpts = Omit<Extra, "eng" | "D"> & { L: number; H: number; yr: number; yd: number; yb: number; ws: Pt; r2: Pt; wx: number; n?: number; nb?: number; ny?: number; rd?: number; ya?: number; yt?: number; bx?: number; gy?: number; gx?: number; panes?: number; port?: number; rk?: number; py?: number; pr?: number; hi?: number; wy?: number; wc?: number; wsw?: number; wr?: number; nr?: number; gm?: number; gn?: number; tx?: number; tyy?: number; ts?: number; eng?: JetSpec[] };

type GaShape = Omit<GaOpts, "L" | "H"> & { L?: number; H?: number };

const A: Record<string, AircraftArtSpec> = {};
const add = (id: string, o: Omit<AircraftArtSpec, "id">) => (A[id] = { id, ...o });
/* ---- airliners with engines under the wing ---- */
function liner(id: string, L: number, H: number, D: number, o: LinerOpts) {
  const wx = (o.wx ?? .34) * L, c = (o.wc ?? .19) * L, wy = -.3 * D, ed = o.ed, el = o.el ?? ed * 1.75, sp = o.sp ?? 17;
  const lift = (o.up ?? .09) * sp, sw = o.sw ?? sp * .53, y = wy - ed * (o.edy ?? .42);
  const eng: JetSpec[] = [{ x: wx + (o.ex ?? -.01) * L, y, d: ed, l: el, py: wy + .02 * D }];
  if (o.quad) eng.unshift({ x: wx + (o.ex2 ?? .1) * L, y: y + (o.ey2 ?? .1) * D, d: ed, l: el, py: wy + .16 * D });
  const mid = wx / D < 3.7 ? 0 : o.mid;
  const g = o.g ?? D * .42, vis: Pt = [1.55 * D, L - (o.we ?? 2.4) * D], h = .1 * D, wyL = o.wyl ?? .1;
  const doors: [number, number, number, number][] = o.cargo ? [[1.12 * D, -.14 * D, .17 * D, .42 * D], [1.95 * D, -.12 * D, .78 * D, .52 * D]] : [[1.17 * D, -.14 * D, .2 * D, .44 * D], [L - 2.25 * D, -.12 * D, .2 * D, .42 * D] as [number, number, number, number], ...(mid ? [[wx - .55 * D, -.14 * D, .2 * D, .44 * D] as [number, number, number, number]] : [])];
  return add(id, { L, H, D, g, fair: D > 5 ? [wx - .12 * c, wx + 1.15 * c] : null, nose: o.nose, tl: o.tl, ty: o.ty, hump: o.hump, cargo: o.cargo, w: { x: wx, c, s: sw, u: lift, t: o.wt ?? c * .2 }, wl: o.wl, eng, tail: o.tail, fin: o.fin, sx: o.sx, sc: o.sc, front: o.front, back: o.back,
    win: o.win ?? { a: vis[0], b: vis[1], p: o.p ?? .54 * Math.max(1, D / 4.4), y: wyL * D, h, skip: mid ? [[wx - .68 * D, wx - .22 * D]] : null }, doors: o.doors ?? doors,
    gear: { r: o.wr ?? D * .13, b: o.b ?? 1, b2: o.b2, m2: o.m2, m: o.gm ?? wx + c * .8, n: o.gn ?? 1.25 * D, ...o.gear }, txt: { x: o.cargo ? 2.95 * D : 1.55 * D, y: .23 * D, s: .26 * D, ...o.txt }, rs: .17 * D, ry: -.12 * D, trace: o.trace });
}
const blended: Winglet = { h: 2.4 }, shark: Winglet = { h: 2.4 }, split: Winglet = { k: 'split', h: 2.5 }, fence: Winglet = { k: 'fence', h: .9 };
const a3 = (id: string, L: number, H: number, o: Partial<LinerOpts>) => liner(id, L, H, 4.14, { ed: 2.0, el: 3.9, wc: 6.3 / L, sp: 17, nose: 'airbus', wl: fence, g: 1.75, ...o });
a3('A319', 33.84, 11.76, { wx: .335 }); a3('A320', 37.57, 11.76, { wx: .345 }); a3('A321', 44.51, 11.76, { wx: .365, mid: 1 });
a3('A320NEO', 37.57, 11.76, { wx: .345, ed: 2.4, wl: shark }); a3('A21N', 44.51, 11.76, { wx: .365, ed: 2.4, wl: shark, mid: 1 });
liner('BCS1', 35, 11.5, 3.7, { ed: 2.15, el: 3.7, wc: .17, wx: .35, sp: 17, nose: 'b787', wl: { h: 1.2 }, g: 1.7 }); liner('BCS3', 38.7, 11.5, 3.7, { ed: 2.15, el: 3.7, wc: .155, wx: .36, sp: 17, nose: 'b787', wl: { h: 1.2 }, g: 1.7 });
const b3 = (id: string, L: number, H: number, o: Partial<LinerOpts>) => liner(id, L, H, 4.0, { ed: 1.95, el: 3.9, edy: .3, wc: 6.4 / L, wx: .33, sp: 16, nose: 'b737', g: 1.3, fin: { d: 3.2 }, ...o });
b3('B733', 33.4, 11.1, { sp: 14 }); b3('B734', 36.4, 11.1, { sp: 14, wx: .35 }); b3('B735', 31, 11.1, { sp: 14, wx: .31 });
b3('B736', 31.2, 12.6, { wx: .315 }); b3('B737', 33.6, 12.5, { wl: blended }); b3('B738', 39.5, 12.5, { wx: .355, wl: blended }); b3('B738F', 39.5, 12.5, { wx: .355, wl: blended, cargo: 1 });
b3('B739', 42.1, 12.5, { wx: .37, wl: blended, mid: 1 }); b3('B38M', 39.5, 12.3, { wx: .355, ed: 2.2, wl: split, g: 1.45 });
const jt8: LinerOpts = { ed: 1.35, el: 6.2, edy: .1, ex: .03, sp: 14, wc: .21, wx: .32, fin: { d: 2.6 } };
b3('B732', 30.5, 11.2, jt8); b3('B732C', 30.5, 11.2, { ...jt8, win: { a: 13, b: 21.5, p: .54, y: .4, h: .4 }, doors: [[4.7, -.55, .8, 1.75], [6.6, -.5, 3.3, 2.1]], txt: { x: 10.2 } });
const b75: LinerOpts = { ed: 2.6, el: 4.9, wc: .17, wx: .345, sp: 19, nose: 'b737', g: 2.5, edy: .5, b: 2, wr: .5, fin: { d: 0 } };
liner('B752', 47.3, 13.6, 4.0, { ...b75, wl: blended, mid: 1 }); liner('B752F', 47.3, 13.6, 4.0, { ...b75, cargo: 1 });
const wb = (id: string, L: number, H: number, D: number, o: LinerOpts) => liner(id, L, H, D, { b: 2, wr: .62, sp: 28, wc: .2, mid: 1, ...o });
wb('A310', 46.7, 15.8, 5.64, { ed: 2.9, wx: .33, sp: 21, wl: fence }); wb('A306F', 54.1, 16.5, 5.64, { ed: 2.9, wx: .35, sp: 21, wl: fence, cargo: 1 });
const a33: LinerOpts = { ed: 3.0, el: 5.6, wl: { h: 2.2 }, g: 2.5 };
wb('A332', 58.8, 17.4, 5.64, { ...a33, wx: .335 }); wb('A333', 63.7, 16.8, 5.64, { ...a33, wx: .35 }); wb('A339', 63.7, 16.8, 5.64, { ...a33, wx: .35, ed: 3.5, el: 5.8, wl: { h: 3 } });
wb('A343', 63.7, 16.8, 5.64, { ...a33, wx: .345, ed: 2.3, el: 4.6, quad: 1, ex2: .105, ey2: .22 }); wb('A346', 75.4, 17.3, 5.64, { ...a33, wx: .36, ed: 2.9, el: 5, quad: 1, ex2: .1, ey2: .2, wc: .18 });
wb('A359', 66.8, 17.05, 6.0, { ed: 3.6, el: 5.9, wx: .34, sp: 31, wl: { h: 3 }, nose: 'b787', g: 2.6 }); wb('A35K', 73.8, 17.1, 6.0, { ed: 3.6, el: 5.9, wx: .355, sp: 31, wl: { h: 3 }, nose: 'b787', g: 2.6, b: 3, wr: .58 });
const b76: LinerOpts = { ed: 2.9, el: 5.2, wx: .33, sp: 23, nose: 'b777', g: 2.4 };
wb('B762', 48.5, 15.8, 5.2, b76); wb('B763', 54.9, 15.8, 5.2, { ...b76, wx: .345, wl: { h: 3 } }); wb('B763F', 54.9, 15.8, 5.2, { ...b76, wx: .345, cargo: 1 });
const b77: LinerOpts = { ed: 3.9, el: 6.6, wx: .33, sp: 30, nose: 'b777', g: 2.6, b: 3, wr: .62, edy: .38 };
wb('B772', 63.7, 18.5, 6.2, b77); wb('B77W', 73.9, 18.5, 6.2, { ...b77, wx: .35, wc: .185, ed: 4.1, el: 7 }); wb('B77LF', 63.7, 18.6, 6.2, { ...b77, ed: 4.1, el: 7, cargo: 1 });
const b78: LinerOpts = { ed: 3.5, el: 5.8, sp: 30, nose: 'b787', g: 2.4, up: .13, wt: 1.2 };
wb('B789', 62.8, 17, 5.94, { ...b78, wx: .335 }); wb('B78X', 68.3, 17, 5.94, { ...b78, wx: .35, wc: .185 });
const md = (id: string, o: Partial<LinerOpts> = {}) => { const L = 61.6, D = 6.0, H = 17.6; const a = wb(id, L, H, D, { ed: 3, el: 5.4, wx: .37, sp: 25, wl: { h: 2.1 }, nose: 'b777', g: 2.5, tl: 2.6, ty: .12, ...o }); 
  a.fin = { x: 49, c: 8.6, y: 6.2, s: 5.6, t: 3.4, back: 0, mk: .6 }; a.sx = 49.6; a.sc = 7; a.trace = { e: 52 };
  a.back = [['fin', [[46.5, 2.4], [52, 6.6], [58.5, 6.6], [59.5, 1.2]]]]; a.front = [['nac', [[49.2, 6.25], [50.2, 6.55], [57, 6.45], [60.8, 5.35], [60.8, 4.35], [57, 3.75], [50.2, 3.7], [49.3, 3.95]], 1], ['lip', [[49.2, 6.25], [50, 6.52], [50, 3.72], [49.3, 3.95]]]]; };
md('MD11'); md('MD11F', { cargo: 1 });
const hump: NoseSpec = { t: [[0, -.15], [.025, -.06], [.11, .06], [.29, .245], [.49, .42], [.68, .57], [.9, .69], [1.2, .76], [1.8, .785], [2.6, .77], [3.3, .69], [3.95, .57], [4.6, .505]], b: [[1.6, -.5], [.95, -.465], [.46, -.38], [.15, -.28], [.03, -.215]], w: [[.53, .45], [.69, .57], [.97, .6], [.96, .47]] };
wb('B748', 76.3, 19.4, 6.6, { hump, ed: 3.0, el: 5.3, wx: .315, sp: 32, quad: 1, ex2: .115, ey2: .22, g: 2.5, wc: .19, up: .11, b: 2, m2: 38.6, win: [{ a: 4.2, b: 60, p: .8, y: .35, h: .6 }, { a: 8, b: 20, p: .85, y: 3.35, h: .5 }], txt: { x: 9.6, y: 1.2, s: 1.6 } });
const a38h: NoseSpec = { t: [[0, -.24], [.02, -.18], [.09, -.1], [.22, .005], [.35, .125], [.5, .25], [.7, .37], [.98, .46], [1.4, .5]], b: [[1.35, -.5], [.8, -.465], [.4, -.4], [.13, -.33], [.025, -.29]], w: [[.225, 0], [.345, .11], [.58, .115], [.56, .005]] };
wb('A388', 72.7, 24.1, 8.6, { hump: a38h, ed: 3.5, el: 5.8, edy: .5, wx: .29, wc: .25, sp: 36, up: .1, quad: 1, ex2: .13, ey2: .16, g: 2.7, wl: { k: 'fence', h: 1.6 }, tl: 2.55, b: 3, wr: .66, gn: 7.2, m2: 31, win: [{ a: 7.4, b: 55, p: .82, y: -.2, h: .6 }, { a: 7.8, b: 53, p: .82, y: 2.15, h: .56 }], doors: [[5.9, -1.1, 1.15, 2.2], [17.4, -1.1, 1.15, 2.2], [52.3, -1.1, 1.15, 2.2]], txt: { x: 9.5, y: .55, s: 1.5 } });
/* E-Jets */
const ej = (id: string, L: number, H: number, wx: number, o: Partial<LinerOpts> = {}) => liner(id, L, H, 3.35, { ed: 1.75, el: 3.3, wx, wc: 5.2 / L, sp: 13, nose: 'crj', wl: { h: 1.35 }, g: 1.6, p: .8, ...o });
ej('E170', 29.9, 9.85, .345); ej('E75L', 31.7, 9.85, .355, { wl: { h: 1.9 } }); ej('E190', 36.2, 10.55, .355, { ed: 1.95 }); ej('E195', 38.7, 10.55, .365, { ed: 1.95 }); ej('E19L', 36.2, 10.55, .355, { ed: 1.95 });
/* ---- rear-engined ---- */
function rear(id: string, L: number, H: number, D: number, o: RearOpts) {
  const wx = (o.wx ?? .42) * L, c = (o.wc ?? .17) * L, sp = o.sp ?? 11;
  return add(id, { L, H, D, g: o.g ?? D * .36, nose: o.nose ?? 'crj', tl: o.tl ?? 2.9, ty: o.ty ?? .3, tail: o.tail ?? 'T', w: { x: wx, c, y: -.36 * D, s: sp * (o.swk ?? .5), u: sp * (o.up ?? .06), t: c * .22 }, wl: o.wl, eng: [{ x: o.ex * L, y: (o.ey ?? .16) * D, d: o.ed, l: o.el ?? o.ed * 2.5 }],
    fin: o.fin, win: o.win ?? { a: (o.wa ?? 1.95) * D, b: o.ex * L - (o.wg ?? .35) * D, p: o.p ?? .8, y: .09 * D, h: (o.wh ?? .11) * D, w: o.ww }, doors: o.doors ?? [[(o.dx ?? 1.5) * D, -.3 * D, .26 * D, .62 * D]], front: o.front, back: o.back, sx: o.sx, sc: o.sc, sy: o.sy, su: o.su,
    gear: { r: D * .14, m: wx + c * .75, n: (o.gn ?? .95) * D, ...o.gear }, txt: { x: 1.95 * D, y: .24 * D, s: .22 * D, ...o.txt }, rs: .16 * D, rx: o.rx ?? L - 1.35 * D, ry: -.27 * D, trace: { e: L * .86, ...o.trace } });
}
const crj: RearOpts = { ed: 1.45, el: 3.4, ex: .74, sp: 11, wl: { h: 1.2 }, g: 1.05, tl: 2.7 };
rear('CRJ7', 32.3, 7.6, 2.7, { ...crj, wx: .43 }); rear('CRJ9', 36.2, 7.5, 2.7, { ...crj, ex: .765, wx: .45 }); rear('CRJX', 39.1, 7.5, 2.7, { ...crj, ex: .78, wx: .46 });
const erj: Omit<RearOpts, "ex"> = { ed: 1.35, el: 3.6, sp: 10, g: 1.0, tl: 3, p: .78 };
rear('E135', 26.3, 6.75, 2.28, { ...erj, ex: .69, wx: .41 }); rear('E140', 28.5, 6.75, 2.28, { ...erj, ex: .71, wx: .43 }); rear('E145', 29.9, 6.75, 2.28, { ...erj, ex: .725, wx: .44 }); rear('E45X', 29.9, 6.75, 2.28, { ...erj, ex: .725, wx: .44, wl: { h: 1.1 } }); rear('E35L', 26.3, 6.76, 2.28, { ...erj, ex: .69, wx: .41, wl: { h: 1.1 }, p: 1.15, wh: .16 });
const fk: Omit<RearOpts, "ex"> = { ed: 1.65, el: 4.6, sp: 12, g: 1.25, nose: 'b737', tl: 2.9, wx: .4, p: .8 };
rear('F70', 30.9, 8.5, 3.3, { ...fk, ex: .67 }); rear('F100', 35.5, 8.5, 3.3, { ...fk, ex: .7, wx: .42 }); rear('F28', 29.6, 8.5, 3.3, { ...fk, ex: .67, ed: 1.4, el: 4 });
rear('MD82', 45.1, 9.05, 3.6, { ed: 1.75, el: 5.8, ex: .755, wx: .5, wc: .14, sp: 14, nose: 'b737', g: 1.35, tl: 2.6, p: .66, txt: { s: .8 } });
/* business jets */
const bz = (id: string, L: number, H: number, D: number, o: RearOpts) => rear(id, L, H, D, { nose: 'biz', p: D * .52, wh: .2, ww: D * .2, wa: 2.55, dx: 1.95, g: D * .42, gn: 1.05, tl: 2.4, txt: { x: 2.4 * D, y: -.2 * D, s: .22 * D }, ...o });
bz('C680', 19.35, 6.2, 1.95, { ed: 1.15, el: 2.9, ex: .67, wx: .43, sp: 9.5, tail: 'cruci' }); bz('C700', 22.3, 5.9, 2.1, { ed: 1.2, el: 3.1, ex: .68, wx: .42, sp: 10, wl: { h: 1 } }); bz('C750', 22, 5.86, 1.95, { ed: 1.3, el: 3.4, ex: .66, wx: .43, sp: 9.7, swk: .75 });
bz('CL60', 20.85, 6.3, 2.6, { ed: 1.35, el: 3.2, ex: .65, wx: .4, sp: 9.7, wl: { h: 1 }, wa: 2.15, dx: 1.65, nose: 'crj', p: .8, wh: .14, ww: .3, txt: { x: 2 * 2.6, y: -.55, s: .55 } }); bz('GL6T', 30.3, 7.8, 2.7, { ed: 1.5, el: 3.8, ex: .69, wx: .42, sp: 14, wl: { h: 1.4 }, wa: 2.3, dx: 1.75, p: 1.1 });
bz('E55P', 15.6, 5.1, 1.7, { ed: 1, el: 2.4, ex: .64, wx: .42, sp: 8, wl: { h: .8 } }); bz('E550', 20.7, 6.4, 2.05, { ed: 1.2, el: 2.9, ex: .67, wx: .42, sp: 10.5, wl: { h: 1.1 } });
bz('LJ35', 14.8, 3.7, 1.5, { ed: .95, el: 2.4, ex: .6, wx: .43, sp: 5.6, swk: .3, g: .62, p: .75, front: [['tank', [[7.4, -.12], [8, .1], [10.6, .1], [11.6, -.1], [10.6, -.32], [8, -.32]], 1]], txt: { x: 3.55, y: -.32, s: .33 } });
bz('C25C', 16.3, 4.7, 1.65, { ed: .95, el: 2.3, ex: .65, wx: .46, sp: 7.7, swk: .25 }); bz('PC24', 16.8, 5.3, 1.75, { ed: 1.1, el: 2.4, ex: .67, wx: .43, sp: 8.5, swk: .2, wl: { h: .7 } });
const fal = (id: string, L: number, H: number, D: number, o: RearOpts) => bz(id, L, H, D, { tail: 'cruci', ...o });
fal('FA50', 18.5, 6.98, 2.0, { ed: 1.05, el: 2.6, ex: .64, wx: .4, sp: 9.4, fin: { d: 0 }, back: [], front: [] }); fal('FA8X', 24.5, 7.94, 2.1, { ed: 1.15, el: 2.9, ex: .68, wx: .42, sp: 13, wl: { h: 1.5 } });
for (const [id, a] of [['FA50', .665], ['FA8X', .7]] as const) { const o = A[id]!, x = a * o.L, D = o.D, L = o.L; o.fin = { x: x + .5 * D, y: .36 * D, c: L - x - 1.05 * D, s: (L - x) * .45, t: (L - x) * .23, mk: .42 };
  // S-duct: the intake sits on the fuselage and runs straight into the foot of the fin
  o.back = [['nac', [[x, .42 * D], [x, .95 * D], [x + .4 * D, 1.02 * D], [x + 1.5 * D, .95 * D], [x + 2.8 * D, .6 * D], [x + 2.8 * D, .4 * D]]], ['lip', [[x, .42 * D], [x, .95 * D], [x + .18 * D, .98 * D], [x + .18 * D, .42 * D]]]]; o.front = [['nac', [[L - .12 * D, .3 * D], [L + .12 * D, .26 * D], [L + .12 * D, .14 * D], [L - .12 * D, .1 * D]]]]; o.sc = 2.2; o.ss = 1.5; }
bz('HDJT', 13, 4.54, 1.6, { ed: .95, el: 2.3, ex: .55, ey: .72, wx: .44, sp: 6, swk: .25, wl: { h: .55 }, wg: -1.1, p: .82, txt: { x: 3.6, y: -.42, s: .34 }, trace: { e: 11 } });
{ const a = A['HDJT']!; a.back = [['pyl', [[7.7, .5], [8, 1.0], [8.7, 1.0], [8.9, .4]]]]; a.eng = [{ x: 7, y: 1.12, d: .92, l: 2.1 }]; a.front = [['nac', [[7.75, -.35], [7.8, .75], [8.2, .75], [8.45, -.35]]]]; a.rx = 11.3; }
/* BAe 146 / Avro RJ family: high wing, four engines. Same fin, wing and engines on every length; the plugs sit half ahead of the wing, half behind it (s = shift against the 28.6 m body). */
const bae = (id: string, L: number, cargo = 0) => { const s = (L - 28.6) / 2, wx = 10.582 + s; liner(id, L, 8.6, 3.56, { ed: 1.4, el: 2.7, wx: .37, wc: .16, sp: 13, nose: 'tp', g: 1.0, tl: 2.7, tail: 'T' }); const o = A[id]!; o.w = { hi: 1, x: wx, c: 4.576, y: 1.66, s: 3.4, u: -.55, t: 1.6 }; o.eng = [{ x: wx + .9, y: .45, d: 1.4, l: 2.6, py: 1.4 }, { x: wx - .6, y: .65, d: 1.4, l: 2.6, py: 1.6 }]; o.gear = { r: .5, m: 14.3 + s, n: 3.7, my: -1.4 }; o.front = [['pod', [[11.44 + s, -1.2], [12.584 + s, -1.95], [16.016 + s, -1.95], [17.16 + s, -1.2]], 1]]; o.txt = { x: 5.2, y: .72, s: s < 0 ? .62 : .8 };
  // QT: no cabin windows, crew door at the front, large freight door aft of the wing
  if (cargo) { o.cargo = 1; o.doors = [[4.16, -.5, .71, 1.57], [L - 10.4, -.5, 3.33, 1.93]]; o.txt = { x: 5.2, y: .2, s: s > 0 ? .66 : .52 }; o.rx = L - 10.8; } };
bae('B461', 26.2); bae('B462', 28.6); bae('B463', 31); bae('RJ70', 26.2); bae('RJ85', 28.6); bae('RJ1H', 31);
bae('B462F', 28.6, 1); bae('B463F', 31, 1); bae('RJ1HF', 31, 1);
/* ---- turboprop airliners ---- */
function tprop(id: string, L: number, H: number, D: number, o: TpropOpts) {
  const hi = o.hi !== 0, wx = o.wx * L, c = o.wc * L, wy = (hi ? .5 : -.34) * D;
  return add(id, { L, H, D, g: o.g ?? .4 * D, nose: o.nose ?? 'tp', tl: o.tl ?? 3, ty: o.ty ?? .32, tail: o.tail ?? 'T', cargo: o.cargo, w: { hi, x: wx, c, y: wy, s: c * (o.sk ?? .18), u: o.u ?? (hi ? .04 : .3) * D, t: c * .55, th: .14 },
    eng: [{ x: wx - o.el * (o.ef ?? .52), y: wy + (o.ey ?? -.02) * D, d: o.ed, l: o.el, p: o.pr, push: o.push }], fin: o.fin, wl: o.wl, sc: o.sc, ss: o.ss ?? (o.sc ? o.sc * .25 : undefined), sx: o.sx, sy: o.sy, su: 0,
    win: o.win ?? { a: (o.wa ?? 1.8) * D, b: L - (o.we ?? 3.1) * D, p: o.p ?? .8, y: .1 * D, h: (o.wh ?? .13) * D, w: o.ww }, doors: o.doors ?? [[(o.dx ?? 1.35) * D, -.32 * D, .26 * D, .62 * D], ...(o.cargo ? [[(o.cx ?? 2) * D, -.32 * D, (o.cw ?? .9) * D, .64 * D] as [number, number, number, number]] : [])],
    gear: { r: o.wr ?? D * .15, m: o.gm ? o.gm * L : wx + c * .6, n: o.gn ? o.gn * L : .95 * D, my: o.my, ...o.gear }, front: o.front, back: o.back, strut: o.strut, txt: { x: (o.cargo ? 3.1 : o.wa ?? 1.8) * D, y: hi ? -.2 * D : .24 * D, s: .2 * D, ...o.txt }, rs: .16 * D, rx: L - (L < 12 ? 1.3 : 2.4) * D, ry: -.18 * D, trace: { ...o.trace } });
}
const atrPod = (L: number): Layer[] => [['pod', [[.4 * L, -.9], [.43 * L, -1.62], [.55 * L, -1.62], [.6 * L, -.9]], 1]];
const atr: TpropOpts = { ed: 1.35, el: 4.3, pr: 1.96, wx: .43, wc: .1, g: .95, tl: 3.1 };
tprop('AT76', 27.17, 7.65, 2.77, { ...atr, front: atrPod(27.17), gm: .49 }); tprop('AT76F', 27.17, 7.65, 2.77, { ...atr, front: atrPod(27.17), gm: .49, cargo: 1 }); tprop('AT46', 22.67, 7.59, 2.77, { ...atr, wx: .42, wc: .12, front: atrPod(22.67), gm: .49 });
tprop('DH8D', 32.8, 8.3, 2.7, { ed: 1.6, el: 6.2, pr: 2.05, wx: .44, wc: .09, g: 1.15, tl: 3.2, gear: { my: 1, r: .5 }, gm: .485, ef: .42, ey: -.1 });
tprop('SF34', 19.73, 6.97, 2.31, { hi: 0, ed: 1.15, el: 4.2, pr: 1.25, ey: .08, wx: .4, wc: .12, tail: 'conv', g: 1.05, sc: 2.3, sx: 16.7, sy: .5, nose: 'crj' });
tprop('D228', 16.56, 4.86, 1.8, { ed: .95, el: 2.6, pr: 1.36, wx: .4, wc: .14, tail: 'conv', g: .75, p: .82, wh: .24, ww: .5, nose: 'biz', wa: 2.3, dx: 1.8, sc: 1.8, sx: 14, sy: .45, gm: .47, gear: { my: -.6 } }); tprop('D228F', 16.56, 4.86, 1.8, { ed: .95, el: 2.6, pr: 1.36, wx: .4, wc: .14, tail: 'conv', g: .75, nose: 'biz', cargo: 1, dx: 1.8, sc: 1.8, sx: 14, sy: .45, gm: .47, gear: { my: -.6 }, txt: { x: 4.4 }, cx: 6.9, cw: .9 });
const otter: TpropOpts = { ed: .85, el: 2.4, pr: 1.3, wx: .37, wc: .125, tail: 'conv', g: 1.0, nose: 'biz', wa: 2.15, dx: 1.75, sc: 1.7, sx: 13.6, sy: .9, sk: .05, p: .78, wh: .26, ww: .5, gm: .46, gear: { r: .42, my: -.6 }, we: 3.2, ey: -.1, strut: [6.9, -.75, 6.7, .75], tl: 3.6 };
tprop('DHC6', 15.77, 5.94, 1.8, otter); tprop('DHC6F', 15.77, 5.94, 1.8, { ...otter, cargo: 1, cx: 5.35, txt: { x: 3.95 } });
const sky: TpropOpts = { ed: .95, el: 2.8, pr: 1.4, wx: .39, wc: .13, g: 1.0, nose: 'biz', wa: 2.1, dx: 1.7, sk: .05, p: .95, wh: .2, ww: .42, gm: .5, gear: { r: .42, my: -.7 }, strut: [7.9, -1, 7.6, 1], tl: 2.7 };
tprop('C408', 16.8, 6.3, 2.2, sky); tprop('C408F', 16.8, 6.3, 2.2, { ...sky, cargo: 1, cx: 4.75, cw: .85, txt: { x: 4.6 } });
/* Starship: canard, pushers, tipsails */
/* ---- general aviation ---- */
function ga(id: string, o: GaOpts) {
  const { L, H, yr, yd, yb, ws, r2, n = .16 } = o, ty = o.ty ?? .25, nose = o.nb ?? -.18, twin = o.eng;
  const pts: Pt[] = twin ? [[0, o.ny ?? 0], [.03 * L, .1 + (o.ny ?? 0)], [ws[0] * .55 * L, yd * .82], [ws[0] * L, yd]] : [[.012 * L, .02], [.018 * L, n], [.07 * L, yd * .86], [ws[0] * L, yd]];
  pts.push([(ws[0] + ws[1]) / 2 * L, yd + (yr - yd) * .62], [ws[1] * L, yr], [(ws[1] + r2[0]) / 2 * L, yr + .02], [r2[0] * L, yr - (o.rd ?? .04)], [r2[1] * L, o.ya ?? yd + .08], [.93 * L, ty + .04], [L * .995, ty - .03], [L * .985, ty - .16], [.8 * L, o.yt ?? yb * .25], [(o.bx ?? .56) * L, yb * .92], [.4 * L, yb], [.2 * L, yb * .97]);
  if (twin) pts.push([.06 * L, yb * .62 + (o.ny ?? 0) * .3]); else pts.push([.06 * L, yb * .8], [.018 * L, nose]);
  /* glazing */
  const gy0 = o.gy ?? yd + .02, a = ws[0] * L, b = ws[1] * L, c = r2[0] * L, d = r2[1] * L, top = yr - .07, panes = o.panes ?? 3, glass: Pt[][] = [], th = .05;
  glass.push([[a + .1, gy0], [b + .02, top], [b + .16, top], [b + .16, gy0 - .03]]);
  const x0 = b + .23, x1 = (o.gx ?? c + (d - c) * .35), wd = (x1 - x0) / panes;
  for (let i = 0; i < panes; i++) { const l = i === panes - 1; if (o.port) { const m = x0 + (i + .5) * wd, q = wd * o.port / 2, my = (top + gy0) / 2 + .02, h = (top - gy0) * .4; glass.push([[m - q, my - h], [m - q, my + h], [m + q, my + h], [m + q, my - h]]); continue; } glass.push([[x0 + i * wd, gy0 - .03], [x0 + i * wd, top], [x0 + (i + 1) * wd - th - (l ? wd * (o.rk ?? .35) : 0), top - (l ? .03 : 0)], [x0 + (i + 1) * wd - th, gy0 + (l ? .03 : -.03)]]); }
  const D = yr - yb, hi = o.hi;
  return add(id, { kind: 'ga', L, H, D, bellyK: -yb / (D / 2), g: o.g ?? .5, pts, glass, nprop: twin ? null : { x: .012 * L, y: o.py ?? 0, r: o.pr ?? .95, h: .15 }, tail: o.tail, w: { hi, y: hi ? yr + .02 : o.wy ?? yb * .72, x: o.wx * L, c: o.wc ?? 1.6, s: o.wsw ?? .12, u: hi ? .06 : .32, t: (o.wc ?? 1.6) * .68, th: .12 }, wl: o.wl,
    eng: twin, fin: { y: ty, c: 1.5, s: .75, t: .7, back: .06, d: .5, ...o.fin }, sc: o.sc ?? 1.05, ss: o.ss ?? .15, sy: o.sy ?? ty - .06, su: .02, sx: o.sx ?? L - 1.25, strut: o.strut, cargo: o.cargo, doors: o.doors, front: o.front, back: o.back,
    gear: { r: o.wr ?? .21, nr: o.nr ?? .18, m: (o.gm ?? .42) * L, n: (o.gn ?? .12) * L, my: yb * .8, ...o.gear }, txt: { x: o.tx ?? (o.strut ? Math.max(x0, o.strut[2] + .12) : x0), y: o.tyy ?? gy0 - .32, s: o.ts ?? .24, nc: 1, ...o.txt }, rx: .86 * L, ry: o.ry ?? ty - .17, rs: .19, trace: { e: .92 * L } });
}
const hw: GaShape = { hi: 1, yr: .78, yd: .3, yb: -.55, ws: [.235, .33], r2: [.5, .64], ty: .28, wx: .315, g: .62 };
ga('C172', { ...hw, L: 8.28, H: 2.72, panes: 2, strut: [2.9, -.45, 3.1, .78] }); ga('C152', { ...hw, L: 7.34, H: 2.6, yr: .74, wc: 1.45, panes: 2, strut: [2.6, -.42, 2.8, .74], ts: .21 }); ga('C182', { ...hw, L: 8.84, H: 2.84, yd: .34, yr: .82, panes: 2, strut: [3.1, -.45, 3.3, .8], pr: 1.02 });
const lw: GaShape = { yr: .72, yd: .3, yb: -.55, ws: [.27, .36], r2: [.54, .66], ty: .24, wx: .3, g: .55 };
ga('P28A', { ...lw, L: 7.32, H: 2.22, wc: 1.6, fin: { s: .6, d: 0 } }); ga('PA24', { ...lw, L: 7.59, H: 2.29, fin: { s: .75, d: 0 } }); ga('BE24', { ...lw, L: 7.85, H: 2.51, fin: { s: .7 } }); ga('M20R', { ...lw, L: 8.15, H: 2.5, ws: [.3, .39], fin: { s: .25, t: .85, c: 1.15, d: .9, back: .06 }, wx: .33 });
ga('BE35', { ...lw, L: 7.7, H: 2.5, fin: { s: .7 } }); ga('BE36', { ...lw, L: 8.38, H: 2.62, r2: [.58, .7], panes: 4, fin: { s: .8 } }); ga('AC11', { ...lw, L: 7.59, H: 2.57, tail: 'cruci', yr: .78, sc: 1.05, fin: { s: .7, d: .8 } });
ga('SR22', { ...lw, L: 7.92, H: 2.71, yr: .78, r2: [.5, .66], ws: [.24, .36], g: .68, fin: { s: .5, c: 1.4 }, panes: 2, rk: .5 }); ga('DA40', { ...lw, L: 8.06, H: 1.97, yr: .72, yb: -.42, ws: [.2, .34], r2: [.46, .6], g: .5, panes: 2, rk: .6, tail: 'T', wx: .29, wc: 1.3, fin: { c: 1.15, s: .6, t: .75, d: .3 }, ty: .1, yt: -.12 }); ga('DV20', { ...lw, L: 7.17, H: 2.1, yr: .7, yb: -.42, ws: [.2, .33], r2: [.42, .6], panes: 1, rk: .6, tail: 'T', wx: .29, wc: 1.1, fin: { c: 1, s: .5, t: .7, d: .2 }, ty: .1, yt: -.12, ts: .2 });
// Lancair Legacy RG550: two seats side by side under one bubble canopy, long cowling, low wing (length published, height estimated)
ga('LEG2', { ...lw, L: 6.71, H: 2.2, yr: .7, yd: .28, yb: -.44, ws: [.28, .41], r2: [.49, .72], panes: 1, rk: .55, gx: 4.1, wx: .35, wc: 1.25, wsw: .08, g: .48, pr: .93, fin: { c: 1.2, s: .72, t: .62, d: .35 }, sc: .85, ty: .16, yt: -.08, ts: .2, tx: 3.95, wr: .17, nr: .15, gm: .46, gn: .17 });
const tw = (x: number, y: number, p = .97, d = .62, l = 2.3): JetSpec[] => [{ x, y, d, l, p }];
const bar: GaShape = { yr: .74, yd: .28, yb: -.55, ws: [.3, .38], r2: [.58, .7], ty: .3, wx: .32, g: .6, panes: 4, gn: .14, ny: -.08, fin: { s: .85, d: .9 }, wc: 1.8 };
ga('BE58', { ...bar, L: 9.09, H: 2.97, eng: tw(1.75, -.16) }); ga('B58G', { ...bar, L: 9.09, H: 2.97, eng: tw(1.75, -.16) }); ga('C310', { ...bar, L: 9.74, H: 3.25, eng: tw(1.9, -.2, 1.0), panes: 3, fin: { s: 1.05, d: .9 } });
ga('C414', { ...bar, L: 11.09, H: 3.49, yr: .82, yb: -.65, ws: [.27, .35], r2: [.6, .74], panes: 5, port: .74, eng: tw(2.5, -.2, 1), wc: 2, fin: { s: 1, c: 1.7, d: 1.3 } }); ga('DA62', { ...bar, L: 9.19, H: 2.82, yr: .76, yb: -.5, ws: [.18, .33], r2: [.52, .68], panes: 3, tail: 'T', eng: tw(1.6, -.12, .97, .6, 2.2), fin: { c: 1.2, s: .7, t: .8, d: .3 }, ty: .16, yt: -.1 });
ga('AEST', { ...bar, L: 10.61, H: 3.7, yr: .68, yb: -.55, ws: [.21, .3], r2: [.5, .68], panes: 3, eng: tw(2.9, -.05, .99), wx: .4, wy: 0, fin: { s: 1.2, c: 1.7, d: .3 }, gm: .46 });
ga('BN2P', { L: 10.86, H: 4.18, hi: 1, yr: .72, yd: .22, yb: -.62, ws: [.1, .19], r2: [.68, .86], ya: .5, ty: .32, yt: -.2, bx: .66, panes: 6, rk: .05, gx: 7.3, eng: tw(3.05, .72, 1.0, .62, 2.1), wx: .345, wc: 2.03, g: .85, gm: .48, gn: .08, wr: .26, gear: { my: .72, r: .26 }, fin: { s: .7, c: 1.9, t: 1.1, d: .8 }, ts: .28, tx: 2.6 });
A['BN2PF'] = { ...A['BN2P']!, id: 'BN2PF', glass: A['BN2P']!.glass!.slice(0, 2), cargo: 1, doors: [[3.7, -.45, 1.5, .98]], txt: { x: 5.5, y: -.05, s: .28 } };
const van: GaOpts = { hi: 1, L: 12.68, H: 4.7, yr: 1.2, yd: .42, yb: -.88, n: .34, nb: -.42, ws: [.215, .285], r2: [.64, .84], ya: .82, ty: .5, yt: -.18, bx: .66, wx: .3, wc: 2, g: .95, pr: 1.35, wr: .3, nr: .27, gm: .45, gn: .16, fin: { c: 2.1, s: 1.1, t: 1.0, d: 1.4 }, sc: 1.5, sx: 10.9, strut: [4.75, -.7, 4.5, 1.2], ts: .4, tx: 4.95, tyy: -.12, panes: 7, port: .66, gx: 8.6, gy: .44 };
ga('C208B', { ...van, front: [['pod', [[2.3, -.8], [2.8, -1.17], [7, -1.17], [8.3, -.74]], 1]] }); ga('C208F', { ...van, front: [['pod', [[2.3, -.8], [2.8, -1.17], [7, -1.17], [8.3, -.74]], 1]] });
{ const a = A['C208F']!; a.glass = a.glass!.slice(0, 2); a.cargo = 1; a.doors = [[7.5, -.6, 1.15, 1.4]]; a.txt = { x: 4.9, y: -.05, s: .3 }; }
ga('KODI', { ...van, L: 10.41, H: 4.65, yr: 1.08, yd: .38, yb: -.78, ya: .66, ws: [.22, .3], r2: [.58, .78], panes: 4, gx: 6.4, gy: .4, pr: 1.22, fin: { c: 1.9, s: .9, t: 1.0, d: .9 }, sx: 8.8, strut: null, tx: 3.6, ts: .3, wc: 1.8 });
ga('DHC2', { hi: 1, L: 9.22, H: 2.74, yr: .8, yd: .4, yb: -.62, ws: [.235, .3], r2: [.52, .66], ya: .5, ty: .3, wx: .3, wc: 1.88, wsw: 0, n: .42, nb: -.42, pr: 1.25, g: .75, panes: 3, rk: .1, gm: .24, gn: .955, nr: .13, wr: .32, strut: [2.9, -.5, 3.1, .8], fin: { c: 1.35, s: .45, t: .8, d: .8 }, gear: { nk: -.05, nt: .12 } });
const tbm: GaOpts = { L: 10.74, H: 4.36, yr: .84, yd: .3, yb: -.62, ws: [.27, .345], r2: [.58, .74], ya: .5, ty: .36, panes: 4, port: .7, gy: .24, wx: .39, wc: 1.7, g: .88, pr: 1.16, wr: .24, gm: .5, gn: .16, fin: { c: 2.0, s: 1.35, t: .8, d: 1.3 }, sc: 1.3, sx: 9.3, ts: .28 };
ga('TBM8', tbm); ga('TBM9', { ...tbm, L: 10.73 });

/* Hand-drawn profiles: types whose shape the shared layouts cannot give. Metres, y up. */
// King Air 350: long pointed nose, round windows, engines on the low wing with the props ahead, T-tail
add('B350', { kind: 'ga', L: 14.22, H: 4.37, D: 1.7, g: .72,
  pts: [[0, -.12], [.5, .08], [1.4, .25], [2.4, .42], [3.1, .76], [3.8, .86], [8.5, .85], [10.5, .66], [12.3, .42], [13.9, .16], [13.75, -.02], [12, -.25], [10, -.62], [8.5, -.8], [4, -.84], [2, -.72], [.8, -.5], [.12, -.28]],
  glass: [[[2.5, .46], [3.05, .73], [3.55, .74], [3.42, .38]], [[3.62, .38], [3.7, .72], [4.18, .72], [4.12, .38]]],
  win: { a: 5, b: 9.4, p: .72, y: .3, h: .34, w: .32 }, doors: [[10, -.6, .68, 1.2]],
  w: { x: 5.2, c: 2.3, y: -.62, s: .9, u: .14, t: .7, th: .14 }, eng: [{ x: 3.75, y: -.3, d: .76, l: 3.9, p: 1.12 }],
  gear: { m: 6.2, r: .3, my: -.5, n: 1.6, nr: .24 }, tail: 'T', fin: { x: 10.4, y: .55, c: 2.6, s: 2.1, t: 1.15, d: 1.7, mk: .55 },
  back: [['fin', [[11.1, -.3], [12.1, -.86], [13, -.72], [12.9, 0]]]],
  txt: { x: 8, y: -.2, s: .26 }, rx: 11.9, ry: -.02, rs: .24, trace: { b: 8.6, e: 11.4 } });
// King Air C90GTx: the shorter brother with a conventional tail
add('BE9L', { kind: 'ga', L: 10.82, H: 4.34, D: 1.65, g: .75,
  pts: [[0, -.12], [.45, .08], [1.15, .22], [1.8, .4], [2.45, .76], [3.1, .86], [6.1, .84], [7.6, .62], [9.2, .38], [10.45, .17], [10.35, -.02], [9, -.24], [7.3, -.68], [6, -.82], [2.8, -.83], [1.4, -.71], [.5, -.46], [.1, -.27]],
  glass: [[[1.9, .44], [2.4, .72], [2.85, .73], [2.74, .38]], [[2.92, .38], [3, .72], [3.42, .72], [3.38, .38]]],
  win: { a: 4, b: 5.9, p: .62, y: .3, h: .34, w: .3 }, doors: [[6.35, -.58, .62, 1.18]],
  w: { x: 3.9, c: 2, y: -.62, s: .7, u: .12, t: .65, th: .14 }, eng: [{ x: 2.75, y: -.3, d: .72, l: 3.1, p: 1.1 }],
  gear: { m: 4.75, r: .28, my: -.5, n: 1.15, nr: .22 }, tail: 'conv', sx: 8.4, sy: .24, sc: 1.55, ss: 1.3, su: .05,
  fin: { x: 7.3, y: .55, c: 2.7, s: 2, t: .95, d: 1.3, mk: .52 }, back: [['fin', [[8.4, -.3], [9.1, -.76], [9.8, -.62], [9.8, 0]]]],
  txt: { x: 3.95, y: .56, s: .22 }, rx: 8.4, ry: -.12, rs: .22, trace: { b: 6.6, e: 8.6 } });
// Starship: canard at the nose, rear wing with tip sails instead of a fin, pusher props far aft
add('STAR', { kind: 'ga', L: 14.05, H: 3.94, D: 1.6, g: .62, finFront: 1, tail: 'V',
  pts: [[0, -.06], [1, .18], [2.6, .46], [3.6, .72], [5, .8], [9, .8], [11, .62], [12.6, .38], [13.45, .2], [13.35, .02], [12, -.34], [10, -.7], [8, -.8], [4, -.78], [2, -.6], [.7, -.32]],
  glass: [[[2.75, .46], [3.45, .69], [3.95, .7], [3.76, .4]], [[4.08, .42], [4.14, .68], [4.55, .68], [4.5, .42]]],
  win: { a: 5.2, b: 8.4, p: .62, y: .24, h: .3, w: .32 },
  w: { x: 7.4, c: 4.9, y: -.5, s: 4, u: .05, t: 1.8, th: .06 }, eng: [{ x: 9.7, y: .06, d: .78, l: 3.45, p: .02, push: 1 }], nprop: { x: 13.42, y: .06, r: 1.1, h: .02 },
  gear: { m: 9.3, r: .3, my: -.6, n: 1.9, nr: .23 }, fin: { x: 10.9, y: -.46, c: 2, s: 2.15, t: .9, mk: .42 },
  front: [['wing', [[1.45, -.14], [2.85, -.1], [3.4, -.28], [2.35, -.3]]]],
  back: [['fin', [[11.5, -.4], [12.35, -.98], [13.2, -.86], [13.2, 0]]]],
  txt: { x: 5.1, y: -.18, s: .25 }, rx: 9.3, ry: -.2, rs: .23, trace: { b: 8.2, e: 11 } });
// PC-12 NGX: deep cabin, five large windows, pilot door and wide cargo door, T-tail
add('PC12NGX', { kind: 'ga', L: 14.4, H: 4.26, D: 1.95, g: .7, nprop: { x: .3, y: -.08, r: 1.3, h: .22 },
  pts: [[.3, .02], [.62, .3], [1.6, .44], [2.75, .6], [3.6, 1.04], [4.7, 1.14], [8.3, 1.12], [10.3, .82], [12.3, .55], [13.75, .35], [13.65, .12], [12, -.14], [10, -.66], [8.2, -.92], [3.6, -.97], [1.5, -.86], [.55, -.6], [.3, -.36]],
  glass: [[[2.98, .66], [3.55, .98], [4.05, 1], [3.95, .58]], [[4.14, .58], [4.2, .97], [4.66, .93], [4.6, .58]]],
  win: { a: 6.1, b: 8.6, p: .62, y: .5, h: .46, w: .4 }, doors: [[4.95, -.72, .66, 1.52], [8.95, -.5, 1.2, 1.3]],
  w: { x: 4.5, c: 2.3, y: -.68, s: .6, u: .2, t: 1.2, th: .14 },
  gear: { m: 6.2, r: .33, my: -.7, n: 1.5, nr: .26 }, tail: 'T', fin: { x: 10.3, y: .7, c: 2.9, s: 2.3, t: 1.15, d: 2.1, mk: .55 },
  back: [['fin', [[11.1, -.2], [12, -.82], [13, -.6], [13.2, .15]]]],
  txt: { x: 6, y: -.22, s: .3 }, rx: 11.8, ry: .1, rs: .28, trace: { b: 8.4, e: 11.2 } });
// Vision Jet: egg-shaped cabin, one engine on its back, V-tail
add('SF50', { kind: 'ga', L: 9.42, H: 3.3, D: 1.75, g: .55, tail: 'V',
  pts: [[0, -.16], [.4, .12], [1.35, .4], [2.3, .82], [3.2, .96], [4.6, .92], [6, .66], [7.6, .38], [8.85, .2], [8.75, -.02], [7, -.3], [5.4, -.68], [4, -.86], [2, -.82], [.7, -.62], [.1, -.36]],
  glass: [[[1.5, .36], [2.28, .76], [2.95, .8], [2.75, .3]]],
  win: { a: 3.55, b: 5, p: .7, y: .42, h: .4, w: .54 }, doors: [[3, -.56, .72, .74]],
  w: { x: 3.4, c: 1.7, y: -.64, s: .6, u: .14, t: .75, th: .14 }, eng: [{ x: 4.9, y: 1.25, d: .74, l: 2.1, py: .75 }],
  gear: { m: 4.7, r: .25, my: -.6, n: 1.05, nr: .21 }, fin: { x: 6.95, y: .3, c: 1.8, s: 1.75, t: .68, mk: .5 },
  back: [['fin', [[6.7, -.28], [7.6, -.76], [8.35, -.62], [8.5, .05]]]],
  txt: { x: 3.9, y: -.22, s: .27 }, rx: 7.4, ry: -.02, rs: .22, trace: { b: 5.4, e: 7.6 } });

export const AIRCRAFT_ART: Readonly<Record<string, AircraftArtSpec>> = A;

/** Representative type per tier for the "All" line-up. */
export const LINE_UP_PREFERRED = ["C172", "C208B", "B350", "GL6T", "AT76", "B738", "B748", "A388"];
