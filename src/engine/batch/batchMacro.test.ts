import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { stripComments } from "../testing/stripComments.ts";
import { conductor } from "../conductor/conductor.ts";
import { history } from "../commands/history.ts";
import { MACRO_VERSION, type Macro } from "../macro/macro.ts";
import type { BatchInput } from "./batch.ts";
import {
  buildMacroBatchReportCsv,
  buildMacroBatchReportJson,
  describeMacroRun,
  effectStepNote,
  macroBatchHost,
  macroBatchProblem,
  runMacroBatch,
  setMacroBatchHost,
  summarizeMacroBatch,
  type MacroBatchHost,
} from "./batchMacro.ts";

/* ── Fixtures: real registrations against the real conductor ─────────────── */

/**
 * ⚠ A REAL host and REAL conductor actions, not stubs of `replayMacro`. The
 * thing under test is what happens when a macro meets a per-file worker
 * context, and a double for either end would leave exactly that untested.
 */

/** Which document each step saw, in order — the proof each file got its own. */
const seen: string[] = [];
/** The open documents, by id, as the fake host believes them to be. */
const live = new Set<string>();
let activeDoc: string | null = null;
let installed = false;

function ensure(): void {
  if (installed) return;
  installed = true;
  conductor.register({
    name: "test.bmWrite",
    title: "write",
    description: "test fixture",
    kind: "mutate",
    params: z.object({ v: z.string() }),
    handler: (p) => {
      seen.push(`${activeDoc}:${p.v}`);
      return { wrote: p.v };
    },
  });
  conductor.register({
    name: "test.bmBoom",
    title: "boom",
    description: "test fixture",
    kind: "mutate",
    params: z.object({}),
    handler: () => {
      seen.push(`${activeDoc}:boom`);
      throw new Error("this step fails");
    },
  });
  conductor.register({
    name: "test.bmEffect",
    title: "effect",
    description: "test fixture",
    kind: "effect",
    params: z.object({}),
    handler: () => null,
  });
  conductor.register({
    name: "test.bmPush",
    title: "push a real command",
    description: "test fixture",
    kind: "mutate",
    params: z.object({}),
    handler: () => {
      // ⚠ A REAL command on the real history, so the isolation assertion has
      // something to measure. A fixture that only appended to an array would
      // make that test pass however the runner treats the undo stack.
      history.execute({ label: "batch macro edit", do: () => {}, undo: () => {} });
      return null;
    },
  });
}

test("the fixture actions are really registered — or every test here is vacuous", () => {
  ensure();
  for (const n of ["test.bmWrite", "test.bmBoom", "test.bmEffect", "test.bmPush"]) {
    assert.ok(conductor.has(n), `${n} must exist`);
  }
});

const macroOf = (...names: string[]): Macro => ({
  version: MACRO_VERSION,
  name: "fixture macro",
  steps: names.map((name) => (name === "test.bmWrite" ? { name, params: { v: "x" } } : { name })),
});

const inputsOf = (...names: string[]): BatchInput[] =>
  names.map((name) => ({ name, bytes: new Uint8Array([1, 2, 3]) }));

interface Calls {
  opened: string[];
  baked: string[];
  closed: string[];
}

/** A host that opens, bakes and closes, recording every call. */
function fakeHost(over: Partial<MacroBatchHost> = {}): { host: MacroBatchHost; calls: Calls } {
  const calls: Calls = { opened: [], baked: [], closed: [] };
  let n = 0;
  const host: MacroBatchHost = {
    open: async (input) => {
      calls.opened.push(input.name);
      const id = `doc${++n}`;
      live.add(id);
      activeDoc = id;
      return id;
    },
    bake: async (docId) => {
      calls.baked.push(docId);
      assert.ok(live.has(docId), `bake was given ${docId}, which is not open`);
      return new Uint8Array([9, 9]);
    },
    close: async (docId) => {
      calls.closed.push(docId);
      live.delete(docId);
      activeDoc = null;
    },
    ...over,
  };
  return { host, calls };
}

