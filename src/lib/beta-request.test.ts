import { describe, expect, it, vi } from "vitest";
import { betaRequestSchema } from "./beta-request";
import { handleBetaRequest, hashIp, mapRpcResult, verifyTurnstile } from "./beta-request.server";

const ok = (body: unknown, init?: ResponseInit) => Promise.resolve(new Response(JSON.stringify(body), init));

describe("CR-90 beta request form", () => {
  it("schema lower-cases and trims the e-mail, rejects junk", () => {
    const r = betaRequestSchema.safeParse({ email: "  Pilot@Example.COM ", token: "t", discord: "pilot_1" });
    expect(r.success && r.data.email).toBe("pilot@example.com");
    expect(betaRequestSchema.safeParse({ email: "nope", token: "t", discord: "pilot_1" }).success).toBe(false);
    expect(betaRequestSchema.safeParse({ email: "a@b.co", token: "", discord: "pilot_1" }).success).toBe(false);
    expect(betaRequestSchema.safeParse({ email: "a@b.co", token: "t", discord: "pilot_1", sim: "FOO" }).success).toBe(false);
    expect(betaRequestSchema.safeParse({ email: "a@b.co", token: "t", discord: "pilot_1", message: "x".repeat(501) }).success).toBe(false);
    expect(betaRequestSchema.safeParse({ email: "a@b.co", token: "t", discord: "pilot_1", ref: "../x" }).success).toBe(false);
  });
  it("CR-113: a Discord name is required, a leading @ is dropped", () => {
    const p = (discord?: string) => betaRequestSchema.safeParse({ email: "a@b.co", token: "t", discord });
    const r = p(" @Maverick ");
    expect(r.success && r.data.discord).toBe("Maverick");
    for (const bad of [undefined, "", " @ ", "x", "x".repeat(41)]) expect(p(bad).success).toBe(false);
  });
  it("Turnstile: accepts only success + right action + own hostname", async () => {
    const f = (b: unknown) => vi.fn(() => ok(b)) as unknown as typeof fetch;
    expect(await verifyTurnstile("t", "s", "1.2.3.4", f({ success: true, action: "beta_request", hostname: "smoothsky.net" }))).toEqual({ ok: true });
    expect((await verifyTurnstile("t", "s", null, f({ success: false }))).ok).toBe(false);
    expect((await verifyTurnstile("t", "s", null, f({ success: true, action: "login", hostname: "smoothsky.net" }))).ok).toBe(false);
    expect((await verifyTurnstile("t", "s", null, f({ success: true, action: "beta_request", hostname: "evil.example" }))).ok).toBe(false);
    expect((await verifyTurnstile("t", "s", null, vi.fn(() => Promise.reject(new Error("down"))) as unknown as typeof fetch)).ok).toBe(false);
    expect((await verifyTurnstile("t", "s", null, vi.fn(() => ok({}, { status: 500 })) as unknown as typeof fetch)).ok).toBe(false);
  });
  it("Turnstile: sends secret, token and remote ip", async () => {
    const spy = vi.fn((_u: unknown, init?: RequestInit) => ok({ success: true, action: "beta_request", hostname: "www.smoothsky.net" }, undefined).then((r) => { void init; return r; }));
    await verifyTurnstile("tok", "sec", "9.9.9.9", spy as unknown as typeof fetch);
    const body = spy.mock.calls[0]![1]!.body as URLSearchParams;
    expect([body.get("secret"), body.get("response"), body.get("remoteip")]).toEqual(["sec", "tok", "9.9.9.9"]);
  });
  it("IP hash is a stable keyed 64-hex digest that depends on the pepper", async () => {
    const a = await hashIp("1.2.3.4", "pepper-1");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashIp("1.2.3.4", "pepper-1")).toBe(a);
    expect(await hashIp("1.2.3.4", "pepper-2")).not.toBe(a);
    expect(await hashIp("1.2.3.5", "pepper-1")).not.toBe(a);
    expect(a).not.toContain("1.2.3.4");
  });
  it("RPC result mapping: ok never reveals whether the address was known", () => {
    expect(mapRpcResult("ok")).toEqual({ status: "ok", http: 200 });
    expect(mapRpcResult("queue_full")).toEqual({ status: "closed", http: 200 });
    expect(mapRpcResult("limited").http).toBe(429);
    expect(mapRpcResult("invalid").http).toBe(400);
    expect(mapRpcResult("surprise")).toEqual({ status: "error", http: 500 });
  });
  describe("handler, paths that need no network", () => {
    const post = (body: unknown, type = "application/json") => new Request("https://smoothsky.net/api/public/beta-request", { method: "POST", headers: { "content-type": type }, body: typeof body === "string" ? body : JSON.stringify(body) });
    const base = { email: "a@b.co", token: "t", discord: "pilot_1" };
    it("fails closed (500) without secrets", async () => {
      vi.stubEnv("TURNSTILE_SECRET_KEY", ""); vi.stubEnv("BETA_IP_PEPPER", "");
      expect((await handleBetaRequest(post(base))).status).toBe(500);
    });
    it("rejects wrong content type, bad JSON and bad fields; honeypot / instant submit get a quiet ok", async () => {
      vi.stubEnv("TURNSTILE_SECRET_KEY", "s"); vi.stubEnv("BETA_IP_PEPPER", "p");
      expect((await handleBetaRequest(post("x", "text/plain"))).status).toBe(415);
      expect((await handleBetaRequest(post("{nope"))).status).toBe(400);
      expect((await handleBetaRequest(post({ email: "bad", token: "t", discord: "pilot_1" }))).status).toBe(400);
      expect((await handleBetaRequest(post("x".repeat(7000)))).status).toBe(413);
      for (const extra of [{ website: "http://spam" }, { elapsedMs: 500 }]) {
        const r = await handleBetaRequest(post({ ...base, ...extra }));
        expect([r.status, await r.json(), r.headers.get("cache-control")]).toEqual([200, { status: "ok" }, "no-store"]);
      }
    });
  });
});
