import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { stripComments } from "../engine/testing/stripComments.ts";
import { promptAction, usePromptStore } from "./promptStore.ts";

/**
 * The app's single-line text prompt queue, and the ban that keeps
 * `window.prompt` out of the codebase.
 */

const reset = () => usePromptStore.setState({ queue: [] });

test("a submitted request resolves with the entered text, and only after submit", async () => {
  reset();
  let settled: string | null | "pending" = "pending";
  const p = promptAction({ title: "Rename", label: "Name", initial: "Draft" }).then((v) => (settled = v));

  await Promise.resolve();
  assert.equal(settled, "pending", "resolved before user submitted");

  const { id } = usePromptStore.getState().queue[0]!;
  usePromptStore.getState().submit(id, "Final");
  await p;
  assert.equal(settled, "Final");
  assert.equal(usePromptStore.getState().queue.length, 0);
});

test("a cancelled request resolves NULL", async () => {
  reset();
  const p = promptAction({ title: "Rename" });
  const { id } = usePromptStore.getState().queue[0]!;
  usePromptStore.getState().cancel(id);
  assert.equal(await p, null);
});

test("cancelAll resolves every pending prompt with NULL and clears queue", async () => {
  reset();
  const a = promptAction({ title: "One" });
  const b = promptAction({ title: "Two" });
  assert.equal(usePromptStore.getState().queue.length, 2);
  usePromptStore.getState().cancelAll();
  assert.equal(usePromptStore.getState().queue.length, 0);
  assert.deepEqual(await Promise.all([a, b]), [null, null]);
});

test("unknown ids are no-ops for both submit and cancel", async () => {
  reset();
  const p = promptAction({ title: "Real prompt" });
  const stale = usePromptStore.getState().queue[0]!.id - 1;
  usePromptStore.getState().submit(stale, "Should ignore");
  usePromptStore.getState().cancel(stale);
  assert.equal(usePromptStore.getState().queue.length, 1);
  usePromptStore.getState().cancel(usePromptStore.getState().queue[0]!.id);
  assert.equal(await p, null);
});

test("ids are monotonic across requests", () => {
  reset();
  void promptAction({ title: "One" });
  const first = usePromptStore.getState().queue[0]!.id;
  usePromptStore.getState().cancel(first);
  void promptAction({ title: "Two" });
  assert.ok(usePromptStore.getState().queue[0]!.id > first);
  usePromptStore.getState().cancelAll();
});

test("queue is oldest-first with defaults for initial and confirmLabel", () => {
  reset();
  void promptAction({ title: "First" });
  void promptAction({ title: "Second", initial: "abc", confirmLabel: "Add" });
  const q = usePromptStore.getState().queue;
  assert.deepEqual(q.map((x) => x.title), ["First", "Second"]);
  assert.deepEqual(q.map((x) => x.initial), ["", "abc"]);
  assert.deepEqual(q.map((x) => x.confirmLabel), ["OK", "Add"]);
  usePromptStore.getState().cancelAll();
});

// ── Source scans ───────────────────────────────────────────────────────────

const here = fileURLToPath(new URL(".", import.meta.url));
const src = (rel: string) => readFileSync(join(here, rel), "utf8");

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (/\.tsx?$/.test(name) && !name.includes(".test.")) out.push(full);
  }
  return out;
}

test("NOTHING under src/ui or src/engine calls window.prompt — use promptAction", () => {
  const files = sources(join(here, "..", "ui")).concat(sources(join(here, "..", "engine")));
  assert.ok(files.length > 50, `only ${files.length} sources scanned — the sweep is vacuous`);
  const offenders = files.filter((f) => /window\.prompt\s*\(/.test(stripComments(readFileSync(f, "utf8"))));
  assert.deepEqual(
    offenders.map((f) => f.slice(f.indexOf("/src/") + 1)),
    [],
    "window.prompt should not be used — use promptAction",
  );
});

test("stripComments does not remove real window.prompt calls or leave prose behind", () => {
  const fixture = [
    "// window.prompt('prose')",
    "/* window.prompt('block prose') */",
    "const x = window.prompt('real call');",
  ].join("\n");
  const stripped = stripComments(fixture);
  assert.match(stripped, /window\.prompt\('real call'\)/);
  assert.doesNotMatch(stripped, /prose/);
});

test("every class the prompt dialog uses exists in tokens.css", () => {
  const dialog = src("../ui/PromptDialog.tsx");
  const css = src("../theme/tokens.css");
  const used = new Set<string>();
  const body = dialog.replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
  for (const m of body.matchAll(/className="([^"]*)"/g)) {
    for (const c of m[1].split(/\s+/)) if (c) used.add(c);
  }
  assert.ok(used.size >= 4, `only ${used.size} classes parsed — Scan is vacuous`);
  assert.deepEqual([...used].filter((c) => !css.includes(`.${c}`)), []);
});
