import test from "node:test";
import assert from "node:assert/strict";
import { webSource } from "./fontStore.ts";

/**
 * `spec.md` §62.1 — the web preview's list, through the Local Font Access API.
 * ⚠ The desktop list is filtered in Rust (`src-tauri/src/fonts.rs`); this is the
 * other source, and it must drop the OS's own `.`-families the same way.
 */
test("§62.1: the web preview does not offer the OS's own dot-families", async () => {
  const face = (family: string) => ({ family, postscriptName: family.replace(/\W/g, ""), style: "Regular", blob: async () => new Blob() });
  const w = globalThis as unknown as { window?: unknown };
  const had = w.window;
  const systemFont = { ...face("System Font"), postscriptName: ".SFNS-Regular" };
  w.window = { queryLocalFonts: async () => [face(".SF NS"), face("Helvetica"), systemFont, face(".LastResort"), face("Arial")] };
  try {
    const listed = (await webSource().list()).map((f) => f.family);
    assert.ok(listed.length > 0, "the source listed something");
    assert.deepEqual(listed, ["Helvetica", "Arial"]);
  } finally {
    w.window = had;
  }
});
