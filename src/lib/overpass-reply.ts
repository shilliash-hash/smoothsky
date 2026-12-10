// CR-44 — turns an Overpass HTTP reply into elements, or into ONE readable error (shared by the Worker and the browser).
// Public instances answer failures with HTML/XML pages (sometimes with status 200), Cloudflare error pages (521) or JSON with a "remark";
// the old code only said "not valid JSON", which hid the real reason.
import type { OverpassElement } from "./airport-diagram-geo";

/** First readable sentence of an HTML/XML/plain error page. */
export function bodySnippet(text: string, max = 160): string {
  const plain = text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").replace(/ ([:;,.])/g, "$1").trim();
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}
/** A remark means the query ran into a limit: the elements may be partial, so a diagram must not be built from them. */
const BAD_REMARK = /runtime error|timed out|out of memory|too many|rate.?limit|dispatcher|server is probably too busy/i;

export function parseOverpassReply(status: number, text: string): OverpassElement[] {
  const snip = bodySnippet(text);
  if (status < 200 || status >= 300) throw new Error(`HTTP ${status}${snip ? ` — ${snip}` : ""}`);
  let json: { elements?: unknown; remark?: unknown };
  try { json = JSON.parse(text) as typeof json; } catch { throw new Error(`HTTP ${status} but not JSON — ${snip || "empty reply"}`); }
  if (typeof json.remark === "string" && BAD_REMARK.test(json.remark)) throw new Error(`Overpass remark — ${bodySnippet(json.remark)}`);
  if (!Array.isArray(json.elements)) throw new Error("JSON reply without elements");
  return json.elements as OverpassElement[];
}
