/**
 * Who a new markup is by — `state/authorStore.ts`. The behaviour, and a census: the
 * fourteen copies of `settings.signature.name || "user"` that decided it before must not
 * grow back, because each copy is a place a Huddle attendee's markup is credited to "user".
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { currentAuthor, setDocumentAuthor } from "./authorStore.ts";
import { useDocumentsStore } from "./documentsStore.ts";
import { useSettingsStore } from "./settingsStore.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("a Huddle-bound document authors as the HUDDLE identity; every other as the signature", () => {
  const sig = useSettingsStore.getState().settings.signature;
  useSettingsStore.setState((s) => ({ settings: { ...s.settings, signature: { ...sig, name: "Lee R" } } }));
  useDocumentsStore.setState({ activeDocId: "d1" });
  assert.equal(currentAuthor(), "Lee R", "the control");
  setDocumentAuthor("d1", "bo@firm.example");
  assert.equal(currentAuthor(), "bo@firm.example", "⚠⚠ a Huddle document's markup was not credited to the attendee");
  assert.equal(currentAuthor("d2"), "Lee R", "⚠ another document took the Huddle identity");
  setDocumentAuthor("d1", null);
  assert.equal(currentAuthor(), "Lee R", "leaving the room did not hand authorship back");
  useSettingsStore.setState((s) => ({ settings: { ...s.settings, signature: { ...sig, name: "" } } }));
  assert.equal(currentAuthor(), "user", "no signature at all still names somebody");
  useSettingsStore.setState((s) => ({ settings: { ...s.settings, signature: sig } }));
});

function sources(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.(ts|tsx)$/.test(n) && !/\.test\.tsx?$/.test(n)) out.push(p);
  }
  return out;
}

test("⚠⚠ no source decides a markup's author by itself — only `currentAuthor()` does", () => {
  /* ⚠ Two files are EXEMPT, each for a stated reason: this module (the one place), and
     `stampVars.ts`, a pure function over settings PASSED IN that fills a stamp's "user"
     text — not a markup's author. */
  const EXEMPT = new Set(["src/state/authorStore.ts", "src/engine/symbols/stampVars.ts"]);
  const files = sources(join(ROOT, "src"));
  assert.ok(files.length > 500, `scanned only ${files.length} files — the census has gone blind`);
  const hits = files
    .map((f) => relative(ROOT, f))
    .filter((f) => !EXEMPT.has(f))
    .filter((f) => /signature\.name\)?\s*\|\|\s*"user"/.test(readFileSync(join(ROOT, f), "utf8")));
  assert.deepEqual(hits, [], "a markup author is decided outside currentAuthor() again");
});
