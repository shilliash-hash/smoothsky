// CR-85 — METAR parsing for Real-weather ops. Pure functions (Worker + tests); the raw report is the single source of truth,
// the aviationweather.gov JSON fields are only used for the station id, its position and the observation time.

export type MetarObs = {
  station: string;
  obs_at: string;          // ISO
  raw: string;
  wdir: number | null;     // deg true, null = VRB / calm
  vfrom?: number | null;   // variable sector (METAR group 070V140), only with a steady mean direction
  vto?: number | null;
  wspd: number;            // kt
  wgst: number | null;     // kt
  vis_m: number | null;
  ceil_ft: number | null;  // lowest BKN / OVC / VV
  wx: string | null;       // present weather tokens, e.g. "-SN BR"
  temp_c: number | null;
  nm?: number;             // distance station -> airport
};

const KT_PER_MPS = 1.943844;
const KT_PER_KMH = 0.539957;
const M_PER_SM = 1609.344;
const WX_TOKEN = /^(?:\+|-|VC)?(?:MI|PR|BC|DR|BL|SH|TS|FZ)?(?:DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS)*$/;

/** Body of the report only: no RMK, no TEMPO / BECMG / NOSIG trend (a forecast must not count as observed weather). */
function body(raw: string): string[] {
  const tokens = raw.trim().toUpperCase().split(/\s+/);
  const out: string[] = [];
  for (const t of tokens) {
    if (t === "RMK" || t === "TEMPO" || t === "BECMG" || t === "NOSIG" || t === "PROB30" || t === "PROB40") break;
    out.push(t);
  }
  return out;
}

function parseFractionSm(tokens: string[], i: number): { sm: number; used: number } | null {
  // "10SM", "P6SM", "M1/4SM", "1/2SM", "1 1/2SM"
  const t = tokens[i] ?? "";
  const m = /^([PM])?(\d+)?(?:\/(\d+))?SM$/.exec(t);
  if (m && (m[2] || m[3])) {
    let v = m[3] ? Number(m[2] ?? 0) / Number(m[3]) : Number(m[2]);
    if (m[1] === "M") v = Math.max(0, v - 0.01);
    return { sm: v, used: 1 };
  }
  const whole = /^\d+$/.exec(t);
  const next = /^(\d+)\/(\d+)SM$/.exec(tokens[i + 1] ?? "");
  if (whole && next) return { sm: Number(t) + Number(next[1]) / Number(next[2]), used: 2 };
  return null;
}

export function parseMetar(raw: string): Omit<MetarObs, "station" | "obs_at" | "raw" | "nm"> | null {
  const tokens = body(raw);
  let wdir: number | null = null, wspd: number | null = null, wgst: number | null = null;
  let vis: number | null = null, ceil: number | null = null, temp: number | null = null;
  let vfrom: number | null = null, vto: number | null = null;
  const wx: string[] = [];
  let windSeen = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] ?? "";
    if (!windSeen) {
      const w = /^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS|KMH)$/.exec(t);
      if (w) {
        const f = w[4] === "MPS" ? KT_PER_MPS : w[4] === "KMH" ? KT_PER_KMH : 1;
        wspd = Math.round(Number(w[2] ?? 0) * f);
        wgst = w[3] ? Math.round(Number(w[3]) * f) : null;
        wdir = w[1] === "VRB" || wspd === 0 ? null : Number(w[1] ?? 0) % 360;
        windSeen = true;
      }
      continue;   // nothing of interest before the wind group (station, time, AUTO, COR)
    }
    const vr = /^(\d{3})V(\d{3})$/.exec(t);
    if (vr) { vfrom = Number(vr[1]) % 360; vto = Number(vr[2]) % 360; continue; }
    if (t === "CAVOK") { vis = 10000; continue; }
    if (vis === null && /^\d{4}(?:NDV)?$/.test(t)) { vis = Number(t.slice(0, 4)) === 9999 ? 10000 : Number(t.slice(0, 4)); continue; }
    if (vis === null) {
      const sm = parseFractionSm(tokens, i);
      if (sm) { vis = Math.round(sm.sm * M_PER_SM); i += sm.used - 1; continue; }
    }
    const c = /^(BKN|OVC|VV)(\d{3})/.exec(t);
    if (c) { const ft = Number(c[2] ?? 0) * 100; ceil = ceil === null ? ft : Math.min(ceil, ft); continue; }
    if (/^(FEW|SCT)\d{3}/.test(t) || /^(SKC|CLR|NSC|NCD)$/.test(t)) continue;
    const tp = /^(M?\d{2})\/(M?\d{2})?$/.exec(t);
    if (tp) { temp = Number((tp[1] ?? "").replace("M", "-")); continue; }
    if (/^[QA]\d{4}$/.test(t) || /^R\d{2}/.test(t)) continue;
    if (t.length >= 2 && WX_TOKEN.test(t) && t !== "VC") wx.push(t);
  }
  if (wspd === null) return null;
  return { wdir, ...(vfrom !== null && wdir !== null ? { vfrom, vto } : {}), wspd, wgst, vis_m: vis, ceil_ft: ceil, wx: wx.length ? wx.join(" ") : null, temp_c: temp };
}

