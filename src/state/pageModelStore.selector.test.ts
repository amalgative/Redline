import { test } from "node:test";
import { stripComments as sharedStripComments } from "../engine/testing/stripComments.ts";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { usePageModelStore } from "./pageModelStore.ts";

/**
 * The empty-model reference, and why it is one reference.
 *
 * ⚠⚠ **A `?? []` inside a store getter used as a zustand SELECTOR unmounts the
 * app.** A fresh array literal is a new reference every call, so
 * `useSyncExternalStore` never sees a stable snapshot, re-renders to get one,
 * gets another new array, and loops until React tears down the tree. The page
 * goes blank and the only clue is *"The result of getSnapshot should be cached
 * to avoid an infinite loop"*.
 *
 * ⚠ **Invisible to all five gates.** It type-checks, it builds, and no test
 * catches it, because nothing in this repo renders a component. `FormsPanel`
 * shipped with it and took the whole app down on opening the panel — found only
 * by clicking the button.
 */

test("⚠⚠ modelOf returns the SAME reference for an unknown doc, every time", () => {
  const s = usePageModelStore.getState();
  const a = s.modelOf("no-such-doc");
  const b = s.modelOf("no-such-doc");
  const c = s.modelOf("another-missing-doc");
  assert.equal(a, b, "two calls returned different arrays — a selector on this loops");
  assert.equal(a, c, "every empty result must be the same reference");
  assert.deepEqual(a, []);
});

test("⚠⚠ modelOf returns the SAME reference for a null doc id", () => {
  // The case that actually fired: no document open.
  const s = usePageModelStore.getState();
  assert.equal(s.modelOf(null), s.modelOf(null));
  assert.equal(s.modelOf(null), s.modelOf("missing"), "both empty paths must agree");
});

test("a seeded model is returned by reference, not copied", () => {
  const s = usePageModelStore.getState();
  const model = [{ src: 0, rotate: 0 as const }];
  usePageModelStore.getState().setModel("doc-x", model as never);
  assert.equal(usePageModelStore.getState().modelOf("doc-x"), usePageModelStore.getState().modelOf("doc-x"));
  usePageModelStore.getState().clearDoc("doc-x");
  // ⚠ And after clearing it must fall back to the SHARED empty, not a fresh one.
  assert.equal(usePageModelStore.getState().modelOf("doc-x"), s.modelOf(null));
});

test("⚠ the shared empty cannot be mutated into everyone else's problem", () => {
  const empty = usePageModelStore.getState().modelOf(null);
  // Frozen, so a caller that pushes throws here instead of silently seeding
  // every document that has no model.
  assert.throws(() => (empty as unknown as unknown[]).push({}), TypeError);
});

/** Strip JSX/block/line comments — a comment naming the bug is not the bug. */
/**
 * ⚠ Delegates to `engine/testing/stripComments.ts`. This file used to carry its
 * own regex copy, which deleted the rest of any line after a `//` inside a
 * STRING — a URL was enough. The JSX-comment pass stays here because it is
 * specific to what this test reads.
 */
function stripComments(src: string): string {
  return sharedStripComments(src.replace(/\{\/\*[\s\S]*?\*\/\}/g, ""));
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = `${dir}/${e.name}`;
    if (e.isDirectory()) sourceFiles(full, out);
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(full);
  }
  return out;
}

/**
 * A zustand selector whose body produces a NEW reference per call.
 *
 * ⚠⚠ Three separate patterns, not one alternation. The first attempt was a
 * single regex with `=>`-prefixed alternatives after a lazy gap — and those
 * alternatives **could never fire**, because the prefix had already consumed
 * the `=>`. It reported zero offenders while being structurally blind to
 * `(s) => ({ ... })`, the commonest zustand anti-pattern of all. The self-check
 * below is what caught that, and it is the reason a clean sweep means anything.
 */
const SELECTOR = String.raw`use\w+Store\(\s*\(?\s*\w+\s*\)?\s*=>`;
const FATAL: readonly { why: string; re: RegExp }[] = [
  {
    why: "builds a literal immediately",
    // `(s) => [...]`, `(s) => ({ a: 1 })`, `(s) => ({ ...x })`. The `key:` /
    // spread requirement is what keeps a block-bodied `=> { return … }` out.
    re: new RegExp(SELECTOR + String.raw`\s*\(?\s*(\[|\{\s*(\.\.\.|[\w"']+\s*:))`),
  },
  {
    why: "falls back to a literal",
    re: new RegExp(SELECTOR + String.raw`[^\n]*?(\?\?\s*\(?\s*[[{]|:\s*\(?\s*(\[\]|\{\}))`),
  },
  {
    why: "derives a new collection",
    re: new RegExp(SELECTOR + String.raw`[^\n]*?(\.filter\(|\.map\(|\.slice\(|\.concat\(|new Set|new Map)`),
  },
];

const offend = (line: string) => FATAL.find((f) => f.re.test(line));

test("⚠⚠ NO selector anywhere returns a freshly-built value — swept, not spot-checked", () => {
  // ⚠ The fix for FormsPanel is only as good as nobody "helpfully" restoring a
  // fallback that looks defensive and is fatal — and the same shape can appear
  // in any component. So this sweeps the WHOLE ui tree rather than naming one
  // file, which is what let the original survive for so long.
  const root = fileURLToPath(new URL("../ui", import.meta.url));
  const files = sourceFiles(root);
  assert.ok(files.length > 30, `only ${files.length} files scanned — the sweep is vacuous`);

  const offenders: string[] = [];
  for (const f of files) {
    for (const line of stripComments(readFileSync(f, "utf8")).split("\n")) {
      const hit = offend(line);
      if (hit) offenders.push(`${f.slice(root.length + 1)} (${hit.why}): ${line.trim().slice(0, 90)}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    "these selectors build a new value per call, which loops useSyncExternalStore " +
      `and unmounts the app:\n  ${offenders.join("\n  ")}`,
  );
});

test("⚠⚠ the sweep can SEE the shapes it looks for — a clean result must mean something", () => {
  // ⚠ The patterns ARE the test. Checked against the exact line that shipped the
  // crash, plus every other shape they claim to cover — including the one the
  // first version was blind to.
  const mustCatch = [
    "  const model = usePageModelStore((s) => (activeDocId ? s.modelOf(activeDocId) : []));",
    "  const x = useFooStore((s) => s.items ?? []);",
    "  const y = useFooStore((s) => s.items.filter((i) => i.on));",
    "  const z = useFooStore((s) => ({ a: s.a, b: s.b }));",
    "  const z2 = useFooStore((s) => ({ ...s.cfg }));",
    "  const z3 = useFooStore((s) => s.map ?? ({}));",
    "  const z4 = useFooStore((s) => s.list.concat(extra));",
    "  const w = useFooStore((s) => new Set(s.names));",
    "  const v = useFooStore((s) => [s.a, s.b]);",
  ];
  for (const l of mustCatch) assert.ok(offend(l), `the sweep would MISS: ${l.trim()}`);

  const mustNotCatch = [
    "  const model = usePageModelStore((s) => s.modelOf(activeDocId));",
    "  const a = useFooStore((s) => s.activeId);",
    "  const b = useFooStore((s) => s.setThing);",
    "  const c = useFooStore((s) => s.docs.find((d) => d.id === s.activeId)?.page ?? 0);",
  ];
  for (const l of mustNotCatch) {
    const hit = offend(l);
    assert.ok(!hit, `the sweep false-positives (${hit?.why}) on: ${l.trim()}`);
  }
});
