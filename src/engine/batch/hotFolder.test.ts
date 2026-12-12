import assert from "node:assert/strict";
import test, { after } from "node:test";
import { z } from "zod";
import { conductor } from "../conductor/conductor.ts";
import { registerConductorActions } from "../conductor/actions.ts";
import { NEVER_AUTO } from "../ai/gate.ts";
import { MACRO_VERSION, type Macro } from "../macro/macro.ts";
import type { BatchInput } from "./batch.ts";
import type { MacroBatchHost } from "./batchMacro.ts";
import {
  DAEMON_SAFE,
  HOT_FOLDER_LOG_VERSION,
  checkFileStability,
  daemonRefusedSteps,
  describeHotFolder,
  formatLogLine,
  freeName,
  hotFolder,
  hotFolderConfigProblem,
  hotFolderNameProblem,
  isWithin,
  joinPath,
  runningHotFolders,
  startHotFolder,
  stopAllHotFolders,
  stopHotFolder,
  summarizeSweep,
  sweepHotFolder,
  type HotFolderConfig,
  type HotFolderFs,
  type HotFolderLogEntry,
  type HotFolderState,
  type MacroWorkflow,
} from "./hotFolder.ts";

/* ── An in-memory filesystem that can be made to misbehave on purpose ─────── */

const WATCH = "/hf/in";
const OUT = "/hf/out";
const ERR = "/hf/err";
const DONE = "/hf/done";
const LOG = "/hf/audit.jsonl";

/**
 * ⚠⚠ **The whole point of the {@link HotFolderFs} seam.** A real filesystem
 * cannot be asked to report a file growing between two `stat` calls on demand,
 * and that single behaviour is what the classic hot-folder defect is made of.
 */
class FakeFs implements HotFolderFs {
  files = new Map<string, Uint8Array>();
  text = new Map<string, string>();
  /** Names whose reported size grows by `growBy` on EVERY stat. */
  growing = new Map<string, number>();
  /**
   * Names that grow on the next `n` stats and then STOP — a copy that finishes
   * while the lock is polling, which is the ordinary case and was the one not
   * covered: `growing` alone only ever produces "still copying", and a file
   * with neither set is stable before the first poll. Nothing exercised the
   * middle, where the lock does its actual work inside one sweep.
   */
  growsFor = new Map<string, { left: number; by: number }>();
  /** Every write this daemon performed, in order — the destruction oracle. */
  writes: string[] = [];
  moves: [string, string][] = [];
  /**
   * ⚠⚠ **Every append and every move, IN ORDER.** Added after a mutation
   * SURVIVED: the test below set `moveFails` and asserted the log line was
   * written, which is true whichever order the two happen in — the move throws
   * and the append runs regardless. A journal is the only instrument that can
   * see an ORDERING, and the ordering is the crash-safety argument.
   */
  ops: string[] = [];
  /** Set to make `move` fail, standing in for a crash between log and move. */
  moveFails: string | null = null;
  listFails: string | null = null;
  appendFails = false;

  put(path: string, bytes: Uint8Array): void {
    this.files.set(path, bytes);
  }
  async list(dir: string) {
    if (this.listFails) throw new Error(this.listFails);
    const out: { name: string; isDir: boolean; size: number }[] = [];
    for (const p of this.files.keys()) {
      const prefix = `${dir}/`;
      if (!p.startsWith(prefix)) continue;
      const name = p.slice(prefix.length);
      if (name.includes("/")) continue;
      out.push({ name, isDir: false, size: this.files.get(p)!.length });
    }
    return out;
  }
  async stat(path: string) {
    const f = this.files.get(path);
    if (!f) return null;
    const limited = this.growsFor.get(path);
    if (limited && limited.left > 0) {
      limited.left--;
      const bigger = new Uint8Array(f.length + limited.by);
      bigger.set(f);
      this.files.set(path, bigger);
      return { size: bigger.length };
    }
    const grow = this.growing.get(path);
    if (grow !== undefined) {
      // ⚠ The file genuinely gets longer, and the bytes are real — a stat that
      // only lied about the size would leave `read` returning a complete file,
      // so the sweep could "succeed" on a file it should never have touched.
      const bigger = new Uint8Array(f.length + grow);
      bigger.set(f);
      this.files.set(path, bigger);
      return { size: bigger.length };
    }
    return { size: f.length };
  }
  async read(path: string) {
    const f = this.files.get(path);
    if (!f) throw new Error(`${path}: not found`);
    return f;
  }
  async write(path: string, bytes: Uint8Array) {
    this.writes.push(path);
    this.files.set(path, bytes);
  }
  async move(from: string, to: string) {
    this.ops.push(`move ${from.split("/").pop()}`);
    if (this.moveFails) throw new Error(this.moveFails);
    const f = this.files.get(from);
    if (!f) throw new Error(`${from}: not found`);
    // ⚠ Refuses to overwrite, exactly as the Rust `rename_path` does. A fake
    // that clobbered would let a test pass over code that destroys a file.
    if (this.files.has(to)) throw new Error(`${to} already exists`);
    this.files.delete(from);
    this.files.set(to, f);
    this.moves.push([from, to]);
  }
  async exists(path: string) {
    return this.files.has(path) || this.text.has(path);
  }
  async appendText(path: string, t: string) {
    const input = (JSON.parse(t) as HotFolderLogEntry).input;
    this.ops.push(`append ${input ?? "(daemon)"}`);
    if (this.appendFails) throw new Error("the log volume is full");
    this.text.set(path, (this.text.get(path) ?? "") + t);
  }
  logLines(): HotFolderLogEntry[] {
    return (this.text.get(LOG) ?? "")
      .split("\n")
      .filter((l) => l.length)
      .map((l) => JSON.parse(l) as HotFolderLogEntry);
  }
}

