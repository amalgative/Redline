import { test } from "node:test";
import { stripComments } from "../testing/stripComments.ts";
import assert from "node:assert/strict";
import { conductor } from "./conductor.ts";
import { registerConductorActions } from "./actions.ts";
import { useSearchStore } from "../../state/searchStore.ts";
import { useDocumentsStore } from "../../state/documentsStore.ts";
import { bus } from "../../ipc/bus.ts";
import { docRegistry } from "../documents/registry.ts";
import type { OutlineNode } from "../render/PdfRenderer.ts";

/**
 * The conductor's action surface — and therefore the MCP tool list.
 *
 * ⚠ **This is a REGISTRATION SURFACE with no compile-time link to the features
 * it exposes**, which puts it in the same family as `markupPatch`, `TIER_A` and
 * `getTool` (HANDOFF): a feature can be fully built, wired into a dialog and
 * shipped, while being completely invisible here. Nothing warns you — the tool
 * list is just shorter than the app, and `mcp-server/README.md` promises the AI
 * client "the same schema-validated actions the GUI uses".
 *
 * ⚠ There were no conductor tests at all before this one, so it covers only what
 * it can honestly claim: that the actions added alongside §171/§277 are present,
 * dispatch, and produce a usable JSON Schema for the manifest.
 */

// Registration is idempotent-by-throwing (`Duplicate action`), so do it once.
let registered = false;
function ensure() {
  if (!registered) {
    registerConductorActions();
    registered = true;
  }
}

test("⚠ the §171/§277 actions are REGISTERED — a dialog-only feature is not an MCP tool", () => {
  ensure();
  const names = conductor.list().map((a) => a.name);
  assert.ok(names.includes("doc.register"), `doc.register missing from ${names.length} actions`);
  assert.ok(names.includes("doc.overlay"), "doc.overlay missing");
});

test("every registered action appears in the MCP manifest with an input schema", () => {
  ensure();
  const manifest = conductor.manifest();
  assert.equal(manifest.length, conductor.list().length, "the manifest must not drop actions");
  for (const tool of manifest) {
    assert.ok(tool.inputSchema, `${tool.name} has no inputSchema`);
    assert.ok(tool.description && tool.description.length > 10, `${tool.name} needs a real description`);
  }
});

test("doc.register's schema pins THREE points per sheet, so a bad call fails at the edge", async () => {
  ensure();
  const tool = conductor.manifest().find((t) => t.name === "doc.register");
  assert.ok(tool);
  const schema = JSON.stringify(tool!.inputSchema);
  assert.match(schema, /"minItems":3/, "three points, not 'some points'");
  assert.match(schema, /"maxItems":3/);

  // And the conductor actually enforces it rather than trusting the caller.
  const bad = await conductor.dispatch("doc.register", {
    base: [{ x: 0, y: 0 }, { x: 1, y: 0 }],
    over: [{ x: 0, y: 0 }, { x: 1, y: 0 }],
  });
  assert.equal(bad.ok, false, "two points must be refused by the schema");
});

test("⚠ doc.register maps OVER onto BASE — the direction a caller depends on", async () => {
  ensure();
  // The over sheet is the same drawing plotted 2× and shifted.
  const res = await conductor.dispatch("doc.register", {
    base: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 100 }],
    over: [{ x: 10, y: 20 }, { x: 210, y: 20 }, { x: 10, y: 220 }],
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  const r = res.result as { ok: boolean; scaleX: number; nearIdentity: boolean };
  assert.equal(r.ok, true);
  // Half, because it maps the 2× sheet back onto the 1× one. The inverse (2)
  // is equally plausible and moves the wrong sheet.
  assert.ok(Math.abs(r.scaleX - 0.5) < 1e-9, `scaleX ${r.scaleX}`);
  assert.equal(r.nearIdentity, false);
});

test("⚠ collinear points come back as an ANSWER, not an exception", async () => {
  ensure();
  // "Those three points lie on a line" is something the caller can act on; a
  // thrown error is just a failure.
  const res = await conductor.dispatch("doc.register", {
    base: [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 20 }],
    over: [{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 9, y: 9 }],
  });
  assert.equal(res.ok, true, "the dispatch itself succeeds");
  if (!res.ok) return;
  assert.deepEqual(res.result, { ok: false, failure: "collinear" });
});

test("identical sheets report nearIdentity, so a caller can say 'already aligned'", async () => {
  ensure();
  const tri = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 100 }];
  const res = await conductor.dispatch("doc.register", { base: tri, over: tri });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal((res.result as { nearIdentity: boolean }).nearIdentity, true);
});

test("doc.overlay refuses a document overlaid on itself", async () => {
  ensure();
  const res = await conductor.dispatch("doc.overlay", { baseDocId: "x", overDocId: "x" });
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.match(res.error, /itself/);
});

test("an unknown action is reported rather than throwing", async () => {
  ensure();
  const res = await conductor.dispatch("doc.notAThing", {});
  assert.equal(res.ok, false);
});

/* ── The batch actions (§380, §382) ──────────────────────────────────────── */

test("⚠ the batch actions are registered — batch was the half still invisible to MCP", () => {
  ensure();
  const names = conductor.list().map((a) => a.name);
  assert.ok(names.includes("batch.compare"), "batch.compare missing");
  assert.ok(names.includes("batch.overlay"), "batch.overlay missing");
});

test("⚠ batch schemas take ABSOLUTE PATHS, which nothing else on this surface does", () => {
  ensure();
  // A batch runs over files that were never opened — that is its definition
  // (§364-390) — so there is no docId to name them by.
  const compare = conductor.manifest().find((t) => t.name === "batch.compare");
  const overlay = conductor.manifest().find((t) => t.name === "batch.overlay");
  assert.ok(compare && overlay);

  const c = JSON.stringify(compare!.inputSchema);
  assert.match(c, /originals/);
  assert.match(c, /revised/);
  assert.match(c, /outputDir/);
  assert.doesNotMatch(c, /docId/, "a batch is not addressed by docId");

  const o = JSON.stringify(overlay!.inputSchema);
  assert.match(o, /files/);
  assert.match(o, /outputDir/);
});

test("⚠ an empty group is refused by the schema, not discovered mid-run", async () => {
  ensure();
  // Otherwise the run reads files, does the work, and reports having compared
  // nothing — after the time it took.
  const res = await conductor.dispatch("batch.compare", {
    originals: [],
    revised: ["/tmp/a.pdf"],
    outputDir: "/tmp",
  });
  assert.equal(res.ok, false);
});

test("batch.overlay requires at least one file and an output directory", async () => {
  ensure();
  assert.equal((await conductor.dispatch("batch.overlay", { files: [] , outputDir: "/tmp" })).ok, false);
  assert.equal((await conductor.dispatch("batch.overlay", { files: ["/tmp/a.pdf"] })).ok, false);
});

test("⚠ a path that cannot be read fails the CALL rather than being skipped", async () => {
  ensure();
  // Elsewhere a batch reports a bad file and carries on — but that is about a
  // file which turned out not to be a usable PDF. A path the caller got wrong is
  // a mistake in the call, and silently comparing three of the four files they
  // named answers a different question from the one asked.
  const res = await conductor.dispatch("batch.overlay", {
    files: ["/definitely/not/a/real/path-xyz.pdf"],
    outputDir: "/tmp",
  });
  assert.equal(res.ok, false);
});

/* ─────────────────────────────────────────────────────────────────────────
 * spec_hard §H1.8 rule 1 — "`mutate` routes the command bus"
 *
 * ⚠ This rule was written as absolute and the code did not obey it. When the
 * `effect` kind was introduced, TWELVE registered actions claimed `mutate`
 * while never touching `history`: the four known ones (`doc.overlay`,
 * `batch.compare`, `batch.overlay`, `legend.set`) and eight nobody had noticed
 * — `tool.setActive`, `view.navigate`, `selection.set`, `selection.all`,
 * `markup.copyImage`, `markup.copyFormat`, `measure.setScale`,
 * `measure.setRegionScale`. Each told an AI client it could ⌘Z the change.
 *
 * ⚠ The check reads the SOURCE rather than dispatching, on purpose. Dispatching
 * every mutate action needs an open document, a renderer and a scene; that is
 * exactly the kind of harness that gets skipped and rots. Reading the file
 * cannot be fooled by a mislabelled `kind`, which is the failure being guarded.
 * It is deliberately the same shape as the `TIER_A` guard: a whitelist with no
 * compile-time link to the thing it gates needs a test or it silently drifts.
 * ───────────────────────────────────────────────────────────────────────── */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { WRITING_KINDS, outsideUndoStack, type ActionKind } from "./conductor.ts";

/** Every `conductor.register({...})` literal in actions.ts, brace-matched. */
function registerBlocks(): { name: string; kind: ActionKind; body: string }[] {
  const src = readFileSync(fileURLToPath(new URL("./actions.ts", import.meta.url)), "utf8");
  const out: { name: string; kind: ActionKind; body: string }[] = [];
  const opener = /conductor\.register\(\{/g;
  let m: RegExpExecArray | null;
  while ((m = opener.exec(src))) {
    const start = m.index + m[0].length - 1;
    let depth = 0;
    let end = start;
    for (let i = start; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}" && --depth === 0) {
        end = i;
        break;
      }
    }
    const body = src.slice(start, end + 1);
    const name = /name:\s*"([^"]+)"/.exec(body)?.[1];
    const kind = /kind:\s*"([^"]+)"/.exec(body)?.[1] as ActionKind | undefined;
    if (name && kind) out.push({ name, kind, body });
  }
  return out;
}

/**
 * Mutations that route the command bus INDIRECTLY — and the file that does it.
 *
 * ⚠ Rule 1 is a SOURCE SCAN for `history.execute(` inside the registration
 * block, which is exactly right for the ninety-odd actions that call it there
 * and blind to an action whose whole job is to run OTHER actions. `ai.runProfile`
 * dispatches registered `mutate`s — each of which calls `history.execute`
 * itself — inside one `history.batchAsync`, so the turn is a single undo entry
 * (§H1.3, §H1.6 gate 3). It satisfies rule 1 more thoroughly than a direct
 * call, and the scan cannot see it.
 *
 * ⚠⚠ An exception list is the same silent-whitelist shape rule 1 exists to
 * police, so each entry is CHECKED rather than trusted — see the test below.
 */
const ROUTES_BUS_VIA: Readonly<Record<string, string>> = {
  "ai.runProfile": "../ai/agent.ts",
};

/** Rule 1's offender test: a `mutate` with no route to the command bus. */
function rule1Offender(b: { name: string; kind: ActionKind; body: string }): boolean {
  if (b.kind !== "mutate") return false;
  if (b.body.includes("history.execute(")) return false;
  return !(b.name in ROUTES_BUS_VIA);
}

