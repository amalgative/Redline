import { NEVER_AUTO, isAgentAction } from "../ai/gate";
import type { Macro } from "../macro/macro";
import { macroBatchProblem, runMacroBatch, type MacroBatchFileResult, type MacroBatchHost } from "./batchMacro";
import type { BatchInput } from "./batch";

/**
 * **Hot Folders — the macro batch directory watcher** (spec §55.0,
 * `Feature_list.md` §216: *"Hot Folders automation directory watching
 * daemons"*).
 *
 * A watched directory, a workflow, and a loop: a PDF dropped in is run through
 * a recorded macro and its result written to an output folder, with nobody at
 * the keyboard.
 *
 * ## What this is built ON, and what it adds
 *
 * `batchMacro.ts` is the runner, and its author designed for this: `inputs` is
 * **name-plus-bytes rather than a path**, so a watcher hands it a file it has
 * already read; the {@link MacroBatchHost} is the only thing that opens
 * anything and opens workers with `path: null`, so nothing can save over an
 * input; `secret` is optional and fails a step BY NAME when nobody can be asked,
 * which is the daemon's situation permanently; and the per-file report is the
 * audit record. All four verified before this module was written, not assumed.
 *
 * What §55 adds, and what is therefore here:
 *
 * 1. {@link checkFileStability} — a file still being COPIED must not be
 *    processed. This is the classic hot-folder defect.
 * 2. A watch folder, a success folder, an error folder and a processed folder,
 *    with {@link hotFolderConfigProblem} refusing every arrangement of them that
 *    could feed the daemon its own output or write over an input.
 * 3. {@link HotFolderConfig} and {@link MacroWorkflow} — §39.0 recorded that a
 *    workflow with an id and folders *"IS §55's `HotFolderConfig`"*; this is
 *    that shape, named here because this is the section that owns it.
 * 4. The audit **LOG FILE**. `batchMacro` renders every `StepOutcome` in memory
 *    and writes nothing; a daemon nobody watches must leave a record on disk.
 *
 * ## ⚠⚠⚠ SAFETY — this code acts while nobody is looking
 *
 * ### 1. An input is never destroyed, and the guarantee is structural
 *
 * Three separate things hold it, and none of them is a check that could be
 * forgotten:
 *
 * - The worker document is opened with `path: null` (App.tsx's host), so a
 *   `Save` inside a macro step has nowhere to write back to.
 * - The daemon never writes to `watchPath`. Outputs go to `successPath`; the
 *   input LEAVES the watch folder by {@link HotFolderFs.move}, which is a
 *   rename — the bytes are not rewritten, and nothing is deleted. There is no
 *   `delete` on the filesystem seam **at all**, so this module could not remove
 *   a file if it tried.
 * - `rename_path` in Rust REFUSES to overwrite an existing destination, so even
 *   a name collision cannot destroy anything; the daemon picks a free name
 *   first and a lost race ends in an error rather than a loss.
 *
 * ⚠ **A file that is merely STILL COPYING is not an error.** It is left where
 * it is and retried on the next sweep — a 4 GB copy over a slow share takes
 * minutes, and moving it to the error folder partway through would be the
 * defect this feature exists to avoid, committed by the guard against it.
 *
 * ### 2. ⚠⚠ A hot folder is an UNTRUSTED INPUT SURFACE
 *
 * Anything anyone can drop into the watched directory is opened and run through
 * a macro with the application's own powers. The macro itself is fixed by the
 * OPERATOR's configuration, so a dropped file cannot choose which actions run —
 * but it does choose the bytes they run against, and it chooses how often.
 *
 * What a hostile or accidental file can still cause, stated rather than left
 * silent:
 *
 * - **The whole PDF stack on attacker bytes, unattended.** Every dropped file
 *   is parsed and opened by the same code the user's own Open uses, with nobody
 *   there to notice it behaving oddly. This cannot be designed away by this
 *   module; {@link HotFolderConfig.maxBytes} caps the size so a single drop
 *   cannot exhaust memory, and that is the extent of it.
 * - **Unbounded work.** N files dropped is N macro runs. There is no per-file
 *   timeout, because `runMacroBatch` has no cancellation (`batchMacro.ts` names
 *   that gap), so a file that makes a step hang stalls the daemon. Stated, not
 *   fixed.
 * - **Filename mischief** — {@link hotFolderNameProblem} refuses a name with a
 *   path separator, a `..`, a control character or no `.pdf` extension. A
 *   directory entry cannot contain a separator on any platform this ships on,
 *   so this is defence in depth rather than a hole being closed.
 *
 * ### ⚠⚠ …and what is REFUSED BY NAME, on the `NEVER_AUTO` precedent
 *
 * {@link daemonRefusedSteps}. The rule is **deny by default**: every action in
 * `NEVER_AUTO`, plus the whole `ai.` namespace, is refused inside a hot folder's
 * macro unless it appears in {@link DAEMON_SAFE}, which is an explicit,
 * justified, tested carve-out. A newly registered dangerous action is therefore
 * refused because nobody added it to a list, which is the way round `gate.ts`
 * argues for and this module copies.
 *
 * The refusal happens when the daemon is CONFIGURED, not per file — the shape
 * `macroBatchProblem` established: *"the input is wrong, not the document"*.
 *
 * ## ⚠ Polling, not filesystem events — a deliberate divergence from §55's prompt
 *
 * §55's original ask names `chokidar` or OS wrappers. This polls a directory
 * listing instead, for three reasons and none of them is "chokidar is not a
 * dependency": an event only hands you a NAME you must then poll for stability,
 * so the poll exists either way; a webview has no Node `fs` and an OS watcher
 * would be a new Rust surface with per-platform event-coalescing behaviour to
 * get wrong; and a listing is the same instrument that answers "what is still
 * here after a crash", which is how this daemon recovers.
 *
 * ## ⚠ A crash or a stop does not lose the record
 *
 * **The watch folder IS the queue.** A file leaves it only after its audit line
 * has been appended, so whatever is still in the folder after a crash was not
 * finished, and the next sweep picks it up. {@link stopHotFolder} waits for the
 * file in flight rather than abandoning it, and the loop checks between files so
 * a stop never lands mid-document.
 *
 * ⚠ The failure direction is deliberate: a crash between writing an output and
 * moving the input reprocesses that file, producing a second output under a
 * free name and a second audit line. **Duplicated work, nothing lost** — the
 * other ordering loses the record of a file that was processed.
 *
 * ## ⚠ What this deliberately does NOT do
 *
 * - **No UI.** There is no Hot Folders panel or dialog; the doors are the
 *   conductor actions `hotfolder.sweep` / `start` / `stop` / `status`, which is
 *   how `macro.startRecording` ships too. Rule 81 is therefore not engaged, and
 *   this is a real gap rather than a silent one.
 * - **No workflow REGISTRY.** §55's prompt calls `workflowId` a *"foreign key to
 *   the `MacroWorkflow` to execute"*. The key is honoured — the caller passes a
 *   resolver — but nothing here persists workflows, and `hotfolder.start` takes
 *   the workflow inline.
 * - **No per-file timeout**, for the cancellation reason above.
 */