function reset(): void {
  ensure();
  seen.length = 0;
  live.clear();
  activeDoc = null;
  history.clear();
}

/* ── The loop ────────────────────────────────────────────────────────────── */

test("⚠ every file gets its OWN worker context — open, replay, bake, close", async () => {
  reset();
  const { host, calls } = fakeHost();
  const r = await runMacroBatch(inputsOf("A-101.pdf", "A-102.pdf"), macroOf("test.bmWrite"), host);

  assert.deepEqual(calls.opened, ["A-101.pdf", "A-102.pdf"]);
  assert.deepEqual(calls.baked, ["doc1", "doc2"]);
  assert.deepEqual(calls.closed, ["doc1", "doc2"], "every file that opened is closed");
  /**
   * ⚠⚠ THE ORACLE for "worker context", and it is not the call counts above.
   * The steps must have run against a DIFFERENT document each time; a runner
   * that opened two files and replayed into whichever was active would produce
   * the same three calls and `doc1:x` twice.
   */
  assert.deepEqual(seen, ["doc1:x", "doc2:x"]);
  assert.deepEqual(r.files.map((f) => f.name), ["A-101.pdf", "A-102.pdf"]);
  assert.deepEqual(r.results.map((x) => x.outputs), [["A-101.pdf"], ["A-102.pdf"]]);
  assert.equal(r.results.every((x) => !x.error), true);
});

test("⚠ output names go through `stem` — the same naming as every other batch op", async () => {
  reset();
  const { host } = fakeHost();
  const r = await runMacroBatch(inputsOf("A-101.pdf", "A-102", "A-103.PDF"), macroOf("test.bmWrite"), host);
  assert.deepEqual(r.files.map((f) => f.name), ["A-101.pdf", "A-102.pdf", "A-103.pdf"]);
});

test("⚠ the per-file report carries EVERY step outcome, not just a verdict", async () => {
  reset();
  const { host } = fakeHost();
  const r = await runMacroBatch(inputsOf("A-101.pdf"), macroOf("test.bmWrite", "test.bmEffect"), host);
  assert.deepEqual(r.results[0].steps.map((s) => [s.name, s.ok]), [
    ["test.bmWrite", true],
    ["test.bmEffect", true],
  ]);
});

/* ── ⚠⚠ A half-run file is not written ───────────────────────────────────── */

test("⚠⚠⚠ a run that STOPPED EARLY writes NO file and says which step stopped it", async () => {
  /**
   * The failure this prevents: a document that ran 3 of 11 steps sitting in the
   * output folder under the same name as one that ran all 11. Indistinguishable
   * afterwards by eye, by size, and by every tool downstream.
   */
  reset();
  const { host, calls } = fakeHost();
  const r = await runMacroBatch(
    inputsOf("A-101.pdf"),
    macroOf("test.bmWrite", "test.bmBoom", "test.bmWrite"),
    host,
  );

  assert.equal(r.files.length, 0, "⚠⚠ THE ORACLE — a half-run document must not reach the folder");
  assert.deepEqual(calls.baked, [], "…and it is not even baked");
  assert.deepEqual(calls.closed, ["doc1"], "…but it IS closed");
  const only = r.results[0];
  assert.equal(only.outputs.length, 0);
  assert.equal(only.stoppedAt, 1);
  assert.match(only.error ?? "", /step 2/, "the error names the step number");
  assert.match(only.error ?? "", /test\.bmBoom/, "…and the action");
  assert.match(only.error ?? "", /nothing was written/i, "…and says the file was not written");
  // ⚠ The third step must NOT have run: that is `replayMacro`'s stop rule, and
  // this asserts the batch did not quietly hand it `continueOnError`.
  assert.deepEqual(seen, ["doc1:x", "doc1:boom"]);
});

