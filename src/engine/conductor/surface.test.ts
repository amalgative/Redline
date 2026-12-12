import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { conductor } from "./conductor.ts";
import { registerConductorActions } from "./actions.ts";
import { PdfJsRenderer } from "../render/PdfJsRenderer.ts";
import { docRegistry } from "../documents/registry.ts";
import { ThumbnailCache } from "../render/ThumbnailCache.ts";
import { useDocumentsStore } from "../../state/documentsStore.ts";
import { usePageModelStore, identityModel } from "../../state/pageModelStore.ts";
import * as pdfjsLib from "pdfjs-dist";
import { workerSrcForTest } from "../render/workerSrcForTest.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * A sweep of the WHOLE action surface against a real document.
 *
 * ⚠ Every action has its own test, and every one passed — but until this file
 * nothing had dispatched them all in one process with a document actually open.
 * That is the gap the HANDOFF keeps describing: "gates prove data survives and
 * types line up; they say nothing about whether a control can be reached."
 * Actions verified one at a time is not the same as the surface working.
 *
 * ⚠ This sentence used to open "Ninety-seven actions verified…". Measured
 * 2026-08-30 from the live registry — `registerConductorActions()` then
 * `conductor.list()` — the number is **131**. It is not restated here on
 * purpose: a count in prose has no reader that can check it, which is exactly
 * how it drifted by 34 unnoticed inside the file whose job is sweeping that
 * surface. `npm run census` takes it whenever anybody needs it.
 *
 * Two things here are checked NOWHERE else:
 *
 *  1. **Every result must survive `JSON.stringify`.** `mcpBridge` relays these
 *     to an external client as JSON. A `Map`, a `Set`, a `Uint8Array` or a
 *     `BigInt` in a return value breaks that client and nothing in the app
 *     would notice — the action works perfectly in-process.
 *  2. **The manifest must survive it too**, for the same reason: it IS the MCP
 *     tool list.
 */

// ⚠ AFTER importing PdfJsRenderer: it sets workerSrc from a `?url` import that
// the test hooks resolve to "" (HANDOFF — this ordering costs an hour).
pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrcForTest();

let registered = false;
function ensure() {
  if (!registered) {
    registerConductorActions();
    registered = true;
  }
}

const DOC_ID = "sweep-doc";
let opened = false;

/** Open the real Bluebeam fixture the way the app does. */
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
    // ⚠ ThumbnailCache takes a RENDER FUNCTION, not a renderer. The probes
    // this session passed the renderer and it happened to run; `npm test`
    // typechecks test files and `npm run typecheck` does not, so only the
    // former catches it (HANDOFF: neither typecheck subsumes the other).
    thumbnails: new ThumbnailCache(async () => new Blob()),
  });
  // ⚠ The app seeds this on open; without it export paths produce a one-page
  // stub (see export.pdf's guard).
  usePageModelStore.getState().setModel(DOC_ID, identityModel(renderer.pageCount()));
  useDocumentsStore.setState({
    documents: [
      {
        id: DOC_ID,
        path: null,
        amedPath: null,
        name: "BB_test.pdf",
        pageCount: renderer.pageCount(),
        currentPage: 0,
        schemaVersion: null,
      },
    ],
    activeDocId: DOC_ID,
  });
  opened = true;
}

/** Actions with no required parameters — the ones a sweep can call safely. */
function noArgReads() {
  return conductor.manifest().filter((t) => {
    const required = (t.inputSchema as { required?: string[] }).required ?? [];
    return t.kind === "read" && required.length === 0;
  });
}

test("⚠ the sweep set is non-empty and covers most reads — a zero-length sweep proves nothing", () => {
  ensure();
  const set = noArgReads();
  const reads = conductor.list().filter((a) => a.kind === "read");
  assert.ok(set.length >= 20, `only ${set.length} sweepable reads`);
  assert.ok(
    set.length >= reads.length / 2,
    `swept ${set.length} of ${reads.length} reads — too thin to be meaningful`,
  );
});

test("⚠ EVERY no-arg read dispatches against a real document without an unhandled throw", { skip: NO_BB }, async () => {
  ensure();
  await openFixture();
  const failures: string[] = [];
  for (const tool of noArgReads()) {
    const res = await conductor.dispatch(tool.name, {});
    // `dispatch` never throws by contract — it returns {ok:false,error}. An
    // error here is still a finding: with a real document open and no required
    // params, a read should succeed.
    if (!res.ok) failures.push(`${tool.name}: ${res.error}`);
  }
  assert.deepEqual(failures, [], `reads failed against an open document:\n  ${failures.join("\n  ")}`);
});