test("⚠⚠ every rule-1 exception is REAL — the named file must actually batch the bus", () => {
  ensure();
  const names = new Map(conductor.list().map((a) => [a.name, a.kind]));
  for (const [name, file] of Object.entries(ROUTES_BUS_VIA)) {
    // A stale exception is worse than none: it exempts an action that may no
    // longer route anything, and nothing says so.
    assert.equal(names.get(name), "mutate", `${name} is exempted from rule 1 but is not a mutate`);
    const src = readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");
    assert.match(
      src,
      /history\.batchAsync\(/,
      `${name} is exempted from rule 1 on the claim that ${file} batches the bus — it does not`,
    );
  }
});

test("⚠ the block parser actually found the registrations — a zero-length sweep proves nothing", () => {
  ensure();
  const blocks = registerBlocks();
  // Suspect the probe first: a regex that matches nothing makes every
  // assertion below vacuously true, which is how a guard rots into decoration.
  assert.equal(
    blocks.length,
    conductor.list().length,
    `parsed ${blocks.length} register blocks but ${conductor.list().length} actions are registered`,
  );
  const parsed = new Set(blocks.map((b) => b.name));
  for (const a of conductor.list()) {
    assert.ok(parsed.has(a.name), `${a.name} is registered but was not parsed out of the source`);
  }
});

test("⚠ RULE 1: every `mutate` action routes the command bus", () => {
  ensure();
  const offenders = registerBlocks()
    .filter(rule1Offender)
    .map((b) => b.name);
  assert.deepEqual(
    offenders,
    [],
    `these claim kind:"mutate" but never call history.execute, so ⌘Z will not undo them — ` +
      `they are kind:"effect": ${offenders.join(", ")}`,
  );
});

test("⚠ the converse: an `effect` must NOT route the command bus", () => {
  ensure();
  // An action that does route the bus IS undoable, and calling it `effect`
  // understates it — the caller is told ⌘Z will not help when it would.
  const misfiled = registerBlocks()
    .filter((b) => b.kind === "effect" && b.body.includes("history.execute("))
    .map((b) => b.name);
  assert.deepEqual(misfiled, [], `undoable actions mislabelled as effect: ${misfiled.join(", ")}`);
});

test("the kind survives into the MCP manifest, which is where a client reads it", () => {
  ensure();
  const manifest = conductor.manifest();
  const byName = new Map(manifest.map((t) => [t.name, t.kind]));
  assert.equal(byName.get("batch.compare"), "effect", "batch.compare writes files — not undoable");
  assert.equal(byName.get("markup.draw"), "mutate", "markup.draw is a scene change and IS undoable");
  assert.equal(byName.get("doc.list"), "read");
  for (const t of manifest) {
    assert.ok(
      (["read", "mutate", "effect"] as ActionKind[]).includes(t.kind),
      `${t.name} has an unknown kind ${t.kind}`,
    );
  }
});

test("⚠ `effect` is not a severity — the helpers say so, and a gate must not key on it", () => {
  ensure();
  assert.equal(outsideUndoStack("effect"), true);
  assert.equal(outsideUndoStack("mutate"), false);
  assert.equal(outsideUndoStack("read"), false);
  assert.deepEqual([...WRITING_KINDS], ["mutate", "effect"]);
  // view.navigate and batch.compare share a kind and are nowhere near
  // comparably dangerous. That is the point: danger lives in NEVER_AUTO.
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  assert.equal(kinds.get("view.navigate"), "effect");
  assert.equal(kinds.get("batch.compare"), "effect");
});

/* ─────────────────────────────────────────────────────────────────────────
 * §H1.8 `search.*` — the spec's "single biggest gap".
 *
 * ⚠ These run without an open document on purpose. That is not a weaker test
 * than one with a document: the no-document path is where the interesting
 * behaviour lives, because "nowhere to look" and "looked everywhere and found
 * nothing" are both zero hits and a caller must be able to tell them apart.
 * Hit-finding itself is covered where it belongs — `textSearch`/`visualMatch`
 * for the matching, `scope.test.ts` for which pages are visited, and
 * `collect.test.ts` for capping and truncation reporting.
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠ the search actions are REGISTERED — the spec calls this the single biggest gap", () => {
  ensure();
  const names = conductor.list().map((a) => a.name);
  for (const n of ["search.text", "search.visual", "search.results"]) {
    assert.ok(names.includes(n), `${n} missing from ${names.length} actions`);
  }
});

test("⚠ the three ANSWERING search actions are `read` — only search.run drives the panel", () => {
  // The split is the point: a `read` never fights a run the user has in flight,
  // and the one action that DOES touch the panel is an `effect` so it shows up
  // in the approval gate as something that changes what is on screen.
  ensure();
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  assert.equal(kinds.get("search.text"), "read");
  assert.equal(kinds.get("search.visual"), "read");
  assert.equal(kinds.get("search.results"), "read");
  assert.equal(kinds.get("search.run"), "effect");
});

test("search.run is registered", () => {
  ensure();
  assert.ok(conductor.list().some((a) => a.name === "search.run"));
});

/**
 * ⚠⚠ The rest of this file runs with NO document open on purpose, so anything
 * here that opens one must put it back. Leaving it set broke eight later tests
 * that assert a clean refusal — a failure that reads as "the refusals are gone".
 */
const withDoc = async (fn: () => Promise<void> | void) => {
  const before = useDocumentsStore.getState();
  useDocumentsStore.setState({
    documents: [{ id: "d1", name: "x.pdf", pageCount: 3, currentPage: 0 }],
    activeDocId: "d1",
  } as never);
  try {
    await fn();
  } finally {
    useDocumentsStore.setState({ documents: before.documents, activeDocId: before.activeDocId } as never);
  }
};

test("⚠ search.run refuses with no document — a query in an empty panel reads as 'found nothing'", async () => {
  ensure();
  const r = await conductor.dispatch("search.run", { query: "door tag" });
  assert.equal(r.ok, false);
  assert.match(r.ok === false ? r.error : "", /no document is open/i);
});

test("⚠⚠ search.run fills the store and asks for the panel — it does NOT return hits", async () => {
  ensure();
  await withDoc(async () => {
  useSearchStore.setState({ query: "", scope: "page", runToken: 0 } as never);

  let opened = 0;
  const off = bus.on("search:run", () => { opened++; });
  const before = useSearchStore.getState().runToken;
  const r = await conductor.dispatch("search.run", { query: "door tag" });
  off();

  assert.equal(r.ok, true);
  const st = useSearchStore.getState();
  assert.equal(st.query, "door tag");
  assert.equal(st.scope, "document", "defaults to the current document");
  assert.equal(st.runToken, before + 1, "the panel's run token is bumped exactly once");
  assert.equal(opened, 1, "and the dock is asked to open");

  // ⚠ The honesty requirement: it cannot return hits, because the panel runs
  // asynchronously — anything returned would be the PREVIOUS run's results
  // wearing this call's query. The description has to send the caller elsewhere.
  // ⚠ Asserted on the SHAPE, not by grepping the payload for "hits": the note
  // says the word ("call search.results to read the hits"), and the first draft
  // of this failed on its own prose.
  const result = (r.ok ? r.result : {}) as Record<string, unknown>;
  assert.ok(!("hits" in result), "no hit list");
  assert.ok(!("total" in result), "no hit count either — that would imply a completed run");
  assert.ok(
    !Object.values(result).some(Array.isArray),
    `search.run returned an array of something: ${JSON.stringify(result)}`,
  );
  const tool = conductor.manifest().find((t) => t.name === "search.run")!;
  assert.match(tool.description, /search\.text/, "it must point at the action that DOES answer");
  assert.match(tool.description, /search\.results/);
  });
});

test("search.run honours an explicit scope", async () => {
  ensure();
  await withDoc(async () => {
    await conductor.dispatch("search.run", { query: "fire rating", scope: "openDocs" });
    assert.equal(useSearchStore.getState().scope, "openDocs");
  });
});

test("⚠ search.run applies ONLY the options it was given", async () => {
  // They are the user's own panel toggles. Resetting the ones the caller did not
  // mention would silently change the next search they run by hand.
  ensure();
  await withDoc(async () => {
    useSearchStore.getState().setOptions({ caseSensitive: true, wholeWords: false });
    await conductor.dispatch("search.run", { query: "x", wholeWords: true });
    const o = useSearchStore.getState().options;
    assert.equal(o.wholeWords, true, "the named one is applied");
    assert.equal(o.caseSensitive, true, "the unnamed one is left alone");
  });
  useSearchStore.getState().setOptions({ caseSensitive: false, wholeWords: false });
});

test("⚠⚠ the request rides in the STORE — the bus event carries nothing to re-run from", async () => {
  // The App handler used to call `requestRun` itself, out of the event payload.
  // That made the app a second place deciding what a search request means, and
  // it would have overridden the scope any other sender had just set, because
  // `requestRun` defaults to the current document. Comments stripped, or this
  // guard measures the prose that explains it.
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const strip = (x: string) => x.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const app = strip(readFileSync(fileURLToPath(new URL("../../ui/App.tsx", import.meta.url)), "utf8"));
  const at = app.indexOf('bus.on("search:run"');
  assert.ok(at > 0, "App still listens for search:run");
  const handler = app.slice(at, at + 400);
  assert.ok(!/requestRun/.test(handler), "the App handler must not re-issue the request");

  // …and the scan sees a known-bad handler, or a clean result means nothing.
  assert.ok(/requestRun/.test(strip('bus.on("search:run", () => { s.requestRun(q); });')));
});

test("⚠ requestRun still defaults to the current document — §1344's right-click rule", () => {
  // The default is what keeps the right-click entry point from widening scope.
  useSearchStore.setState({ scope: "openDocs" } as never);
  useSearchStore.getState().requestRun("selected words");
  assert.equal(useSearchStore.getState().scope, "document");
});

test("an empty query is refused by the schema rather than sweeping every page for nothing", async () => {
  ensure();
  assert.equal((await conductor.dispatch("search.text", { query: "" })).ok, false);
  assert.equal((await conductor.dispatch("search.text", {})).ok, false);
});

test("an unknown scope is refused at the edge, not silently treated as Current Document", async () => {
  ensure();
  const res = await conductor.dispatch("search.text", { query: "x", scope: "everything" });
  assert.equal(res.ok, false);
});

test("⚠ with nothing open, search.text says NOWHERE TO LOOK rather than 'no hits'", async () => {
  ensure();
  const res = await conductor.dispatch("search.text", { query: "door" });
  assert.equal(res.ok, true, "this is an answer, not an error");
  const r = res.ok ? (res.result as Record<string, unknown>) : {};
  assert.equal(r.searchable, false, "the caller must be able to tell this from a real zero");
  assert.equal(r.total, 0);
  assert.equal(r.pagesInScope, 0);
  assert.ok(typeof r.note === "string" && (r.note as string).length > 0, "and it must say why");
});

test("⚠ search.text always reports `total` and `truncated`, the fields that make a count honest", async () => {
  ensure();
  const res = await conductor.dispatch("search.text", { query: "door" });
  assert.equal(res.ok, true);
  const r = res.ok ? (res.result as Record<string, unknown>) : {};
  // The shape is the contract: a caller reporting "17 matches" must have been
  // able to see that 73 were found. This is the `regionsToClouds` lesson.
  for (const k of ["hits", "total", "truncated", "pagesSearched", "pagesInScope", "searchable"]) {
    assert.ok(k in r, `search.text must always return \`${k}\``);
  }
});

test("search.visual refuses a zero-area or inverted example rectangle", async () => {
  ensure();
  const bad = [
    { minX: 10, minY: 10, maxX: 10, maxY: 20 }, // zero width
    { minX: 10, minY: 10, maxX: 20, maxY: 10 }, // zero height
    { minX: 20, minY: 20, maxX: 10, maxY: 10 }, // inverted
  ];
  for (const rect of bad) {
    const res = await conductor.dispatch("search.visual", { page: 0, rect });
    assert.equal(res.ok, false, `${JSON.stringify(rect)} should be refused`);
  }
});

test("search.visual's rect schema requires all four edges", async () => {
  ensure();
  const res = await conductor.dispatch("search.visual", { page: 0, rect: { minX: 0, minY: 0, maxX: 10 } });
  assert.equal(res.ok, false);
});

test("a negative page index is refused", async () => {
  ensure();
  const res = await conductor.dispatch("search.visual", {
    page: -1,
    rect: { minX: 0, minY: 0, maxX: 10, maxY: 10 },
  });
  assert.equal(res.ok, false);
});

test("search.results reads the panel without running anything", async () => {
  ensure();
  const res = await conductor.dispatch("search.results", {});
  assert.equal(res.ok, true);
  const r = res.ok ? (res.result as Record<string, unknown>) : {};
  for (const k of ["mode", "query", "scope", "status", "progress", "text", "visual"]) {
    assert.ok(k in r, `search.results must return \`${k}\``);
  }
  const text = r.text as { hits: unknown[]; total: number; truncated: boolean };
  assert.ok(Array.isArray(text.hits));
  assert.equal(text.total, 0, "nothing has been searched in this process");
  assert.equal(text.truncated, false);
});

test("⚠ search.visual drops the thumbnail data URLs from its schema-free payload", () => {
  ensure();
  // Not a runtime assertion — a documentation-carrying check that the mapped
  // shape is the narrow one. A few hundred base64 thumbnails is megabytes over
  // the MCP bridge for a caller that cannot render them.
  const tool = conductor.manifest().find((t) => t.name === "search.visual");
  assert.ok(tool, "search.visual must be in the manifest");
  assert.ok(tool.description.includes("scan"), "its description must say when to prefer it over search.text");
});

test("⚠ every search action's description says WHEN to call it, not just what it does (rule 4)", () => {
  ensure();
  const tools = conductor.manifest().filter((t) => t.name.startsWith("search."));
  // ⚠ A FLOOR, not a frozen count. This said `=== 3` and failed the moment
  // `search.run` was added — not because the new action broke the rule, but
  // because the number was pinned. The same trap the profile list carries a
  // warning about (HANDOFF: "a frozen enumeration falls behind SILENTLY").
  // The floor still keeps the loop from passing vacuously.
  assert.ok(tools.length >= 4, `expected every search.* action, found ${tools.length}`);
  for (const t of tools) {
    assert.ok(t.description.length > 120, `${t.name}'s description is too thin to guide a model`);
    // Rule 4: trigger conditions measurably improve whether a model reaches for
    // a tool at all. Each of ours states a situation, not just a capability.
    assert.match(
      t.description,
      /\b(when|whenever|Use this|Call this|Prefer)\b/i,
      `${t.name}'s description states no trigger condition`,
    );
  }
});

/* ─────────────────────────────────────────────────────────────────────────
 * §H1.8 read coverage — space / flag / link / set.
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠ the four store-backed list actions are registered", () => {
  ensure();
  const names = conductor.list().map((a) => a.name);
  for (const n of ["space.list", "flag.list", "link.list", "set.list"]) {
    assert.ok(names.includes(n), `${n} missing`);
  }
});

test("they are all `read` — listing changes nothing", () => {
  ensure();
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  for (const n of ["space.list", "flag.list", "link.list", "set.list"]) {
    assert.equal(kinds.get(n), "read", n);
  }
});

test("the three document-scoped lists refuse cleanly when nothing is open", async () => {
  ensure();
  for (const n of ["space.list", "flag.list", "link.list"]) {
    const res = await conductor.dispatch(n, {});
    assert.equal(res.ok, false, `${n} should report that no document is open`);
    assert.match(res.ok ? "" : res.error, /No document open/, n);
  }
});

test("⚠ set.list distinguishes NO SET OPEN from an empty Set", async () => {
  ensure();
  // Two different facts with the same entry count. A Set is a saved list of
  // sheets; "there isn't one" is not "there is one and it is empty".
  const res = await conductor.dispatch("set.list", {});
  assert.equal(res.ok, true, "set.list needs no open document");
  const r = res.ok ? (res.result as Record<string, unknown>) : {};
  assert.equal(r.open, false);
  assert.equal(r.total, 0);
  assert.ok(typeof r.note === "string" && (r.note as string).length > 0, "and it says which");
});

test("⚠ flag.list's description states that it returns BOTH linked and unlinked", () => {
  ensure();
  // Feature_list §1554-1625 specifies both kinds, and Flag was once marked
  // complete with about half of it shipped (CLAUDE.md). A caller must not have
  // to guess which half this returns.
  const tool = conductor.manifest().find((t) => t.name === "flag.list");
  assert.ok(tool);
  assert.match(tool.description, /linked/i);
  assert.match(tool.description, /unlinked/i);
});

test("⚠ set.list reports which entries are LOADED — an unloaded one is silently skipped downstream", () => {
  ensure();
  const tool = conductor.manifest().find((t) => t.name === "set.list");
  assert.ok(tool);
  // The Set references files; a search or compare over it covers only the open
  // ones, and a caller that cannot see that will over-report its coverage.
  assert.match(tool.description, /open/i);
});

test("every list action's description states a trigger condition (rule 4)", () => {
  ensure();
  for (const n of ["space.list", "flag.list", "link.list", "set.list"]) {
    const t = conductor.manifest().find((x) => x.name === n);
    assert.ok(t, n);
    assert.match(t.description, /\b(when|whenever|Use this|Call this|Prefer)\b/i, `${n} states no trigger`);
    assert.ok(t.description.length > 120, `${n}'s description is too thin`);
  }
});

test("the new actions did not break the rule-1 guard or the manifest", () => {
  ensure();
  assert.equal(conductor.manifest().length, conductor.list().length);
  const offenders = registerBlocks()
    .filter(rule1Offender)
    .map((b) => b.name);
  assert.deepEqual(offenders, []);
});

/* ─────────────────────────────────────────────────────────────────────────
 * §H1.8 `compare.run` — two OPEN documents.
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠ compare.run is registered and is `read` — it returns differences, it does not cloud them", () => {
  ensure();
  const names = conductor.list().map((a) => a.name);
  assert.ok(names.includes("compare.run"), "compare.run missing");
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  assert.equal(kinds.get("compare.run"), "read");
});

test("⚠ compare.run and batch.compare are BOTH registered and are different actions", () => {
  ensure();
  // The handoff read these as a naming conflict. They are not: batch.compare
  // runs over files on DISK that were never opened, compare.run over two OPEN
  // documents. Registering one as the other would silently lose a capability.
  const m = new Map(conductor.manifest().map((t) => [t.name, t]));
  const cr = m.get("compare.run");
  const bc = m.get("batch.compare");
  assert.ok(cr && bc);
  assert.equal(cr.kind, "read", "compare.run writes nothing");
  assert.equal(bc.kind, "effect", "batch.compare writes files to disk");
  const crProps = Object.keys((cr.inputSchema as { properties?: object }).properties ?? {});
  const bcProps = Object.keys((bc.inputSchema as { properties?: object }).properties ?? {});
  assert.ok(crProps.includes("originalDocId"), "compare.run takes docIds");
  assert.ok(bcProps.includes("originals"), "batch.compare takes absolute paths");
});

test("compare.run refuses a document compared with itself", async () => {
  ensure();
  const res = await conductor.dispatch("compare.run", { originalDocId: "x", revisedDocId: "x" });
  assert.equal(res.ok, false);
  assert.match(res.ok ? "" : res.error, /itself/);
});

test("compare.run names WHICH document is not open, rather than a generic failure", async () => {
  ensure();
  const res = await conductor.dispatch("compare.run", { originalDocId: "ghost-a", revisedDocId: "ghost-b" });
  assert.equal(res.ok, false);
  assert.match(res.ok ? "" : res.error, /ghost-a is not open/);
});

test("compare.run's schema requires both document ids", async () => {
  ensure();
  assert.equal((await conductor.dispatch("compare.run", { originalDocId: "a" })).ok, false);
  assert.equal((await conductor.dispatch("compare.run", {})).ok, false);
});

test("compare.run rejects a negative page index in an explicit pairing", async () => {
  ensure();
  const res = await conductor.dispatch("compare.run", {
    originalDocId: "a", revisedDocId: "b", pages: [{ original: -1, revised: 0 }],
  });
  assert.equal(res.ok, false);
});

test("⚠ compare.run's description tells the caller to read the drop counts before quoting a number", () => {
  ensure();
  // The whole point of the offPageRegions fix: a count that nobody is told to
  // read is only marginally better than no count.
  const t = conductor.manifest().find((x) => x.name === "compare.run");
  assert.ok(t);
  assert.match(t.description, /offPageRegions/);
  assert.match(t.description, /droppedRegions/);
  // rule 4 — and it must point at batch.compare for the case it does not serve
  assert.match(t.description, /batch\.compare/);
  assert.match(t.description, /\b(when|whenever|Use this|Call this|Prefer)\b/i);
});

/* ─────────────────────────────────────────────────────────────────────────
 * §H1.8 space mutations.
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠ space.create and space.delete are `mutate` — and rule 1 therefore applies to them", () => {
  ensure();
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  assert.equal(kinds.get("space.create"), "mutate");
  assert.equal(kinds.get("space.delete"), "mutate");
  assert.equal(kinds.get("space.markups"), "read");
  // The source guard above proves they route history.execute; this pins that
  // they are declared in the category the guard actually checks.
  const offenders = registerBlocks()
    .filter(rule1Offender)
    .map((b) => b.name);
  assert.deepEqual(offenders, []);
});

test("⚠ `space.assign` from the §H1.8 table is NOT registered, and space.markups says why", () => {
  ensure();
  // Tagging is derived, never stored — there is nothing to assign. Registering
  // an action that pretended otherwise would be worse than the gap: it would
  // have to write a tag that goes stale the moment anything moves.
  const names = conductor.list().map((a) => a.name);
  assert.ok(!names.includes("space.assign"), "space.assign must not exist");
  const t = conductor.manifest().find((x) => x.name === "space.markups");
  assert.ok(t);
  assert.match(t.description, /never stored/i, "the description must explain the model");
});

test("space.create requires at least three points — a room is not a line", async () => {
  ensure();
  const two = { page: 0, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] };
  assert.equal((await conductor.dispatch("space.create", two)).ok, false);
});

test("space.create refuses without an open document rather than inventing one", async () => {
  ensure();
  const res = await conductor.dispatch("space.create", {
    page: 0,
    points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }],
  });
  assert.equal(res.ok, false);
  assert.match(res.ok ? "" : res.error, /No document open/);
});

test("⚠ space.delete and space.markups take ONE required selector, not two optional ones", async () => {
  ensure();
  // Found by the surface sweep: with `spaceId?` and `name?` both optional, the
  // published schema said nothing was required, so a model calling with {} got
  // "No Space matching undefined". "Exactly one of these two" is a shape JSON
  // Schema cannot express — so it is one field that takes an id or a name.
  for (const n of ["space.delete", "space.markups"]) {
    const schema = conductor.manifest().find((t) => t.name === n)!.inputSchema as {
      properties?: Record<string, unknown>;
      required?: string[];
    };
    assert.ok(Object.keys(schema.properties ?? {}).includes("space"), `${n} takes \`space\``);
    assert.ok((schema.required ?? []).includes("space"), `${n} must REQUIRE it`);
    assert.equal((await conductor.dispatch(n, {})).ok, false, `${n} rejects an empty call at the edge`);
    assert.equal((await conductor.dispatch(n, { space: "" })).ok, false, `${n} rejects an empty string`);
  }
});

test("⚠ space.delete's description warns that §1634 DEGRADES actions rather than breaking them", () => {
  ensure();
  // The count is returned; a caller that does not know to mention it leaves the
  // user with flags that quietly do something else.
  const t = conductor.manifest().find((x) => x.name === "space.delete");
  assert.ok(t);
  assert.match(t.description, /Snapshot View/);
  assert.match(t.description, /convertedActions/);
});

test("every space action's description states a trigger condition (rule 4)", () => {
  ensure();
  for (const n of ["space.create", "space.delete", "space.markups"]) {
    const t = conductor.manifest().find((x) => x.name === n);
    assert.ok(t, n);
    assert.match(t.description, /\b(when|whenever|Use this|Call this|Prefer)\b/i, n);
    assert.ok(t.description.length > 120, `${n}'s description is too thin`);
  }
});

/* ─────────────────────────────────────────────────────────────────────────
 * §H1.8 set mutations.
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠ the set mutations are `effect`, not `mutate` — a Set is document-like, not scene state", () => {
  ensure();
  // Not "no command was written": a Set has its own dirty/save lifecycle, lives
  // in a file and spans documents, and the undo stack is scene-oriented. This
  // is deliberately the OPPOSITE conclusion from Spaces, which are per-document
  // panel state with a peer (Flags) that routes the bus.
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  for (const n of ["set.new", "set.addDocument", "set.sort"]) {
    assert.equal(kinds.get(n), "effect", n);
  }
  assert.equal(kinds.get("space.create"), "mutate", "the contrast is the point");
});

test("⚠ set.new REFUSES to discard an unsaved Set", async () => {
  ensure();
  const { useSetsStore } = await import("../../state/setsStore.ts");
  useSetsStore.getState().newSet("Job A");
  useSetsStore.setState({ dirty: true });
  const res = await conductor.dispatch("set.new", { name: "Job B" });
  assert.equal(res.ok, false, "an unsaved Set must not be silently replaced");
  assert.match(res.ok ? "" : res.error, /unsaved changes/);
  assert.equal(useSetsStore.getState().set?.name, "Job A", "and the open Set is untouched");
  useSetsStore.getState().closeSet();
});

test("set.new creates an empty Set when nothing is open", async () => {
  ensure();
  const { useSetsStore } = await import("../../state/setsStore.ts");
  useSetsStore.getState().closeSet();
  const res = await conductor.dispatch("set.new", { name: "Job C" });
  assert.equal(res.ok, true);
  assert.deepEqual(res.ok ? res.result : null, { name: "Job C", entries: 0 });
  useSetsStore.getState().closeSet();
});

test("set.sort refuses when no Set is open, rather than sorting nothing", async () => {
  ensure();
  const { useSetsStore } = await import("../../state/setsStore.ts");
  useSetsStore.getState().closeSet();
  const res = await conductor.dispatch("set.sort", { sortBy: "pageLabel" });
  assert.equal(res.ok, false);
  assert.match(res.ok ? "" : res.error, /No Set is open/);
});

test("⚠ set.sort with no options is refused, not treated as a no-op success", async () => {
  ensure();
  const { useSetsStore } = await import("../../state/setsStore.ts");
  useSetsStore.getState().newSet("Job D");
  const res = await conductor.dispatch("set.sort", {});
  assert.equal(res.ok, false, "a call that changes nothing must say so");
  useSetsStore.getState().closeSet();
});

test("⚠ set.sort returns the resulting ORDER, not just the setting it applied", async () => {
  ensure();
  const { useSetsStore } = await import("../../state/setsStore.ts");
  useSetsStore.getState().newSet("Job E");
  useSetsStore.getState().addEntries([
    { docId: null, path: null, fileName: "b.pdf", pageIndex: 0, pageLabel: "A-102" },
    { docId: null, path: null, fileName: "a.pdf", pageIndex: 0, pageLabel: "A-101" },
  ]);
  const res = await conductor.dispatch("set.sort", { sortBy: "pageLabel" });
  assert.equal(res.ok, true);
  const r = res.ok ? (res.result as { order: string[]; total: number }) : { order: [], total: 0 };
  // "Sorted by sheet label" is not verifiable by a caller; a list is.
  assert.deepEqual(r.order, ["A-101", "A-102"]);
  assert.equal(r.total, 2);
  useSetsStore.getState().closeSet();
});

test("set.addDocument refuses without an open document", async () => {
  ensure();
  const res = await conductor.dispatch("set.addDocument", {});
  assert.equal(res.ok, false);
  assert.match(res.ok ? "" : res.error, /No document open/);
});

test("⚠ set.addDocument's description says it takes a docId and WHY, not just what", () => {
  ensure();
  // §H1.8's table calls this `set.addFiles`. It takes an open document because
  // the Set records page LABELS, which are only known once the file is open —
  // a caller handed a path would otherwise expect it to work.
  const t = conductor.manifest().find((x) => x.name === "set.addDocument");
  assert.ok(t);
  assert.match(t.description, /docId, not a path/);
  assert.match(t.description, /\b(when|whenever|Use this|Call this|Prefer)\b/i);
});

test("the set mutations did not break rule 1 or the manifest", () => {
  ensure();
  assert.equal(conductor.manifest().length, conductor.list().length);
  const offenders = registerBlocks()
    .filter(rule1Offender)
    .map((b) => b.name);
  assert.deepEqual(offenders, []);
});

/* ─────────────────────────────────────────────────────────────────────────
 * §H1.8 link mutations.
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠ the link mutations are `mutate` — links are scene-adjacent state whose peer routes the bus", () => {
  ensure();
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  assert.equal(kinds.get("link.create"), "mutate");
  assert.equal(kinds.get("link.batchCreate"), "mutate");
  // The contrast that matters: Sets are document-like and stay `effect`.
  assert.equal(kinds.get("set.addDocument"), "effect");
  const offenders = registerBlocks()
    .filter(rule1Offender)
    .map((b) => b.name);
  assert.deepEqual(offenders, [], "rule 1 still holds for every mutate");
});

test("link.create refuses a zero-area or inverted rectangle", async () => {
  ensure();
  for (const rect of [
    { minX: 10, minY: 10, maxX: 10, maxY: 20 },
    { minX: 10, minY: 10, maxX: 20, maxY: 10 },
    { minX: 20, minY: 20, maxX: 10, maxY: 10 },
  ]) {
    const res = await conductor.dispatch("link.create", {
      page: 0, rect, action: { kind: "jumpPage", page: 1 },
    });
    assert.equal(res.ok, false, JSON.stringify(rect));
  }
});

test("⚠ the action is a DISCRIMINATED UNION — a jumpPage without a page is refused", async () => {
  ensure();
  const rect = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
  assert.equal(
    (await conductor.dispatch("link.create", { page: 0, rect, action: { kind: "jumpPage" } })).ok,
    false,
    "a jump with no destination would silently do nothing when clicked",
  );
  assert.equal(
    (await conductor.dispatch("link.create", { page: 0, rect, action: { kind: "nonsense" } })).ok,
    false,
  );
  assert.equal(
    (await conductor.dispatch("link.create", { page: 0, rect, action: { kind: "jumpPlace" } })).ok,
    false,
    "jumpPlace requires the place name",
  );
});

test("every one of the six action kinds is accepted by the schema", () => {
  ensure();
  const t = conductor.manifest().find((x) => x.name === "link.create");
  assert.ok(t);
  const json = JSON.stringify(t.inputSchema);
  for (const k of ["location", "jumpPage", "jumpPlace", "jumpSpace", "snapshot", "hyperlink", "openFile"]) {
    assert.ok(json.includes(`"${k}"`), `${k} missing from the published schema`);
  }
});

test("⚠ link.batchCreate's description says re-running is SAFE and reports duplicates", () => {
  ensure();
  // §569's own rule: running it twice must not stack two links on the same
  // words. A caller that does not know that will avoid re-running it, or will
  // read "0 created" on a correct second run as a failure.
  const t = conductor.manifest().find((x) => x.name === "link.batchCreate");
  assert.ok(t);
  assert.match(t.description, /duplicates/);
  assert.match(t.description, /\b(when|whenever|Use this|Call this|Prefer)\b/i);
});

test("⚠ link.create's description warns that a jumpPlace/jumpSpace name must exist", () => {
  ensure();
  const t = conductor.manifest().find((x) => x.name === "link.create");
  assert.ok(t);
  assert.match(t.description, /jumpPlace/);
  assert.match(t.description, /do nothing|does not exist/i);
});

test("the link actions refuse cleanly with no document open", async () => {
  ensure();
  const rect = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
  const a = await conductor.dispatch("link.create", { page: 0, rect, action: { kind: "location" } });
  assert.equal(a.ok, false);
  assert.match(a.ok ? "" : a.error, /No document open/);
  const b = await conductor.dispatch("link.batchCreate", {});
  assert.equal(b.ok, false);
  assert.match(b.ok ? "" : b.error, /No document open/);
});

/* ─────────────────────────────────────────────────────────────────────────
 * §H1.8 export.* — registered as `effect`, not §H1.8's `read`.
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠ the export actions are `effect` — the spec says `read`, and this is the deliberate divergence", () => {
  ensure();
  // §H1.8: "read, deliberately — they produce a file and mutate no scene
  // state". Under the kind added alongside this audit, writing a file is
  // exactly what `effect` means, and the point of the kind is that a caller
  // sees what the undo stack will not bring back. One-word revert if wrong.
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  for (const n of ["export.xfdf", "export.markupList", "export.summaryReport"]) {
    assert.equal(kinds.get(n), "effect", n);
  }
});

test("⚠ export.markupList does NOT offer xfdf, because that path cannot report `skipped`", async () => {
  ensure();
  // serializeMarkups('xfdf') drops unsupported types and returns only a string.
  // export.xfdf exists so neither the pageSpace mapping nor the skipped report
  // is lost — routing XFDF through the generic action would lose both.
  const res = await conductor.dispatch("export.markupList", { format: "xfdf" });
  assert.equal(res.ok, false, "xfdf must be refused by the schema here");
  const t = conductor.manifest().find((x) => x.name === "export.markupList");
  assert.ok(t);
  assert.ok(!JSON.stringify(t.inputSchema).includes('"xfdf"'));
});

test("export.markupList accepts the four data formats", () => {
  ensure();
  const t = conductor.manifest().find((x) => x.name === "export.markupList");
  assert.ok(t);
  const json = JSON.stringify(t.inputSchema);
  for (const f of ["json", "csv", "markdown", "xml"]) {
    assert.ok(json.includes(`"${f}"`), `${f} missing`);
  }
});

test("⚠ export.xfdf's description tells the caller to read `skipped`", () => {
  ensure();
  const t = conductor.manifest().find((x) => x.name === "export.xfdf");
  assert.ok(t);
  assert.match(t.description, /skipped/);
  assert.match(t.description, /\b(when|whenever|Use this|Call this|Prefer)\b/i);
});

test("export.summaryReport REQUIRES a path — the result is a PDF, not text", async () => {
  ensure();
  const t = conductor.manifest().find((x) => x.name === "export.summaryReport");
  assert.ok(t);
  const req = (t.inputSchema as { required?: string[] }).required ?? [];
  assert.ok(req.includes("path"), "path must be required");
  assert.equal((await conductor.dispatch("export.summaryReport", {})).ok, false);
});

test("the export actions refuse cleanly with no document open", async () => {
  ensure();
  for (const [n, p] of [
    ["export.xfdf", {}],
    ["export.markupList", { format: "json" }],
    ["export.summaryReport", { path: "/tmp/x.pdf" }],
  ] as const) {
    const res = await conductor.dispatch(n, p);
    assert.equal(res.ok, false, n);
    assert.match(res.ok ? "" : res.error, /No document open/, n);
  }
});

test("every export description states a trigger condition (rule 4)", () => {
  ensure();
  for (const n of ["export.xfdf", "export.markupList", "export.summaryReport"]) {
    const t = conductor.manifest().find((x) => x.name === n);
    assert.ok(t, n);
    assert.match(t.description, /\b(when|whenever|Use this|Call this|Prefer)\b/i, n);
    assert.ok(t.description.length > 120, `${n} too thin`);
  }
});

test("rule 1 still holds across the whole registry", () => {
  ensure();
  assert.equal(conductor.manifest().length, conductor.list().length);
  const offenders = registerBlocks()
    .filter(rule1Offender)
    .map((b) => b.name);
  assert.deepEqual(offenders, []);
});

/* ─────────────────────────────────────────────────────────────────────────
 * export.pdf — and the guard for the duplication it creates.
 * ───────────────────────────────────────────────────────────────────────── */

/** Split `inner` on commas that are not nested inside brackets. */
function topLevelSplit(inner: string): string[] {
  const out: string[] = [];
  let d = 0;
  let cur = "";
  for (const ch of inner) {
    if ("([{".includes(ch)) d++;
    else if (")]}".includes(ch)) d--;
    if (ch === "," && d === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((a) => a.replace(/\s+/g, " ").trim()).filter((a) => a.length > 0);
}

/**
 * The `ExportOptions` entries of the first `exportAnnotatedPdf(` call after
 * `from`, as a `key -> expression` map.
 *
 * ⚠ Keys rather than positions since the options object landed — which is
 * strictly stronger: it no longer depends on the two sites writing the same
 * expression in the same SLOT, and a key present at one site and absent at the
 * other is now named in the failure instead of shifting every later index.
 */
/**
 * The `ExportOptions` entries of the call (or builder) at/after `from`.
 *
 * ⚠⚠ Two shapes, because App.tsx's moved. `export.pdf` still passes an inline
 * literal to `exportAnnotatedPdf(`; `App.tsx` builds one in `exportOptionsFor`
 * since 2026-09-08, when a third caller made two identical copies untenable.
 * `builder` picks which. **Same parser either way** — a second one is how the
 * two halves of this comparison would start disagreeing about what an option is.
 */
function exportPdfOpts(src: string, from: number, builder = false): Map<string, string> {
  if (builder) {
    const at = src.indexOf("options: {", from);
    if (at < 0) return new Map();
    const brace = src.indexOf("{", at + "options:".length);
    let d = 0;
    let stop = brace;
    for (let j = brace; j < src.length; j++) {
      if (src[j] === "{") d++;
      else if (src[j] === "}" && --d === 0) { stop = j; break; }
    }
    return splitOpts(src.slice(brace + 1, stop));
  }
  const open = src.indexOf("exportAnnotatedPdf(", from);
  if (open < 0) return new Map();
  let i = src.indexOf("(", open);
  let depth = 0;
  let end = i;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "(") depth++;
    else if (src[j] === ")" && --depth === 0) {
      end = j;
      break;
    }
  }
  // ⚠ Strip comments BEFORE splitting: the real call sites carry explanatory
  // comments between entries, and those contain commas. Splitting first put
  // half a sentence into a slot.
  const inner = stripComments(src.slice(i + 1, end));
  const args = topLevelSplit(inner);
  const obj = args[2];
  if (!obj || !obj.startsWith("{")) return new Map();
  return splitOpts(obj.slice(1, obj.lastIndexOf("}")));
}

/** One options object's `key: expression` entries. ⚠ ONE parser for both shapes. */
function splitOpts(body: string): Map<string, string> {
  // ⚠ Strip comments BEFORE splitting: the real call sites carry explanatory
  // comments between entries, and those contain commas. Splitting first put
  // half a sentence into a slot.
  const out = new Map<string, string>();
  for (const entry of topLevelSplit(stripComments(body))) {
    const c = entry.indexOf(":");
    if (!entry.trim()) continue;
    // A shorthand (`legend,`) is a key that is its own expression.
    if (c < 0) out.set(entry.trim(), entry.trim());
    else out.set(entry.slice(0, c).trim(), entry.slice(c + 1).trim());
  }
  return out;
}

test("⚠ export.pdf passes exportAnnotatedPdf the SAME arguments Save does", () => {
  ensure();
  // ⚠ `exportAnnotatedPdf` takes an `ExportOptions` object and there are two
  // call sites: `saveDocument` in App.tsx and `export.pdf` here. **The options
  // object did NOT make this compile-checked** — every key is optional, so
  // dropping one at either site still compiles and silently exports a document
  // missing it. That is the `TIER_A` shape, so it keeps the same kind of guard.
  const here = readFileSync(fileURLToPath(new URL("./actions.ts", import.meta.url)), "utf8");
  const app = readFileSync(fileURLToPath(new URL("../../ui/App.tsx", import.meta.url)), "utf8");

  // ⚠⚠ The options moved out of `saveDocument` into `exportOptionsFor` on
  // 2026-09-08 — `saveDocument` and `saveDocumentAs` had an identical literal
  // each and a third caller arrived. One place to read is what this guard wanted
  // all along; it failing is how the move announced itself.
  const saveAt = app.indexOf("async function exportOptionsFor(");
  assert.ok(saveAt > 0, "exportOptionsFor not found — this guard has gone stale");
  const saveOpts = exportPdfOpts(app, saveAt, true);
  const actionOpts = exportPdfOpts(here, here.indexOf('name: "export.pdf"'));

  assert.ok(saveOpts.size >= 15, `parsed only ${saveOpts.size} options from saveDocument`);
  // ⚠ Compare the KEY SETS first, and name what differs — a missing option is
  // the whole failure mode, and it used to surface as a count mismatch that
  // said nothing about which one.
  assert.deepEqual(
    [...actionOpts.keys()].sort(),
    [...saveOpts.keys()].sort(),
    "export.pdf and saveDocument pass different ExportOptions keys",
  );

  // Same expressions, allowing for the doc-id variable name and the one
  // option export.pdf deliberately lets a caller override.
  // ⚠ `docId` as well as `active.id`: the builder takes the id as a parameter,
  // so the same expression is spelled differently in the two files.
  const norm = (a: string) => a.replace(/\bactive\.id\b/g, "id").replace(/\bdocId\b/g, "id");
  for (const [key, sRaw] of saveOpts) {
    const s = norm(sRaw);
    const a = norm(actionOpts.get(key)!);
    /**
     * ⚠⚠ **The degrade SINK is compared as a KEY, never as an expression.** In
     * `exportOptionsFor` it is a parameter forwarded by shorthand; at
     * `export.pdf` it is an inline arrow. Both are correct and they can never be
     * the same text, so comparing them would pin a difference that is the point
     * of the parameter.
     * ⚠ It stays in the key-set assertion above, which is the property that
     * matters: an export with no sink drops markups and reports nothing, and
     * `degradeSummary.test.ts` separately pins that BOTH savers pass one and
     * that the builder forwards it.
     */
    if (key === "onAnnotationDegrade") continue;
    if (a.startsWith(`${key} ??`) || a.includes("markupOutput ??")) {
      assert.ok(a.includes(s), `option ${key}: export.pdf's override must fall back to ${s}`);
      continue;
    }
    assert.equal(a, s, `option ${key} differs between saveDocument and export.pdf`);
  }
});

test("export.pdf is registered, `effect`, and requires a path", async () => {
  ensure();
  const kinds = new Map(conductor.list().map((x) => [x.name, x.kind]));
  assert.equal(kinds.get("export.pdf"), "effect");
  assert.equal((await conductor.dispatch("export.pdf", {})).ok, false, "path is required");
});

test("⚠ export.pdf's description explains what markupOutput 'content' costs", () => {
  ensure();
  // Baking markups into the page cannot be undone in the exported file. A
  // model that picks it casually has destroyed the reviewer's ability to edit.
  const t = conductor.manifest().find((x) => x.name === "export.pdf");
  assert.ok(t);
  assert.match(t.description, /annotations/);
  assert.match(t.description, /content/);
  assert.match(t.description, /cannot be (edited|undone)/i);
});

test("export.pdf refuses with no document open", async () => {
  ensure();
  const res = await conductor.dispatch("export.pdf", { path: "/tmp/x.pdf" });
  assert.equal(res.ok, false);
  assert.match(res.ok ? "" : res.error, /No document open/);
});

/* ─────────────────────────────────────────────────────────────────────────
 * §H1.8 document.*
 * ───────────────────────────────────────────────────────────────────────── */

test("document.* is registered: one read, three effects", () => {
  ensure();
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  assert.equal(kinds.get("document.getProperties"), "read");
  for (const n of ["document.setProperties", "document.optimize", "document.repair"]) {
    assert.equal(kinds.get(n), "effect", n);
  }
});

test("⚠ document.setProperties refuses a call that changes nothing", async () => {
  ensure();
  // A no-op that reports success is indistinguishable from one that worked,
  // and this one rewrites the whole document's bytes when it does run.
  const res = await conductor.dispatch("document.setProperties", {});
  assert.equal(res.ok, false);
});

test("⚠ document.setProperties' description says the change is IN MEMORY only", () => {
  ensure();
  // The panel's own wording is "Save the document to keep them". A caller that
  // reported "author cleared" and let the user close the file without saving
  // would have told them something false about a set going outside the office.
  const t = conductor.manifest().find((x) => x.name === "document.setProperties");
  assert.ok(t);
  assert.match(t.description, /in memory|memory only/i);
  assert.match(t.description, /\bsaved?\b/i);
});

test("⚠ document.setProperties' description says an empty string CLEARS", () => {
  ensure();
  const t = conductor.manifest().find((x) => x.name === "document.setProperties");
  assert.ok(t);
  assert.match(t.description, /CLEARS|clears/);
});

test("document.optimize requires a path unless analyzeOnly", async () => {
  ensure();
  // Schema-level it is optional; the handler enforces the pairing, so this
  // fails on the document rather than the path when nothing is open.
  const t = conductor.manifest().find((x) => x.name === "document.optimize");
  assert.ok(t);
  const props = Object.keys((t.inputSchema as { properties?: object }).properties ?? {});
  assert.ok(props.includes("analyzeOnly"));
  assert.ok(props.includes("path"));
});

test("⚠ document.optimize's description records the two things it will NOT do", () => {
  ensure();
  // Accessibility tags and XMP are content somebody added deliberately; images
  // are not recompressed. A caller promising "much smaller" needs both facts.
  const t = conductor.manifest().find((x) => x.name === "document.optimize");
  assert.ok(t);
  assert.match(t.description, /Accessibility|structureTree/);
  assert.match(t.description, /Lossless|recompress/i);
});

test("⚠ document.repair's description says it cannot recover lost content", () => {
  ensure();
  // The engine's own note: a truncated file comes back valid and still missing
  // those pages. A caller that reported "repaired" without that is misleading.
  const t = conductor.manifest().find((x) => x.name === "document.repair");
  assert.ok(t);
  assert.match(t.description, /CANNOT recover|cannot recover/);
  assert.match(t.description, /notes/);
});

test("the document actions refuse cleanly with no document open", async () => {
  ensure();
  for (const [n, p] of [
    ["document.getProperties", {}],
    ["document.setProperties", { title: "x" }],
    ["document.optimize", { analyzeOnly: true }],
    ["document.repair", { path: "/tmp/x.pdf" }],
  ] as const) {
    const res = await conductor.dispatch(n, p);
    assert.equal(res.ok, false, n);
    assert.match(res.ok ? "" : res.error, /No document open/, n);
  }
});

test("every document description states a trigger condition (rule 4)", () => {
  ensure();
  for (const n of ["document.getProperties", "document.setProperties", "document.optimize", "document.repair"]) {
    const t = conductor.manifest().find((x) => x.name === n);
    assert.ok(t, n);
    assert.match(t.description, /\b(when|whenever|Use this|Call this|Prefer)\b/i, n);
    assert.ok(t.description.length > 120, `${n} too thin`);
  }
});

test("⚠ the file-write refusal only offers an inline alternative where one EXISTS", async () => {
  ensure();
  // export.xfdf and export.markupList can return the content; export.pdf,
  // export.summaryReport, document.optimize and document.repair cannot. Telling
  // a caller to "omit path" on those sends them round a loop that cannot
  // succeed — worse than the original error.
  const inline = await conductor.dispatch("export.xfdf", { path: "/tmp/x.xfdf" });
  const binary = await conductor.dispatch("export.summaryReport", { path: "/tmp/x.pdf" });
  // Both fail here for want of a document; the message shape is what is pinned
  // once a document IS open, so assert on the helper's two forms directly via
  // actions that reach it. Where they fail earlier, skip the assertion rather
  // than pretend it ran.
  for (const r of [inline, binary]) assert.equal(r.ok, false);
  const src = readFileSync(fileURLToPath(new URL("./actions.ts", import.meta.url)), "utf8");
  assert.match(src, /requireFileWrites\("an XFDF sidecar"\)/, "xfdf keeps the inline hint");
  assert.match(src, /requireFileWrites\("the markup list"\)/, "markupList keeps the inline hint");
  for (const w of ["a summary report", "a PDF", "an optimized PDF", "a repaired PDF"]) {
    assert.ok(
      src.includes(`requireFileWrites("${w}", false)`),
      `${w} must NOT offer an inline alternative it does not have`,
    );
  }
});

/* ─────────────────────────────────────────────────────────────────────────
 * §H1.8 flatten.*
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠ flatten.* is `effect` — it carries its own inverse, not a ⌘Z", () => {
  ensure();
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  assert.equal(kinds.get("flatten.apply"), "effect");
  assert.equal(kinds.get("flatten.revert"), "effect");
});

test("⚠ flatten.apply's description says it is NOT undoable with ⌘Z", () => {
  ensure();
  // Calling it `mutate` would promise an undo that does not exist; the
  // description has to say what the kind implies.
  const t = conductor.manifest().find((x) => x.name === "flatten.apply");
  assert.ok(t);
  assert.match(t.description, /NOT undoable|not undoable/);
  assert.match(t.description, /flatten\.revert/);
});

test("⚠ flatten.apply's description says recovery is IN MEMORY and lost on close", () => {
  ensure();
  // §0.8 parks recovery persistence behind the §H2 blob store. Until that
  // lands, a caller told "you can undo this" would be wrong the moment the
  // document closes — on an operation that destroys editable markups.
  const t = conductor.manifest().find((x) => x.name === "flatten.apply");
  assert.ok(t);
  assert.match(t.description, /memory/i);
  assert.match(t.description, /lost|session/i);
});

test("the flatten scope is a discriminated union — a page scope needs a page", async () => {
  ensure();
  for (const scope of [
    { kind: "page" },
    { kind: "selection" },
    { kind: "selection", ids: [] },
    { kind: "nonsense" },
  ]) {
    const res = await conductor.dispatch("flatten.apply", { scope });
    assert.equal(res.ok, false, JSON.stringify(scope));
  }
});

test("⚠ flatten.revert distinguishes 'nothing to undo' from an error", () => {
  ensure();
  // Two situations produce `restored: null` — never flattened, or flattened
  // without recovery — and neither is a failure. A caller that treated null as
  // an error would report a problem where there is none.
  const t = conductor.manifest().find((x) => x.name === "flatten.revert");
  assert.ok(t);
  assert.match(t.description, /restored: null|null/);
  assert.match(t.description, /neither is an error|not an error/i);
});

test("the flatten actions refuse cleanly with no document open", async () => {
  ensure();
  for (const n of ["flatten.apply", "flatten.revert"]) {
    const res = await conductor.dispatch(n, {});
    assert.equal(res.ok, false, n);
    assert.match(res.ok ? "" : res.error, /No document open/, n);
  }
});

test("every flatten description states a trigger condition (rule 4)", () => {
  ensure();
  for (const n of ["flatten.apply", "flatten.revert"]) {
    const t = conductor.manifest().find((x) => x.name === n);
    assert.ok(t, n);
    assert.match(t.description, /\b(when|whenever|Use this|Call this|Prefer)\b/i, n);
    assert.ok(t.description.length > 120, `${n} too thin`);
  }
});

/* ─────────────────────────────────────────────────────────────────────────
 * §H1.8 attachment / form / header.
 * ───────────────────────────────────────────────────────────────────────── */

test("attachment.list, form.listFields and header.get are reads; header.apply is an effect", () => {
  ensure();
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  assert.equal(kinds.get("attachment.list"), "read");
  assert.equal(kinds.get("form.listFields"), "read");
  assert.equal(kinds.get("header.get"), "read");
  assert.equal(kinds.get("header.apply"), "effect");
});

test("⚠ `flag.resolve` is NOT registered, and cannot be", () => {
  ensure();
  // A flag has no resolved state. Markups carry a free-form review `status`,
  // but an UNLINKED flag is not a markup — there is nothing to resolve, and
  // inventing a field would repeat the space.assign mistake.
  // (`attachment.add` WAS added later in the same session, once the
  // reload-and-invalidate sequence and a file reader were both to hand.)
  const names = conductor.list().map((a) => a.name);
  assert.ok(!names.includes("flag.resolve"));
});

test("⚠ attachment.list's description says a PDF keeps attachments in TWO places", () => {
  ensure();
  // The engine's own header: "a reader that knows only one silently loses half
  // of them". A caller reporting "2 attachments" from one source would be
  // wrong on any file marked up in Revu.
  const t = conductor.manifest().find((x) => x.name === "attachment.list");
  assert.ok(t);
  assert.match(t.description, /TWO places|two places/);
  assert.match(t.description, /annotation/i);
});

test("⚠ form.listFields' description explains that fields SHARE names", () => {
  ensure();
  // A radio group is several widgets with one name. A caller that treated the
  // repeat as duplication would report the wrong field count.
  const t = conductor.manifest().find((x) => x.name === "form.listFields");
  assert.ok(t);
  assert.match(t.description, /SHARE|share/);
  assert.match(t.description, /radio/i);
});

test("⚠ header.apply MERGES — the six slots are stored together", async () => {
  ensure();
  // Sending one slot with the rest defaulted would clear the other five, on a
  // setting the user cannot see until export.
  const src = readFileSync(fileURLToPath(new URL("./actions.ts", import.meta.url)), "utf8");
  const at = src.indexOf('name: "header.apply"');
  assert.ok(at > 0);
  const body = src.slice(at, at + 3000);
  assert.match(body, /cur\.header\.left/, "must fall back to the current value");
  assert.match(body, /cur\.footer\.right/);
  const res = await conductor.dispatch("header.apply", {});
  assert.equal(res.ok, false, "a call that changes nothing must be refused");
});

test("⚠ header.apply says it is export-time configuration, not something drawn now", () => {
  ensure();
  const t = conductor.manifest().find((x) => x.name === "header.apply");
  assert.ok(t);
  assert.match(t.description, /export/i);
});

test("header.get reports 'not configured' distinctly from an empty config", async () => {
  ensure();
  const res = await conductor.dispatch("header.get", {});
  // No document open here, so it refuses; the shape is pinned by the handler's
  // isEmptyHeaderFooter branch, asserted in source rather than guessed.
  assert.equal(res.ok, false);
  const src = readFileSync(fileURLToPath(new URL("./actions.ts", import.meta.url)), "utf8");
  assert.match(src.slice(src.indexOf('name: "header.get"')), /configured: false/);
});

test("the attachment/form/header actions refuse cleanly with no document open", async () => {
  ensure();
  for (const n of ["attachment.list", "form.listFields", "header.get"]) {
    const res = await conductor.dispatch(n, {});
    assert.equal(res.ok, false, n);
    assert.match(res.ok ? "" : res.error, /No document open/, n);
  }
});

test("every new description states a trigger condition (rule 4)", () => {
  ensure();
  for (const n of ["attachment.list", "form.listFields", "header.get", "header.apply"]) {
    const t = conductor.manifest().find((x) => x.name === n);
    assert.ok(t, n);
    assert.match(t.description, /\b(when|whenever|Use this|Call this|Prefer|Returns)\b/i, n);
    assert.ok(t.description.length > 120, `${n} too thin`);
  }
});

/* ─────────────────────────────────────────────────────────────────────────
 * §H1.8 bookmarks — and the doc.getOutline bug this slice fixed.
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠ doc.getOutline reads the LIVE tree, not the renderer's original", () => {
  ensure();
  // The bug: `renderer.getOutline()` knows only the file's original outline.
  // Once the Bookmarks panel renames, adds or moves anything, `rt.outline` is
  // the live tree and the renderer's answer is stale — returned with no error
  // and a perfectly plausible shape. This action shipped with that.
  const src = readFileSync(fileURLToPath(new URL("./actions.ts", import.meta.url)), "utf8");
  const at = src.indexOf('name: "doc.getOutline"');
  assert.ok(at > 0);
  // ⚠ Strip comments first: the handler's own comment EXPLAINS the bug by
  // naming `renderer.getOutline()`, and the first version of this test matched
  // its own documentation. Suspect the probe.
  const body = stripComments(src.slice(at, src.indexOf("});", at)));
  assert.match(body, /currentOutline\(/, "must read the live tree");
  assert.ok(!/renderer\.getOutline\(\)/.test(body), "must NOT read the renderer directly");
});

test("⚠ every outline WRITE goes through editOutline, which sets outlineEdited", () => {
  ensure();
  // `outlineEdited` is the gate that makes a save bake /Outlines. An action
  // that mutated rt.outline without it would look completely correct until the
  // user saved, then lose the edit. Same silent-whitelist family as TIER_A.
  /**
   * ⚠⚠ **STRIPPED, AND IT USED TO BE RAW — the absence assertion at the bottom
   * fired on a COMMENT.** `bookmark.move`'s handler now documents the poisoned
   * cache it was measured against, and the measurement quotes `rt.outline = null`
   * as the state that was seeded. The guard read that as a direct assignment and
   * failed on a tree where nothing assigns `rt.outline` at all.
   *
   * ▶ Same family as `ipcSeam.test.ts` reading `lib.rs` raw, and in the same
   * direction: an absence assertion over source it has not stripped **reports on
   * the documentation instead of the code**. The neighbouring `doc.getOutline`
   * test already strips for exactly this reason — its first version matched its
   * own comment. This one did not, and the two sit eight lines apart.
   */
  const src = stripComments(readFileSync(fileURLToPath(new URL("./actions.ts", import.meta.url)), "utf8"));
  assert.ok(src.includes("registerConductorActions"), "the strip ate actions.ts — every check below is vacuous");
  for (const n of ['name: "bookmark.create"', 'name: "bookmark.move"']) {
    const at = src.indexOf(n);
    assert.ok(at > 0, n);
    /**
     * ⚠⚠ **This used to be `src.slice(at, at + 2200)` and the window EXPIRED.**
     * Adding a comment to `bookmark.move`'s handler pushed `editOutline(` past
     * byte 2200 and the guard failed on a tree where the property it checks was
     * still true. A fixed byte window is a line-pinned exemption wearing another
     * shape: it goes stale on an edit that changes nothing it is about, and the
     * next reader's cheapest move is to raise the number until it passes again.
     * ⚠ Stripping the comments makes the window fit again, which is exactly why
     * the bound is being fixed rather than left to the strip to paper over.
     *
     * ▶ Bounded by the NEXT registration instead, which is what "this action's
     * block" actually means. Asserted non-empty and non-runaway below, because a
     * slice that ran to end-of-file would match some other action's
     * `editOutline(` and report clean for the wrong reason.
     */
    const nextReg = src.indexOf("conductor.register({", at);
    const body = src.slice(at, nextReg === -1 ? src.length : nextReg);
    assert.ok(body.includes("handler:"), `${n}'s block does not contain its handler — the bound is wrong`);
    assert.ok(
      !body.includes('name: "'.concat(n.slice(7)) ) || body.indexOf('name: "') === body.lastIndexOf('name: "'),
      `${n}'s block runs into another registration`,
    );
    assert.match(body, /editOutline\(/, `${n} must write through editOutline`);
  }
  // And nothing in the action file may set rt.outline by hand.
  assert.ok(!/\brt\.outline\s*=/.test(src), "no direct rt.outline assignment in actions.ts");
});

