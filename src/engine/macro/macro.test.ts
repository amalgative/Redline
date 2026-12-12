import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { conductor } from "../conductor/conductor.ts";
import { history } from "../commands/history.ts";
import {
  MacroRecorder,
  MACRO_VERSION,
  effectSteps,
  isReplaying,
  parseMacro,
  replayMacro,
  unknownSteps,
  type Macro,
} from "./macro.ts";

/* ── Fixtures: real registrations against the real conductor ─────────────── */

const log: string[] = [];
/** Mutated by `test.macroPush`'s real undoable command. */
const pushed: string[] = [];
let installed = false;

function ensure(): void {
  if (installed) return;
  installed = true;
  conductor.register({
    name: "test.macroWrite",
    title: "write",
    description: "test fixture",
    kind: "mutate",
    params: z.object({ v: z.string(), n: z.number().default(7) }),
    handler: (p) => {
      log.push(`write:${p.v}:${p.n}`);
      return { wrote: p.v };
    },
  });
  conductor.register({
    name: "test.macroRead",
    title: "read",
    description: "test fixture",
    kind: "read",
    params: z.object({}),
    handler: () => {
      log.push("read");
      return { ok: true };
    },
  });
  conductor.register({
    name: "test.macroEffect",
    title: "effect",
    description: "test fixture",
    kind: "effect",
    params: z.object({}),
    handler: () => {
      log.push("effect");
      return null;
    },
  });
  conductor.register({
    name: "test.macroPush",
    title: "push a real command",
    description: "test fixture",
    kind: "mutate",
    params: z.object({ v: z.string() }),
    handler: (p) => {
      // ⚠ A REAL command on the real history, so the batching assertion has
      // something to measure. A fixture that only appends to an array would
      // make the one-undo-entry test pass regardless of how replay batches.
      history.execute({
        label: `push ${p.v}`,
        do: () => {
          pushed.push(p.v);
        },
        undo: () => {
          const i = pushed.lastIndexOf(p.v);
          if (i >= 0) pushed.splice(i, 1);
        },
      });
      return { pushed: p.v };
    },
  });
  conductor.register({
    name: "test.macroBoom",
    title: "boom",
    description: "test fixture",
    kind: "mutate",
    params: z.object({}),
    handler: () => {
      log.push("boom");
      throw new Error("this step fails");
    },
  });
}

test("the fixture actions are really registered — or every test here is vacuous", () => {
  ensure();
  for (const n of ["test.macroWrite", "test.macroRead", "test.macroEffect", "test.macroBoom"]) {
    assert.ok(conductor.has(n), `${n} must exist`);
  }
});

/* ── Recording ───────────────────────────────────────────────────────────── */

test("⚠ a recorder captures writing actions in dispatch order", async () => {
  ensure();
  const r = new MacroRecorder();
  r.start();
  await conductor.dispatch("test.macroWrite", { v: "a" });
  await conductor.dispatch("test.macroWrite", { v: "b" });
  const m = r.finish("two writes");
  assert.equal(m.version, MACRO_VERSION);
  assert.deepEqual(m.steps.map((s) => s.name), ["test.macroWrite", "test.macroWrite"]);
});

test("⚠⚠ the recorded params are the PARSED ones, so defaults are captured", async () => {
  // The failure this prevents: a macro that replays something subtly different
  // from what the user watched happen, and only when a default is involved.
  ensure();
  const r = new MacroRecorder();
  r.start();
  await conductor.dispatch("test.macroWrite", { v: "a" });
  const m = r.finish("defaults");
  assert.deepEqual(m.steps[0].params, { v: "a", n: 7 }, "the Zod default must be recorded");
});

test("⚠ reads are excluded by default, and included on request", async () => {
  ensure();
  const off = new MacroRecorder();
  off.start();
  await conductor.dispatch("test.macroRead", {});
  await conductor.dispatch("test.macroWrite", { v: "a" });
  assert.deepEqual(off.finish("x").steps.map((s) => s.name), ["test.macroWrite"]);

  const on = new MacroRecorder({ includeReads: true });
  on.start();
  await conductor.dispatch("test.macroRead", {});
  assert.deepEqual(on.finish("y").steps.map((s) => s.name), ["test.macroRead"]);
});

test("⚠ a FAILED dispatch is not recorded — it did not happen", async () => {
  ensure();
  const r = new MacroRecorder();
  r.start();
  await conductor.dispatch("test.macroBoom", {});
  await conductor.dispatch("test.macroWrite", { v: "ok" });
  // Invalid params, so it never reaches the handler either.
  await conductor.dispatch("test.macroWrite", { v: 42 });
  const m = r.finish("only the good one");
  assert.deepEqual(m.steps.map((s) => s.name), ["test.macroWrite"]);
});

