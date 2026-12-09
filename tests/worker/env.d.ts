// Normally produced by `wrangler types`: tells cloudflare:workers which module is the main Worker.
declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import("../../worker/index");
  }
}