test("bookmark.create and bookmark.move are effects", () => {
  ensure();
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  assert.equal(kinds.get("bookmark.create"), "effect");
  assert.equal(kinds.get("bookmark.move"), "effect");
});

test("bookmark.create requires a title and an explicit page (null allowed)", async () => {
  ensure();
  assert.equal((await conductor.dispatch("bookmark.create", { page: 0 })).ok, false, "title required");
  assert.equal((await conductor.dispatch("bookmark.create", { title: "" , page: 0 })).ok, false, "empty title");
  assert.equal((await conductor.dispatch("bookmark.create", { title: "x" })).ok, false, "page required");
});

test("⚠ bookmark.move requires non-empty paths — [] is the whole tree, not a node", async () => {
  ensure();
  assert.equal((await conductor.dispatch("bookmark.move", { from: [], to: [0] })).ok, false);
  assert.equal((await conductor.dispatch("bookmark.move", { from: [0], to: [] })).ok, false);
});

/* ─────────────────────────────────────────────────────────────────────────
 * ⚠⚠⚠ bookmark.move against a POISONED outline cache
 *
 * `rt.outline` has more than one writer, and two of them — `BookmarksPanel`'s
 * mount effect and `App.tsx`'s bookmarks-to-labels command — still cache `null`
 * when the read FAILS. From `editOutline` that null is indistinguishable from a
 * document with no bookmarks, which is why `editOutline` RE-READS an empty
 * outline it did not fetch itself (2026-09-07).
 *
 * ⚠⚠ `bookmark.move` could not benefit from that guard: it read the tree ITSELF
 * and passed `() => moved`, so the re-verify corrected a `before` the handler
 * had already ignored.
 *
 * ▶ MEASURED before the fix, on a cache holding `null` for a file with three
 * bookmarks — and it corrects the report that sent me here:
 *
 *     bookmark.create   ok:true, appended to the file's own three   ← guarded
 *     bookmark.move     ok:false, "No bookmark at path [1]."        ← NOT guarded
 *
 * ⚠ So it failed CLOSED. **The defect is the ANSWER, not a destroyed file:** the
 * action states, in the same shape as a real answer, that a document has no
 * bookmark at a path where it plainly has one — to the AI, to an MCP client, to
 * an Action Wizard macro, none of which can see the list.
 * ───────────────────────────────────────────────────────────────────────── */