test("⚠ start() twice does not subscribe twice and double every step", async () => {
  ensure();
  const r = new MacroRecorder();
  r.start();
  r.start();
  await conductor.dispatch("test.macroWrite", { v: "a" });
  assert.equal(r.finish("once").steps.length, 1);
});

test("⚠ finish() returns a copy — restarting must not empty a macro already handed out", async () => {
  ensure();
  const r = new MacroRecorder();
  r.start();
  await conductor.dispatch("test.macroWrite", { v: "a" });
  const m = r.finish("first");
  r.start();
  await conductor.dispatch("test.macroWrite", { v: "b" });
  r.finish("second");
  assert.equal(m.steps.length, 1, "the first macro must be unaffected");
});

test("⚠ a stopped recorder stops recording", async () => {
  ensure();
  const r = new MacroRecorder();
  r.start();
  r.cancel();
  await conductor.dispatch("test.macroWrite", { v: "a" });
  assert.equal(r.count, 0);
});

/* ── The compounding trap ────────────────────────────────────────────────── */

test("⚠⚠ a recorder left running during a replay does NOT record the replayed steps", async () => {
  // The failure this prevents: press record, play a 2-step macro, and the
  // recording grows by 2 — compounding on every subsequent play, with nothing
  // on screen to say why.
  ensure();
  const macro: Macro = {
    version: MACRO_VERSION,
    name: "played",
    steps: [
      { name: "test.macroWrite", params: { v: "x", n: 1 } },
      { name: "test.macroWrite", params: { v: "y", n: 1 } },
    ],
  };
  const r = new MacroRecorder();
  r.start();
  await replayMacro(macro);
  assert.equal(r.count, 0, "replayed steps must not enter a live recording");
  // ...and the recorder still works afterwards.
  await conductor.dispatch("test.macroWrite", { v: "real" });
  assert.equal(r.finish("after").steps.length, 1, "recording must resume after the replay");
});

test("⚠ isReplaying is false outside a replay and true inside it", async () => {
  ensure();
  assert.equal(isReplaying(), false);
  let inside: boolean | null = null;
  await replayMacro(
    { version: MACRO_VERSION, name: "probe", steps: [{ name: "test.macroWrite", params: { v: "p" } }] },
    { onStep: () => (inside = isReplaying()) },
  );
  assert.equal(inside, true, "the flag must be set for the whole replay");
  assert.equal(isReplaying(), false, "and cleared afterwards");
});

/* ── Replay ──────────────────────────────────────────────────────────────── */

test("⚠ replay dispatches every step in order", async () => {
  ensure();
  log.length = 0;
  const report = await replayMacro({
    version: MACRO_VERSION,
    name: "in order",
    steps: [
      { name: "test.macroWrite", params: { v: "1" } },
      { name: "test.macroWrite", params: { v: "2" } },
      { name: "test.macroWrite", params: { v: "3" } },
    ],
  });
  assert.equal(report.ok, true);
  assert.equal(report.ran, 3);
  assert.deepEqual(log, ["write:1:7", "write:2:7", "write:3:7"]);
});

test("⚠⚠ replay STOPS at the first failure by default", async () => {
  // Step N+1 was recorded against the state step N would have produced. Running
  // it anyway usually SUCCEEDS, doing the wrong thing quietly.
  ensure();
  log.length = 0;
  const report = await replayMacro({
    version: MACRO_VERSION,
    name: "stops",
    steps: [
      { name: "test.macroWrite", params: { v: "before" } },
      { name: "test.macroBoom" },
      { name: "test.macroWrite", params: { v: "after" } },
    ],
  });
  assert.equal(report.ok, false);
  assert.equal(report.stoppedAt, 1, "it must report WHERE it stopped");
  assert.equal(report.ran, 2, "the third step must not have run");
  assert.ok(!log.includes("write:after:7"), "the step after the failure must not have run");
  assert.match(report.outcomes[1].error ?? "", /this step fails/);
});

test("⚠ continueOnError runs the rest, and still reports the failure", async () => {
  ensure();
  log.length = 0;
  const report = await replayMacro(
    {
      version: MACRO_VERSION,
      name: "continues",
      steps: [{ name: "test.macroBoom" }, { name: "test.macroWrite", params: { v: "after" } }],
    },
    { continueOnError: true },
  );
  assert.equal(report.ok, false, "a completed run with a failed step is not ok");
  assert.equal(report.stoppedAt, undefined, "it did not stop");
  assert.ok(log.includes("write:after:7"), "the later step must have run");
});