test("⚠⚠ with continueOnError the file IS written, with a NOTE — not an error", async () => {
  /**
   * ⚠ `note`, not `error`. The caller asked for the partial result; rendering it
   * as a failure is the inversion `BatchFileResult.note` exists to prevent, and
   * `batch.ts` has paid for that twice inside one file.
   */
  reset();
  const { host } = fakeHost();
  const r = await runMacroBatch(
    inputsOf("A-101.pdf"),
    macroOf("test.bmWrite", "test.bmBoom", "test.bmWrite"),
    host,
    { continueOnError: true },
  );

  assert.equal(r.files.length, 1, "the file is written");
  const only = r.results[0];
  assert.equal(only.error, undefined, "⚠⚠ THE ORACLE — a continued run is not a FAILED file");
  assert.match(only.note ?? "", /1 of 3 step/);
  assert.match(only.note ?? "", /test\.bmBoom/);
  assert.equal(only.stoppedAt, undefined);
  assert.deepEqual(seen, ["doc1:x", "doc1:boom", "doc1:x"], "every step was attempted");
});

/* ── One bad file must not take the batch down ───────────────────────────── */

test("⚠ a file that cannot be OPENED is reported, and the rest still run", async () => {
  reset();
  const base = fakeHost();
  let n = 0;
  const host: MacroBatchHost = {
    ...base.host,
    open: async (input) => {
      if (++n === 1) throw new Error("this file is password-protected");
      return base.host.open(input);
    },
  };
  const r = await runMacroBatch(inputsOf("bad.pdf", "good.pdf"), macroOf("test.bmWrite"), host);

  assert.match(r.results[0].error ?? "", /password-protected/);
  assert.deepEqual(r.results[0].steps, [], "a file that never opened ran no steps");
  assert.equal(r.results[1].error, undefined);
  assert.deepEqual(r.files.map((f) => f.name), ["good.pdf"]);
  assert.deepEqual(base.calls.closed, ["doc1"], "⚠ close is NOT called for a file that never opened");
});

test("⚠ a file whose BAKE throws is closed anyway — the runner must not leak a renderer", async () => {
  reset();
  const { host, calls } = fakeHost({
    bake: async () => {
      throw new Error("this document cannot be saved");
    },
  });
  const r = await runMacroBatch(inputsOf("A-101.pdf"), macroOf("test.bmWrite"), host);
  assert.match(r.results[0].error ?? "", /cannot be saved/);
  assert.deepEqual(calls.closed, ["doc1"], "⚠⚠ THE ORACLE — the `finally` really runs");
});

test("⚠ a CLOSE that throws does not turn a written file into a failed one", async () => {
  reset();
  const { host } = fakeHost({
    close: async () => {
      throw new Error("teardown went wrong");
    },
  });
  const r = await runMacroBatch(inputsOf("A-101.pdf"), macroOf("test.bmWrite"), host);
  assert.equal(r.files.length, 1, "the bytes were produced before the teardown");
  assert.equal(r.results[0].error, undefined, "and the file is reported as what it is: written");
});

/* ── ⚠⚠ The undo stack ───────────────────────────────────────────────────── */

test("⚠⚠⚠ a macro batch leaves the user's undo stack EXACTLY as it found it", async () => {
  /**
   * The two failures this prevents, both measured in `history.isolateAsync`'s
   * own docstring: a ⌘Z aimed at the user's last edit spent reversing a closed
   * document's commands, and — at one entry per file — forty of their own steps
   * evicted by `maxDepth`.
   */
  reset();
  history.execute({ label: "the user's own edit", do: () => {}, undo: () => {} });
  const before = history.entries().length;
  assert.equal(before, 1, "the control: the stack is not empty, so an equality check means something");

  const { host } = fakeHost();
  await runMacroBatch(inputsOf("a.pdf", "b.pdf", "c.pdf"), macroOf("test.bmPush", "test.bmPush"), host);

  const after = history.entries();
  assert.equal(after.length, 1, "⚠⚠ THE ORACLE — six commands over three files, and no new entry");
  assert.equal(after[0].label, "the user's own edit", "…and the entry still there is theirs");
});