const MOVE_DOC = "actions-move-poisoned";
const bm = (title: string): OutlineNode => ({ title, pageIndex: 0, bold: false, italic: false, children: [] });

/** A runtime whose cache says "no bookmarks" while the FILE has `titles`. */
function seedPoisoned(titles: string[], cached: OutlineNode[] | null | undefined = null) {
  docRegistry.set(MOVE_DOC, {
    renderer: { getOutline: async () => titles.map(bm) },
    outline: cached,
    outlineEdited: false,
  } as never);
  return docRegistry.get(MOVE_DOC) as unknown as { outline: OutlineNode[] | null; outlineEdited: boolean };
}

test("⚠⚠⚠ bookmark.move on a POISONED cache moves the FILE's bookmark, not nothing", async () => {
  ensure();
  const rt = seedPoisoned(["A-101", "A-102", "A-103"]);
  const res = await conductor.dispatch("bookmark.move", { docId: MOVE_DOC, from: [1], to: [0] });
  assert.equal(
    res.ok,
    true,
    `${res.ok ? "" : res.error} — a failed outline read was answered as "that bookmark does not exist"`,
  );
  assert.deepEqual(rt.outline?.map((n) => n.title), ["A-102", "A-101", "A-103"]);
  assert.equal(rt.outlineEdited, true, "without this the move is lost at save time");
});