test("⚠⚠ a three-step macro is ONE undo entry, and undoing it reverses all three", async () => {
  // A user who runs a 30-step macro by mistake must not have to press undo 30
  // times. Same guarantee `runAgentTurn` gives an AI turn (§H1.3, §H1.6 gate 3).
  //
  // ⚠ This asserts against `test.macroPush`, which really does call
  // `history.execute`. The other fixtures push nothing, so a version of this
  // test written against them would pass no matter how replay batched — the
  // shape of guard this codebase keeps finding and deleting.
  ensure();
  history.clear();
  pushed.length = 0;
  const depth0 = history.entries().length;

  await replayMacro({
    version: MACRO_VERSION,
    name: "batched",
    steps: [
      { name: "test.macroPush", params: { v: "1" } },
      { name: "test.macroPush", params: { v: "2" } },
      { name: "test.macroPush", params: { v: "3" } },
    ],
  });

  assert.deepEqual(pushed, ["1", "2", "3"], "all three must have run");
  const added = history.entries().slice(depth0);
  assert.equal(added.length, 1, `three steps must collapse to one entry, got ${added.length}`);
  assert.equal(added[0].label, "Macro: batched", "the entry must be labelled with the macro");

  history.undo();
  assert.deepEqual(pushed, [], "one undo must reverse every step");
  assert.equal(history.entries().length, depth0, "and leave the stack where it started");
});

test("⚠ a macro whose steps push nothing adds no undo entry at all", async () => {
  // An empty row that undoes nothing invites a ⌘Z that silently reverses the
  // user's own previous edit instead — `history.batch` says so in as many words.
  ensure();
  history.clear();
  const depth0 = history.entries().length;
  await replayMacro({
    version: MACRO_VERSION,
    name: "no commands",
    steps: [{ name: "test.macroWrite", params: { v: "a" } }],
  });
  assert.equal(history.entries().length, depth0, "a no-command macro must push no entry");
});

test("⚠ replay never throws — a bad step becomes a reported outcome", async () => {
  ensure();
  const report = await replayMacro({
    version: MACRO_VERSION,
    name: "unknown action",
    steps: [{ name: "test.doesNotExist" }],
  });
  assert.equal(report.ok, false);
  assert.match(report.outcomes[0].error ?? "", /Unknown action/);
});

/* ── Inspection before running ───────────────────────────────────────────── */

test("⚠⚠ unknownSteps finds a stale name BEFORE the document is touched", () => {
  ensure();
  const m: Macro = {
    version: MACRO_VERSION,
    name: "stale",
    steps: [
      { name: "test.macroWrite", params: { v: "a" } },
      { name: "test.renamedAwayInAnotherBuild" },
    ],
  };
  assert.deepEqual(unknownSteps(m), [{ index: 1, name: "test.renamedAwayInAnotherBuild" }]);
});

test("⚠⚠ effectSteps names what an undo will NOT reverse", () => {
  ensure();
  const m: Macro = {
    version: MACRO_VERSION,
    name: "mixed",
    steps: [{ name: "test.macroWrite", params: { v: "a" } }, { name: "test.macroEffect" }],
  };
  assert.deepEqual(effectSteps(m), [{ index: 1, name: "test.macroEffect" }]);
});

/* ── The file format ─────────────────────────────────────────────────────── */

test("⚠ a macro round-trips through JSON", async () => {
  ensure();
  const r = new MacroRecorder();
  r.start();
  await conductor.dispatch("test.macroWrite", { v: "round" });
  const m = r.finish("round trip", "2026-08-19T00:00:00.000Z");
  const back = parseMacro(JSON.stringify(m));
  assert.ok(back.ok);
  assert.deepEqual(back.ok && back.macro, m);
});

test("⚠ malformed JSON is refused with something a user can act on", () => {
  const r = parseMacro("{not json");
  assert.equal(r.ok, false);
  assert.match(r.ok === false ? r.error : "", /not valid JSON/);
});

test("⚠⚠ a macro from another version says SO, not 'expected literal 1'", () => {
  const r = parseMacro(JSON.stringify({ version: 2, name: "future", steps: [] }));
  assert.equal(r.ok, false);
  assert.match(r.ok === false ? r.error : "", /version 2.*reads version 1/);
});

test("⚠ valid JSON that is not a macro is refused", () => {
  const r = parseMacro(JSON.stringify({ hello: "world" }));
  assert.equal(r.ok, false);
  assert.match(r.ok === false ? r.error : "", /not a macro/);
});

/* ── The observer seam ───────────────────────────────────────────────────── */

test("⚠⚠ an observer that throws does not break the dispatch it watched", async () => {
  ensure();
  const stop = conductor.observe(() => {
    throw new Error("a broken recorder");
  });
  try {
    const res = await conductor.dispatch("test.macroWrite", { v: "survives" });
    assert.equal(res.ok, true, "a broken observer must not fail a working action");
  } finally {
    stop();
  }
});

test("⚠ unsubscribing actually stops the notifications", async () => {
  ensure();
  let seen = 0;
  const stop = conductor.observe(() => seen++);
  await conductor.dispatch("test.macroWrite", { v: "a" });
  stop();
  await conductor.dispatch("test.macroWrite", { v: "b" });
  assert.equal(seen, 1);
});
