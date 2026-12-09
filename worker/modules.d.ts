// Binary modules bundled by wrangler: fonts as Data (ArrayBuffer), wasm as CompiledWasm (WebAssembly.Module).
declare module "*.ttf" { const data: ArrayBuffer; export default data; }
declare module "*.wasm" { const mod: WebAssembly.Module; export default mod; }