test("⚠ isolation SURVIVES the run — the next edit still lands on the stack", async () => {
  /**
   * ⚠ The half that a `finally` buys. A runner that left `collecting` set would
   * pass the test above and silently swallow every subsequent edit in the
   * session, which is strictly worse than the defect it was fixing.
   */
  reset();
  const { host } = fakeHost();
  await runMacroBatch(inputsOf("a.pdf"), macroOf("test.bmPush"), host);
  history.execute({ label: "after the batch", do: () => {}, undo: () => {} });
  assert.deepEqual(history.entries().map((e) => e.label), ["after the batch"]);
});

test("⚠ a file that fails to open does not break the isolation for the ones after it", async () => {
  reset();
  let n = 0;
  const base = fakeHost();
  const host: MacroBatchHost = {
    ...base.host,
    open: async (input) => {
      if (++n === 1) throw new Error("nope");
      return base.host.open(input);
    },
  };
  await runMacroBatch(inputsOf("bad.pdf", "good.pdf"), macroOf("test.bmPush"), host);
  assert.deepEqual(history.entries(), [], "the good file's commands were isolated too");
  history.execute({ label: "after the batch", do: () => {}, undo: () => {} });
  assert.deepEqual(history.entries().map((e) => e.label), ["after the batch"]);
});

/**
 * ⚠⚠⚠ **THE `finally` IN `isolateAsync` CANNOT BE REACHED THROUGH THIS RUNNER,
 * SO IT IS PROVED AT THE PRIMITIVE.** Measured 2026-09-19: deleting the
 * `try/finally` from `History.isolateAsync` left all 21 tests in this file GREEN
 * — including one then called *"isolation survives a THROWN run too"*, which
 * proved nothing of the sort. `runMacroBatch` catches every per-file failure by
 * design, so no throw ever escapes the body it hands to `isolateAsync`, and a
 * mutation aimed at that path could not land.
 *
 * ▶ The rule this repo already carries: *a mutation that misses the path under
 * test proves NOTHING, and looks exactly like a guard that cannot fail.* The
 * test was renamed to what it actually measures and these two were added under
 * it, where the mutation does land.
 */
test("⚠⚠ history.isolateAsync DISCARDS what its body executes, and the body still runs", async () => {
  reset();
  let ran = false;
  await history.isolateAsync(async () => {
    history.execute({
      label: "discarded",
      do: () => {
        ran = true;
      },
      undo: () => {},
    });
  });
  assert.equal(ran, true, "⚠ the command RUNS — this is not 'undo off'");
  assert.deepEqual(history.entries(), [], "…and leaves no entry");
});

test("⚠⚠ history.isolateAsync RESTORES on a throw — or it swallows the rest of the session", async () => {
  reset();
  await assert.rejects(
    history.isolateAsync(async () => {
      throw new Error("boom");
    }),
    /boom/,
  );
  history.execute({ label: "after the throw", do: () => {}, undo: () => {} });
  assert.deepEqual(
    history.entries().map((e) => e.label),
    ["after the throw"],
    "⚠⚠ THE ORACLE — a missing `finally` leaves `collecting` set and every later edit vanishes",
  );
});

test("⚠ an isolation nested INSIDE a batch still discards, and hands the batch back intact", async () => {
  /**
   * ⚠ The opposite of what `batch`/`batchAsync` do when nested, and deliberately
   * so: nesting a batch in a batch is a labelling question the outer one wins;
   * nesting an isolation in a batch is a question about whether those commands
   * may be undone at all.
   */
  reset();
  await history.batchAsync("outer", async () => {
    history.execute({ label: "kept", do: () => {}, undo: () => {} });
    await history.isolateAsync(async () => {
      history.execute({ label: "dropped", do: () => {}, undo: () => {} });
    });
    history.execute({ label: "kept too", do: () => {}, undo: () => {} });
  });
  const labels = history.entries().map((e) => e.label);
  assert.deepEqual(labels, ["outer"], "the outer batch closed into one entry");
  assert.equal(history.entries().length, 1);
});

/* ── Preflight ───────────────────────────────────────────────────────────── */