/**
 * Virtual time, real yielding.
 *
 * ⚠⚠ **`sleep` MUST hand control back to the macrotask queue, and getting this
 * wrong hangs the suite rather than failing it.** A fake that only advanced a
 * counter resolves as a microtask, so the daemon's `while` loop spins for ever
 * and no `setTimeout` in a test ever fires — a deadlock that looks exactly like
 * an infinite loop in the code under test.
 */
function fakeClock() {
  let t = 1_700_000_000_000;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
      await new Promise<void>((r) => setTimeout(r, 0));
    },
  };
}

/* ── A real host and real conductor actions, not stubs ────────────────────── */

interface Doc {
  name: string;
  bytes: Uint8Array;
  marks: string[];
}
const docs = new Map<string, Doc>();
let activeDoc: string | null = null;
let nextId = 0;
let installed = false;

function ensure(): void {
  if (installed) return;
  installed = true;
  /**
   * ⚠⚠ **The REAL registry, not a handful of fixtures.** `DAEMON_SAFE` is a
   * carve-out from `NEVER_AUTO`, and both of the checks that keep it honest —
   * that every name still exists, and that none of them takes a path — measure
   * nothing against an empty conductor. Measured: without this the world held
   * TWO actions and both checks passed by vacuity.
   */
  registerConductorActions();
  conductor.register({
    name: "test.hfMark",
    title: "mark",
    description: "test fixture",
    kind: "mutate",
    params: z.object({ v: z.string() }),
    handler: (p) => {
      if (!activeDoc) throw new Error("no active document");
      docs.get(activeDoc)!.marks.push(p.v);
      return null;
    },
  });
  conductor.register({
    name: "test.hfBoom",
    title: "boom",
    description: "test fixture",
    kind: "mutate",
    params: z.object({}),
    handler: () => {
      throw new Error("this step fails\nand its message has a newline in it");
    },
  });
}

const host: MacroBatchHost = {
  open: async (input: BatchInput) => {
    const id = `doc${nextId++}`;
    docs.set(id, { name: input.name, bytes: input.bytes, marks: [] });
    activeDoc = id;
    return id;
  },
  /**
   * ⚠⚠ **THE ORACLE.** The baked bytes are derived from what the MACRO did, not
   * from the input. A watcher that copied a file into the output folder without
   * running anything would produce the input's bytes, which are `%PDF-…`; these
   * are a JSON record naming every mark the macro made. "A file appeared in the
   * output folder" would pass on the broken watcher; this cannot.
   *
   * ⚠⚠ **`saw` is the second half, and it was missing at first.** Without the
   * byte COUNT, a sweep that read a truncated prefix of a file still being
   * copied would bake a perfectly good-looking record and pass every assertion
   * here — the exact defect the stability lock exists to prevent, invisible to
   * the oracle meant to catch it. The macro's own view of the document is what
   * has to be checked, not the file left behind on disk.
   */
  bake: async (docId: string) => {
    const d = docs.get(docId)!;
    return new TextEncoder().encode(JSON.stringify({ from: d.name, marks: d.marks, saw: d.bytes.length }));
  },
  close: async (docId: string) => {
    docs.delete(docId);
    if (activeDoc === docId) activeDoc = null;
  },
};

function macro(steps: { name: string; params?: unknown }[], name = "Stamp"): Macro {
  return { version: MACRO_VERSION, name, steps };
}
const STAMP: MacroWorkflow = {
  id: "wf-stamp",
  name: "Stamp",
  macro: macro([{ name: "test.hfMark", params: { v: "stamped" } }]),
};

function config(over: Partial<HotFolderConfig> = {}): HotFolderConfig {
  return {
    id: "hf1",
    watchPath: WATCH,
    workflowId: "wf-stamp",
    successPath: OUT,
    errorPath: ERR,
    processedPath: DONE,
    logPath: LOG,
    ...over,
  };
}

function freshState(): HotFolderState {
  return {
    configId: "hf1",
    workflowId: "wf-stamp",
    running: true,
    startedAt: 0,
    sweeps: 0,
    processed: 0,
    failed: 0,
    waiting: 0,
    lastSweepAt: null,
    lastError: null,
  };
}

const PDF = new TextEncoder().encode("%PDF-1.7\nthe user's drawing\n%%EOF\n");

function baked(fs: FakeFs, name: string): { from: string; marks: string[]; saw: number } {
  const b = fs.files.get(joinPath(OUT, name));
  assert.ok(b, `${name} is not in the output folder`);
  return JSON.parse(new TextDecoder().decode(b));
}

/**
 * ⚠⚠⚠ **A LEAKED DAEMON DOES NOT FAIL THIS SUITE — IT HANGS IT, and the two are
 * very different to debug.** Found by mutation on 2026-09-19: blinding
 * `isWithin` made the "startHotFolder refuses a bad configuration" assertion
 * fail, which left a real daemon registered; its loop re-arms a timer for ever,
 * so `node --test` never exits and `--test-timeout` does not reach it — the run
 * printed the heading and stopped, with no failure anywhere.
 *
 * ⚠ This hook makes that failure look like a failure. It is not a substitute
 * for each test stopping what it starts; it is the backstop for the case where
 * an ASSERTION fires before the `finally` that would have.
 */
after(async () => {
  await stopAllHotFolders();
});

/* ── Anti-vacuity ─────────────────────────────────────────────────────────── */

test("the fixture actions are really registered — or every test here is vacuous", () => {
  ensure();
  for (const n of ["test.hfMark", "test.hfBoom"]) assert.ok(conductor.has(n), `${n} must exist`);
});

/* ── ⚠⚠⚠ THE HEADLINE: a file still being copied is not processed ─────────── */

