// CR-87: Nitro (unwasm) turns `import m from "x.wasm?module"` into a compiled WebAssembly.Module on Cloudflare Workers.
declare module "*.wasm?module" {
  const module: WebAssembly.Module;
  export default module;
}
