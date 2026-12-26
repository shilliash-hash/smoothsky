// CR-90: server side of the public beta request form. Turnstile first, then ONE service-role RPC (docs/sql/0185 beta_request_submit).
// The raw IP address never reaches the database: only HMAC-SHA256(ip, BETA_IP_PEPPER).
import { BETA_MIN_FILL_MS, BETA_TURNSTILE_ACTION, betaRequestSchema, type BetaRequestStatus } from "./beta-request";

const ALLOWED_HOSTS = ["smoothsky.net", "www.smoothsky.net"];
const MAX_BODY = 6000;

export type TurnstileVerdict = { ok: true } | { ok: false; reason: string };

export async function verifyTurnstile(
  token: string, secret: string, ip: string | null,
  fetchImpl: typeof fetch = fetch, allowedHosts: string[] = ALLOWED_HOSTS,
): Promise<TurnstileVerdict> {
  const body = new URLSearchParams({ secret, response: token });
  if (ip) body.set("remoteip", ip);
  let res: Response;
  try { res = await fetchImpl("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body }); }
  catch { return { ok: false, reason: "turnstile unreachable" }; }
  if (!res.ok) return { ok: false, reason: `turnstile HTTP ${res.status}` };
  const j = (await res.json().catch(() => null)) as { success?: boolean; hostname?: string; action?: string } | null;
  if (!j?.success) return { ok: false, reason: "turnstile rejected" };
  if (j.action !== BETA_TURNSTILE_ACTION) return { ok: false, reason: "wrong action" };
  if (allowedHosts.length && !allowedHosts.includes(j.hostname ?? "")) return { ok: false, reason: "wrong hostname" };
  return { ok: true };
}

export async function hashIp(ip: string, pepper: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pepper), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(ip)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

const reply = (status: BetaRequestStatus, http = 200) =>
  new Response(JSON.stringify({ status }), { status: http, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** RPC result -> (http status, page status). 'ok' also hides whether the address was new. */
export function mapRpcResult(r: string): { status: BetaRequestStatus; http: number } {
  switch (r) {
    case "ok": return { status: "ok", http: 200 };
    case "queue_full": return { status: "closed", http: 200 };
    case "limited": return { status: "limited", http: 429 };
    case "off": return { status: "off", http: 200 };
    case "invalid": return { status: "invalid", http: 400 };
    default: return { status: "error", http: 500 };
  }
}

export async function handleBetaRequest(request: Request): Promise<Response> {
  const secret = process.env["TURNSTILE_SECRET_KEY"];
  const pepper = process.env["BETA_IP_PEPPER"];
  if (!secret || !pepper) { console.error("[beta-request] TURNSTILE_SECRET_KEY or BETA_IP_PEPPER is not set"); return reply("error", 500); }
  if ((request.headers.get("content-type") ?? "").split(";")[0]?.trim() !== "application/json") return reply("invalid", 415);
  const raw = await request.text();
  if (raw.length > MAX_BODY) return reply("invalid", 413);
  let json: unknown; try { json = JSON.parse(raw); } catch { return reply("invalid", 400); }
  const parsed = betaRequestSchema.safeParse(json);
  if (!parsed.success) return reply("invalid", 400);
  const d = parsed.data;
  // Bots that fill the honeypot or submit instantly get the normal "ok" and nothing is stored.
  if ((d.website ?? "") !== "" || (d.elapsedMs !== undefined && d.elapsedMs < BETA_MIN_FILL_MS)) return reply("ok");

  const ip = request.headers.get("cf-connecting-ip");
  const verdict = await verifyTurnstile(d.token, secret, ip);
  if (!verdict.ok) { console.warn("[beta-request] turnstile:", verdict.reason); return reply("invalid", 403); }

  const ipHash = await hashIp(ip ?? "unknown", pepper);
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.rpc("beta_request_submit" as never, {
    p_email: d.email, p_sim: d.sim ?? null, p_heard: d.heard ?? null, p_ref: d.ref ?? null, p_message: d.message ?? null, p_ip_hash: "\\x" + ipHash, p_discord: d.discord,
  } as never);
  if (error) { console.error("[beta-request] rpc failed", error.message); return reply("error", 500); }
  const m = mapRpcResult(String(data));
  return reply(m.status, m.http);
}