test("⚠⚠⚠ a file that GROWS between polls is NOT processed — and is processed once it settles", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  const path = joinPath(WATCH, "A-101.pdf");
  fs.put(path, PDF);
  // ⚠ It really grows: 4096 more bytes on every stat, as a copy in flight does.
  fs.growing.set(path, 4096);

  const state = freshState();
  const first = await sweepHotFolder(config(), STAMP, { fs, host, ...clock }, state);

  assert.equal(first.waiting, 1, "the growing file must be counted as still being written");
  assert.equal(first.processed, 0, "⚠⚠ a half-copied file MUST NOT be processed");
  assert.equal(first.failed, 0, "…and it is NOT an error either — the copy is still running");
  assert.equal(fs.files.has(path), true, "the input must still be in the watch folder");
  assert.deepEqual(fs.writes, [], "nothing at all may be written for a file still being copied");
  assert.deepEqual(fs.moves, [], "and it must not be moved anywhere");
  assert.equal(fs.logLines().length, 0, "a file still copying is not an outcome, so it writes no log line");

  // The copy finishes. Same folder, same daemon, next sweep.
  fs.growing.delete(path);
  const settled = fs.files.get(path)!.length;
  const second = await sweepHotFolder(config(), STAMP, { fs, host, ...clock }, state);

  assert.equal(second.processed, 1, "once it stops growing it must be processed");
  assert.equal(second.waiting, 0);
  // ⚠ THE ORACLE: the output is what the MACRO produced, not a copy of the input.
  assert.deepEqual(baked(fs, "A-101.pdf"), { from: "A-101.pdf", marks: ["stamped"], saw: settled },
    "⚠⚠ the macro must have seen the WHOLE settled file, not the prefix the first poll found");
  assert.equal(fs.files.get(joinPath(DONE, "A-101.pdf"))!.length, settled, "the whole settled input was moved");
});

test("⚠⚠ …and the file the macro saw is the FULL file, not the prefix the first poll found", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  const path = joinPath(WATCH, "B.pdf");
  fs.put(path, PDF);
  fs.growing.set(path, 10);
  const state = freshState();
  await sweepHotFolder(config(), STAMP, { fs, host, ...clock }, state);
  fs.growing.delete(path);
  const whole = fs.files.get(path)!;
  await sweepHotFolder(config(), STAMP, { fs, host, ...clock }, state);
  assert.equal(
    fs.files.get(joinPath(DONE, "B.pdf"))!.length,
    whole.length,
    "the input moved to processed must be the complete file",
  );
  // ⚠⚠ And the MACRO saw all of it. The line above only checks the file left on
  // disk, which a sweep that read a prefix would satisfy just as well.
  assert.equal(baked(fs, "B.pdf").saw, whole.length, "the macro must have been handed every byte");
  assert.ok(whole.length > PDF.length, "the floor: the file really did grow, or this measures nothing");
});

/* ── ⚠⚠⚠ An input is never destroyed ──────────────────────────────────────── */

test("⚠⚠⚠ a copy that FINISHES while the lock polls is processed in that same sweep, from the FINAL bytes", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  const path = joinPath(WATCH, "C.pdf");
  fs.put(path, PDF.slice());
  // Three more blocks land, then the copy is done — well inside the 10 s window.
  fs.growsFor.set(path, { left: 3, by: 1000 });

  const sweep = await sweepHotFolder(config(), STAMP, { fs, host, ...clock }, freshState());

  assert.equal(sweep.processed, 1, "the lock must WAIT the copy out, not defer the file to a later sweep");
  assert.equal(sweep.waiting, 0);
  const final = PDF.length + 3000;
  /**
   * ⚠⚠⚠ **THE ORACLE FOR A STALE READ, and it is the only assertion here that
   * can see one.** `saw` is the length the MACRO was handed. A sweep that
   * snapshotted the bytes before waiting would report `PDF.length` — a file
   * that parsed, baked and was filed as a success while being 3000 bytes short
   * of what the user copied in. The input on disk would look perfect.
   */
  assert.deepEqual(baked(fs, "C.pdf"), { from: "C.pdf", marks: ["stamped"], saw: final });
  assert.equal(fs.files.get(joinPath(DONE, "C.pdf"))!.length, final);
});

test("⚠⚠⚠ NOTHING is ever written inside the watch folder, and the input's bytes survive unchanged", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  const original = PDF.slice();
  fs.put(joinPath(WATCH, "A-101.pdf"), PDF.slice());
  fs.put(joinPath(WATCH, "bad.pdf"), PDF.slice());

  const state = freshState();
  const wf: MacroWorkflow = { id: "wf-stamp", name: "Stamp", macro: STAMP.macro };
  await sweepHotFolder(config(), wf, { fs, host, ...clock }, state);

  for (const p of fs.writes) {
    assert.ok(!p.startsWith(`${WATCH}/`), `⚠⚠ the daemon wrote ${p}, which is inside the watch folder`);
  }
  assert.deepEqual(
    [...fs.files.get(joinPath(DONE, "A-101.pdf"))!],
    [...original],
    "the input's bytes must be byte-identical after being moved",
  );
  assert.equal(fs.files.has(joinPath(WATCH, "A-101.pdf")), false, "and it has left the queue");
});

test("⚠⚠ a MOVE that would land on an existing file picks a free name instead of overwriting", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  const older = new TextEncoder().encode("yesterday's file, which must survive");
  fs.put(joinPath(DONE, "A-101.pdf"), older);
  fs.put(joinPath(WATCH, "A-101.pdf"), PDF.slice());

  await sweepHotFolder(config(), STAMP, { fs, host, ...clock }, freshState());

  assert.deepEqual([...fs.files.get(joinPath(DONE, "A-101.pdf"))!], [...older], "the older file must be untouched");
  assert.ok(fs.files.has(joinPath(DONE, "A-101 (1).pdf")), "the new one takes a free name, EXTENSION INTACT");
});