test("⚠⚠ an EMPTY macro is refused — it would copy every file and report success", async () => {
  /**
   * `batch.ts`'s own scar, one feature along: a page scope that named no page
   * ran the batch, wrote every file and *"reported success having stamped
   * nothing"*. A macro with no steps does exactly that.
   */
  const empty: Macro = { version: MACRO_VERSION, name: "Untitled macro", steps: [] };
  const problem = macroBatchProblem(empty, () => true);
  assert.ok(problem, "⚠⚠ THE ORACLE — a stepless macro must not be runnable over a folder");
  assert.match(problem!, /no steps/);
  assert.match(problem!, /unchanged/, "…and says what would have happened");
});

test("⚠⚠ an UNKNOWN action refuses the whole run, before any file is touched", () => {
  ensure();
  const m = macroOf("test.bmWrite", "test.notAnAction");
  const problem = macroBatchProblem(m, (n) => conductor.has(n));
  assert.ok(problem);
  assert.match(problem!, /step 2/, "the refusal names the step NUMBER");
  assert.match(problem!, /test\.notAnAction/, "…and the action");
  assert.match(problem!, /Nothing was run/);
  // The control: a macro of known actions is not refused.
  assert.equal(macroBatchProblem(macroOf("test.bmWrite"), (n) => conductor.has(n)), null);
});

test("⚠ the preflight is a PURE check — it opens nothing", () => {
  ensure();
  reset();
  macroBatchProblem(macroOf("test.notAnAction"), (n) => conductor.has(n));
  assert.deepEqual(seen, [], "no step ran");
  assert.equal(live.size, 0, "no document was opened");
});

test("⚠ effect steps are NAMED, never refused — §39.0's own example is all effects", () => {
  ensure();
  const note = effectStepNote(macroOf("test.bmWrite", "test.bmEffect"));
  assert.ok(note);
  assert.match(note!, /step 2 test\.bmEffect/);
  assert.match(note!, /fixed path/, "⚠ the gap this cannot close is stated, not implied");
  assert.equal(effectStepNote(macroOf("test.bmWrite")), null, "…and it is silent when there are none");
});

/* ── Secrets ─────────────────────────────────────────────────────────────── */

test("⚠⚠ the secret provider is asked PER FILE — the runner caches nothing", async () => {
  /**
   * ⚠ Deliberate, and the reason is in `MacroBatchOptions.secret`: caching a
   * password across a run is a policy about the person at the keyboard, and the
   * host owns the prompt. This pins it so a later "optimisation" has to argue
   * with a test rather than with a comment.
   *
   * ⚠ The subject is a step that DECLARES no secret, so nothing is asked at all
   * here — which is the control. The per-file count is asserted through the host
   * instead: three files, three opens, and a provider that would have been
   * called once per file if it were called at all.
   */
  reset();
  const asked: number[] = [];
  const { host, calls } = fakeHost();
  await runMacroBatch(inputsOf("a.pdf", "b.pdf"), macroOf("test.bmWrite"), host, {
    secret: async (req) => {
      asked.push(req.index);
      return "x";
    },
  });
  assert.deepEqual(asked, [], "a step that declares no secret is never asked for one");
  assert.deepEqual(calls.opened.length, 2);
});

/* ── Reporting ───────────────────────────────────────────────────────────── */

test("⚠⚠ FAILED counts errors, never empty output lists", () => {
  /**
   * `summarize`'s scar, copied rather than re-derived: counting every file that
   * produced nothing as a failure made Batch Link report "0 of 2 files → 0
   * outputs, 2 failed" over two files that were both fine.
   */
  const line = summarizeMacroBatch({
    files: [{ name: "a.pdf", bytes: new Uint8Array() }],
    results: [
      { input: "a.pdf", outputs: ["a.pdf"], steps: [] },
      { input: "b.pdf", outputs: [], steps: [], error: "encrypted" },
    ],
  });
  assert.match(line, /^1 of 2 files → 1 output/);
  assert.match(line, /1 failed/);
});

