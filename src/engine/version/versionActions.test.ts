import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { conductor } from "../conductor/conductor.ts";
import { registerConductorActions } from "../conductor/actions.ts";
import { NEVER_AUTO, policyFor } from "../ai/gate.ts";
import { PdfJsRenderer } from "../render/PdfJsRenderer.ts";
import { docRegistry } from "../documents/registry.ts";
import { ThumbnailCache } from "../render/ThumbnailCache.ts";
import { useDocumentsStore } from "../../state/documentsStore.ts";
import { useSceneStore } from "../../state/sceneStore.ts";
import { usePageModelStore, identityModel } from "../../state/pageModelStore.ts";
import { history } from "../commands/history.ts";
import { forgetVersionStore } from "./amedStore.ts";
import type { Markup } from "../scene/markup.ts";
import * as pdfjsLib from "pdfjs-dist";
import { workerSrcForTest } from "../render/workerSrcForTest.ts";
import { fixtureAbsent, BB_TEST, SAMPLE } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * The §H2 conductor actions — §0.3: *"A feature that ships a dialog but no
 * action is half-built."*
 *
 * This drives them against a REAL open document in one process, rather than
 * unit-testing the engine underneath (which `repo.test.ts` already does). The
 * HANDOFF's point stands: the gates say nothing about whether a control can be
 * reached, and four features shipped in one session before anyone noticed none
 * of them were registered.
 */

// ⚠ AFTER importing PdfJsRenderer — it sets workerSrc from a `?url` import that
// the test hooks resolve to "" (HANDOFF: this ordering costs an hour).
pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrcForTest();

const DOC_ID = "version-doc";
const AMED = "/tmp/amalgative-version-actions.amed"; // no Tauri here → in-memory store

let registered = false;
let opened = false;

function ensure() {
  if (!registered) {
    registerConductorActions();
    registered = true;
  }
}

async function openFixture() {
  if (opened) return;
  const bytes = new Uint8Array(readFileSync(BB_TEST));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const renderer = new PdfJsRenderer();
  await renderer.load(ab);
  docRegistry.set(DOC_ID, {
    renderer,
    pdfBytes: ab,
    pages: new Map(),
    pageSizes: new Map(),
    thumbnails: new ThumbnailCache(async () => new Blob()),
  });
  usePageModelStore.getState().setModel(DOC_ID, identityModel(renderer.pageCount()));
  useDocumentsStore.setState({
    documents: [
      {
        id: DOC_ID,
        path: null,
        amedPath: AMED, // a project file, so it HAS a history
        name: "BB_test.pdf",
        pageCount: renderer.pageCount(),
        currentPage: 0,
        schemaVersion: 1,
      },
    ],
    activeDocId: DOC_ID,
  });
  useSceneStore.getState().createScene(DOC_ID);
  opened = true;
}

function rect(id: string, x: number): Markup {
  return {
    id,
    type: "rectangle",
    page: 0,
    layerId: null,
    geo: { box: { x0: x, y0: 0, x1: x + 10, y1: 10 } },
    style: {
      strokeColor: "#ff0000",
      strokeWidth: 1,
      strokeOpacity: 1,
      fillColor: null,
      fillOpacity: 1,
      lineStyle: "solid",
    },
    meta: { author: "dev", created: 1000, subject: "Rectangle" },
  } as unknown as Markup;
}

const ok = async (name: string, params: Record<string, unknown> = {}) => {
  const res = await conductor.dispatch(name, params);
  assert.ok(res.ok, `${name} failed: ${res.ok ? "" : res.error}`);
  return (res as { ok: true; result: Record<string, unknown> }).result;
};

// ── Registration ──────────────────────────────────────────────────────────

test("⚠ the five §H2 actions are REGISTERED — a dialog-only feature is not an MCP tool", () => {
  ensure();
  const names = conductor.list().map((a) => a.name);
  for (const n of ["version.commit", "version.list", "version.diff", "version.checkout", "version.tag"]) {
    assert.ok(names.includes(n), `${n} is not registered`);
  }
});

test("⚠ the kinds: checkout is `mutate`, commit/tag are `effect` — a DIVERGENCE from §H2.6", () => {
  ensure();
  const kind = (n: string) => conductor.list().find((a) => a.name === n)?.kind;
  // §H2.6 lists commit, checkout and tag as `mutate`. Rule 1 is absolute —
  // "mutate routes the command bus" — and ⌘Z does not un-commit a SQLite row.
  // Same call already made for `batch.*` and `legend.*`, same reason.
  assert.equal(kind("version.commit"), "effect");
  assert.equal(kind("version.tag"), "effect");
  // …but a checkout genuinely IS undoable, exactly as §H2.6 says.
  assert.equal(kind("version.checkout"), "mutate");
  assert.equal(kind("version.list"), "read");
  assert.equal(kind("version.diff"), "read");
});

