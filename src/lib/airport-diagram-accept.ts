// CR-44 client-assisted bake — POST /api/public/airport-diagram/:icao core (no Cloudflare types; unit-tested with a fake bucket).
import { ICAO_RE, type AnchorRow } from "./airport-diagram-bake";
import type { Diagram } from "./airport-diagram-geo";
import { MAX_DIAGRAM_BYTES, validateClientDiagram } from "./airport-diagram-validate";

export type BucketLike = {
  get(key: string): Promise<{ text(): Promise<string> } | null>;
  /** With `onlyIf: { etagDoesNotMatch: "*" }` R2 stores the object only when the key does not exist yet and resolves to null otherwise. */
  put(key: string, value: string, o?: { httpMetadata?: { contentType?: string }; onlyIf?: { etagDoesNotMatch?: string } }): Promise<unknown>;
};
export type AcceptDeps = { verifyUser: (token: string) => Promise<boolean>; anchor: (icao: string) => Promise<AnchorRow | null>; bucket: BucketLike | null; now?: () => Date };
export type AcceptResult = { status: 200 | 201 | 400 | 401 | 403 | 404 | 413 | 422 | 502 | 503; body: Record<string, unknown>; /** drop the edge-cached (failed) GET answer */ purge: boolean };

const readStored = async (bucket: BucketLike, key: string): Promise<{ d?: Diagram } | null> => {
  const obj = await bucket.get(key);
  if (!obj) return null;
  try { return JSON.parse(await obj.text()) as { d?: Diagram }; } catch { return {}; }
};

export async function acceptClientDiagram(deps: AcceptDeps, rawIcao: string, token: string | null, rawBody: string): Promise<AcceptResult> {
  const fail = (status: AcceptResult["status"], error: string, extra: Record<string, unknown> = {}): AcceptResult => ({ status, body: { error, ...extra }, purge: false });
  const icao = rawIcao.trim().toUpperCase();
  if (!ICAO_RE.test(icao)) return fail(400, "invalid airport code");
  if (rawBody.length > MAX_DIAGRAM_BYTES) return fail(413, "diagram too large");
  if (!token || !(await deps.verifyUser(token).catch(() => false))) return fail(401, "sign in required");
  let anchor: AnchorRow | null;
  try { anchor = await deps.anchor(icao); } catch { return fail(502, "catalogue unavailable"); }
  if (!anchor) return fail(404, "unknown airport");
  if (!anchor.eligible) return fail(403, "airport has no active FBO");
  if (!deps.bucket) return fail(503, "diagram storage unavailable");
  const key = `diagrams/v1/${icao}.json`;
  let existing: { d?: Diagram } | null;
  try { existing = await readStored(deps.bucket, key); } catch { return fail(503, "diagram storage unavailable"); }
  if (existing?.d?.src === "osm") return { status: 200, body: { ok: true, created: false, diagram: existing.d }, purge: true }; // never overwrite a baked airport
  let parsed: unknown;
  try { parsed = JSON.parse(rawBody); } catch { return fail(400, "invalid JSON"); }
  const checked = validateClientDiagram(parsed, anchor, (deps.now?.() ?? new Date()).toISOString().slice(0, 10));
  if (!checked.ok) return fail(422, "diagram rejected", { reason: checked.reason });
  const value = JSON.stringify({ d: checked.diagram, by: "client", at: (deps.now?.() ?? new Date()).toISOString() });
  try {
    // no object yet → create-if-absent; an old negative result ("empty"/expired) is replaced
    const stored = await deps.bucket.put(key, value, { httpMetadata: { contentType: "application/json" }, ...(existing ? {} : { onlyIf: { etagDoesNotMatch: "*" } }) });
    if (stored === null) { // lost a race with another first player: serve what is already there
      const winner = await readStored(deps.bucket, key);
      return { status: 200, body: { ok: true, created: false, diagram: winner?.d ?? checked.diagram }, purge: true };
    }
  } catch { return fail(503, "diagram storage unavailable"); }
  return { status: 201, body: { ok: true, created: true, diagram: checked.diagram }, purge: true };
}
