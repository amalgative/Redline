import test from "node:test";
import assert from "node:assert/strict";
import { useFontStore, type SourceFace } from "../../state/fontStore.ts";
import { suggestFamilies } from "./editTextRun.ts";
import type { PageTextRun } from "./pageText.ts";

/** §45.1.3 — which installed families path 2 offers, best first. */

const F = (family: string): SourceFace => ({ family, postScriptName: family, weight: 400, italic: false, handle: null });
const run = (fontName: string) => ({ fontName }) as unknown as PageTextRun;

async function withFaces(names: string[]) {
  useFontStore.getState().setSource({ kind: "desktop", list: async () => names.map(F), file: async () => ({ bytes: new Uint8Array() }) });
  await useFontStore.getState().load();
}

test("⚠ the drawing's OWN family comes first when installed — its full font usually has what the subset lacks", async () => {
  await withFaces(["Liberation Sans", "Arial", "Zapfino"]);
  assert.deepEqual(await suggestFamilies(run("ABCDEF+Arial-BoldMT")), ["Arial", "Liberation Sans"]);
});

test("otherwise the installed lookalikes, in the table's order — and nothing that is not installed", async () => {
  await withFaces(["Liberation Sans", "Zapfino"]);
  assert.deepEqual(await suggestFamilies(run("Helvetica")), ["Liberation Sans"]);
  assert.deepEqual(await suggestFamilies(run("Gotham-Book")), [], "no lookalike known: an empty offer, and the picker opens on a default");
});