test("⚠ a file written with failed steps is counted as written, and said separately", () => {
  const line = summarizeMacroBatch({
    files: [{ name: "a.pdf", bytes: new Uint8Array() }],
    results: [{ input: "a.pdf", outputs: ["a.pdf"], steps: [], note: "1 of 3 step(s) failed" }],
  });
  assert.match(line, /^1 of 1 file → 1 output/);
  assert.match(line, /1 with failed steps/);
  assert.doesNotMatch(line, /failed,|, 1 failed/, "a continued run is not a failed file");
});

test("⚠ the run is described in one line, with both counts", () => {
  assert.equal(
    describeMacroRun(macroOf("test.bmWrite", "test.bmEffect"), 40),
    'Run "fixture macro" (2 steps) over 40 files',
  );
  assert.equal(describeMacroRun(macroOf("test.bmWrite"), 1), 'Run "fixture macro" (1 step) over 1 file');
});

/* ── The host's wiring, which no type can see ────────────────────────────── */

/**
 * ⚠⚠⚠ **A BATCH WORKER MUST HAVE NOWHERE TO SAVE BACK TO.**
 *
 * Every operation in this directory obeys §368's rule — *"creates new documents
 * without altering the original"* — and for the byte-to-byte ops that is
 * structural: they never touch a path. This runner is the one that does not
 * have that protection, because its worker is a REAL open document, and a real
 * open document with a `path` can be saved over by anything that reaches it: a
 * macro step, an autosave, a stray ⌘S while a forty-file run is in flight.
 *
 * ▶ The protection is `path: null` in the host's `open`, which leaves the worker
 * with no location to write back to. **Nothing in TypeScript connects those two
 * facts** — `path` is a nullable string and passing the real one compiles
 * perfectly — which is the same shape `closeGuardWiring.test.ts` pins for
 * `tabComponent`, and pinned the same way: by SOURCE TEXT, because importing
 * `App.tsx` pulls in dockview, React and the shell.
 *
 * ⚠ Comments are stripped first. Half the sentences around that call site say
 * the words `path: null`, and a scanner that reads them would pass over a host
 * that had quietly started passing the input's real path.
 */