test("⚠ version.publish is NOT registered — its server does not exist in this repo", () => {
  ensure();
  // §H2.6 specs `version.publish` as a diff-upload to the collaboration server.
  // That server is `amalgative_servers` — a different product in a
  // different repo (§H2.1) — and no client for it exists here. Pinned so the
  // absence reads as a decision rather than an oversight.
  assert.ok(!conductor.list().some((a) => a.name === "version.publish"));
});

test("every §H2 action appears in the MCP manifest with an input schema", () => {
  ensure();
  const tools = conductor.manifest().filter((t) => t.name.startsWith("version."));
  assert.equal(tools.length, 5);
  for (const t of tools) assert.ok(t.inputSchema, `${t.name} has no input schema`);
});

test("⚠ rule 4 — every §H2 description says WHEN to call it, not just what it does", () => {
  ensure();
  const TRIGGER = /\bCall this\b|\bwhen the user\b|\boffer it\b/i;
  for (const a of conductor.list().filter((x) => x.name.startsWith("version."))) {
    assert.match(a.description, TRIGGER, `${a.name} never says when to call it`);
  }
});

test("⚠ the two non-undoable actions SAY they are non-undoable", () => {
  ensure();
  const desc = (n: string) => conductor.list().find((a) => a.name === n)?.description ?? "";
  assert.match(desc("version.commit"), /NOT undoable/);
  assert.match(desc("version.tag"), /NOT undoable/);
  assert.match(desc("version.checkout"), /Undoable/);
});

test("⚠ version.checkout is in NEVER_AUTO — it discards every markup on the document", () => {
  ensure();
  assert.ok(NEVER_AUTO.has("version.checkout"));
  // ⚠ Passed the pre-approval set POSITIONALLY. The first version wrapped it in
  // an options object, which type-checked away under `npm run typecheck` (test
  // files are invisible to it) and still PASSED at runtime — the set was simply
  // never consulted, so the assertion held for the wrong reason. `npm test`'s
  // `tsc -p tsconfig.test.json` is what caught it.
  assert.equal(policyFor("version.checkout", new Set(["version.checkout"])), "confirm");
  // A read stays cheap.
  assert.equal(policyFor("version.list"), "auto");
  // …and the pre-approval really does work for something not in NEVER_AUTO.
  assert.equal(policyFor("version.commit"), "confirm");
  assert.equal(policyFor("version.commit", new Set(["version.commit"])), "auto");
});

// ── Driving them against a real open document ─────────────────────────────

test("⚠ version.list ANSWERS on a document with no .amed rather than failing", { skip: NO_BB }, async () => {
  ensure();
  await openFixture();
  useDocumentsStore.getState().updateDocument(DOC_ID, { amedPath: null });
  const res = await ok("version.list");
  assert.equal(res.versioned, false);
  assert.deepEqual(res.commits, []);
  assert.match(String(res.reason), /no \.amed project file/);
  useDocumentsStore.getState().updateDocument(DOC_ID, { amedPath: AMED });
});

test("⚠ version.commit REFUSES on a document with no .amed — it cannot do the thing", { skip: NO_BB }, async () => {
  ensure();
  await openFixture();
  useDocumentsStore.getState().updateDocument(DOC_ID, { amedPath: null });
  const res = await conductor.dispatch("version.commit", { message: "x" });
  assert.equal(res.ok, false);
  assert.match(String(res.ok ? "" : res.error), /no \.amed project file/);
  useDocumentsStore.getState().updateDocument(DOC_ID, { amedPath: AMED });
});