export function distanceNm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lon2 - lon1) / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(a)));
}

type AwcRow = { icaoId?: unknown; rawOb?: unknown; obsTime?: unknown; reportTime?: unknown; lat?: unknown; lon?: unknown };

function obsIso(row: AwcRow): string | null {
  if (typeof row.obsTime === "number" && Number.isFinite(row.obsTime)) return new Date(row.obsTime * 1000).toISOString();
  if (typeof row.reportTime === "string") {
    const d = new Date(row.reportTime.includes("T") || row.reportTime.endsWith("Z") ? row.reportTime : `${row.reportTime.replace(" ", "T")}Z`);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return null;
}

/** Reports of ONE station: the airport's own METAR when it has one, else the nearest station within maxNm. Newest first, max 8. */
export function pickStationReports(rows: unknown, icao: string, lat: number, lon: number, maxNm: number): MetarObs[] {
  if (!Array.isArray(rows)) return [];
  const parsed: MetarObs[] = [];
  for (const r of rows as AwcRow[]) {
    if (!r || typeof r !== "object") continue;
    const station = typeof r.icaoId === "string" ? r.icaoId.toUpperCase() : "";
    const raw = typeof r.rawOb === "string" ? r.rawOb.slice(0, 300) : "";
    const at = obsIso(r);
    if (!/^[A-Z0-9]{3,4}$/.test(station) || !raw || !at) continue;
    const slat = typeof r.lat === "number" ? r.lat : NaN, slon = typeof r.lon === "number" ? r.lon : NaN;
    const nm = station === icao ? 0 : Number.isFinite(slat) && Number.isFinite(slon) ? distanceNm(lat, lon, slat, slon) : Infinity;
    if (nm > maxNm) continue;
    const p = parseMetar(raw);
    if (!p) continue;
    parsed.push({ station, obs_at: at, raw, ...p, nm: Math.round(nm * 10) / 10 });
  }
  if (!parsed.length) return [];
  const best = parsed.reduce((a, b) => ((b.nm ?? 99) < (a.nm ?? 99) ? b : a));
  return parsed
    .filter((o) => o.station === best.station)
    .sort((a, b) => b.obs_at.localeCompare(a.obs_at))
    .slice(0, 8);
}

/** aviationweather.gov Data API query: bounding box around the airport (bbox = minLat,minLon,maxLat,maxLon), last 3 hours. */
export function metarQueryUrl(lat: number, lon: number, maxNm: number): string {
  const dLat = maxNm / 60;
  const dLon = maxNm / (60 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  const f = (v: number) => v.toFixed(3);
  const bbox = [f(lat - dLat), f(lon - dLon), f(lat + dLat), f(lon + dLon)].join(",");
  return `https://aviationweather.gov/api/data/metar?bbox=${bbox}&format=json&hours=3`;
}