/* ── §55's shapes ─────────────────────────────────────────────────────────── */

/** Bumped when a log line's shape changes in a way a reader would notice. */
export const HOT_FOLDER_LOG_VERSION = 1;

/**
 * A named macro with the options it runs under — §39.0's `MacroWorkflow`,
 * defined here because §55 is the section with a use for the `id`.
 *
 * ⚠ The `id` is not decoration: it is what an audit line is attributed to, so a
 * log read six months later can say WHICH workflow produced a file rather than
 * only which folder it came out of.
 */
export interface MacroWorkflow {
  id: string;
  name: string;
  macro: Macro;
  /** `replayMacro`'s option, per file. See `MacroBatchOptions.continueOnError`. */
  continueOnError?: boolean;
}

/**
 * §55's polling lock. The defaults are the ones the section asks for: poll every
 * 500 ms, release on two consecutive identical samples, give up after 10 s.
 */
export interface StabilityOptions {
  /** Gap between `stat` calls. Default 500. */
  pollMs?: number;
  /** Identical consecutive samples required. Default 2. Minimum 2. */
  settleSamples?: number;
  /** How long to keep polling before answering "still changing". Default 10000. */
  timeoutMs?: number;
}

/** §55's `HotFolderConfig`. */
export interface HotFolderConfig {
  /** This hot folder's own identity, for the log and the running-daemon table. */
  id: string;
  /** Absolute path to the watched folder. */
  watchPath: string;
  /** The {@link MacroWorkflow} to run. §55's foreign key. */
  workflowId: string;
  /** Where the macro's OUTPUT is written. §55's `successFolderPath`. */
  successPath: string;
  /** Where a failed INPUT is moved. §55's `errorFolderPath`. */
  errorPath: string;
  /**
   * Where a succeeded INPUT is moved.
   *
   * ⚠⚠ **Not in §55's prompt, and it is required anyway.** §55 names an error
   * folder and an output folder and stops, which leaves the succeeded input
   * sitting in the watch folder — where the next sweep finds it again, for ever.
   * The only other answers are to DELETE it, which this module refuses to be
   * able to do, or to keep a side ledger of what has been seen, which a lost
   * file turns into an infinite reprocessing loop. Moving it is the answer that
   * needs no memory: the folder is the queue, and leaving the queue is what
   * "done" means.
   */
  processedPath: string;
  /** The append-only audit log. One JSON object per line. */
  logPath: string;
  /** Overrides for the stability lock. */
  stability?: StabilityOptions;
  /**
   * Refuse a file larger than this without reading it. Default 512 MiB.
   *
   * ⚠ The only thing standing between a dropped file and this process's memory.
   * A drawing set sheet is single-digit MB; the default is generous enough that
   * a legitimate file never trips it and small enough that one drop cannot end
   * the daemon.
   */
  maxBytes?: number;
  /** Gap between sweeps of the watch folder. Default 2000 ms. */
  sweepMs?: number;
}

/** What the daemon has done so far. Live — read it while it runs. */
export interface HotFolderState {
  configId: string;
  workflowId: string;
  running: boolean;
  startedAt: number;
  /** Completed sweeps. */
  sweeps: number;
  /** Files whose output was written. */
  processed: number;
  /** Files moved to the error folder. */
  failed: number;
  /** Files seen in the last sweep that were still being written. */
  waiting: number;
  lastSweepAt: number | null;
  /** The last sweep-level failure — an unreachable folder, not a bad file. */
  lastError: string | null;
}