test("⚠⚠ the whole cycle, driven: commit → list → diff → checkout → tag", { skip: NO_BB }, async () => {
  ensure();
  await openFixture();
  forgetVersionStore(AMED);
  useSceneStore.getState().setMarkups(DOC_ID, [rect("m1", 0), rect("m2", 20), rect("m3", 40)]);

  // commit
  const c1 = await ok("version.commit", { message: "as drawn", author: "dev" });
  assert.equal(c1.version, "v0.00.001");
  assert.equal(c1.markups, 3);
  assert.equal(c1.blobsWritten, 3);

  // …edit one markup, commit again: ONE new blob, not three.
  useSceneStore.getState().setMarkups(DOC_ID, [rect("m1", 0), rect("m2", 25), rect("m3", 40)]);
  const c2 = await ok("version.commit", { message: "move m2" });
  assert.equal(c2.version, "v0.00.002");
  assert.equal(c2.blobsWritten, 1, "§H2.6's gate, through the action surface");

  // list
  const listed = await ok("version.list");
  assert.equal(listed.versioned, true);
  assert.equal((listed.commits as unknown[]).length, 2);
  assert.equal(listed.headVersion, "v0.00.002");
  assert.deepEqual((listed.commits as { version: string }[]).map((c) => c.version), [
    "v0.00.001",
    "v0.00.002",
  ]);

  // diff
  const d = await ok("version.diff", { fromHash: c1.hash, toHash: c2.hash });
  assert.deepEqual(d.counts, { added: 0, deleted: 0, modified: 1 });
  assert.equal((d.modified as { before: Markup }[])[0].before.id, "m2");

  // checkout — and it must be UNDOABLE, which is the whole reason it is `mutate`
  const depthBefore = history.entries().length;
  const back = await ok("version.checkout", { hash: c1.hash });
  assert.equal(back.version, "v0.00.001");
  assert.equal(back.markups, 3);
  assert.equal(history.entries().length, depthBefore + 1, "checkout must push an undo entry");
  assert.equal(history.entries()[history.entries().length - 1].label, "Restore version");
  assert.equal(history.entries()[history.entries().length - 1].detail, "v0.00.001");

  const scene = () => useSceneStore.getState().scenes[DOC_ID].markups;
  const m2 = () => scene().find((m) => m.id === "m2") as unknown as { geo: { box: { x0: number } } };
  // ⚠ 20, not 0: commit 1 has m2 at x0=20 and commit 2 moved it to 25. The
  // first version of this assertion used 0, which is m1's x — the probe was
  // wrong, not the checkout.
  assert.equal(m2().geo.box.x0, 20, "restored to commit 1's geometry");

  history.undo();
  assert.equal(m2().geo.box.x0, 25, "⌘Z puts the newer geometry back");
  history.redo();
  assert.equal(m2().geo.box.x0, 20);

  // tag
  const t = await ok("version.tag", { name: "  Issued for Construction  ", hash: c1.hash });
  assert.equal(t.name, "Issued for Construction");
  const listed2 = await ok("version.list");
  assert.deepEqual(listed2.tags, [{ name: "Issued for Construction", commitHash: c1.hash }]);
});

test("⚠ version.checkout REFUSES a commit made against a different base PDF", { skip: NO_BB }, async () => {
  ensure();
  await openFixture();
  forgetVersionStore(AMED);
  useSceneStore.getState().setMarkups(DOC_ID, [rect("m1", 0)]);
  const c = await ok("version.commit", { message: "on this sheet" });

  // Slip-sheet the document: swap its bytes for a genuinely different PDF.
  const rt = docRegistry.get(DOC_ID)!;
  const original = rt.pdfBytes;
  const other = new Uint8Array(readFileSync(SAMPLE));
  rt.pdfBytes = other.buffer.slice(other.byteOffset, other.byteOffset + other.byteLength) as ArrayBuffer;

  const refused = await conductor.dispatch("version.checkout", { hash: c.hash });
  assert.equal(refused.ok, false);
  assert.match(String(refused.ok ? "" : refused.error), /wrong drawing/);
  assert.match(String(refused.ok ? "" : refused.error), /v0\.00\.001/);

  // …and force is the user's override, not ours.
  const forced = await ok("version.checkout", { hash: c.hash, force: true });
  assert.equal(forced.forced, true);

  rt.pdfBytes = original;
});

test("every §H2 result survives JSON.stringify — mcpBridge relays it as JSON", { skip: NO_BB }, async () => {
  ensure();
  await openFixture();
  forgetVersionStore(AMED);
  useSceneStore.getState().setMarkups(DOC_ID, [rect("m1", 0)]);
  const c = await ok("version.commit", { message: "one" });
  for (const [name, params] of [
    ["version.list", {}],
    ["version.diff", { fromHash: c.hash, toHash: c.hash }],
  ] as const) {
    const res = await ok(name, params);
    const json = JSON.stringify(res);
    assert.ok(json !== undefined && json.length > 2, `${name} did not stringify`);
  }
});
