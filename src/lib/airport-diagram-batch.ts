// CR-44 one-off batch baker (core, no I/O): CSV of airports → R2 records, using exactly the same bake + validation as the game.
// The CLI around it is scripts/bake-airport-diagrams.ts (runs on the maintainer's computer, never inside the game or the Worker).
import { bakeDiagram, type AnchorRow } from "./airport-diagram-bake";
import type { Diagram, OverpassElement } from "./airport-diagram-geo";
import { validateClientDiagram } from "./airport-diagram-validate";

/** Same shape the Worker keeps in R2 (`diagrams/v1/<ICAO>.json`): osm records never expire, "OSM has nothing" expires after 30 days. */
export type StoredRecord = { exp?: number; d: Diagram; by: "batch"; at: string };
export type BatchResult =
  | { status: "ok"; icao: string; src: "osm" | "empty"; record: StoredRecord }
  | { status: "failed"; icao: string; error: string }
  | { status: "rejected"; icao: string; reason: string };

/** Minimal RFC-4180 reader (quotes, escaped quotes, CRLF) — enough for a Supabase / psql CSV export. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const push = () => { row.push(cell); cell = ""; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") push();
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; push(); if (row.some(x => x !== "")) rows.push(row); row = []; }
    else cell += c;
  }
  if (cell !== "" || row.length) { push(); if (row.some(x => x !== "")) rows.push(row); }
  return rows;
}

const num = (v: string | undefined): number | null => { if (v === undefined || v.trim() === "") return null; const n = Number(v); return Number.isFinite(n) ? n : null; };

/** Reads one export (columns by NAME: icao, lat, lon, size, longest_runway_ft, longest_paved_ft, longest_unpaved_ft). Bad rows are returned, not thrown. */
export function rowsFromCsv(text: string, tiers: [number, number] = [2, 7]): { rows: AnchorRow[]; skipped: string[] } {
  const table = parseCsv(text), header = (table[0] ?? []).map(h => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  for (const need of ["icao", "lat", "lon", "size"]) if (col(need) < 0) throw new Error(`CSV is missing the "${need}" column`);
  const rows: AnchorRow[] = [], skipped: string[] = [];
  for (const r of table.slice(1)) {
    const icao = (r[col("icao")] ?? "").trim().toUpperCase(), lat = num(r[col("lat")]), lon = num(r[col("lon")]), size = num(r[col("size")]);
    if (!/^[A-Z0-9]{2,6}$/.test(icao) || lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180 || size === null) { skipped.push(icao || "?"); continue; }
    if (size < tiers[0] || size > tiers[1]) continue;
    rows.push({ icao, lat, lon, size, longest_runway_ft: num(r[col("longest_runway_ft")]), longest_paved_ft: num(r[col("longest_paved_ft")]), longest_unpaved_ft: num(r[col("longest_unpaved_ft")]), eligible: true });
  }
  return { rows, skipped };
}

/** One airport: the game's own bakeDiagram (bbox query, wider retry) + the same strict validation a browser upload gets. */
export async function bakeOne(row: AnchorRow, overpass: (query: string, at: { lat: number; lon: number }) => Promise<OverpassElement[]>, now: () => Date = () => new Date()): Promise<BatchResult> {
  const res = await bakeDiagram({ anchor: async () => row, overpass, now }, row.icao);
  const day = now().toISOString().slice(0, 10), at = now().toISOString();
  if (res.status === 502) return { status: "failed", icao: row.icao, error: ("detail" in res.body && res.body.detail) || ("error" in res.body && res.body.error) || "bake failed" };
  if (res.status !== 200 || !res.persist) return { status: "rejected", icao: row.icao, reason: `not storable (status ${res.status})` };
  const d = res.body as Diagram;
  if (d.src === "empty") return { status: "ok", icao: row.icao, src: "empty", record: { exp: now().getTime() + 30 * 86_400_000, d, by: "batch", at } };
  const checked = validateClientDiagram(d, row, day);
  if (!checked.ok) return { status: "rejected", icao: row.icao, reason: checked.reason };
  return { status: "ok", icao: row.icao, src: "osm", record: { d: checked.diagram, by: "batch", at } };
}