test("⚠ every read's RESULT survives JSON.stringify — mcpBridge relays it as JSON", { skip: NO_BB }, async () => {
  ensure();
  await openFixture();
  const bad: string[] = [];
  for (const tool of noArgReads()) {
    const res = await conductor.dispatch(tool.name, {});
    if (!res.ok) continue;
    let json: string;
    try {
      json = JSON.stringify(res.result);
    } catch (e) {
      bad.push(`${tool.name}: not serializable — ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    if (json === undefined) {
      bad.push(`${tool.name}: stringified to undefined`);
      continue;
    }
    // ⚠ A Map or Set stringifies to `{}` rather than throwing — silently empty
    // on the wire, which is worse than a crash. Catch the common containers.
    const walk = (v: unknown, path: string): void => {
      if (v instanceof Map || v instanceof Set) bad.push(`${tool.name}: ${path} is a ${v.constructor.name}`);
      else if (v instanceof Uint8Array || v instanceof ArrayBuffer) bad.push(`${tool.name}: ${path} is binary`);
      else if (typeof v === "bigint") bad.push(`${tool.name}: ${path} is a BigInt`);
      else if (typeof v === "function") bad.push(`${tool.name}: ${path} is a function`);
      else if (v && typeof v === "object") {
        for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
      }
    };
    walk(res.result, "result");
  }
  assert.deepEqual(bad, [], `results that would break the MCP bridge:\n  ${bad.join("\n  ")}`);
});

test("⚠ the MANIFEST survives JSON.stringify — it IS the MCP tool list", () => {
  ensure();
  const manifest = conductor.manifest();
  const json = JSON.stringify(manifest);
  assert.ok(json && json.length > 1000, "the manifest must serialize to something substantial");
  const back = JSON.parse(json) as typeof manifest;
  assert.equal(back.length, manifest.length, "no tool may be lost in the round trip");
  for (const t of back) {
    assert.ok(t.name && t.title && t.description, `${t.name} lost a field`);
    assert.ok(t.inputSchema && typeof t.inputSchema === "object", `${t.name} lost its schema`);
  }
});

test("⚠ every action's input schema is a usable JSON Schema object", () => {
  ensure();
  const bad: string[] = [];
  for (const t of conductor.manifest()) {
    const s = t.inputSchema as { type?: string; properties?: object; anyOf?: unknown[] };
    // zodToJsonSchema emits `type: "object"` for an object schema. Anything
    // else means a client cannot build a form or validate a call.
    if (s.type !== "object" && !s.anyOf) bad.push(`${t.name}: schema type is ${JSON.stringify(s.type)}`);
  }
  assert.deepEqual(bad, [], `unusable schemas:\n  ${bad.join("\n  ")}`);
});

test("every action name is unique, dotted, and lower-camel after the dot", () => {
  ensure();
  const names = conductor.list().map((a) => a.name);
  assert.equal(new Set(names).size, names.length, "duplicate action name");
  for (const n of names) {
    assert.match(n, /^[a-z]+\.[a-zA-Z]+$/, `${n} is not namespace.action`);
  }
});

test("⚠ RULE 4: every action's description states WHEN to call it, not just what it does", () => {
  ensure();
  // §H1.8 rule 4: "The description is the model's only documentation. Write
  // *when* to call it, not just what it does — trigger conditions measurably
  // improve whether a model reaches for a tool at all."
  //
  // ⚠ 45 of 97 failed this when it was first measured, almost all of them the
  // actions registered before the audit began. Two more were caught only
  // because an unrelated batch test happened to assert it. This makes it
  // structural: a new action without a trigger condition fails here.
  const TRIGGER = /\b(when|whenever|Use this|Call this|Prefer)\b/i;
  const missing = conductor
    .manifest()
    .filter((t) => !TRIGGER.test(t.description))
    .map((t) => t.name);
  assert.deepEqual(
    missing,
    [],
    `these say what they do but never when to call them:\n  ${missing.join("\n  ")}`,
  );
});

test("⚠ no description is too thin to guide a model", () => {
  ensure();
  // A one-line restatement of the action name is not documentation. The bar is
  // deliberately low — it catches placeholders, not terse-but-complete text.
  const thin = conductor
    .manifest()
    .filter((t) => t.description.length < 80)
    .map((t) => `${t.name} (${t.description.length})`);
  assert.deepEqual(thin, [], `descriptions too thin to be the model's only docs: ${thin.join(", ")}`);
});

test("⚠ no description has a run-together sentence from a botched edit", () => {
  ensure();
  // A concatenated multi-literal description can join without a space —
  // "…measured quantity.rectangle needs x,y…" — which is exactly what happened
  // appending trigger conditions to 45 of these in one pass. Lowercase letter
  // immediately after a full stop, excluding decimals and dotted action names.
  // ⚠ Exclude only ACTUAL registered names, never anything shaped like one.
  // The first version masked `\bREAL\.pattern\b` generically — and
  // "quantity.rectangle", the very join this test exists for, matches that
  // shape. It passed while protecting nothing. Suspect the probe.
  const real = conductor.list().map((a) => a.name);
  const bad: string[] = [];
  for (const t of conductor.manifest()) {
    let cleaned = t.description;
    for (const n of real) cleaned = cleaned.split(n).join("X");
    cleaned = cleaned.replace(/\d\.\d/g, "X").replace(/\be\.g\./gi, "X").replace(/\bi\.e\./gi, "X");
    if (/[a-z]\.[a-z]/.test(cleaned)) bad.push(t.name);
  }
  assert.deepEqual(bad, [], `run-together sentences: ${bad.join(", ")}`);
});