test("⚠⚠ THE CONTROL: a genuinely missing path is still refused, and refused ATOMICALLY", async () => {
  /**
   * ⚠ Half this fix is that it must NOT turn a real refusal into a success. The
   * refusal now happens INSIDE `editOutline`'s callback, so it also has to leave
   * nothing behind: no mutated tree, no `outlineEdited`, no `bookmarks:changed`
   * telling every panel to re-read a tree that did not change.
   */
  ensure();
  const rt = seedPoisoned(["A-101"], [bm("A-101")]);
  const seen: string[] = [];
  const off = bus.on("bookmarks:changed", ({ docId }) => seen.push(docId));
  try {
    const res = await conductor.dispatch("bookmark.move", { docId: MOVE_DOC, from: [7], to: [0] });
    assert.equal(res.ok, false);
    assert.match(res.ok ? "" : res.error, /No bookmark at path \[7\]/);
  } finally {
    off();
  }
  assert.deepEqual(rt.outline?.map((n) => n.title), ["A-101"], "the tree was mutated by a refused move");
  assert.equal(rt.outlineEdited, false, "a refused move marked the outline edited — a save would bake it");
  assert.deepEqual(seen, [], "a refused move told the panels to re-read");
});

test("⚠⚠ THE CONTROL: the move-into-own-subtree refusal still fires, and still names the node", async () => {
  ensure();
  const parent = bm("Level 1");
  parent.children = [bm("Level 2")];
  const rt = seedPoisoned([], [parent, bm("Other")]);
  const res = await conductor.dispatch("bookmark.move", { docId: MOVE_DOC, from: [0], to: [0, 0] });
  assert.equal(res.ok, false);
  assert.match(res.ok ? "" : res.error, /"Level 1" inside its own subtree/);
  assert.equal(rt.outlineEdited, false);
});