test("⚠⚠ an OUTPUT never overwrites a previous output either", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  const older = new TextEncoder().encode("last week's result");
  fs.put(joinPath(OUT, "A-101.pdf"), older);
  fs.put(joinPath(WATCH, "A-101.pdf"), PDF.slice());

  await sweepHotFolder(config(), STAMP, { fs, host, ...clock }, freshState());

  assert.deepEqual([...fs.files.get(joinPath(OUT, "A-101.pdf"))!], [...older]);
  assert.deepEqual(baked(fs, "A-101 (1).pdf"), { from: "A-101.pdf", marks: ["stamped"], saw: PDF.length });
});

test("the filesystem seam has no delete at all — a daemon that cannot unlink is safe by construction", () => {
  const fs = new FakeFs();
  assert.equal("delete" in fs, false);
  assert.equal("unlink" in fs, false);
  assert.equal("remove" in fs, false);
});

/* ── The stability lock, on its own ───────────────────────────────────────── */

test("checkFileStability: two consecutive identical polls release the lock", async () => {
  const fs = new FakeFs();
  fs.put("/x/a.pdf", PDF);
  const v = await checkFileStability("/x/a.pdf", { fs, ...fakeClock() });
  assert.deepEqual(v, { state: "stable", size: PDF.length });
});

test("⚠ checkFileStability: a file that keeps changing answers `changing`, never `stable`", async () => {
  const fs = new FakeFs();
  fs.put("/x/a.pdf", PDF);
  fs.growing.set("/x/a.pdf", 1);
  const v = await checkFileStability("/x/a.pdf", { fs, ...fakeClock() });
  assert.equal(v.state, "changing");
});

test("⚠⚠ checkFileStability: a ZERO-BYTE file is never `stable` — two polls of 0 agree perfectly", async () => {
  const fs = new FakeFs();
  fs.put("/x/empty.pdf", new Uint8Array(0));
  const v = await checkFileStability("/x/empty.pdf", { fs, ...fakeClock() });
  assert.deepEqual(v, { state: "empty" }, "a copy that has created the file and written nothing looks MORE settled than one halfway");
});

test("checkFileStability: a file removed between the listing and the poll answers `gone`", async () => {
  const fs = new FakeFs();
  const v = await checkFileStability("/x/nope.pdf", { fs, ...fakeClock() });
  assert.deepEqual(v, { state: "gone" });
});

test("⚠ checkFileStability: settleSamples below 2 is clamped — one sample is not a comparison", async () => {
  const fs = new FakeFs();
  fs.put("/x/a.pdf", PDF);
  fs.growing.set("/x/a.pdf", 1);
  const v = await checkFileStability("/x/a.pdf", { fs, ...fakeClock() }, { settleSamples: 1 });
  assert.equal(v.state, "changing", "settleSamples 1 would have released on the first poll of a growing file");
});

test("an empty file reaches the ERROR folder, not the output folder", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  fs.put(joinPath(WATCH, "empty.pdf"), new Uint8Array(0));
  const sweep = await sweepHotFolder(config(), STAMP, { fs, host, ...clock }, freshState());
  assert.equal(sweep.failed, 1);
  assert.ok(fs.files.has(joinPath(ERR, "empty.pdf")));
  assert.equal(fs.files.has(joinPath(OUT, "empty.pdf")), false);
  assert.match(fs.logLines()[0].error!, /empty/);
});

test("⚠ a file over maxBytes is refused WITHOUT being read", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  fs.put(joinPath(WATCH, "huge.pdf"), new Uint8Array(4096));
  let read = false;
  const watched: HotFolderFs = { ...fs, list: (d) => fs.list(d), stat: (p) => fs.stat(p), write: (p, b) => fs.write(p, b), move: (a, b) => fs.move(a, b), exists: (p) => fs.exists(p), appendText: (p, t) => fs.appendText(p, t), read: async (p) => { read = true; return fs.read(p); } };
  const sweep = await sweepHotFolder(config({ maxBytes: 100 }), STAMP, { fs: watched, host, ...clock }, freshState());
  assert.equal(read, false, "⚠ the cap exists to stop the bytes reaching memory, so it must act before the read");
  assert.equal(sweep.failed, 1);
  assert.ok(fs.files.has(joinPath(ERR, "huge.pdf")));
});

/* ── Names ────────────────────────────────────────────────────────────────── */

test("⚠ hotFolderNameProblem refuses traversal, separators, control characters and non-PDFs", () => {
  assert.equal(hotFolderNameProblem("A-101.pdf"), null);
  assert.equal(hotFolderNameProblem("A-101.PDF"), null);
  // ⚠ Traversal is refused by the SEPARATOR rule; there is no separate `..`
  // check, because one was there and a mutation proved it unreachable. Both
  // spellings stay asserted so removing the separator rule fails here.
  assert.ok(hotFolderNameProblem("../escape.pdf"));
  assert.ok(hotFolderNameProblem("..\\escape.pdf"));
  assert.equal(hotFolderNameProblem("rev..2.pdf"), null, "⚠ a substring `..` in an ordinary name is not traversal");
  assert.ok(hotFolderNameProblem("a/b.pdf"));
  assert.ok(hotFolderNameProblem("a\\b.pdf"));
  assert.ok(hotFolderNameProblem("bad\u0000.pdf"));
  assert.ok(hotFolderNameProblem("notes.txt"));
  assert.ok(hotFolderNameProblem(".DS_Store"));
  assert.ok(hotFolderNameProblem(".hidden.pdf"), "a dot-file is often a half-written copy (rsync, Finder)");
  assert.ok(hotFolderNameProblem("drawing.pdf.part"));
  assert.ok(hotFolderNameProblem(".."));
});