/**
 * The filesystem, as a seam.
 *
 * ⚠⚠ **Same discipline as {@link MacroBatchHost}, and for the same reason:
 * this module holds no UI, no store and no filesystem of its own.** It is also
 * what makes the one guard that matters testable — a fake whose `stat` reports a
 * file GROWING between polls proves the stability lock, and no real filesystem
 * can be made to do that on demand.
 *
 * ⚠⚠⚠ **THERE IS NO `delete`, AND THAT IS THE POINT.** A daemon that can unlink
 * cannot be argued into being safe; one that cannot is safe by construction. An
 * input leaves the watch folder by {@link move} — a rename — or it stays.
 */
export interface HotFolderFs {
  /** Entries directly inside `dir`. Not recursive. */
  list(dir: string): Promise<{ name: string; isDir: boolean; size: number }[]>;
  /**
   * Size (and modification time where the platform gives one) of one file, or
   * null when it is no longer there.
   *
   * ⚠ `mtimeMs` is OPTIONAL because not every host has one to give, and a
   * platform that cannot answer must say so rather than inventing a number that
   * never changes — which would read as "stable" for ever.
   *
   * ⚠⚠ **Size alone is what §55 asks the release to be decided on, and size
   * alone cannot see a file REWRITTEN IN PLACE to exactly the same length.**
   * The Tauri adapter does supply `mtimeMs` (Rust `list_dir` carries
   * `modified`), so this build is not in that weaker case — but a host that
   * omits it is, and the check degrades quietly rather than failing, so the
   * limitation is written here where the omission is made.
   */
  stat(path: string): Promise<{ size: number; mtimeMs?: number } | null>;
  read(path: string): Promise<Uint8Array>;
  write(path: string, bytes: Uint8Array): Promise<void>;
  /**
   * Rename `from` to `to`.
   *
   * ⚠ **Must REFUSE to overwrite an existing `to`** — the Rust `rename_path`
   * already does, and this module's safety argument leans on it.
   */
  move(from: string, to: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  /**
   * Append `text` to `path`, creating it if absent.
   *
   * ⚠ **A real append, not read-modify-write.** A daemon's log grows without
   * bound, and rewriting the whole of it per file both costs O(n²) and puts
   * every line already written at risk of a crash mid-write — which is exactly
   * the record this file exists to keep.
   */
  appendText(path: string, text: string): Promise<void>;
}

export interface HotFolderDeps {
  fs: HotFolderFs;
  host: MacroBatchHost;
  /** Injected for tests. Defaults to `Date.now`. */
  now?: () => number;
  /** Injected for tests. Defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>;
}

/* ── Paths ────────────────────────────────────────────────────────────────── */

/** Join a directory and a file name. `/` works as a separator on Windows too. */
export function joinPath(dir: string, name: string): string {
  return dir ? `${dir.replace(/[\\/]+$/, "")}/${name}` : name;
}

function normalizeDir(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "");
}

/**
 * Is `child` the same directory as `parent`, or inside it?
 *
 * ⚠ **Compared case-INSENSITIVELY, which over-reports on a case-sensitive
 * filesystem and that is the safe direction.** macOS and Windows are normally
 * case-insensitive, so `/Work/in` and `/work/in` are one directory there and a
 * case-sensitive comparison would wave through a configuration that feeds the
 * daemon its own output. On Linux the cost is refusing two folders that really
 * are different, with a message saying which.
 *
 * ⚠ **A string comparison cannot see a SYMLINK**, and this one does not try. It
 * catches the configuration mistake, which is what it is for; the protection
 * against the adversarial case is structural — see this module's header.
 */
export function isWithin(child: string, parent: string): boolean {
  const c = normalizeDir(child).toLowerCase();
  const p = normalizeDir(parent).toLowerCase();
  return c === p || c.startsWith(`${p}/`);
}

/**
 * Why this directory entry is not something to process, or null.
 *
 * ⚠ Only `.pdf` is picked up. A `.amed` sidecar, a `.part`/`.crdownload`
 * half-download and a `.DS_Store` are all IGNORED rather than errored — the
 * watched folder is somebody's working directory, and a daemon that moved every
 * unrecognised file into an error folder would be rearranging their desk.
 */
export function hotFolderNameProblem(name: string): string | null {
  if (!name || name === "." || name === "..") return "not a file name";
  if (name.startsWith(".")) return "a dot-file";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) return "the name contains a control character";
  /**
   * ⚠⚠ **Traversal is refused HERE, by the separator, and there is deliberately
   * no second `..` check below this line.** There was one, and a mutation
   * SURVIVED it on 2026-09-19: deleting it left the suite green, because a name
   * with a `..` SEGMENT needs a separator (refused on this line) and a bare `..`
   * is refused by the first line of this function. It was unreachable — a guard
   * that reads as protection and checks nothing, which is the shape `CLAUDE.md`'s
   * method section warns about. Removed rather than kept as decoration.
   * ⚠ A substring `..` in an ordinary name (`rev..2.pdf`) is NOT traversal and
   * must not be refused, which is why no weaker test replaces it.
   */
  if (/[\\/]/.test(name)) return "the name contains a path separator";
  if (!/\.pdf$/i.test(name)) return "not a PDF";
  return null;
}

