// CR-44 one-off batch baker. Run on YOUR computer (not in the game, not in the Worker):
//   bun run scripts/bake-airport-diagrams.ts airports.csv [more.csv …] [--tiers 3-7] [--out out/airport-diagrams] [--concurrency 2]
//        [--delay-ms 600] [--limit 25] [--skip ENVA,CYYR,KOKC] [--user-agent "…"]
// Reads CSV exports of public.airports, asks the continent extract of ovp.dresel.systems first (then the global instances) politely,
// and writes <out>/diagrams/v1/<ICAO>.json in the exact format the Worker keeps in R2. Safe to stop (Ctrl+C) and run again: finished airports are skipped.
// See audits/cr44b-overpass-mirrors-2026-12-12/batch/INSTRUKCJA.md for the upload to R2.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { bakeOne, rowsFromCsv } from "../src/lib/airport-diagram-batch";
import type { AnchorRow } from "../src/lib/airport-diagram-bake";
import { mirrorsFor, queryMirrors } from "../src/lib/overpass-mirrors";
import { parseOverpassReply } from "../src/lib/overpass-reply";

const args = process.argv.slice(2), files: string[] = [], opt: Record<string, string> = {};
for (let i = 0; i < args.length; i++) { const a = args[i]!; if (a.startsWith("--")) opt[a.slice(2)] = args[++i] ?? ""; else files.push(a); }
if (!files.length) { console.error("usage: bun run scripts/bake-airport-diagrams.ts airports.csv [more.csv] [--tiers 3-7] [--out DIR] [--concurrency 2] [--delay-ms 600] [--limit N] [--skip A,B]"); process.exit(2); }

const [t0, t1] = (opt["tiers"] ?? "2-7").split("-").map(Number) as [number, number];
const out = opt["out"] ?? "out/airport-diagrams", dir = join(out, "diagrams", "v1");
const concurrency = Math.max(1, Math.min(3, Number(opt["concurrency"] ?? 2))), delayMs = Math.max(0, Number(opt["delay-ms"] ?? 600)), limit = Number(opt["limit"] ?? 0);
const skip = new Set((opt["skip"] ?? "").split(",").map(s => s.trim().toUpperCase()).filter(Boolean));
const UA = opt["user-agent"] ?? "SmoothSky-diagram-batch/1.0 (one-off bake of airport layouts; https://smoothsky.shilliash.workers.dev)";
mkdirSync(dir, { recursive: true });

const byIcao = new Map<string, AnchorRow>();
for (const f of files) { const { rows, skipped } = rowsFromCsv(readFileSync(f, "utf8"), [t0, t1]); for (const r of rows) byIcao.set(r.icao, r); if (skipped.length) console.warn(`${f}: skipped ${skipped.length} unreadable rows`); }
const todo = [...byIcao.values()].filter(r => !skip.has(r.icao) && !existsSync(join(dir, `${r.icao}.json`))).sort((a, b) => b.size! - a.size! || a.icao.localeCompare(b.icao));
const queue = limit > 0 ? todo.slice(0, limit) : todo;
console.log(`${byIcao.size} airports T${t0}–T${t1} in the CSV, ${todo.length} still to bake${limit ? `, doing ${queue.length}` : ""}; concurrency ${concurrency}, delay ${delayMs} ms`);

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function overpass(query: string, at: { lat: number; lon: number }) {
  const mirrors = opt["overpass-url"] ? [{ url: opt["overpass-url"], regional: false }] : mirrorsFor(at.lat, at.lon); // --overpass-url: your own instance / tests
  return queryMirrors(mirrors, async (url) => {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", "user-agent": UA }, body: `data=${encodeURIComponent(query)}`, signal: AbortSignal.timeout(30_000) });
    return parseOverpassReply(res.status, await res.text());
  });
}

let done = 0, ok = 0, empty = 0, failed = 0, rejected = 0, streak = 0, stop = false;
process.on("SIGINT", () => { stop = true; console.log("\nstopping after the current airports…"); });
const log = (file: string, line: string) => appendFileSync(join(out, file), `${line}\n`);

async function worker() {
  while (!stop) {
    const row = queue.shift();
    if (!row) return;
    let res = await bakeOne(row, overpass);
    for (const wait of [5_000, 20_000, 60_000]) { // all mirrors failed: back off and try this airport again
      if (res.status !== "failed" || stop) break;
      await sleep(wait); res = await bakeOne(row, overpass);
    }
    done++;
    if (res.status === "ok") {
      const file = join(dir, `${res.icao}.json`);
      writeFileSync(`${file}.tmp`, JSON.stringify(res.record)); renameSync(`${file}.tmp`, file); // atomic: a stopped run never leaves half a file
      res.src === "osm" ? ok++ : empty++; streak = 0;
    } else if (res.status === "rejected") { rejected++; log("rejected.txt", `${res.icao}\t${res.reason}`); streak = 0; }
    else { failed++; streak++; log("failed.txt", `${res.icao}\t${res.error.slice(0, 300)}`); }
    if (done % 25 === 0) console.log(`${done}/${done + queue.length} · osm ${ok} · empty ${empty} · rejected ${rejected} · failed ${failed}`);
    if (streak >= 20) { console.warn("20 failures in a row — the Overpass instances look down. Pausing 5 minutes."); streak = 0; await sleep(300_000); }
    await sleep(delayMs);
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
console.log(`finished: osm ${ok} · empty ${empty} · rejected ${rejected} · failed ${failed}. Files: ${dir}${failed ? ` — failed airports are in ${join(out, "failed.txt")}; delete nothing, just run the same command again.` : ""}`);
