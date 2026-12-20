// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - TanStack devtools (dev-only, first), tanstackStart, viteReact, tailwindcss, tsConfigPaths,
//     nitro (build-only using cloudflare as a default target), VITE_* env injection, @ path alias,
//     React/TanStack dedupe, error logger plugins, and sandbox detection (port/host/strictPort).
// Never set ssr.external or resolve.external: the Worker has no runtime module resolution, so
// the build fails. Never add compression (compressPublicAssets, vite-plugin-compression):
// hosting already compresses at the edge.
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";

export default defineConfig({
  vite: {
    plugins: [
      {
        // CR-87: resvg's compiled wasm must reach Nitro untouched. The Vite SSR step leaves the `*.wasm?module` import in the bundle and Nitro's own
        // unwasm plugin (enabled by default) turns it into a WebAssembly.Module for the Worker. Applies to this one suffix only (not ssr.external).
        name: "smoothsky-wasm-module-passthrough",
        enforce: "pre",
        async resolveId(this: { resolve: (id: string, importer?: string, o?: { skipSelf?: boolean }) => Promise<{ id: string } | null> }, id: string, importer?: string) {
          if (!/\.wasm\?module$/.test(id)) return null;
          const file = await this.resolve(id.replace(/\?module$/, ""), importer, { skipSelf: true });
          return file ? { id: `${file.id}?module`, external: true } : null;
        },
      },
    ],
  },
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
});
