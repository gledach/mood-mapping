// Local server for Playwright: serves dist/ like Cloudflare does for the demo.
//  • applies dist/_headers (so CSP / frame-ancestors behave as deployed)
//  • /tiles/*.pmtiles go through the real demo Worker code (worker/demo.ts: range reads + hotlink guard), with R2
//    replaced by the local files in public/tiles.
import { createServer } from "node:http";
import { readFileSync, statSync, openSync, readSync, existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { isTileRequest, serveTile } from "../worker/tiles.ts";

const root = new URL("../dist/", import.meta.url).pathname;
const tiles = new URL("../public/tiles/", import.meta.url).pathname;
const port = Number(process.env.PORT ?? 4173);

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".woff": "font/woff", ".pbf": "application/x-protobuf", ".txt": "text/plain; charset=utf-8" };

// parse _headers
const rules = [];
for (const line of readFileSync(join(root, "_headers"), "utf8").split("\n")) {
  if (!line.trim() || line.trim().startsWith("#")) continue;
  if (!/^\s/.test(line)) { rules.push({ pattern: line.trim(), set: [], unset: [] }); continue; }
  const t = line.trim();
  if (t.startsWith("! ")) rules.at(-1).unset.push(t.slice(2).trim().toLowerCase());
  else { const i = t.indexOf(":"); rules.at(-1).set.push([t.slice(0, i).trim(), t.slice(i + 1).trim()]); }
}
const matches = (pattern, path) => pattern === "/*" || (pattern.endsWith("/*") ? path.startsWith(pattern.slice(0, -1)) : pattern === path);
function headerRules(path) {
  const h = new Map();
  for (const r of rules) if (matches(r.pattern, path)) {
    for (const u of r.unset) h.delete(u);
    for (const [k, v] of r.set) h.set(k.toLowerCase(), v);
  }
  return h;
}

const fakeR2 = {
  async get(key, opts = {}) {
    const p = join(tiles, key);
    if (!existsSync(p)) return null;
    const size = statSync(p).size;
    let offset = 0, length = size, ranged = false;
    const r = opts.range;
    if (r) {
      ranged = true;
      if (r.suffix !== undefined) { offset = Math.max(0, size - r.suffix); length = size - offset; }
      else { offset = r.offset ?? 0; length = r.length ?? size - offset; }
    }
    const buf = Buffer.alloc(length);
    const fd = openSync(p, "r");
    readSync(fd, buf, 0, length, offset);
    return { body: buf, size, httpEtag: `"local-${size}"`, range: ranged ? { offset, length } : undefined };
  },
};

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (isTileRequest(url)) {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    const out = await serveTile(new Request(url, { method: req.method, headers }), { TILES: fakeR2 }, url);
    const hs = {};
    out.headers.forEach((v, k) => (hs[k] = v));
    for (const [k, v] of headerRules(url.pathname)) if (!(k in hs)) hs[k] = v;
    res.writeHead(out.status, hs);
    res.end(req.method === "HEAD" ? undefined : Buffer.from(await out.arrayBuffer()));
    return;
  }
  const path = decodeURIComponent(url.pathname);
  let file = normalize(join(root, path));
  if (!file.startsWith(root)) { res.writeHead(403); res.end(); return; }
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  if (!existsSync(file) && existsSync(file + ".html")) file += ".html";
  if (!existsSync(file)) { res.writeHead(404); res.end("Not found"); return; }
  const hs = Object.fromEntries(headerRules(path));
  hs["content-type"] ??= TYPES[extname(file)] ?? "application/octet-stream";
  res.writeHead(200, hs);
  res.end(req.method === "HEAD" ? undefined : readFileSync(file));
}).listen(port, () => console.log(`serve-local on http://localhost:${port}`));
