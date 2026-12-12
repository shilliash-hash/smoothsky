// CR-44 hotfix (12.12) — which public Overpass instances to ask, in which order, and how to treat their answers.
// Shared by the Worker (airport-diagram-serve.server.ts) and the browser (airport-diagram.ts).
//
// Why this exists: on 11.12 every instance we knew failed at once (overpass-api.de 521, private.coffee + kumi = the same operator with a broken
// database, maps.vk.com 504). The only working one was a regional extract (ovp.dresel.systems), which only knows ONE continent.
// A regional extract that has nothing around the airport is therefore never trusted as "OSM has nothing here": the next mirror decides.
import type { OverpassElement } from "./airport-diagram-geo";

export type Mirror = { url: string; /** continent extract: an empty answer proves nothing */ regional: boolean };

const DRESEL = "https://ovp.dresel.systems";
export const DRESEL_HOST = "ovp.dresel.systems";
/** Global instances, best first. overpass-api.de is last on purpose: its policy discourages use from web apps and it is the one that fails most often. */
export const GLOBAL_OVERPASS: readonly string[] = [
  "https://overpass.private.coffee/api/interpreter",
  "https://maps.vk.com/osm/tools/overpass/api/interpreter",
  "https://overpass-api.de/api/interpreter",
];

/** Rough continent boxes of the dresel.systems extracts. A wrong guess near a border only costs one empty answer (see queryMirrors). */
export function dreselEndpoint(lat: number, lon: number): string | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -10 && lon >= 110 && lon <= 180) return `${DRESEL}/api-oc/interpreter`;
  if (lat < 0 && lon >= 141 && lon <= 180) return `${DRESEL}/api-oc/interpreter`;
  if (lat < 0 && (lon >= 180 || lon <= -130)) return `${DRESEL}/api-oc/interpreter`;
  if (lat >= -56 && lat < 12.5 && lon >= -82 && lon <= -34) return `${DRESEL}/api-sa/interpreter`;
  if (lat >= 7 && lat <= 23.5 && lon >= -92 && lon <= -58) return `${DRESEL}/api-ca/interpreter`;
  if (lat >= 12.5 && lon >= -170 && lon <= -50) return `${DRESEL}/api-na/interpreter`;
  if (lat >= 36 && lon >= -25 && lon <= 45) return `${DRESEL}/api/interpreter`; // Europe
  if ((lat >= -35 && lat < 36 && lon >= -20 && lon <= 34) || (lat >= -35 && lat < 12.5 && lon > 34 && lon <= 52)) return `${DRESEL}/api-af/interpreter`;
  if (lat >= -11 && lon > 34 && lon <= 180) return `${DRESEL}/api-as/interpreter`;
  if (lat >= 36 && lon > 45) return `${DRESEL}/api-as/interpreter`;
  return null;
}

const isRegional = (url: string): boolean => { try { return new URL(url).host === DRESEL_HOST; } catch { return false; } };

/** `override` = the Worker's optional OVERPASS_URLS secret (comma separated, https only). When set it replaces the defaults entirely. */
export function mirrorsFor(lat: number, lon: number, override?: string | null): Mirror[] {
  const custom = (override ?? "").split(",").map(u => u.trim()).filter(u => u.startsWith("https://"));
  if (custom.length) return custom.map(url => ({ url, regional: isRegional(url) }));
  const regional = dreselEndpoint(lat, lon);
  return [...(regional ? [{ url: regional, regional: true }] : []), ...GLOBAL_OVERPASS.map(url => ({ url, regional: false }))];
}

const hostOf = (url: string): string => { try { return new URL(url).host; } catch { return url; } };

/** Tries the mirrors in order. Throws ONE error naming every mirror and why it failed. */
export async function queryMirrors(mirrors: readonly Mirror[], one: (url: string) => Promise<OverpassElement[]>): Promise<OverpassElement[]> {
  const failures: string[] = [];
  for (const m of mirrors) {
    try {
      const elements = await one(m.url);
      if (elements.length === 0 && m.regional) { failures.push(`${hostOf(m.url)}: nothing in this continent extract`); continue; }
      return elements;
    } catch (e) { failures.push(`${hostOf(m.url)}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  throw new Error(failures.join(" | "));
}
