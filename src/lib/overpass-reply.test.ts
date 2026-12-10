import { describe, expect, it } from "vitest";
import { bodySnippet, parseOverpassReply } from "./overpass-reply";

describe("parseOverpassReply", () => {
  it("returns the elements of a normal reply (also an empty one)", () => {
    expect(parseOverpassReply(200, JSON.stringify({ elements: [{ type: "node" }] }))).toHaveLength(1);
    expect(parseOverpassReply(200, JSON.stringify({ elements: [], remark: "" }))).toEqual([]);
  });
  it("says what a Cloudflare 521 page or other HTTP error page actually says", () => {
    const page = '<!DOCTYPE html><html><head><title>overpass-api.de | 521: Web server is down</title><style>body{}</style></head><body><h1>Web server is down</h1><p>Error code 521</p></body></html>';
    expect(() => parseOverpassReply(521, page)).toThrow(/^HTTP 521 — overpass-api\.de \| 521: Web server is down Web server is down Error code 521/);
    expect(() => parseOverpassReply(504, "")).toThrow("HTTP 504");
  });
  it("explains XML/HTML error pages that arrive with status 200", () => {
    const xml = '<?xml version="1.0" encoding="UTF-8"?><html><body><p><strong style="color:#FF0000">Error</strong>: runtime error: Query timed out in "query" at line 1 after 13 seconds.</p></body></html>';
    expect(() => parseOverpassReply(200, xml)).toThrow(/HTTP 200 but not JSON — .*Error: runtime error: Query timed out/);
    expect(() => parseOverpassReply(200, "")).toThrow("empty reply");
  });
  it("refuses partial results that carry a limit remark, but not harmless remarks", () => {
    expect(() => parseOverpassReply(200, JSON.stringify({ elements: [{ type: "way" }], remark: "runtime error: Query ran out of memory" }))).toThrow(/Overpass remark/);
    expect(() => parseOverpassReply(200, JSON.stringify({ elements: [], remark: "Dispatcher_Client::request_read_and_idx::rate_limited. Please check /api/status for the quota of your IP address." }))).toThrow(/rate_limited/);
    expect(parseOverpassReply(200, JSON.stringify({ elements: [{ type: "way" }], remark: "ok" }))).toHaveLength(1);
  });
  it("rejects replies without elements", () => { expect(() => parseOverpassReply(200, "{}")).toThrow("without elements"); });
  it("snippets are plain, short and without markup or scripts", () => {
    const s = bodySnippet("<p>a &amp; b</p><script>alert(1)</script>" + "x".repeat(500));
    expect(s.startsWith("a & b")).toBe(true); expect(s).not.toMatch(/alert|<|>/); expect(s.length).toBeLessThanOrEqual(160);
  });
});
