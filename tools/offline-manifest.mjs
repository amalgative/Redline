import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Emits `sw-manifest.json` during production Vite builds listing the entry
 * module and every static + bundled asset so `public/sw.js` can precache
 * lazy chunks (pdf.js worker, fonts, viewers) for reliable offline launches.
 */
/** @returns {import("vite").Plugin} */
export function offlineManifest() {
  return {
    name: "redline-offline-manifest",
    apply: "build",
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle).map((f) => `/${f}`);
      const walk = (dir) =>
        readdirSync(dir).flatMap((n) => {
          const p = join(dir, n);
          return statSync(p).isDirectory() ? walk(p) : [`/${relative("public", p).split("\\").join("/")}`];
        });
      files.push(...walk("public").filter((f) => f !== "/sw.js" && !f.startsWith("/.well-known/")));
      const entry = Object.values(bundle).find((c) => c.type === "chunk" && c.isEntry);
      this.emitFile({
        type: "asset",
        fileName: "sw-manifest.json",
        source: JSON.stringify({
          entry: entry ? `/${entry.fileName}` : null,
          files: Array.from(new Set(files)).filter((f) => f !== "/sw-manifest.json"),
        }),
      });
    },
  };
}