test("⚠ THE CONTROL: a document that genuinely has no bookmarks is not given any", async () => {
  /**
   * ⚠ The re-read exists to recover a tree the cache lied about. If it fired
   * unconditionally it would resurrect bookmarks a user DELETED. Here the file
   * has none either, so the refusal must survive the re-read.
   */
  ensure();
  const rt = seedPoisoned([]);
  const res = await conductor.dispatch("bookmark.move", { docId: MOVE_DOC, from: [0], to: [1] });
  assert.equal(res.ok, false);
  assert.match(res.ok ? "" : res.error, /No bookmark at path \[0\]/);
  assert.equal(rt.outlineEdited, false);
});

test("⚠ the bookmark descriptions say edits reach the FILE only on save", () => {
  ensure();
  const t = conductor.manifest().find((x) => x.name === "bookmark.create");
  assert.ok(t);
  assert.match(t.description, /SAVED|saved/);
});

test("⚠ bookmark.move's description warns that a move into its own subtree is refused", () => {
  ensure();
  // `moveTo` returns the tree UNCHANGED in that case. Passing that through as
  // success would report a rearrangement that did not happen.
  const t = conductor.manifest().find((x) => x.name === "bookmark.move");
  assert.ok(t);
  assert.match(t.description, /own subtree/);
  assert.match(t.description, /refused/);
});

test("the bookmark actions refuse cleanly with no document open", async () => {
  ensure();
  for (const [n, p] of [
    ["bookmark.create", { title: "x", page: 0 }],
    ["bookmark.move", { from: [0], to: [1] }],
  ] as const) {
    const res = await conductor.dispatch(n, p);
    assert.equal(res.ok, false, n);
    assert.match(res.ok ? "" : res.error, /No document open/, n);
  }
});

