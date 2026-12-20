// CR-87 — Shareable Flight Card: pure, dependency-free helpers shared by the Worker (page + image) and the browser (share dialog).
// The card is built ONLY from the frozen snapshot returned by get_flight_share (docs/sql/0183): no SC amounts, no ids.
export const FLIGHT_CARD_ORIGIN = "https://smoothsky.net";
export const FLIGHT_CARD_SLUG_RE = /^[0-9A-Za-z]{10}$/;
export const isFlightShareSlug = (s: unknown): s is string => typeof s === "string" && FLIGHT_CARD_SLUG_RE.test(s);

export type FlightShareAirport = { icao: string; name: string | null; lat: number | null; lon: number | null };
export type FlightShare = {
  v: number;
  callsign: string | null;
  airline: string | null;
  airline_icao: string | null;
  flight_number: string | null;
  registration: string | null;
  mission: string | null;
  weather: string | null;
  origin: FlightShareAirport;
  dest: FlightShareAirport;
  aircraft: string | null;
  minutes: number | null;
  distance_nm: number | null;
  passengers: number | null;
  completed_at: string;
  acars: boolean;
  vs: number | null;
  grade: string | null;
  route_src: "SIMBRIEF" | "GREAT_CIRCLE";
  route: [number, number][] | null;
};
export type FlightShareResult = { kind: "ok"; share: FlightShare } | { kind: "revoked" } | { kind: "missing" };

/** Share options as stored with the card (my_flight_share_for / create_flight_share). */
export type MyFlightShare = { slug: string; v: number; show_callsign: boolean; show_details: boolean; show_touchdown: boolean };

const GRADES = new Set(["BUTTER", "SMOOTH", "NORMAL", "HARD"]);
/** Strips control characters and clamps length: the text ends up in SVG and HTML (both are also escaped at output). */
const clean = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return t || null;
};
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const airport = (v: unknown): FlightShareAirport | null => {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const icao = clean(o["icao"], 8);
  return icao ? { icao: icao.toUpperCase(), name: clean(o["name"], 60), lat: num(o["lat"]), lon: num(o["lon"]) } : null;
};

/** Validates the RPC reply (it comes from our own SQL, but the image/HTML builders never trust shapes). */
export function parseFlightShare(raw: unknown): FlightShareResult {
  if (!raw || typeof raw !== "object") return { kind: "missing" };
  const o = raw as Record<string, unknown>;
  if (o["revoked"] === true) return { kind: "revoked" };
  const origin = airport(o["origin"]), dest = airport(o["dest"]);
  const completed = typeof o["completed_at"] === "string" && !Number.isNaN(Date.parse(o["completed_at"])) ? o["completed_at"] : null;
  if (!origin || !dest || !completed) return { kind: "missing" };
  let route: [number, number][] | null = null;
  if (Array.isArray(o["route"])) {
    const pts = (o["route"] as unknown[]).slice(0, 80).flatMap((p) => (Array.isArray(p) && typeof p[0] === "number" && typeof p[1] === "number" && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180 ? [[p[0], p[1]] as [number, number]] : []));
    if (pts.length >= 2) route = pts;
  }
  const grade = typeof o["grade"] === "string" && GRADES.has(o["grade"]) ? o["grade"] : null;
  return {
    kind: "ok",
    share: {
      v: Math.max(1, Math.min(32000, Math.trunc(num(o["v"]) ?? 1))),
      callsign: clean(o["callsign"], 24), airline: clean(o["airline"], 40), airline_icao: clean(o["airline_icao"], 4),
      flight_number: clean(o["flight_number"], 12), registration: clean(o["registration"], 12),
      mission: clean(o["mission"], 80), weather: clean(o["weather"], 60),
      origin, dest, aircraft: clean(o["aircraft"], 40),
      minutes: num(o["minutes"]), distance_nm: num(o["distance_nm"]), passengers: num(o["passengers"]),
      completed_at: completed, acars: o["acars"] === true,
      vs: grade ? num(o["vs"]) : null, grade,
      route_src: o["route_src"] === "SIMBRIEF" && route ? "SIMBRIEF" : "GREAT_CIRCLE", route,
    },
  };
}

export const gradeLabel: Record<string, string> = { BUTTER: "BUTTER", SMOOTH: "SMOOTH", NORMAL: "NORMAL", HARD: "HARD" };

