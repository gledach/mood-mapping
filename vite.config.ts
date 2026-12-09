import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import { headersFile } from "./scripts/headers";

/** Emits /sw.js with the app shell precache list (entry + app chunk and their static imports and CSS). */
function serviceWorker(): Plugin {
  return {
    name: "mood-mapping-sw",
    apply: "build",
    generateBundle(_opts, bundle) {
      const chunks = Object.values(bundle).filter((b) => b.type === "chunk") as any[];
      const byFile = new Map(chunks.map((c) => [c.fileName, c]));
      const keep = new Set<string>();
      const visit = (file: string) => {
        if (keep.has(file)) return;
        const c = byFile.get(file);
        if (!c) return;
        keep.add(file);
        for (const css of c.viteMetadata?.importedCss ?? []) keep.add(css);
        c.imports.forEach(visit);
      };
      for (const c of chunks) if (c.isEntry || c.name === "app") visit(c.fileName);
      // Latin fonts only; other subsets are cached on use.
      for (const b of Object.values(bundle)) if (b.type === "asset" && /latin-(?!ext)[^/]*\.woff2$/.test(b.fileName)) keep.add(b.fileName);
      const list = ["/", "/manifest.webmanifest", "/icon.svg", ...[...keep].sort().map((f) => "/" + f)];
      const version = createHash("sha256").update(list.join("\n")).digest("hex").slice(0, 12);
      const src = readFileSync(new URL("./sw/sw-template.js", import.meta.url), "utf8")
        .replace("__VERSION__", version)
        .replace("__PRECACHE__", JSON.stringify(list));
      this.emitFile({ type: "asset", fileName: "sw.js", source: src });
    },
  };
}

/** Emits the `_headers` file for static assets (CSP differs between demo and live builds). */
function staticHeaders(live: boolean): Plugin {
  return {
    name: "mood-mapping-headers",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "_headers", source: headersFile(live) });
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [serviceWorker(), staticHeaders(mode === "live")],
  define: { __LIVE__: JSON.stringify(mode === "live") },
  build: { target: "es2022", chunkSizeWarningLimit: 1500, assetsInlineLimit: 0 },
  test: { include: ["tests/unit/**/*.test.ts"], environment: "node" },
}) as any);