/**
 * A name inside `dir` that is not taken, derived from `want`.
 *
 * ⚠⚠ **Never overwrites, and never in either direction.** The output folder
 * gets `A-101 (1).pdf` beside yesterday's `A-101.pdf` rather than replacing it,
 * because a daemon silently replacing a result nobody has looked at yet is the
 * same class of loss as eating the input. The cost is a folder that accumulates
 * suffixes, which is visible; the alternative is invisible.
 *
 * ⚠ It is a check-then-act and therefore racy. The daemon is the only writer of
 * its own folders by contract, and {@link HotFolderFs.move} refuses to
 * overwrite, so a lost race ends in a reported error rather than a lost file.
 */
export async function freeName(fs: HotFolderFs, dir: string, want: string): Promise<string> {
  if (!(await fs.exists(joinPath(dir, want)))) return want;
  const dot = want.lastIndexOf(".");
  const base = dot > 0 ? want.slice(0, dot) : want;
  const ext = dot > 0 ? want.slice(dot) : "";
  for (let i = 1; i <= 999; i++) {
    const candidate = `${base} (${i})${ext}`;
    if (!(await fs.exists(joinPath(dir, candidate)))) return candidate;
  }
  throw new Error(`${dir} already holds 1000 files named like ${want}`);
}

/* ── ⚠⚠ The daemon-mode refusal ───────────────────────────────────────────── */

/**
 * The `NEVER_AUTO` actions a hot folder MAY still run, each because its whole
 * effect lands in the worker document the daemon itself opened and will bake —
 * and nowhere else.
 *
 * ⚠⚠ **This is a carve-out from a deny-list, not an allow-list, and the
 * direction is the safety property.** Everything in `NEVER_AUTO` is refused
 * unless it is named here, so an action registered tomorrow is refused because
 * nobody thought about it — `gate.ts`'s own argument for `AI_NAMESPACE_PREFIX`
 * being a prefix rather than two names.
 *
 * The test applied to each, and every one of them fails all three of the
 * refusal criteria:
 *
 *  1. **Touches a filesystem path, read or written.** `security.set` and
 *     `document.optimize` write one; `attachment.add` READS one — an
 *     operator-fixed file embedded into every document the daemon emits, which
 *     is a copy of something local into a folder whoever dropped the input may
 *     be able to read. All refused.
 *  2. **Reaches outside the worker document** into application state the dropped
 *     file has nothing to do with — `set.new`, `set.open`, `version.checkout`,
 *     the trust store, the printer.
 *  3. **Is unbounded** — `ai.*`, where one dropped file is a whole agent turn
 *     billed per token, and whoever can write to the folder decides how many.
 *
 * ⚠ `batch.macro` and `hotfolder.start` are refused by the same rule, with no
 * special case: a hot folder cannot start a batch inside itself, and cannot
 * start another daemon.
 */
export const DAEMON_SAFE: ReadonlySet<string> = new Set([
  // Removes content FROM THE WORKER DOCUMENT. Stripping every markup, or every
  // page but the first, from each dropped drawing is an ordinary hot-folder
  // job, and the input is untouched because the output is new bytes.
  "markup.delete",
  "layer.delete",
  "page.delete",
  "page.replace",
  "page.reorder",
  "space.delete",
  // Rewrites the worker document's own bytes, off the undo stack — which does
  // not matter here, because the worker document is closed and discarded either
  // way and the product is the baked file.
  "document.setProperties",
  "form.setValue",
  "form.addField",
  "form.setFieldProperties",
  "form.setFieldRequired",
  "form.renameField",
  "form.removeField",
  // ⚠ Destroys editable markups with an in-memory-only recovery — and that
  // recovery dies with the worker document regardless. "Flatten everything
  // dropped in this folder" is the archetypal hot folder.
  "flatten.apply",
]);

/**
 * Steps this macro contains that a daemon must not run, with the reason.
 *
 * Empty when the macro is safe to leave running unattended.
 */
export function daemonRefusedSteps(macro: Macro): { index: number; name: string; why: string }[] {
  const out: { index: number; name: string; why: string }[] = [];
  macro.steps.forEach((s, index) => {
    if (isAgentAction(s.name)) {
      out.push({
        index,
        name: s.name,
        why: "it runs an agent turn per dropped file, billed per token, as often as anyone can drop a file",
      });
      return;
    }
    if (NEVER_AUTO.has(s.name) && !DAEMON_SAFE.has(s.name)) {
      out.push({
        index,
        name: s.name,
        why: "it reaches outside the document the daemon opened — a filesystem path, the printer, app-wide state or another batch",
      });
    }
  });
  return out;
}

/* ── Configuration ────────────────────────────────────────────────────────── */

const ABSOLUTE = /^([a-zA-Z]:[\\/]|[\\/])/;

/**
 * Why this hot folder must not start, or null.
 *
 * ⚠⚠ **Run-level, and it stops the daemon before it has looked at one file** —
 * `macroBatchProblem`'s shape, for its reason: *"the input is wrong, not the
 * document"*. A daemon that discovered on file 27 that its output folder is
 * inside its watch folder has already reprocessed twenty-six of its own
 * outputs.
 */