test("⚠⚠ a STOP lands on a file BOUNDARY — the rest of the folder is untouched, not half-done", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  for (const n of ["a.pdf", "b.pdf", "c.pdf"]) fs.put(joinPath(WATCH, n), PDF.slice());

  /**
   * ⚠⚠ Stop after the FIRST file, the way `stop()` does between iterations.
   * Found by mutation: disabling the `keepGoing()` break left the suite green,
   * so this guarantee — a stop never abandons a document mid-macro — was
   * asserted nowhere.
   */
  let seen = 0;
  const sweep = await sweepHotFolder(config(), STAMP, { fs, host, ...clock }, freshState(), () => seen++ < 1);

  assert.equal(sweep.processed, 1, "exactly one file, and it was finished");
  const left = (await fs.list(WATCH)).map((e) => e.name).sort();
  assert.equal(left.length, 2, `two files must still be in the queue, found ${left.join(", ")}`);
  // ⚠ And the one that DID run is complete: output written, input moved, logged.
  assert.equal(fs.logLines().length, 1);
  assert.equal(fs.ops.length, 2, "one append and one move — no half-processed file");
});

test("⚠ a non-PDF in the watch folder is IGNORED — not errored, not moved, not touched", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  const notes = new TextEncoder().encode("the user's own notes");
  fs.put(joinPath(WATCH, "notes.txt"), notes);
  fs.put(joinPath(WATCH, ".DS_Store"), new Uint8Array(1));
  const sweep = await sweepHotFolder(config(), STAMP, { fs, host, ...clock }, freshState());
  assert.deepEqual([sweep.processed, sweep.failed, sweep.waiting], [0, 0, 0]);
  assert.deepEqual([...fs.files.get(joinPath(WATCH, "notes.txt"))!], [...notes], "the watched folder is somebody's desk");
  assert.deepEqual(fs.moves, []);
});

test("freeName never returns a taken name", async () => {
  const fs = new FakeFs();
  fs.put("/d/a.pdf", PDF);
  fs.put("/d/a (1).pdf", PDF);
  assert.equal(await freeName(fs, "/d", "a.pdf"), "a (2).pdf", "⚠ the suffix goes before the EXTENSION — `A-101.pdf (1)` is not a PDF to anything downstream");
  assert.equal(await freeName(fs, "/d", "b.pdf"), "b.pdf");
});

test("isWithin compares on path boundaries and ignores case", () => {
  assert.equal(isWithin("/a/b", "/a"), true);
  assert.equal(isWithin("/a/b", "/a/b"), true);
  assert.equal(isWithin("/a/b", "/a/b/"), true);
  assert.equal(isWithin("/A/B", "/a"), true, "macOS and Windows would call these one directory");
  assert.equal(isWithin("/ab", "/a"), false, "a prefix that is not a path boundary is not containment");
  assert.equal(isWithin("/a", "/a/b"), false);
  assert.equal(isWithin("C:\\work\\in", "C:/work"), true);
});

/* ── ⚠⚠ Configuration refusals ────────────────────────────────────────────── */

const has = (n: string) => conductor.has(n);

test("a valid configuration is accepted — or every refusal below is vacuous", () => {
  ensure();
  assert.equal(hotFolderConfigProblem(config(), STAMP, has), null);
});

test("⚠⚠ the output folder INSIDE the watch folder is refused — the daemon would eat its own output", () => {
  ensure();
  const p = hotFolderConfigProblem(config({ successPath: `${WATCH}/done` }), STAMP, has);
  assert.match(p ?? "", /output folder/);
  assert.match(p ?? "", /inside/);
});

test("⚠⚠ …and so is the WATCH folder inside the output folder, and every other pairing", () => {
  ensure();
  assert.ok(hotFolderConfigProblem(config({ watchPath: `${OUT}/sub` }), STAMP, has));
  assert.ok(hotFolderConfigProblem(config({ errorPath: `${WATCH}/err` }), STAMP, has));
  assert.ok(hotFolderConfigProblem(config({ processedPath: WATCH }), STAMP, has));
  assert.ok(hotFolderConfigProblem(config({ errorPath: OUT }), STAMP, has));
  assert.ok(hotFolderConfigProblem(config({ logPath: `${WATCH}/audit.jsonl` }), STAMP, has));
});

test("⚠ a relative folder is refused — a daemon outlives the directory it was started from", () => {
  ensure();
  assert.match(hotFolderConfigProblem(config({ watchPath: "in" }), STAMP, has) ?? "", /absolute/);
});

test("⚠ an unresolved workflowId is refused, and so is one whose workflow disagrees about its own id", () => {
  ensure();
  assert.match(hotFolderConfigProblem(config(), null, has) ?? "", /No workflow/);
  assert.ok(hotFolderConfigProblem(config(), { ...STAMP, id: "other" }, has));
});

test("⚠ an EMPTY macro is refused here too — it would move every file having done nothing", () => {
  ensure();
  assert.ok(hotFolderConfigProblem(config(), { ...STAMP, macro: macro([]) }, has));
});

test("⚠ a macro naming an action this build does not have is refused before the daemon starts", () => {
  ensure();
  assert.ok(hotFolderConfigProblem(config(), { ...STAMP, macro: macro([{ name: "no.such.action" }]) }, has));
});

/* ── ⚠⚠⚠ The daemon-mode refusal ──────────────────────────────────────────── */

test("⚠⚠⚠ every NEVER_AUTO action outside DAEMON_SAFE is refused, by name — deny by default", () => {
  for (const name of NEVER_AUTO) {
    const refused = daemonRefusedSteps(macro([{ name }]));
    if (DAEMON_SAFE.has(name)) {
      assert.deepEqual(refused, [], `${name} is carved out, so it must be allowed`);
    } else {
      assert.equal(refused.length, 1, `⚠⚠ ${name} is in NEVER_AUTO and not carved out — it MUST be refused`);
      assert.equal(refused[0].name, name, "the refusal must name the step");
    }
  }
});