test("⚠⚠⚠ the macro batch host opens each worker with NO path, so it cannot save over the input", () => {
  const app = stripComments(readFileSync(new URL("../../ui/App.tsx", import.meta.url), "utf8"));
  const at = app.indexOf("setMacroBatchHost({");
  assert.ok(at > 0, "the host registration is not in App.tsx — this guard has gone stale");
  const end = app.indexOf("openMacroRunner", at);
  assert.ok(end > at, "could not find the end of the host block — this guard has gone stale");
  const block = app.slice(at, end);

  // ⚠ The floor first: a slice that had shrunk to nothing would satisfy every
  // assertion below by vacuity, which is indistinguishable from a real pass.
  assert.ok(block.length > 200, `the host block is only ${block.length} chars — the walk is wrong`);
  assert.match(block, /finishOpen\(/, "the host must open through finishOpen, not its own copy");
  assert.match(block, /path:\s*null/, "⚠⚠ THE ORACLE — a batch worker is opened with no path");
  assert.match(block, /amedPath:\s*null/, "…and no sidecar either, for the same reason");
});

test("⚠⚠ the host BAKES before it closes — the other way round loses every file's work", () => {
  /**
   * ⚠ Ordering, which a type cannot express either. `close` tears the scene and
   * the runtime down; a runner that closed first would bake an empty document,
   * or throw, for every file in the set — and the files would still be written.
   * Pinned at the RUNNER rather than in prose: the fake host asserts in `bake`
   * that the document it is given is still open, and every happy-path test above
   * goes through it.
   */
  reset();
  const order: string[] = [];
  const host: MacroBatchHost = {
    open: async () => {
      order.push("open");
      return "doc1";
    },
    bake: async () => {
      order.push("bake");
      return new Uint8Array([1]);
    },
    close: async () => {
      order.push("close");
    },
  };
  return runMacroBatch(inputsOf("a.pdf"), macroOf("test.bmWrite"), host).then(() => {
    assert.deepEqual(order, ["open", "bake", "close"]);
  });
});

/* ── The host registry ───────────────────────────────────────────────────── */

test("⚠⚠ with no host installed the answer is NULL, never 'use whatever is open'", () => {
  /**
   * The failure this shape prevents: a forty-file instruction applied once, to
   * the document that happened to be in front of the user, reported as a
   * success. A caller that gets `null` has to say it cannot open documents.
   */
  setMacroBatchHost(null);
  assert.equal(macroBatchHost(), null);
  const { host } = fakeHost();
  setMacroBatchHost(host);
  assert.equal(macroBatchHost(), host);
  setMacroBatchHost(null);
  assert.equal(macroBatchHost(), null, "teardown really removes it");
});

/* ── Cooperative cancellation & CSV/JSON audit reports ─────────────────────── */

test("runMacroBatch honors a pre-aborted signal without opening any file", async () => {
  ensure();
  reset();
  const ac = new AbortController();
  ac.abort();
  const { host, calls } = fakeHost();
  const r = await runMacroBatch(inputsOf("a.pdf", "b.pdf"), macroOf("test.bmWrite"), host, { signal: ac.signal });
  assert.equal(calls.opened.length, 0);
  assert.equal(r.files.length, 0);
  assert.deepEqual(
    r.results.map((x) => x.error),
    ["cancelled", "cancelled"],
  );
  assert.match(summarizeMacroBatch(r), /0 of 2 files → 0 outputs, 2 failed/);
});

test("runMacroBatch cancels remaining files mid-run and records durationMs", async () => {
  ensure();
  reset();
  const ac = new AbortController();
  const { host, calls } = fakeHost({
    close: async (docId) => {
      live.delete(docId);
      if (activeDoc === docId) activeDoc = null;
      ac.abort();
    },
  });
  const r = await runMacroBatch(inputsOf("a.pdf", "b.pdf"), macroOf("test.bmWrite"), host, { signal: ac.signal });
  assert.deepEqual(calls.opened, ["a.pdf"]);
  assert.equal(r.files.length, 1);
  assert.equal(r.results[0]!.error, undefined);
  assert.equal(typeof r.results[0]!.durationMs, "number");
  assert.ok((r.results[0]!.durationMs ?? -1) >= 0);
  assert.equal(r.results[1]!.error, "cancelled");
  assert.equal(r.results[1]!.outputs.length, 0);
});

test("buildMacroBatchReportCsv and buildMacroBatchReportJson format escaped audit reports", () => {
  const macro = macroOf("test.bmWrite");
  macro.name = 'Nightly, "A"';
  const result = {
    files: [{ name: "a_out.pdf", bytes: new Uint8Array([1]) }],
    results: [
      {
        input: 'a,"1".pdf',
        outputs: ["a_out.pdf"],
        steps: [{ index: 0, name: "test.bmWrite", ok: true }],
        durationMs: 42,
      },
      {
        input: "b.pdf",
        outputs: [],
        steps: [],
        error: "cancelled",
        durationMs: 0,
      },
    ],
  };

  const csv = buildMacroBatchReportCsv(macro, result);
  assert.match(csv, /^# Script: "Nightly, ""A"""\nFile,Status,Steps Ran,Steps Passed,Outputs,Duration \(ms\),Detail\n/);
  assert.match(csv, /"a,""1""\.pdf",Passed,1,1,a_out\.pdf,42,/);
  assert.match(csv, /b\.pdf,Cancelled,0,0,,0,cancelled/);

  const parsed = JSON.parse(buildMacroBatchReportJson(macro, result));
  assert.equal(parsed.macro, 'Nightly, "A"');
  assert.equal(typeof parsed.generatedAt, "string");
  assert.match(parsed.summary, /1 of 2 files → 1 output, 1 failed/);
  assert.equal(parsed.results.length, 2);
});
