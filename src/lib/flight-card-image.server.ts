// CR-87 — SVG → PNG for the flight card (Cloudflare Worker). resvg-wasm is a compiled module bundled by Nitro (unwasm); fonts come from the
// static assets (public/fonts, ~230 KB) and are cached in the isolate. Imported lazily by flight-card-serve.server.ts, so tests never load wasm.
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import resvgModule from "@resvg/resvg-wasm/index_bg.wasm?module";

const FONT_FILES = ["Inter-Regular.otf", "Inter-SemiBold.otf", "Inter-Bold.otf", "DejaVuSansMono-Bold.ttf"];
let ready: Promise<void> | undefined;
let fonts: Promise<Uint8Array[]> | undefined;

async function loadFonts(load: (file: string) => Promise<Uint8Array>): Promise<Uint8Array[]> {
  fonts ??= Promise.all(FONT_FILES.map(load)).catch((e) => { fonts = undefined; throw e; });
  return fonts;
}

export async function renderCardPng(svg: string, loadFont: (file: string) => Promise<Uint8Array>): Promise<Uint8Array> {
  ready ??= initWasm(resvgModule).catch((e) => { ready = undefined; throw e; });
  const [, fontBuffers] = await Promise.all([ready, loadFonts(loadFont)]);
  const resvg = new Resvg(svg, { font: { fontBuffers, loadSystemFonts: false, defaultFontFamily: "Inter" }, fitTo: { mode: "original" } });
  try { return resvg.render().asPng(); } finally { resvg.free(); }
}