test("⚠ the floor: NEVER_AUTO is not empty and DAEMON_SAFE is a strict subset of it", () => {
  assert.ok(NEVER_AUTO.size > 20, `NEVER_AUTO has ${NEVER_AUTO.size} entries — the sweep above would be near-vacuous`);
  assert.ok(DAEMON_SAFE.size > 0);
  assert.ok(DAEMON_SAFE.size < NEVER_AUTO.size, "a carve-out that swallowed the deny-list would refuse nothing");
  for (const n of DAEMON_SAFE) {
    assert.ok(NEVER_AUTO.has(n), `${n} is carved out of NEVER_AUTO but is not in it — the entry protects nothing`);
  }
});

test("⚠⚠ every DAEMON_SAFE name is a REGISTERED action — a dead entry carves out nothing", () => {
  ensure();
  // The app's own actions are registered lazily; if they are not here this test
  // would pass on an empty world, so the floor comes first.
  const known = new Set(conductor.list().map((a) => a.name));
  assert.ok(known.size > 100, `only ${known.size} actions are registered — this check would be vacuous`);
  for (const n of DAEMON_SAFE) assert.ok(known.has(n), `DAEMON_SAFE names ${n}, which no longer exists`);
});

test("⚠⚠⚠ no DAEMON_SAFE action takes a PATH parameter — that is criterion 1 of the carve-out", () => {
  ensure();
  /**
   * ⚠ `conductor.list()` is deliberately schema-free ("cheap enumeration"), so
   * it cannot answer this. `manifest()` carries the JSON Schema — the same one
   * the MCP bridge publishes, which is the honest representation of what a
   * caller may pass.
   */
  const actions = new Map(conductor.manifest().map((a) => [a.name, a]));
  let checked = 0;
  for (const n of DAEMON_SAFE) {
    const a = actions.get(n);
    if (!a) continue;
    const props = (a.inputSchema as { properties?: Record<string, unknown> }).properties;
    if (!props) continue;
    checked++;
    for (const key of Object.keys(props)) {
      assert.ok(
        !/path/i.test(key),
        `⚠⚠ DAEMON_SAFE names ${n}, whose params include ${JSON.stringify(key)}. An action that ` +
          `names a filesystem path reaches outside the document the daemon opened. ` +
          `(This is how attachment.add and security.set were kept OUT.)`,
      );
    }
  }
  assert.ok(checked > 5, `only ${checked} DAEMON_SAFE schemas were inspectable — this check would be near-vacuous`);
});

test("⚠⚠ the whole ai.* namespace is refused by PREFIX, so a third ai action is refused by default", () => {
  ensure();
  const refused = daemonRefusedSteps(macro([{ name: "ai.ask" }, { name: "ai.somethingRegisteredTomorrow" }]));
  assert.equal(refused.length, 2);
  for (const r of refused) assert.match(r.why, /billed per token|agent/);
  assert.equal(NEVER_AUTO.has("ai.ask"), false, "⚠ ai.ask is a `read` and is NOT in NEVER_AUTO — the prefix is what catches it");
});

test("⚠⚠ a hot folder cannot start a batch inside itself, or another daemon", () => {
  ensure();
  assert.equal(daemonRefusedSteps(macro([{ name: "batch.macro" }])).length, 1);
  assert.equal(daemonRefusedSteps(macro([{ name: "batch.watermark" }])).length, 1);
  /**
   * ⚠⚠⚠ **No recursion, and it falls out of the rule rather than being a special
   * case.** `hotfolder.start` is in `NEVER_AUTO` and is not carved out, so a
   * macro that started another daemon — or swept one, or stopped one — is
   * refused by the same line that refuses `export.pdf`. If this ever goes green
   * for the wrong reason, check that `hotfolder.*` is still in `NEVER_AUTO`.
   */
  for (const n of ["hotfolder.start", "hotfolder.sweep", "hotfolder.stop"]) {
    assert.ok(NEVER_AUTO.has(n), `${n} must be in NEVER_AUTO for the refusal below to mean anything`);
    assert.equal(daemonRefusedSteps(macro([{ name: n }])).length, 1, `${n} must be refused inside a hot folder`);
  }
  assert.equal(NEVER_AUTO.has("hotfolder.status"), false, "⚠ status is a read and is deliberately NOT in NEVER_AUTO");
});

test("⚠ the four hotfolder actions are registered — the doors exist", () => {
  ensure();
  for (const n of ["hotfolder.sweep", "hotfolder.start", "hotfolder.stop", "hotfolder.status"]) {
    assert.ok(conductor.has(n), `${n} must be registered`);
  }
});

test("⚠⚠ the named refusals a hot folder is most likely to be handed", () => {
  ensure();
  for (const n of ["export.pdf", "security.set", "attachment.add", "print.batch", "id.trust", "set.open", "version.checkout"]) {
    const r = daemonRefusedSteps(macro([{ name: n }]));
    assert.equal(r.length, 1, `${n} must be refused in daemon mode`);
  }
});

test("⚠ the refusal reaches hotFolderConfigProblem and the message NAMES the step", () => {
  ensure();
  const p = hotFolderConfigProblem(
    config(),
    { ...STAMP, macro: macro([{ name: "test.hfMark", params: { v: "a" } }, { name: "export.pdf" }]) },
    has,
  );
  assert.match(p ?? "", /export\.pdf/);
  assert.match(p ?? "", /step 2/);
  assert.match(p ?? "", /unattended/);
});

test("a DAEMON_SAFE step is genuinely allowed through — the carve-out is not decorative", () => {
  ensure();
  assert.deepEqual(daemonRefusedSteps(macro([{ name: "flatten.apply" }, { name: "markup.delete" }])), []);
});

/* ── ⚠⚠ The audit log ─────────────────────────────────────────────────────── */