export function hotFolderConfigProblem(
  config: HotFolderConfig,
  workflow: MacroWorkflow | null,
  has: (name: string) => boolean,
): string | null {
  if (!config.id) return "This hot folder has no id, so its log lines could not be attributed to it.";
  if (!workflow) {
    return (
      `No workflow with id ${JSON.stringify(config.workflowId)} — a hot folder with nothing to run ` +
      `would move every file it saw into the processed folder having done nothing to it.`
    );
  }
  if (workflow.id !== config.workflowId) {
    return `The workflow resolved for ${JSON.stringify(config.workflowId)} calls itself ${JSON.stringify(workflow.id)}.`;
  }

  const folders: [string, string][] = [
    ["watch folder", config.watchPath],
    ["output folder", config.successPath],
    ["error folder", config.errorPath],
    ["processed folder", config.processedPath],
  ];
  for (const [label, p] of folders) {
    if (!p) return `This hot folder has no ${label}.`;
    if (!ABSOLUTE.test(p)) {
      return (
        `The ${label} ${JSON.stringify(p)} is not an absolute path. A daemon outlives the ` +
        `directory it was started from, so a relative path names a different folder later.`
      );
    }
  }
  if (!config.logPath) return "This hot folder has no audit log path, and a daemon nobody watches must leave a record.";
  if (!ABSOLUTE.test(config.logPath)) return `The audit log ${JSON.stringify(config.logPath)} is not an absolute path.`;

  /**
   * ⚠⚠ **THE OVERLAP CHECK IS THE ONE THAT MATTERS.** An output folder inside
   * the watch folder makes every result an input: the daemon runs the macro on
   * its own output, then on that, for ever — and a run whose output name matches
   * an input's is the one arrangement in which a rename could land on the file
   * it came from. Every pairing is refused, in both directions.
   */
  for (let i = 0; i < folders.length; i++) {
    for (let j = 0; j < folders.length; j++) {
      if (i === j) continue;
      const [aLabel, a] = folders[i];
      const [bLabel, b] = folders[j];
      if (isWithin(a, b)) {
        return (
          `The ${aLabel} (${a}) is the ${bLabel} (${b}), or is inside it. ` +
          `A hot folder whose folders overlap feeds itself its own output, or moves a file ` +
          `onto one it came from. They must be four separate directories.`
        );
      }
    }
  }
  for (const [label, p] of folders) {
    if (isWithin(config.logPath, p)) {
      return `The audit log (${config.logPath}) is inside the ${label} (${p}). It must be outside all four.`;
    }
  }

  /**
   * ⚠⚠ The daemon refusal, by name, with the reason. See {@link DAEMON_SAFE}.
   *
   * ⚠⚠⚠ **BEFORE `macroBatchProblem`, and the order was a finding rather than a
   * preference.** Written the other way round, a macro naming `export.pdf` in a
   * build where that action is not registered was refused by the UNKNOWN-ACTION
   * guard — *"this macro names 1 action(s) this build does not have"* — which is
   * true, is about the same step, and says nothing about the thing that matters.
   * The safety refusal would have been unreachable behind a confusable message.
   *
   * ⚠ This check is on the NAME and does not need the action to exist, which is
   * what makes putting it first sound: a build missing `export.pdf` still
   * refuses `export.pdf` for the right reason.
   */
  const refused = daemonRefusedSteps(workflow.macro);
  if (refused.length) {
    return (
      `"${workflow.name}" cannot run unattended: ${refused.length} step(s) are refused in a hot folder — ` +
      `${refused.map((r) => `step ${r.index + 1} ${JSON.stringify(r.name)} (${r.why})`).join("; ")}. ` +
      `A hot folder runs whatever is dropped into it through this macro with nobody watching, so it may ` +
      `only do things whose whole effect lands in the document it opened.`
    );
  }

  const problem = macroBatchProblem(workflow.macro, has);
  if (problem) return problem;

  if (config.maxBytes !== undefined && config.maxBytes <= 0) return "maxBytes must be positive.";
  const settle = config.stability?.settleSamples;
  if (settle !== undefined && settle < 2) {
    return (
      `stability.settleSamples is ${settle}; it must be at least 2. One sample is not a comparison, ` +
      `so a file caught mid-copy would read as stable.`
    );
  }
  return null;
}

/** Human description, for a confirmation line and the log's start entry. */
export function describeHotFolder(config: HotFolderConfig, workflow: MacroWorkflow): string {
  return (
    `Watch ${config.watchPath} and run "${workflow.name}" ` +
    `(${workflow.macro.steps.length} step${workflow.macro.steps.length === 1 ? "" : "s"}) over each PDF dropped in`
  );
}

/* ── ⚠⚠ The stability lock (§55.2) ────────────────────────────────────────── */

export type StabilityVerdict =
  /** Two consecutive polls agreed and the file is not empty. Process it. */
  | { state: "stable"; size: number }
  /** Still being written. LEAVE IT — this is not a failure. */
  | { state: "changing"; size: number }
  /** Settled, and settled at nothing. A zero-byte file is not a PDF. */
  | { state: "empty" }
  /** It was moved or removed underneath us between the listing and now. */
  | { state: "gone" };

const DEFAULT_STABILITY: Required<StabilityOptions> = { pollMs: 500, settleSamples: 2, timeoutMs: 10_000 };