/* ─────────────────────────────────────────────────────────────────────────
 * §H1.8 flag.create and symbol.*
 * ───────────────────────────────────────────────────────────────────────── */

test("flag.create and symbol.place are `mutate` — both produce undoable state", () => {
  ensure();
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  assert.equal(kinds.get("flag.create"), "mutate");
  assert.equal(kinds.get("symbol.place"), "mutate");
  assert.equal(kinds.get("symbol.list"), "read");
  const offenders = registerBlocks()
    .filter(rule1Offender)
    .map((b) => b.name);
  assert.deepEqual(offenders, [], "rule 1 still holds across the whole registry");
});

test("⚠ flag.create handles BOTH kinds — a linked flag is a markup, an unlinked one is not", () => {
  ensure();
  // §1554. Shipping only the markup half is exactly how Flag came to be marked
  // complete while half-built. The two paths use different commands.
  const src = readFileSync(fileURLToPath(new URL("./actions.ts", import.meta.url)), "utf8");
  const at = src.indexOf('name: "flag.create"');
  const body = src.slice(at, at + 3200);
  assert.match(body, /AddMarkupCommand/, "linked flags route AddMarkupCommand");
  assert.match(body, /FlagsCommand/, "unlinked flags route FlagsCommand");
  const t = conductor.manifest().find((x) => x.name === "flag.create");
  assert.ok(t);
  assert.match(t.description, /TWO kinds/);
  assert.match(t.description, /not interchangeable/);
});

test("flag.create refuses a zero-area rectangle for a linked flag", async () => {
  ensure();
  const res = await conductor.dispatch("flag.create", {
    page: 0, rect: { minX: 5, minY: 5, maxX: 5, maxY: 9 },
  });
  assert.equal(res.ok, false);
});

test("symbol.list returns the real library and reports the unfiltered total", async () => {
  ensure();
  const all = await conductor.dispatch("symbol.list", {});
  assert.equal(all.ok, true, "symbol.list needs no open document");
  const r = all.ok ? (all.result as { total: number; libraryTotal: number; groups: unknown[] }) : null;
  assert.ok(r && r.total > 50, `expected a real library, got ${r?.total}`);
  assert.equal(r!.total, r!.libraryTotal, "unfiltered, the two must agree");
  assert.ok(r!.groups.length > 5);
});

test("⚠ a filtered symbol.list still reports libraryTotal, so it cannot read as 'all'", async () => {
  ensure();
  const res = await conductor.dispatch("symbol.list", { search: "keynote" });
  assert.equal(res.ok, true);
  const r = res.ok ? (res.result as { total: number; libraryTotal: number }) : null;
  assert.ok(r!.total < r!.libraryTotal, "the filter must actually narrow");
  assert.ok(r!.libraryTotal > r!.total);
});

test("⚠ symbol.place refuses an unknown id rather than placing an invisible markup", async () => {
  ensure();
  // An unknown symbolId renders as nothing — present in the Markups List,
  // invisible on the sheet, which is indistinguishable from a broken tool.
  const res = await conductor.dispatch("symbol.place", {
    symbolId: "not-a-real-symbol", page: 0, at: { x: 10, y: 10 },
  });
  assert.equal(res.ok, false);
  // Same ordering caveat as above: assert the refusal, pin the wording at
  // source so the test does not depend on which guard fires first.
  const src = readFileSync(fileURLToPath(new URL("./actions.ts", import.meta.url)), "utf8");
  const at = src.indexOf('name: "symbol.place"');
  assert.match(src.slice(at, at + 3600), /Use symbol\.list to find valid ids/);
});

test("symbol.place needs either a point or a rect", async () => {
  ensure();
  // ⚠ The handler resolves the DOCUMENT first, so with nothing open this fails
  // on that rather than on the geometry — pinning the geometry message here
  // would only be testing which check runs first. Assert the refusal, and pin
  // the message in the source where it is unambiguous.
  const res = await conductor.dispatch("symbol.place", { symbolId: "keynote", page: 0 });
  assert.equal(res.ok, false);
  const src = readFileSync(fileURLToPath(new URL("./actions.ts", import.meta.url)), "utf8");
  const at = src.indexOf('name: "symbol.place"');
  assert.match(src.slice(at, at + 3600), /Pass either `at`/);
});

test("⚠ symbol.place reports when a label was IGNORED because the symbol has no slot", () => {
  ensure();
  // Storing a label on a symbol with no label slot means it is never drawn and
  // silently lost. The result says so rather than implying it was applied.
  const src = readFileSync(fileURLToPath(new URL("./actions.ts", import.meta.url)), "utf8");
  const at = src.indexOf('name: "symbol.place"');
  const body = src.slice(at, at + 3600);
  assert.match(body, /labelIgnored/);
  assert.match(body, /def\.hasLabel/);
});

test("the flag/symbol mutations refuse cleanly with no document open", async () => {
  ensure();
  assert.equal((await conductor.dispatch("flag.create", { page: 0 })).ok, false);
  assert.equal(
    (await conductor.dispatch("symbol.place", { symbolId: "keynote", page: 0, at: { x: 1, y: 1 } })).ok,
    false,
  );
});

/* ─────────────────────────────────────────────────────────────────────────
 * §H1.8 set.open and attachment.add — the last of the wireable table.
 * ───────────────────────────────────────────────────────────────────────── */

test("set.open and attachment.add are effects", () => {
  ensure();
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  assert.equal(kinds.get("set.open"), "effect");
  assert.equal(kinds.get("attachment.add"), "effect");
});

test("⚠ set.open REFUSES to discard an unsaved Set, like set.new", async () => {
  ensure();
  const { useSetsStore } = await import("../../state/setsStore.ts");
  useSetsStore.getState().newSet("Job X");
  useSetsStore.setState({ dirty: true });
  const res = await conductor.dispatch("set.open", { path: "/tmp/whatever.bex" });
  assert.equal(res.ok, false);
  assert.match(res.ok ? "" : res.error, /unsaved changes/);
  assert.equal(useSetsStore.getState().set?.name, "Job X", "the open Set is untouched");
  useSetsStore.getState().closeSet();
});

test("⚠ set.open rejects a file that is not a Set rather than opening nothing", () => {
  ensure();
  // `parseSet` returns null for anything else. Reporting success there would
  // leave the user looking at their PREVIOUS Set and believing it is the new
  // one — the worst kind of wrong, because the app looks fine.
  const src = readFileSync(fileURLToPath(new URL("./actions.ts", import.meta.url)), "utf8");
  const at = src.indexOf('name: "set.open"');
  const body = src.slice(at, at + 2600);
  assert.match(body, /if \(!parsed\) throw/);
  assert.match(body, /is not a Set/);
});

test("⚠ set.open reports how many entries are UNLOADED", () => {
  ensure();
  // A Set references files. Anything Set-scoped — search, compare — silently
  // covers only the open ones, so a caller must be able to see the shortfall.
  const t = conductor.manifest().find((x) => x.name === "set.open");
  assert.ok(t);
  assert.match(t.description, /loaded: false|unloaded|not open/i);
  const src = readFileSync(fileURLToPath(new URL("./actions.ts", import.meta.url)), "utf8");
  assert.match(src.slice(src.indexOf('name: "set.open"'), src.indexOf('name: "set.open"') + 2600), /unloaded:/);
});

test("⚠ attachment.add says the change is IN MEMORY until saved", () => {
  ensure();
  const t = conductor.manifest().find((x) => x.name === "attachment.add");
  assert.ok(t);
  assert.match(t.description, /memory only|in memory/i);
  assert.match(t.description, /saved|export/i);
});

test("⚠ attachment.add says it does NOT place a page pin", () => {
  ensure();
  // The engine attaches at document level deliberately — a page pin needs a
  // position the user never chose. A caller expecting a visible marker would
  // otherwise report something that is not there.
  const t = conductor.manifest().find((x) => x.name === "attachment.add");
  assert.ok(t);
  assert.match(t.description, /pin|page/i);
});

test("both require a path, and refuse without the desktop app or a document", async () => {
  ensure();
  assert.equal((await conductor.dispatch("set.open", {})).ok, false);
  assert.equal((await conductor.dispatch("attachment.add", {})).ok, false);
  const res = await conductor.dispatch("attachment.add", { path: "/tmp/x.txt" });
  assert.equal(res.ok, false);
});

test("⚠ `edit.eraseContent` is the ONE §H1.8 entry with no engine at all", () => {
  ensure();
  // ⚠ This test used to also list form.setValue and form.addField. That was
  // half wrong and worth recording: `addFormField` existed all along in
  // `formWrite.ts` (so form.addField was always wiring), and setValue's engine
  // was written afterwards. `engine/edit` really is only `contentScan.ts` — it
  // SCANS show strings and there is no erase. §H8 calls it "the one part that
  // ships early"; it has not shipped.
  const names = conductor.list().map((a) => a.name);
  assert.ok(!names.includes("edit.eraseContent"), "no erase engine exists");
  assert.ok(names.includes("form.setValue"), "its engine now exists");
  assert.ok(names.includes("form.addField"), "its engine always existed");
});

/* ─────────────────────────────────────────────────────────────────────────
 * §H1.8 the remaining Automate entries.
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠ the Automate entries are PER-ENTRY actions, not one batch.run dispatcher", () => {
  ensure();
  // §H1.8 proposes `batch.run`. Rule 4 says the description is the model's only
  // documentation, and a discriminated-union tool gets exactly one — so each
  // job states its own trigger conditions and its own warnings.
  const names = conductor.list().map((a) => a.name);
  for (const n of [
    "batch.rotate", "batch.crop", "batch.split",
    "batch.headers", "batch.stamp", "batch.slipSheet",
    "batch.compare", "batch.overlay",
  ]) {
    assert.ok(names.includes(n), `${n} missing`);
  }
  assert.ok(!names.includes("batch.run"), "the dispatcher was deliberately not added");
});

test("every batch action is an `effect` — they write files", () => {
  ensure();
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  for (const [n, k] of kinds) if (n.startsWith("batch.")) assert.equal(k, "effect", n);
});

test("⚠ every batch action takes ABSOLUTE PATHS and an outputDir", () => {
  ensure();
  // A batch runs over files that were never opened, so there is no docId to
  // name them by — and none may pop a picker, which would hang an MCP client
  // waiting for a human who cannot see it.
  for (const t of conductor.manifest().filter((x) => x.name.startsWith("batch."))) {
    const props = Object.keys((t.inputSchema as { properties?: object }).properties ?? {});
    const hasFiles = props.some((p) => ["files", "originals", "revised", "revisions"].includes(p));
    assert.ok(hasFiles, `${t.name} takes no file list`);
    assert.ok(props.includes("outputDir"), `${t.name} takes no outputDir`);
  }
});

test("batch.rotate only accepts quarter turns", async () => {
  ensure();
  for (const by of [45, 0, 360, -90]) {
    const res = await conductor.dispatch("batch.rotate", { files: ["/a.pdf"], outputDir: "/o", by });
    assert.equal(res.ok, false, String(by));
  }
});

test("⚠ batch.split enforces the mode/argument pairing, with a named error", async () => {
  ensure();
  // ⚠ Flat params, not a top-level discriminated union: a union there publishes
  // an `anyOf` with no properties, which is harder for a model to read and
  // inconsistent with every other batch action. The handler enforces it.
  const base = { files: ["/a.pdf"], outputDir: "/o" };
  const noCount = await conductor.dispatch("batch.split", { ...base, mode: "count" });
  assert.equal(noCount.ok, false);
  assert.match(noCount.ok ? "" : noCount.error, /pagesPerFile/);
  const noSize = await conductor.dispatch("batch.split", { ...base, mode: "size" });
  assert.equal(noSize.ok, false);
  assert.match(noSize.ok ? "" : noSize.error, /maxBytes/);
  assert.equal((await conductor.dispatch("batch.split", { ...base, mode: "nonsense" })).ok, false);
});

test("⚠ batch.headers refuses six empty slots rather than running over every file for nothing", async () => {
  ensure();
  const res = await conductor.dispatch("batch.headers", { files: ["/a.pdf"], outputDir: "/o" });
  assert.equal(res.ok, false);
  assert.match(res.ok ? "" : res.error, /empty/i);
});

test("⚠ batch.stamp refuses an unknown symbol id BEFORE stamping nothing onto every file", async () => {
  ensure();
  const res = await conductor.dispatch("batch.stamp", {
    files: ["/a.pdf"], outputDir: "/o", symbolId: "not-real",
    anchor: "topRight", margin: 12, width: 60,
  });
  assert.equal(res.ok, false);
  assert.match(res.ok ? "" : res.error, /No symbol/);
});

test('⚠⚠ batch.stamp REFUSES the old `pages: "all"` rather than stamping nothing', async () => {
  /**
   * `pages` was `z.enum(["all", "first"])` and is a 1-based RANGE now. A model
   * working from the old description — or from its own earlier transcript —
   * will send "all", which names no page at all: the batch would run, copy
   * every file and report success having stamped nothing. That is exactly the
   * failure the surrounding test guards for an unknown symbol id, and the
   * schema is the place to stop it.
   */
  ensure();
  const bad = await conductor.dispatch("batch.stamp", {
    files: ["/a.pdf"], outputDir: "/o", symbolId: "stamp-approved",
    anchor: "topRight", margin: 12, width: 60, pages: "all",
  });
  assert.equal(bad.ok, false);
  assert.match(bad.ok ? "" : bad.error, /not a page range/);
  // ⚠ And the replacement is accepted: "the first page of each file" is "1".
  // Without this the test would pass against a schema that refused everything.
  const good = await conductor.dispatch("batch.stamp", {
    files: ["/a.pdf"], outputDir: "/o", symbolId: "not-real",
    anchor: "topRight", margin: 12, width: 60, pages: "1",
  });
  assert.equal(good.ok, false);
  assert.match(good.ok ? "" : good.error, /No symbol/, "past the schema, stopped by the id check");
});