test("⚠⚠ every processed file leaves ONE line, carrying every step outcome", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  fs.put(joinPath(WATCH, "A.pdf"), PDF.slice());
  fs.put(joinPath(WATCH, "B.pdf"), PDF.slice());
  await sweepHotFolder(config(), STAMP, { fs, host, ...clock }, freshState());

  const lines = fs.logLines();
  assert.equal(lines.length, 2);
  for (const l of lines) {
    assert.equal(l.v, HOT_FOLDER_LOG_VERSION);
    assert.equal(l.event, "file");
    assert.equal(l.hotFolder, "hf1");
    assert.equal(l.workflow, "wf-stamp", "⚠ the workflow id is what attributes a line six months later");
    assert.equal(l.verdict, "ok");
    assert.deepEqual(l.steps, [{ index: 0, name: "test.hfMark", ok: true }]);
    assert.ok(l.movedTo?.startsWith(DONE), "the line records where the INPUT went");
    assert.ok(l.at);
  }
  assert.deepEqual(lines.map((l) => l.input).sort(), ["A.pdf", "B.pdf"]);
});

test("⚠⚠ a step error containing a NEWLINE is still ONE line — JSONL, not plain text", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  fs.put(joinPath(WATCH, "A.pdf"), PDF.slice());
  const wf: MacroWorkflow = { id: "wf-stamp", name: "Boom", macro: macro([{ name: "test.hfBoom" }]) };

  await sweepHotFolder(config(), wf, { fs, host, ...clock }, freshState());

  const raw = fs.text.get(LOG)!;
  assert.equal(raw.split("\n").filter((l) => l.length).length, 1, "⚠ a multi-line error must not become several records");
  const line = fs.logLines()[0];
  assert.equal(line.verdict, "failed");
  assert.match(line.error!, /newline/, "and the newline survives INSIDE the record");
  assert.ok(line.error!.includes("\n"));
});

test("⚠⚠⚠ the audit line is appended BEFORE the input is moved — a crash between them loses no record", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  fs.put(joinPath(WATCH, "A.pdf"), PDF.slice());
  await sweepHotFolder(config(), STAMP, { fs, host, ...clock }, freshState());

  /**
   * ⚠⚠⚠ **THE ORACLE, and the obvious one does not work.** Asserting "the log
   * line exists" passes in BOTH orders, which a mutation proved by surviving:
   * swapping the two statements left every assertion here green. The ordering
   * is only visible as an ordering.
   *
   * ⚠ What it distinguishes: with the move first, a crash in between leaves the
   * input sitting in the PROCESSED folder with nothing in the log saying it was
   * ever handled — the one state a daemon's record must never reach. With the
   * append first, the same crash reprocesses the file: a duplicate output under
   * a free name and a duplicate line. Duplicated work, nothing lost.
   */
  assert.deepEqual(fs.ops, ["append A.pdf", "move A.pdf"], "the record must hit disk before the file leaves the queue");
});

test("⚠⚠ …and when the move fails, the record is already safe and the input is still in the queue", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  fs.put(joinPath(WATCH, "A.pdf"), PDF.slice());
  // Stand in for a crash after the log write: the move cannot happen.
  fs.moveFails = "the process died here";
  const state = freshState();
  await sweepHotFolder(config(), STAMP, { fs, host, ...clock }, state);

  assert.equal(fs.logLines().length, 1, "⚠⚠ the record must already be on disk");
  assert.equal(fs.logLines()[0].verdict, "ok");
  assert.ok(fs.files.has(joinPath(WATCH, "A.pdf")), "the input is still in the queue, so the next sweep retries it");
  assert.match(state.lastError ?? "", /could not be moved/, "and the operator is told, not left to wonder");
});

test("⚠ a log that cannot be written does not fail the FILE — the work is done and on disk", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  fs.put(joinPath(WATCH, "A.pdf"), PDF.slice());
  fs.appendFails = true;
  const state = freshState();
  const sweep = await sweepHotFolder(config(), STAMP, { fs, host, ...clock }, state);

  assert.equal(sweep.processed, 1);
  assert.deepEqual(baked(fs, "A.pdf"), { from: "A.pdf", marks: ["stamped"], saw: PDF.length });
  assert.match(state.lastError ?? "", /audit log/);
});

test("formatLogLine is exactly one newline-terminated record", () => {
  const line = formatLogLine({ v: 1, at: "t", event: "file", hotFolder: "h", error: "a\nb\nc" });
  assert.equal(line.split("\n").length, 2);
  assert.equal(line.endsWith("\n"), true);
  assert.equal((JSON.parse(line) as HotFolderLogEntry).error, "a\nb\nc");
});

/* ── Failures are reported, never skipped ─────────────────────────────────── */

test("a file whose macro fails goes to the ERROR folder and NO output is written for it", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  fs.put(joinPath(WATCH, "A.pdf"), PDF.slice());
  const wf: MacroWorkflow = { id: "wf-stamp", name: "Boom", macro: macro([{ name: "test.hfBoom" }]) };
  const sweep = await sweepHotFolder(config(), wf, { fs, host, ...clock }, freshState());

  assert.equal(sweep.failed, 1);
  assert.equal(fs.files.has(joinPath(OUT, "A.pdf")), false, "⚠ a half-run document must not sit in the output folder");
  assert.ok(fs.files.has(joinPath(ERR, "A.pdf")));
});

test("⚠ one bad file does not stop the good one beside it", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  fs.put(joinPath(WATCH, "good.pdf"), PDF.slice());
  fs.put(joinPath(WATCH, "gone.pdf"), PDF.slice());
  const watched: HotFolderFs = {
    ...fs,
    list: (d) => fs.list(d),
    stat: (p) => fs.stat(p),
    write: (p, b) => fs.write(p, b),
    move: (a, b) => fs.move(a, b),
    exists: (p) => fs.exists(p),
    appendText: (p, t) => fs.appendText(p, t),
    read: async (p) => {
      if (p.endsWith("gone.pdf")) throw new Error("vanished mid-read");
      return fs.read(p);
    },
  };
  const sweep = await sweepHotFolder(config(), STAMP, { fs: watched, host, ...clock }, freshState());
  assert.equal(sweep.processed, 1);
  assert.equal(sweep.failed, 1);
  assert.deepEqual(baked(fs, "good.pdf"), { from: "good.pdf", marks: ["stamped"], saw: PDF.length });
});