/**
 * §55.2's polling lock: has this file finished being written?
 *
 * The `add` event for a 300 MB drawing arrives when the first block lands, not
 * the last — so a watcher that processes on notice processes a truncated file,
 * reports a corrupt PDF, and moves the user's drawing into an error folder while
 * the copy is still running. **This is the defect users actually hit.**
 *
 * ⚠⚠ **A zero-byte file is NEVER stable while the clock is running.** Two polls
 * of `0` agree perfectly, which is the trap: a copy that has created the file
 * and not yet written a block looks *more* settled than one that is halfway.
 * Zero is only answered once the whole window has passed at zero, and then as
 * {@link StabilityVerdict} `empty` rather than as a stable file.
 *
 * ⚠ **`changing` is not an error and the caller must not treat it as one.**
 * §55's prompt says to *"loop the check"*; looping for ever inside a sweep would
 * let one slow copy stall every other file in the folder, so the loop is the
 * SWEEP — this returns `changing` and the file is looked at again next time.
 *
 * ⚠ What it cannot see, said plainly: with `mtimeMs` absent (the Tauri adapter —
 * see {@link HotFolderFs.stat}) this compares SIZE only, so a file rewritten in
 * place to an identical length reads as stable. §55 asks the release to be
 * decided on size; this uses mtime as well wherever the platform offers it.
 */
export async function checkFileStability(
  path: string,
  deps: { fs: Pick<HotFolderFs, "stat">; now?: () => number; sleep?: (ms: number) => Promise<void> },
  opts: StabilityOptions = {},
): Promise<StabilityVerdict> {
  const { pollMs, settleSamples, timeoutMs } = { ...DEFAULT_STABILITY, ...opts };
  const need = Math.max(2, settleSamples);
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  const started = now();
  let last: { size: number; mtimeMs?: number } | null = null;
  let agreed = 0;

  for (;;) {
    const s = await deps.fs.stat(path);
    if (!s) return { state: "gone" };

    agreed = last && s.size === last.size && s.mtimeMs === last.mtimeMs ? agreed + 1 : 1;
    last = s;

    // ⚠ The zero check is INSIDE the settle test, not before it: an empty file
    // that is about to be written to must keep polling, and one that stays empty
    // for the whole window is answered as `empty` by the timeout below.
    if (agreed >= need && s.size > 0) return { state: "stable", size: s.size };

    if (now() - started >= timeoutMs) {
      if (s.size === 0) return { state: "empty" };
      return { state: "changing", size: s.size };
    }
    await sleep(pollMs);
  }
}

/* ── The audit log ────────────────────────────────────────────────────────── */

export type HotFolderVerdict = "ok" | "partial" | "failed" | "refused";

/** One line of the audit log. */
export interface HotFolderLogEntry {
  v: number;
  at: string;
  event: "start" | "stop" | "file" | "sweepError";
  hotFolder: string;
  workflow?: string;
  input?: string;
  verdict?: HotFolderVerdict;
  outputs?: string[];
  /** Where the INPUT went — the processed folder or the error folder. */
  movedTo?: string;
  steps?: MacroBatchFileResult["steps"];
  stoppedAt?: number;
  note?: string;
  error?: string;
  message?: string;
}

/**
 * Render one entry as a log LINE.
 *
 * ⚠⚠ **JSON Lines, and the format is doing work.** A macro step's error is
 * arbitrary text that may contain a newline — `describeWriteFailure` quotes
 * pdf-lib, and pdf-lib's message for an encrypted file is three lines — so a
 * plain-text log would silently turn one record into four, and a reader
 * counting lines would count processed files wrongly. `JSON.stringify` escapes
 * the newline; one record is one line, always.
 */
export function formatLogLine(entry: HotFolderLogEntry): string {
  return `${JSON.stringify(entry)}\n`;
}

/**
 * Append one entry.
 *
 * ⚠ **A log that cannot be written does not fail the file.** The work is done
 * and the output is on disk; throwing here would report a successful file as an
 * error and, worse, leave the input in the watch folder to be run again. The
 * failure is recorded on {@link HotFolderState.lastError} instead, where the
 * operator can see it.
 */