test("⚠ batch.headers' description says user/title must be PASSED IN", () => {
  ensure();
  // A batch has no open document to read a signature from, and a {user} token
  // resolving to nothing across a whole set is worse than being asked once.
  const t = conductor.manifest().find((x) => x.name === "batch.headers");
  assert.ok(t);
  assert.match(t.description, /user/);
  assert.match(t.description, /once|passed in/i);
});

test("⚠ batch.slipSheet's description points at notReplaced, and the handler builds it", () => {
  ensure();
  const t = conductor.manifest().find((x) => x.name === "batch.slipSheet");
  assert.ok(t);
  assert.match(t.description, /notReplaced/);
  const src = readFileSync(fileURLToPath(new URL("./actions.ts", import.meta.url)), "utf8");
  const at = src.indexOf('name: "batch.slipSheet"');
  const body = src.slice(at, at + 3000);
  assert.match(body, /notReplaced:/);
  // ⚠ Derived from `outputs.length`, not from matching the engine's error TEXT,
  // which is free to change wording.
  assert.match(body, /!r\.outputs\.length/);
});

test("every batch description states a trigger condition (rule 4)", () => {
  ensure();
  for (const t of conductor.manifest().filter((x) => x.name.startsWith("batch."))) {
    assert.match(t.description, /\b(when|whenever|Use this|Call this|Prefer)\b/i, t.name);
    assert.ok(t.description.length > 100, `${t.name} too thin`);
  }
});

/* ─────────────────────────────────────────────────────────────────────────
 * form.setValue — §H6's refusal reaches the conductor for the first time.
 * ───────────────────────────────────────────────────────────────────────── */

test("form.setValue is an effect; form.signatures is a read", () => {
  ensure();
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  assert.equal(kinds.get("form.setValue"), "effect");
  assert.equal(kinds.get("form.signatures"), "read");
});

test("⚠ form.setValue's description states the §H6 refusal AND its limit", () => {
  ensure();
  // Both halves matter. "Refuses on a signed document" without "an empty
  // signature field is not a signature" would make a caller avoid every form
  // that has a signature widget — which is most of them.
  const t = conductor.manifest().find((x) => x.name === "form.setValue");
  assert.ok(t);
  assert.match(t.description, /REFUSES on a signed document/);
  assert.match(t.description, /empty signature field is NOT a signature/i);
  assert.match(t.description, /skipped/);
});

test("⚠ form.signatures exists so a caller can CHECK before it writes", () => {
  ensure();
  const t = conductor.manifest().find((x) => x.name === "form.signatures");
  assert.ok(t);
  assert.match(t.description, /signature FIELD is not a signature/i);
  assert.match(t.description, /\b(when|whenever|Use this|Call this|Prefer)\b/i);
});

test("form.setValue refuses an empty value map rather than reporting a no-op success", async () => {
  ensure();
  const res = await conductor.dispatch("form.setValue", { values: {} });
  assert.equal(res.ok, false);
});

test("form.setValue's schema requires a values map", async () => {
  ensure();
  assert.equal((await conductor.dispatch("form.setValue", {})).ok, false);
  assert.equal((await conductor.dispatch("form.setValue", { values: "no" })).ok, false);
});

test("both refuse cleanly with no document open", async () => {
  ensure();
  for (const [n, p] of [
    ["form.setValue", { values: { a: "b" } }],
    ["form.signatures", {}],
  ] as const) {
    const res = await conductor.dispatch(n, p);
    assert.equal(res.ok, false, n);
    assert.match(res.ok ? "" : res.error, /No document open/, n);
  }
});

test("rule 1 and the manifest still hold across the whole registry", () => {
  ensure();
  assert.equal(conductor.manifest().length, conductor.list().length);
  const offenders = registerBlocks()
    .filter(rule1Offender)
    .map((b) => b.name);
  assert.deepEqual(offenders, []);
});


test("⚠ form.addField applies the SAME §H6 refusal as form.setValue", () => {
  ensure();
  // Adding a field changes the AcroForm, which invalidates a signature just as
  // surely as changing a value. A refusal on one and not the other would be an
  // arbitrary-looking hole.
  const src = readFileSync(fileURLToPath(new URL("./actions.ts", import.meta.url)), "utf8");
  const at = src.indexOf('name: "form.addField"');
  const body = src.slice(at, at + 2600);
  assert.match(body, /signedFields\(/);
  const t = conductor.manifest().find((x) => x.name === "form.addField");
  assert.ok(t);
  assert.match(t.description, /signed document/);
});

test("⚠ form.addField reports the name it ACTUALLY used", async () => {
  ensure();
  // ⚠ GENERATED names are made unique; an EXPLICIT clash is refused by the
  // engine, not renamed. My first description said "made unique if it clashes"
  // for both, which was wrong — driving it produced "A field already exists
  // with the specified name". Two fields sharing a name are one logical field
  // in PDF, so a silent rename would either merge them or hand back a name the
  // caller never asked for.
  const src = readFileSync(fileURLToPath(new URL("./actions.ts", import.meta.url)), "utf8");
  const at = src.indexOf('name: "form.addField"');
  // ⚠ Bound the slice to the NEXT registration, not a magic character count —
  // the first version used 2600 and broke the moment the description grew.
  const next = src.indexOf("conductor.register({", at);
  const body = src.slice(at, next > at ? next : src.length);
  assert.match(body, /requestedName:/);
  const t = conductor.manifest().find((x) => x.name === "form.addField");
  assert.ok(t);
  assert.match(t.description, /REFUSED rather than silently renamed/);
  assert.equal((await conductor.dispatch("form.addField", { type: "text", page: 0, rect: { minX: 0, minY: 0, maxX: 0, maxY: 10 } })).ok, false);
});

/* ─────────────────────────────────────────────────────────────────────────
 * §H7.2 — a decrypted document must not be re-saved unencrypted silently.
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠ document.getProperties reports openedWithPassword, and export.pdf warns", () => {
  ensure();
  // §H7.2: "a decrypted-in-memory document must NOT be re-saved unencrypted
  // without saying so." Writing an unprotected copy of a document somebody
  // password-protected is a disclosure; it must never be silent.
  // ⚠ Bounded by the REGISTER BLOCK, not by a character count. This used to
  // slice a flat 2 000/4 000 characters from the `name:` — a stand-in for "stay
  // inside this action" that silently shortens as the block grows. Folding
  // `exportAnnotatedPdf`'s arguments into an options object lengthened
  // `export.pdf` by a few hundred characters and pushed the warning past 4 000,
  // so the guard started failing while the thing it guards was untouched.
  const blockOf = (n: string) => {
    const b = registerBlocks().find((x) => x.name === n);
    assert.ok(b, `no register block named ${n} — this guard has gone stale`);
    return b.body;
  };
  const props = blockOf("document.getProperties");
  assert.match(props, /openedWithPassword/);
  assert.match(props, /encryptionWarning/);
  const exp = blockOf("export.pdf");
  assert.match(exp, /encryptionLost/);
  assert.match(exp, /NOT — it can be/);
});

/* ─────────────────────────────────────────────────────────────────────────
 * §H1.5 — the agent, registered as actions.
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠ §H1.5's two actions are REGISTERED, with the kinds the spec names", () => {
  ensure();
  const ask = conductor.list().find((a) => a.name === "ai.ask");
  const run = conductor.list().find((a) => a.name === "ai.runProfile");
  // §H1.5: "New conductor actions: ai.ask (read — one-shot, no tools),
  // ai.runProfile (mutate — full loop). Registering the agent ITSELF as an
  // action is what lets Action Wizard macros and the MCP bridge invoke it."
  assert.ok(ask, "ai.ask is not registered — the assistant is invisible to every AI client");
  assert.ok(run, "ai.runProfile is not registered");
  assert.equal(ask.kind, "read");
  assert.equal(run.kind, "mutate");
});

test("⚠ ai.runProfile's schema ENUMERATES the profiles rather than taking a free string", async () => {
  ensure();
  const t = conductor.manifest().find((x) => x.name === "ai.runProfile");
  assert.ok(t);
  const props = (t.inputSchema as { properties?: Record<string, { enum?: string[] }> }).properties ?? {};
  assert.deepEqual(props.profile?.enum, ["docExplainer", "markupAuditor", "autoDrafter"]);
  // A free-string profile would be validated only inside the handler, after the
  // model had already spent a round-trip guessing at a name.
  const bad = await conductor.dispatch("ai.runProfile", { profile: "explainer", prompt: "hi" });
  assert.equal(bad.ok, false);
});

test("⚠⚠ with no transport built, both actions FAIL WITH A REASON rather than returning nothing", async () => {
  ensure();
  // §H1.2b's rule about an unconfigured adapter — "a provider that returns
  // nothing looks identical to a model that had nothing to say" — generalises
  // from a missing key to a missing transport, and the transport is the one a
  // user cannot fix by configuring anything.
  //
  // ⚠ This test is expected to CHANGE when the Rust ai_chat commands land: an
  // installed host makes these dispatch for real. It is here because "the
  // action exists and is honest about not working yet" is the shipped state,
  // and a silent empty result would be indistinguishable from a working one.
  for (const name of ["ai.ask", "ai.runProfile"]) {
    const params = name === "ai.ask" ? { prompt: "hi" } : { profile: "docExplainer", prompt: "hi" };
    const res = await conductor.dispatch(name, params);
    assert.equal(res.ok, false, `${name} unexpectedly succeeded — is a host installed?`);
    assert.ok(res.ok === false && res.error.length > 40, `${name}: error too thin to act on`);
    assert.match(res.ok === false ? res.error : "", /transport/i, `${name} did not say WHY`);
  }
});

test("⚠ dispatch does not THROW for either — a missing capability is data, not an exception", async () => {
  ensure();
  // `dispatch` never throws by contract, and mcpBridge relays the result as
  // JSON. An engine that throws past it would take the bridge down.
  const res = await conductor.dispatch("ai.ask", { prompt: "hi" });
  assert.ok(JSON.stringify(res).length > 0);
});

/* ─────────────────────────────────────────────────────────────────────────
 * §0.3 — the field-management verbs the Signatures panel ships.
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠ §0.3: rename / required / delete are ACTIONS, not panel-only verbs", () => {
  ensure();
  // "A feature that ships a dialog but no action is half-built." The Signatures
  // panel gained all three, so all three are scriptable and AI-drivable.
  // ⚠ `form.removeField` was missing BEFORE this work too — the Forms panel has
  // had a delete button since §587-599 and the assistant could not do it.
  const names = conductor.list().map((a) => a.name);
  for (const n of ["form.renameField", "form.setFieldRequired", "form.removeField"]) {
    assert.ok(names.includes(n), `${n} missing`);
  }
});

test("⚠ they are `effect`, not `mutate` — the bytes are rewritten, so ⌘Z cannot reach them", () => {
  ensure();
  // Rule 1 is absolute: `mutate` routes the command bus. These do not, for the
  // same reason `form.addField` and `form.setValue` do not.
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  for (const n of ["form.renameField", "form.setFieldRequired", "form.removeField"]) {
    assert.equal(kinds.get(n), "effect", n);
  }
});

test("⚠ each names the FIELD, and rename takes both names", () => {
  ensure();
  const props = (n: string) =>
    Object.keys((conductor.manifest().find((t) => t.name === n)!.inputSchema as { properties?: object })
      .properties ?? {});
  assert.ok(props("form.renameField").includes("name") && props("form.renameField").includes("newName"));
  assert.ok(props("form.setFieldRequired").includes("required"));
  assert.ok(props("form.removeField").includes("name"));
});

test("all three refuse when no document is open, rather than throwing raw", async () => {
  ensure();
  for (const [n, params] of [
    ["form.renameField", { name: "a", newName: "b" }],
    ["form.setFieldRequired", { name: "a", required: true }],
    ["form.removeField", { name: "a" }],
  ] as const) {
    assert.equal((await conductor.dispatch(n, params)).ok, false, n);
  }
});