/* ── ⚠⚠ §39's inherited guarantee, verified end to end ────────────────────── */

test("⚠⚠ a step needing a SECRET fails BY NAME — a daemon has no window to prompt in", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  fs.put(joinPath(WATCH, "A.pdf"), PDF.slice());
  /**
   * ⚠ Not `security.set` — that is refused before the daemon starts. This is a
   * FIXTURE carrying the redaction sentinel, which is what proves the runner
   * passes no `secret` callback rather than proving the refusal list works.
   */
  conductor.register({
    name: "test.hfSecret",
    title: "needs a password",
    description: "test fixture",
    kind: "mutate",
    params: z.object({ ownerPassword: z.string() }),
    handler: () => {
      throw new Error("this must never run — the sentinel reached dispatch");
    },
  });
  const wf: MacroWorkflow = {
    id: "wf-stamp",
    name: "Protect",
    macro: macro([{ name: "test.hfSecret", params: { ownerPassword: "__REDACTED__" } }]),
  };
  const sweep = await sweepHotFolder(config(), wf, { fs, host, ...clock }, freshState());

  assert.equal(sweep.failed, 1);
  const line = fs.logLines()[0];
  assert.equal(line.steps![0].name, "test.hfSecret", "the failure NAMES the step");
  assert.equal(line.steps![0].ok, false);
  assert.equal(fs.files.has(joinPath(OUT, "A.pdf")), false);
});

/* ── The daemon loop ──────────────────────────────────────────────────────── */

test("⚠ startHotFolder refuses a bad configuration rather than starting a daemon nobody vetted", async () => {
  ensure();
  const fs = new FakeFs();
  try {
    assert.throws(
      () => startHotFolder(config({ successPath: `${WATCH}/out` }), STAMP, { fs, host, ...fakeClock() }, has),
      /inside/,
    );
    assert.deepEqual(runningHotFolders(), []);
  } finally {
    // ⚠ If the refusal did NOT fire, a real daemon is now running and would
    // keep this process alive for ever. See the `after` hook above.
    await stopAllHotFolders();
  }
});

test("⚠ a second daemon on the same id is refused — two loops would both run the same file", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  const h = startHotFolder(config(), STAMP, { fs, host, ...clock }, has);
  try {
    assert.throws(() => startHotFolder(config(), STAMP, { fs, host, ...clock }, has), /already running/);
    assert.equal(hotFolder("hf1"), h);
  } finally {
    await stopHotFolder("hf1");
  }
  assert.equal(hotFolder("hf1"), null, "and stopping deregisters it");
});

test("⚠⚠ the daemon processes a drop, and STOP is graceful — the record is complete", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  fs.put(joinPath(WATCH, "A.pdf"), PDF.slice());
  const h = startHotFolder(config({ sweepMs: 1 }), STAMP, { fs, host, ...clock }, has);
  // Let the loop run; `sleep` is synchronous-ish in the fake clock, so a few
  // microtask turns is all it takes for the first sweep to complete.
  await new Promise<void>((r) => setTimeout(r, 20));
  await h.stop();

  assert.equal(h.state.running, false);
  assert.ok(h.state.processed >= 1, `processed ${h.state.processed}`);
  assert.deepEqual(baked(fs, "A.pdf"), { from: "A.pdf", marks: ["stamped"], saw: PDF.length });

  const lines = fs.logLines();
  assert.equal(lines[0].event, "start", "the log opens with what the daemon was told to do");
  assert.match(lines[0].message!, /Watch/);
  // ⚠ Not `.at(-1)` — `tsconfig.test.json` targets a lib without it, and the
  // FULL `tsc` accepts it, so `npm run typecheck` is green while the gate is not.
  assert.equal(lines[lines.length - 1].event, "stop", "⚠ and closes with a record that it stopped, not silence");
  assert.equal(lines.filter((l) => l.event === "file" && l.input === "A.pdf").length, 1, "⚠ exactly once, not once per sweep");
});

test("⚠⚠ a sweep that THROWS does not end the daemon — an unmounted share comes back", async () => {
  ensure();
  const fs = new FakeFs();
  const clock = fakeClock();
  fs.listFails = "the share is not mounted";
  const h = startHotFolder(config({ sweepMs: 1 }), STAMP, { fs, host, ...clock }, has);
  await new Promise<void>((r) => setTimeout(r, 20));
  assert.equal(h.state.running, true, "⚠ a daemon that exited on this would be found days later by the pile-up");
  assert.match(h.state.lastError ?? "", /not mounted/);
  // …and it recovers on its own when the folder comes back.
  fs.listFails = null;
  fs.put(joinPath(WATCH, "A.pdf"), PDF.slice());
  await new Promise<void>((r) => setTimeout(r, 20));
  await h.stop();
  assert.ok(fs.logLines().some((l) => l.event === "sweepError"));
  assert.ok(fs.files.has(joinPath(OUT, "A.pdf")), "the file dropped after the share returned was processed");
});

test("summaries and descriptions say what happened", () => {
  assert.equal(summarizeSweep({ processed: 3, failed: 1, waiting: 2, entries: [] }), "3 processed, 1 failed, 2 still being written");
  assert.equal(summarizeSweep({ processed: 1, failed: 0, waiting: 0, entries: [] }), "1 processed, 0 failed");
  assert.match(describeHotFolder(config(), STAMP), /Watch \/hf\/in and run "Stamp" \(1 step\)/);
});