async function appendLog(fs: HotFolderFs, path: string, entry: HotFolderLogEntry, state: HotFolderState): Promise<void> {
  try {
    await fs.appendText(path, formatLogLine(entry));
  } catch (e) {
    state.lastError = `could not write the audit log at ${path}: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/* ── One sweep ────────────────────────────────────────────────────────────── */

export interface HotFolderSweep {
  /** Files whose output was written. */
  processed: number;
  /** Files moved to the error folder. */
  failed: number;
  /** Files still being written, left where they are. */
  waiting: number;
  /** Every entry appended to the log this sweep. */
  entries: HotFolderLogEntry[];
}

const DEFAULT_MAX_BYTES = 512 * 1024 * 1024;

/**
 * One pass over the watch folder.
 *
 * **Sequential**, for `runMacroBatch`'s reason and one more of its own: each
 * file becomes a real open document while its turn lasts, and two at once is two
 * documents competing to be the one a macro step acts on.
 *
 * ⚠ Exported and usable on its own. A single sweep IS the feature for anyone who
 * would rather run it from a scheduler than leave a process up, and it is the
 * unit the daemon loop repeats.
 */
export async function sweepHotFolder(
  config: HotFolderConfig,
  workflow: MacroWorkflow,
  deps: HotFolderDeps,
  state: HotFolderState,
  keepGoing: () => boolean = () => true,
): Promise<HotFolderSweep> {
  const { fs, host } = deps;
  const now = deps.now ?? Date.now;
  const clock = { fs, ...(deps.now ? { now: deps.now } : {}), ...(deps.sleep ? { sleep: deps.sleep } : {}) };
  const sweep: HotFolderSweep = { processed: 0, failed: 0, waiting: 0, entries: [] };
  const maxBytes = config.maxBytes ?? DEFAULT_MAX_BYTES;

  const entries = await fs.list(config.watchPath);
  const candidates = entries.filter((e) => !e.isDir && hotFolderNameProblem(e.name) === null);

  for (const entry of candidates) {
    if (!keepGoing()) break;
    const from = joinPath(config.watchPath, entry.name);

    const stability = await checkFileStability(from, clock, config.stability);
    if (stability.state === "gone") continue;
    if (stability.state === "changing") {
      /**
       * ⚠⚠ **LEFT ALONE, AND NOT LOGGED.** Still copying is not an outcome; it
       * is the absence of one. Moving it would destroy the user's drop, and
       * logging it would write a line per file per sweep for as long as a large
       * copy runs — burying the records that matter under thousands that do not.
       */
      sweep.waiting++;
      continue;
    }

    const at = new Date(now()).toISOString();
    const base: HotFolderLogEntry = {
      v: HOT_FOLDER_LOG_VERSION,
      at,
      event: "file",
      hotFolder: config.id,
      workflow: workflow.id,
      input: entry.name,
    };

    if (stability.state === "empty") {
      await finish(base, "failed", [], `${entry.name} is empty — it settled at zero bytes, so it is not a PDF`);
      continue;
    }
    if (stability.size > maxBytes) {
      await finish(
        base,
        "failed",
        [],
        `${entry.name} is ${stability.size} bytes, over this hot folder's ${maxBytes}-byte limit — it was not read`,
      );
      continue;
    }

    let result: MacroBatchFileResult | null = null;
    const outputNames: string[] = [];
    try {
      const input: BatchInput = { name: entry.name, bytes: await fs.read(from) };
      const run = await runMacroBatch([input], workflow.macro, host, {
        ...(workflow.continueOnError ? { continueOnError: true } : {}),
        /**
         * ⚠⚠ **No `secret`, deliberately, and this is an inherited guarantee
         * rather than an omission.** `macro.ts`: a caller with no way to reach
         * the user *"simply fails the step with `cannotAskMessage`"*. A daemon
         * has no window to prompt in, so a macro step needing a password fails
         * BY NAME, per file, in the log — rather than dispatching the redaction
         * sentinel and encrypting somebody's drawing with the literal string
         * `__REDACTED__`.
         */
      });
      result = run.results[0] ?? null;

      // ⚠ Outputs are written BEFORE the input is moved and BEFORE the log line,
      // so nothing claims a file was produced until it is on disk.
      for (const f of run.files) {
        const name = await freeName(fs, config.successPath, f.name);
        await fs.write(joinPath(config.successPath, name), f.bytes);
        outputNames.push(name);
      }
    } catch (e) {
      await finish(base, "failed", [], e instanceof Error ? e.message : String(e));
      continue;
    }

    if (!result) {
      await finish(base, "failed", [], "the runner returned no result for this file");
      continue;
    }
    const verdict: HotFolderVerdict = result.error ? "failed" : result.note ? "partial" : "ok";
    await finish(
      { ...base, steps: result.steps, ...(result.stoppedAt !== undefined ? { stoppedAt: result.stoppedAt } : {}) },
      verdict,
      outputNames,
      result.error,
      result.note,
    );
  }

  /**
   * Record the outcome and move the input out of the watch folder.
   *
   * ⚠⚠ **THE ORDER IS THE CRASH-SAFETY ARGUMENT.** The log line is appended
   * FIRST, then the input is moved. A crash between them leaves the input in the
   * watch folder, so it is processed again — a duplicate output under a free
   * name and a duplicate log line. The other order loses the only record that a
   * file was ever handled.
   */
  async function finish(
    entry: HotFolderLogEntry,
    verdict: HotFolderVerdict,
    outputs: string[],
    error?: string,
    note?: string,
  ): Promise<void> {
    const dest = verdict === "failed" ? config.errorPath : config.processedPath;
    const name = entry.input ?? "";
    let movedTo: string | undefined;
    let moveError: string | undefined;
    try {
      const free = await freeName(fs, dest, name);
      movedTo = joinPath(dest, free);
    } catch (e) {
      moveError = e instanceof Error ? e.message : String(e);
    }

    const line: HotFolderLogEntry = {
      ...entry,
      verdict,
      outputs,
      ...(movedTo ? { movedTo } : {}),
      ...(error ? { error } : {}),
      ...(note ? { note } : {}),
    };
    sweep.entries.push(line);
    await appendLog(fs, config.logPath, line, state);

    if (movedTo) {
      try {
        await fs.move(joinPath(config.watchPath, name), movedTo);
      } catch (e) {
        moveError = e instanceof Error ? e.message : String(e);
      }
    }
    if (moveError) {
      /**
       * ⚠ The file stays in the watch folder and WILL be seen again. Said on
       * `lastError` rather than swallowed: a hot folder that cannot move its
       * inputs reprocesses the same file for ever, which looks from the log like
       * the daemon working very hard.
       */
      state.lastError = `${name} was processed but could not be moved to ${dest}: ${moveError}`;
    }

    if (verdict === "failed") sweep.failed++;
    else sweep.processed++;
  }

  return sweep;
}