export function formatBlock(minutes: number | null): string | null {
  if (minutes === null || !(minutes > 0)) return null;
  const m = Math.round(minutes);
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`;
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function formatCardDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
export const formatNm = (nm: number | null): string | null => (nm === null || !(nm > 0) ? null : Math.round(nm).toLocaleString("en-US"));

export function flightCardTitle(s: FlightShare): string {
  const bits = [`${s.origin.icao} → ${s.dest.icao}`, s.aircraft, s.grade && s.vs !== null ? `${s.grade} \u2212${Math.abs(Math.round(s.vs))} fpm` : null];
  return bits.filter(Boolean).join(" · ");
}
export function flightCardDescription(s: FlightShare): string {
  const who = s.callsign ? `Flown by ${s.callsign}` : "Flown";
  const bits = [formatNm(s.distance_nm) ? `${formatNm(s.distance_nm)} NM` : null, formatBlock(s.minutes), s.acars ? "ACARS-verified" : null];
  return `${who} in SmoothSky, a persistent aviation world for MSFS and X-Plane. ${bits.filter(Boolean).join(" · ")}`.trim();
}
export const flightCardPageUrl = (slug: string) => `${FLIGHT_CARD_ORIGIN}/f/${slug}`;
export const flightCardImagePath = (slug: string, v: number) => `/og/${slug}.png?v=${v}`;
export const flightCardImageUrl = (slug: string, v: number) => `${FLIGHT_CARD_ORIGIN}${flightCardImagePath(slug, v)}`;

/** Server error codes of create_flight_share → text for the pilot. */
export const shareErrorText: Record<string, string> = {
  NOT_PILOT: "Only the pilot who flew this flight can share it.",
  FLIGHT_NOT_ELIGIBLE: "This flight can't be shared (it is flagged, cancelled or not completed).",
  ACARS_ONLY: "Flight cards are available for flights tracked by ACARS.",
  TOO_SHORT: "This flight is too short for a card.",
  DAILY_LIMIT: "Daily limit of new flight cards reached. Try again tomorrow.",
  SHARE_DISABLED: "Flight cards are switched off at the moment.",
  FLIGHT_NOT_FOUND: "This flight has no career record yet. Try again in a minute.",
  NOT_AUTHENTICATED: "Please sign in again.",
};
export function shareErrorMessage(message: string | undefined): string {
  const code = Object.keys(shareErrorText).find((c) => message?.includes(c));
  return code ? shareErrorText[code]! : "Could not create the card. Try again in a moment.";
}

// ---- geometry (map on the card) -------------------------------------------------------------------------------------------------
export type LatLon = [number, number];
const rad = (d: number) => (d * Math.PI) / 180, deg = (r: number) => (r * 180) / Math.PI;

/** Great-circle points a → b (inclusive), n segments. */
export function greatCircle(a: LatLon, b: LatLon, n = 64): LatLon[] {
  const [la1, lo1, la2, lo2] = [rad(a[0]), rad(a[1]), rad(b[0]), rad(b[1])];
  const d = 2 * Math.asin(Math.sqrt(Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2));
  if (!(d > 1e-9)) return [a, b];
  const pts: LatLon[] = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n, A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(la1) * Math.cos(lo1) + B * Math.cos(la2) * Math.cos(lo2);
    const y = A * Math.cos(la1) * Math.sin(lo1) + B * Math.cos(la2) * Math.sin(lo2);
    const z = A * Math.sin(la1) + B * Math.sin(la2);
    pts.push([deg(Math.atan2(z, Math.hypot(x, y))), deg(Math.atan2(y, x))]);
  }
  return pts;
}

/** The line drawn on the card: the stored SimBrief navlog (framed by the two airports) or the great circle. null = no coordinates. */
export function cardRoute(s: FlightShare): LatLon[] | null {
  const { origin: o, dest: d } = s;
  const hasO = o.lat !== null && o.lon !== null, hasD = d.lat !== null && d.lon !== null;
  if (s.route && s.route_src === "SIMBRIEF") {
    const pts = [...s.route];
    if (hasO) pts.unshift([o.lat!, o.lon!]);
    if (hasD) pts.push([d.lat!, d.lon!]);
    return pts;
  }
  return hasO && hasD ? greatCircle([o.lat!, o.lon!], [d.lat!, d.lon!]) : null;
}

/** Longitudes made continuous along the path (a route over the antimeridian does not jump across the map). */
export function unwrapLon(points: LatLon[]): LatLon[] {
  let prev: number | null = null;
  return points.map(([la, lo]) => {
    let x = lo;
    if (prev !== null) while (x - prev > 180) x -= 360;
    if (prev !== null) while (x - prev < -180) x += 360;
    prev = x;
    return [la, x] as LatLon;
  });
}

export type MapView = { project: (lat: number, lon: number) => [number, number]; raw: (lat: number, lon: number) => [number, number]; scale: number; lon0: number; lat0: number; kx: number };
/** Equirectangular view with cos(lat) correction that fits the path into the focus rectangle (never zooms in closer than ~4 degrees). */
export function fitView(points: LatLon[], focus: { x: number; y: number; w: number; h: number }): MapView {
  const u = unwrapLon(points);
  const lats = u.map((p) => p[0]), lons = u.map((p) => p[1]);
  const [minLa, maxLa, minLo, maxLo] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
  const lat0 = (minLa + maxLa) / 2, lon0 = (minLo + maxLo) / 2;
  const kx = Math.max(0.2, Math.cos(rad(lat0)));
  const spanLa = Math.max(4, maxLa - minLa), spanLo = Math.max(4 / kx, maxLo - minLo);
  const scale = Math.min(focus.w / (spanLo * kx), focus.h / spanLa);
  const cx = focus.x + focus.w / 2, cy = focus.y + focus.h / 2;
  const project = (lat: number, lon: number): [number, number] => {
    // pick the copy of this longitude nearest to the view centre
    let x = lon;
    while (x - lon0 > 180) x -= 360;
    while (x - lon0 < -180) x += 360;
    return [cx + (x - lon0) * kx * scale, cy - (lat - lat0) * scale];
  };
  /** No longitude wrapping: for rings that were unwrapped by the caller (land polygons drawn at -360 / 0 / +360). */
  const raw = (lat: number, lon: number): [number, number] => [cx + (lon - lon0) * kx * scale, cy - (lat - lat0) * scale];
  return { project, raw, scale, lon0, lat0, kx };
}
