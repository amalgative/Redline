import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { offlineManifest } from "../tools/offline-manifest.mjs";

const ROOT = process.cwd();

function decodePngRgba(filePath: string): { width: number; height: number; topLeftAlpha: number } {
  const buf = readFileSync(filePath);
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < sig.length; i++) {
    assert.equal(buf[i], sig[i], `${filePath} is not a valid PNG`);
  }
  let off = 8;
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString("ascii");
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  return { width, height, topLeftAlpha: raw[4] ?? 0 };
}

test("public/manifest.webmanifest has complete Chrome PWA installability fields, file handlers, and shortcuts", () => {
  const raw = readFileSync(join(ROOT, "public/manifest.webmanifest"), "utf8");
  const manifest = JSON.parse(raw) as {
    id?: string;
    name?: string;
    short_name?: string;
    start_url?: string;
    scope?: string;
    display?: string;
    display_override?: string[];
    background_color?: string;
    theme_color?: string;
    launch_handler?: { client_mode?: string[] };
    icons?: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
    file_handlers?: Array<{ action: string; accept: Record<string, string[]> }>;
    shortcuts?: Array<{ name: string; url: string }>;
  };

  assert.equal(manifest.id, "/");
  assert.equal(manifest.name, "Amalgative Redline");
  assert.equal(manifest.short_name, "Redline");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
  assert.ok(manifest.display_override?.includes("standalone"));
  assert.equal(manifest.theme_color, "#c62828");
  assert.equal(manifest.background_color, "#1e1e1e");
  assert.ok(manifest.launch_handler?.client_mode?.includes("focus-existing"));

  const icon192 = manifest.icons?.find((i) => i.src === "/icons/icon-192.png");
  const icon512 = manifest.icons?.find((i) => i.src === "/icons/icon-512.png");
  const maskable512 = manifest.icons?.find((i) => i.src === "/icons/icon-maskable-512.png");
  assert.equal(icon192?.sizes, "192x192");
  assert.equal(icon512?.sizes, "512x512");
  assert.equal(maskable512?.sizes, "512x512");
  assert.equal(maskable512?.purpose, "maskable");

  const exts = (manifest.file_handlers ?? []).flatMap((h) => Object.values(h.accept).flat());
  assert.ok(exts.includes(".pdf"), "manifest declares .pdf file_handlers");
  assert.ok(exts.includes(".png"), "manifest declares image file_handlers");

  const shortcutUrls = (manifest.shortcuts ?? []).map((s) => s.url);
  assert.ok(shortcutUrls.includes("/?action=new-pdf"));
  assert.ok(shortcutUrls.includes("/?action=combine"));
  assert.ok(shortcutUrls.includes("/?action=create-from-files"));

  assert.deepStrictEqual(
    { w: decodePngRgba(join(ROOT, "public/icons/icon-192.png")).width, h: decodePngRgba(join(ROOT, "public/icons/icon-192.png")).height },
    { w: 192, h: 192 },
  );
  assert.deepStrictEqual(
    { w: decodePngRgba(join(ROOT, "public/icons/icon-512.png")).width, h: decodePngRgba(join(ROOT, "public/icons/icon-512.png")).height },
    { w: 512, h: 512 },
  );
  const maskable = decodePngRgba(join(ROOT, "public/icons/icon-maskable-512.png"));
  assert.equal(maskable.width, 512);
  assert.equal(maskable.height, 512);
  assert.equal(maskable.topLeftAlpha, 255, "maskable icon corners must be opaque");
});

test("index.html and public/sw.js configure installability, offline precache, and ignoreVary matching", () => {
  const html = readFileSync(join(ROOT, "index.html"), "utf8");
  assert.ok(html.includes('<link rel="manifest" href="/manifest.webmanifest"'));
  assert.ok(html.includes('<meta name="theme-color" content="#c62828"'));
  assert.ok(html.includes('<link rel="apple-touch-icon" href="/icons/icon-192.png"'));
  assert.ok(html.includes('<meta name="mobile-web-app-capable" content="yes"'));

  const sw = readFileSync(join(ROOT, "public/sw.js"), "utf8");
  assert.ok(sw.includes("ignoreVary: true"), "sw.js uses ignoreVary for crossorigin module offline matching");
  assert.ok(sw.includes("PRECACHE"), "sw.js supports build precache manifest messaging");
  assert.ok(sw.includes("SKIP_WAITING"), "sw.js supports update activation");
  assert.ok(sw.includes('"/sw-manifest.json"'), "sw.js bypasses cache for /sw-manifest.json");
});

test("tools/offline-manifest.mjs emits sw-manifest.json with entry and asset list excluding /sw.js", () => {
  const plugin = offlineManifest();
  const emitted: Array<{ type: string; fileName: string; source: string }> = [];
  const generateBundle = plugin.generateBundle as unknown as (
    this: { emitFile: (asset: { type: string; fileName: string; source: string }) => void },
    options: Record<string, unknown>,
    bundle: Record<string, { type: string; isEntry?: boolean; fileName: string }>,
  ) => void;

  generateBundle.call(
    { emitFile: (asset) => emitted.push(asset) },
    {},
    {
      "assets/index-abc123.js": { type: "chunk", isEntry: true, fileName: "assets/index-abc123.js" },
      "assets/worker-xyz.mjs": { type: "asset", fileName: "assets/worker-xyz.mjs" },
    },
  );

  assert.equal(emitted.length, 1);
  assert.equal(emitted[0]!.fileName, "sw-manifest.json");
  const parsed = JSON.parse(emitted[0]!.source) as { entry: string | null; files: string[] };
  assert.equal(parsed.entry, "/assets/index-abc123.js");
  assert.ok(parsed.files.includes("/assets/index-abc123.js"));
  assert.ok(parsed.files.includes("/assets/worker-xyz.mjs"));
  assert.ok(parsed.files.includes("/manifest.webmanifest"));
  assert.ok(!parsed.files.includes("/sw.js"));
});