/* ── The daemon ───────────────────────────────────────────────────────────── */

export interface HotFolderHandle {
  config: HotFolderConfig;
  workflow: MacroWorkflow;
  state: HotFolderState;
  /**
   * Stop after the file in flight.
   *
   * ⚠⚠ **Graceful, never abrupt.** A stop that abandoned a document mid-macro
   * would leave an input in the watch folder with an output half-written beside
   * it and no log line — the one state this module's ordering exists to make
   * impossible. The loop checks between files, so a stop lands on a boundary.
   */
  stop(): Promise<void>;
}

/**
 * ⚠ Module-level, keyed by config id, for the same reason `macroBatchHost` is:
 * the thing that starts a daemon (a conductor action) and the thing that stops
 * or inspects it (another action, later, from anywhere) never meet.
 */
const running = new Map<string, HotFolderHandle>();

/** Every hot folder currently running. */
export function runningHotFolders(): HotFolderHandle[] {
  return [...running.values()];
}

/** The running hot folder with this id, or null. */
export function hotFolder(id: string): HotFolderHandle | null {
  return running.get(id) ?? null;
}

/**
 * Start watching. The returned handle is registered under `config.id`.
 *
 * ⚠ Refuses a second daemon on the same id: two loops over one folder would
 * both list the same file, both find it stable, and both run it — the second
 * reading bytes the first has already moved.
 *
 * ⚠ **Validate with {@link hotFolderConfigProblem} first.** This asserts it
 * rather than repeating it, because a caller that skipped the check needs to
 * fail loudly here rather than start a daemon nobody vetted.
 */
export function startHotFolder(
  config: HotFolderConfig,
  workflow: MacroWorkflow,
  deps: HotFolderDeps,
  has: (name: string) => boolean,
): HotFolderHandle {
  const problem = hotFolderConfigProblem(config, workflow, has);
  if (problem) throw new Error(problem);
  if (running.has(config.id)) throw new Error(`A hot folder with id ${JSON.stringify(config.id)} is already running.`);

  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const state: HotFolderState = {
    configId: config.id,
    workflowId: workflow.id,
    running: true,
    startedAt: now(),
    sweeps: 0,
    processed: 0,
    failed: 0,
    waiting: 0,
    lastSweepAt: null,
    lastError: null,
  };

  let loop: Promise<void> | null = null;
  const handle: HotFolderHandle = {
    config,
    workflow,
    state,
    stop: async () => {
      state.running = false;
      // ⚠ Awaits the LOOP, which finishes the file in flight first.
      if (loop) await loop;
      running.delete(config.id);
      await appendLog(
        deps.fs,
        config.logPath,
        {
          v: HOT_FOLDER_LOG_VERSION,
          at: new Date(now()).toISOString(),
          event: "stop",
          hotFolder: config.id,
          workflow: workflow.id,
          message: `stopped after ${state.sweeps} sweep(s): ${state.processed} processed, ${state.failed} failed`,
        },
        state,
      );
    },
  };
  running.set(config.id, handle);

  loop = (async () => {
    await appendLog(
      deps.fs,
      config.logPath,
      {
        v: HOT_FOLDER_LOG_VERSION,
        at: new Date(now()).toISOString(),
        event: "start",
        hotFolder: config.id,
        workflow: workflow.id,
        message: describeHotFolder(config, workflow),
      },
      state,
    );
    while (state.running) {
      try {
        const s = await sweepHotFolder(config, workflow, deps, state, () => state.running);
        state.processed += s.processed;
        state.failed += s.failed;
        state.waiting = s.waiting;
      } catch (e) {
        /**
         * ⚠⚠ **A sweep that throws must not end the daemon.** The watch folder
         * being briefly unreachable — an unmounted share, a folder renamed while
         * the user reorganises — is a condition that resolves itself, and a
         * daemon that exited on it would stop silently and be discovered days
         * later by the files piling up in it.
         */
        state.lastError = e instanceof Error ? e.message : String(e);
        await appendLog(
          deps.fs,
          config.logPath,
          {
            v: HOT_FOLDER_LOG_VERSION,
            at: new Date(now()).toISOString(),
            event: "sweepError",
            hotFolder: config.id,
            workflow: workflow.id,
            error: state.lastError,
          },
          state,
        );
      }
      state.sweeps++;
      state.lastSweepAt = now();
      if (!state.running) break;
      await sleep(config.sweepMs ?? 2000);
    }
  })();

  return handle;
}

/** Stop the hot folder with this id. Resolves false when none was running. */
export async function stopHotFolder(id: string): Promise<boolean> {
  const h = running.get(id);
  if (!h) return false;
  await h.stop();
  return true;
}

/** Stop every running hot folder — app teardown. */
export async function stopAllHotFolders(): Promise<void> {
  for (const h of [...running.values()]) await h.stop();
}

/** One-line summary of a sweep, for a report or a status line. */
export function summarizeSweep(s: HotFolderSweep): string {
  return (
    `${s.processed} processed, ${s.failed} failed` +
    (s.waiting ? `, ${s.waiting} still being written` : "")
  );
}
