import { history } from "../commands/history";
import { describeWriteFailure } from "../documents/encryption";
import { effectSteps, replayMacro, type Macro, type StepOutcome } from "../macro/macro";
import type { SecretRequest } from "../macro/secrets";
import { stem } from "./stem";
import type { BatchFileResult, BatchInput, BatchOutput } from "./batch";

/**
 * The Action Wizard's MULTI-DOCUMENT RUNNER — spec §39.0's other half, and
 * `Feature_list.md` §203 (*"Action Wizard multi-document macro pipeline
 * automation"*) / §394 (*"Script: Scripts can be created and executed for
 * multiple PDFs, making it easy to manipulate PDFs and automate multi-step
 * tasks"*).
 *
 * `engine/macro/macro.ts` is the ENGINE: it records conductor actions and
 * replays them against the open document. This is the thing built on top of it
 * that §39.0 also describes and `macro.ts`'s own header said was missing.
 *
 * ## ⚠⚠ Why this is not `runBatch` with a macro-shaped op
 *
 * `batch.ts` is a pure function from bytes to bytes, and it says why: the
 * single-document ops run against the OPEN document's live scene and page
 * model, *"while a batch runs against files on disk that were never opened,
 * have no scene, and must not be modified"*.
 *
 * **A macro step is exactly the thing that needs a scene.** A macro is a list of
 * conductor actions, and `resolveDocId` answers with the ACTIVE document — so
 * `markup.draw`, `measure.setScale`, `layer.create` and the rest have nothing to
 * act on unless the file is genuinely open. There is no bytes-to-bytes form of
 * "draw a revision cloud on every sheet".
 *
 * ▶ So this runner does what `batch.ts` cannot: it gives each file a WORKER
 * CONTEXT — open it, replay into it, bake it, close it — and takes the opening
 * from a {@link MacroBatchHost} rather than knowing how to do it. Which keeps
 * the module's discipline identical to its neighbours': **no UI, no store, no
 * filesystem here.** The caller reads, writes, opens and closes.
 *
 * ## The batch rules, which are not optional here either
 *
 * ⚠ **Never writes over its input.** Outputs are new bytes for a caller-chosen
 * directory, exactly as `batch.ts` §368 requires of every operation in this
 * directory.
 *
 * ⚠ **A file that fails is REPORTED, never skipped** — and a macro run has more
 * ways to half-fail than a crop does, so the per-file result carries every STEP
 * outcome, not just a verdict.
 *
 * ## ⚠⚠⚠ The rule that is particular to THIS runner: a half-run file is not written
 *
 * `replayMacro` stops at the first failed step by default, and its docstring
 * gives the reason — step 4 was recorded against the state step 3 produced. A
 * batch inherits that and adds a consequence the single-document case does not
 * have: **the output folder.** A document that ran 3 of 11 steps, written under
 * the same name as one that ran all 11, is indistinguishable from it afterwards
 * — by eye, by size, and by every tool downstream. So a run that stopped early
 * produces an ERROR and NO FILE.
 *
 * ⚠ With `continueOnError` the file IS written, because the caller has said the
 * partial result is what they want; it carries a `note` naming every step that
 * failed. The two cases differ in what the user asked for, not in what happened.
 *
 * ## ⚠ What this deliberately does NOT do — said here, not left silent
 *
 * - **No audit LOG FILE.** §39.0's prompt asks for *"an audit logging handler
 *   that aggregates processing status records"*. The per-file results carry
 *   every {@link StepOutcome} and the dialog renders them — in memory. Nothing
 *   writes them to disk. ✅ §55's daemon needed that and now HAS it
 *   (`hotFolder.ts`, JSONL, appended per file); this file still writes nothing,
 *   and that is right — an attended run has a dialog in front of the user.
 * - **No `MacroWorkflow` object** with an id and an input/output folder. ✅ That
 *   shape IS §55's `HotFolderConfig`, and §55 now defines both; here the files
 *   are chosen and the output folder is picked before each run, which is this
 *   directory's rule.
 * - **Cancellation & audit reports.** `opts.signal?: AbortSignal` provides
 *   cooperative cancellation between files (aborting before or mid-run marks
 *   remaining files `error: "cancelled"` without writing partial outputs), and
 *   {@link buildMacroBatchReportCsv} / {@link buildMacroBatchReportJson} build
 *   in-memory CSV/JSON audit exports on request.
 * - **No macro AUTHORING.** `macro.startRecording` / `finishRecording` ship and
 *   are reachable from the AI and MCP only. §394 says scripts can be *created*
 *   and executed; only the executing half has a door.
 *
 * ## ✅ §55 — the hot-folder daemon LANDED 2026-09-19: `engine/batch/hotFolder.ts`
 *
 * ⚠⚠ **This heading read "and needs nothing added". It was right about THIS
 * FILE and wrong as a sentence**, and the correction is worth more than the
 * claim was. All four inheritances below held exactly as written, and were
 * re-verified against the source rather than trusted: `inputs` is
 * name-plus-bytes rather than a path, the host is the only thing that opens
 * anything, `secret` is optional and fails a step BY NAME when nobody can be
 * asked, and the per-file report is the audit record.
 *
 * What §55 added is not small, and none of it belonged here: stability polling,
 * FOUR folders rather than the two §55's prompt names (a succeeded input has to
 * leave the watch folder or the next sweep finds it again, for ever), the
 * `HotFolderConfig` / `MacroWorkflow` shapes, the append-only audit LOG FILE
 * this file renders in memory and never writes — and a deny-by-default refusal
 * of every `NEVER_AUTO` step plus the `ai.` namespace, because a daemon runs
 * whatever is dropped in front of it with nobody watching.
 *
 * ⚠ **The gap named under "What this deliberately does NOT do" above is the one
 * §55 could not close either**: a step carrying a fixed output path. A hot folder
 * refuses those by NAME instead, which is a stronger instrument than the
 * sentence this file offers — and it is available there only because a daemon
 * may refuse what an attended run must not.
 */

/**
 * How a file becomes a document, and stops being one.
 *
 * ⚠⚠ **The host is the seam, and it exists so this module does not grow a
 * second way to open a PDF.** Opening one in this app means a renderer, a
 * scene, a page model, a calibration cascade, the embedded markup payload, the
 * PDF's own annotations and its named destinations — `App.tsx`'s `finishOpen`,
 * six hundred lines of decisions with their own defect history. A runner that
 * reimplemented any of it would produce documents that differ from the ones the
 * user opens, on exactly the files where it matters.
 *
 * ⚠ It is therefore deliberately THIN: three methods, all of which the app
 * already has. Anything a host has to invent is a sign the seam is in the wrong
 * place.
 */
export interface MacroBatchHost {
  /**
   * Open `input` and make it the document conductor actions will target.
   * Resolves with its document id.
   */
  open(input: BatchInput): Promise<string>;
  /** The bytes to write for `docId`, with the macro's work in them. */
  bake(docId: string): Promise<Uint8Array>;
  /** Discard `docId` and everything hanging off it. */
  close(docId: string): Promise<void>;
}

let host: MacroBatchHost | null = null;

/** Install the host. Pass `null` on teardown. */
export function setMacroBatchHost(h: MacroBatchHost | null): void {
  host = h;
}

/** The installed host, or null where documents cannot be opened. */
export function macroBatchHost(): MacroBatchHost | null {
  return host;
}

/** What happened to one file, in the shape the batch results table renders. */
export interface MacroBatchFileResult extends BatchFileResult {
  /** Every step that ran, in order — the audit record §39.0 asks for. */
  steps: StepOutcome[];
  /** The index the run stopped at, when it stopped early. */
  stoppedAt?: number;
}

export interface MacroBatchResult {
  files: BatchOutput[];
  results: MacroBatchFileResult[];
}

export interface MacroBatchOptions {
  /**
   * Keep going after a step fails, per file — `replayMacro`'s own option, with
   * one addition: it is also what decides whether a partly-run file is WRITTEN.
   * See this module's header.
   */
  continueOnError?: boolean;
  /**
   * Asked for each secret the recording deliberately did not keep.
   *
   * ⚠⚠ **Passed STRAIGHT THROUGH, per file, and not cached.** A forty-file batch
   * of `security.set` therefore asks forty times, which is deliberate: caching a
   * password across a run is a policy about the person at the keyboard, and the
   * only thing that knows whether there IS a person is the host that owns the
   * prompt. `macro.ts` states the engine's half of this — the value is used for
   * exactly one dispatch and never written back — and a runner that quietly
   * widened it to "one run" would have made that sentence false from the
   * outside, where nobody can see this file.
   *
   * ⚠ Omitting it is SAFE and is the default: the step fails, named, with
   * `cannotAskMessage`. A hot-folder daemon (§216) passes nothing and gets that.
   */
  secret?: (req: SecretRequest) => Promise<string | null>;
  /** Called before each file, for a progress display. */
  onProgress?: (index: number, name: string) => void;
  /** Optional abort signal so a user can cancel a long batch between files. */
  signal?: AbortSignal;
}

export interface MacroBatchFileResult extends BatchFileResult {
  /** Every step that ran, in order — the audit record §39.0 asks for. */
  steps: StepOutcome[];
  /** The index the run stopped at, when it stopped early. */
  stoppedAt?: number;
  /** Wall-clock milliseconds spent processing this input. */
  durationMs?: number;
}

/**
 * Why this macro cannot be run over a batch at all, or null if it can.
 *
 * ⚠⚠ **Run-level, and it stops EVERY file before any work** — the shape
 * `pageScopeProblem` established next door, for the same reason it gives:
 * *"the input is wrong, not the document"*. Discovering at file 27 that a step
 * names an action this build does not have leaves 26 folders' worth of output
 * that ran a different macro from the one the user asked for.
 *
 * ⚠⚠ **An EMPTY macro is refused, and that is the half worth keeping.** It is
 * `batch.ts`'s own scar, one feature along: a page scope that named no page ran
 * the batch, copied every file and *"reported success having stamped nothing"*.
 * A macro with no steps does precisely that — every input opened, baked and
 * written back unchanged, forty green rows — and it is not a hypothetical, it is
 * what a recording the user cancelled out of looks like on disk.
 *
 * @param has Whether this build has an action of that name — `conductor.has`.
 *   Injected rather than imported so the engine module stays testable without
 *   registering the app's five hundred actions.
 */
export function macroBatchProblem(macro: Macro, has: (name: string) => boolean): string | null {
  if (!macro.steps.length) {
    return (
      `"${macro.name}" has no steps, so running it over these files would copy each one ` +
      `unchanged into the output folder and report every file a success.`
    );
  }
  const unknown = macro.steps.map((s, index) => ({ index, name: s.name })).filter((s) => !has(s.name));
  if (unknown.length) {
    return (
      `This macro names ${unknown.length} action(s) this build does not have: ` +
      `${unknown.map((u) => `step ${u.index + 1} ${JSON.stringify(u.name)}`).join(", ")}. ` +
      `Nothing was run — a batch that failed partway would have left a folder of ` +
      `documents that each ran a different part of it.`
    );
  }
  return null;
}

/**
 * The steps a ⌘Z will not reverse, named for the line the user reads before
 * running. Empty when there are none.
 *
 * ⚠⚠ **Stated, never refused, and the distinction is the feature.** §39.0's own
 * prompt asks for a batch of 'SIGN', 'SET_SECURITY' and 'COMPRESS' — every one
 * of them an `effect` — so a runner that refused effects would refuse the
 * example in the specification. What it can do is say so first, which is what
 * `macro.ts` built {@link effectSteps} for: *"a macro that overwrites 40 files
 * is not distinguishable from one that turns a page by looking at its length"*.
 *
 * ⚠⚠ **THE GAP THIS DOES NOT CLOSE, said out loud:** a step carrying a FIXED
 * output path — `export.pdf` with an `outputPath`, say — writes to that one path
 * once per file, so file 40 is the only survivor and the other 39 are gone with
 * no error anywhere. Nothing here can see that: the params are `unknown` by
 * design, because the conductor re-validates them on replay. The sentence below
 * is what a user gets instead, and it is weaker than a guard.
 */
export function effectStepNote(macro: Macro): string | null {
  const effects = effectSteps(macro);
  if (!effects.length) return null;
  return (
    `${effects.length} step(s) do something an undo will not reverse — ` +
    `${effects.map((e) => `step ${e.index + 1} ${e.name}`).join(", ")}. ` +
    `⚠ A step that writes to a fixed path writes there once per file, overwriting ` +
    `itself; the batch's own outputs are the ones written to the chosen folder.`
  );
}

/** Human description of the run, for the confirmation line and the report. */
export function describeMacroRun(macro: Macro, fileCount: number): string {
  return (
    `Run "${macro.name}" (${macro.steps.length} step${macro.steps.length === 1 ? "" : "s"}) ` +
    `over ${fileCount} file${fileCount === 1 ? "" : "s"}`
  );
}

/**
 * Replay `macro` into each of `inputs`, in turn.
 *
 * Sequential, for the reason `runBatch` gives and one more: each file is a REAL
 * open document while its turn lasts — a renderer, a page cache and a scene —
 * and two of those at once is two documents competing to be the one
 * `resolveDocId` answers with.
 *
 * ⚠⚠ **The whole run is ISOLATED from the undo stack.** Every command these
 * steps push belongs to a document this function closes before it returns, so an
 * entry for one is a ⌘Z that reverses nothing while consuming the press aimed at
 * the user's own last edit — and at one entry per file it would evict their
 * stack outright (`history.isolateAsync` carries the measurement). The work is
 * not lost by this: it is baked into the output bytes before the document goes.
 *
 * ⚠ **What IS undoable is nothing, and that is honest rather than a limitation.**
 * The result of this run is a folder of files, and no undo stack has ever
 * reached one.
 */
export async function runMacroBatch(
  inputs: readonly BatchInput[],
  macro: Macro,
  h: MacroBatchHost,
  opts: MacroBatchOptions = {},
): Promise<MacroBatchResult> {
  const files: BatchOutput[] = [];
  const results: MacroBatchFileResult[] = [];

  await history.isolateAsync(async () => {
    for (let i = 0; i < inputs.length; i++) {
      const input = inputs[i];
      if (opts.signal?.aborted) {
        results.push({ input: input.name, outputs: [], steps: [], error: "cancelled" });
        continue;
      }
      opts.onProgress?.(i, input.name);
      const startedAt = Date.now();
      let docId: string | null = null;
      try {
        docId = await h.open(input);
        const report = await replayMacro(macro, {
          ...(opts.continueOnError ? { continueOnError: true } : {}),
          ...(opts.secret ? { secret: opts.secret } : {}),
        });

        const failed = report.outcomes.filter((o) => !o.ok);
        if (report.stoppedAt !== undefined) {
          results.push({
            input: input.name,
            outputs: [],
            steps: report.outcomes,
            stoppedAt: report.stoppedAt,
            durationMs: Date.now() - startedAt,
            error:
              `stopped at step ${report.stoppedAt + 1} (${macro.steps[report.stoppedAt]?.name}): ` +
              `${failed[failed.length - 1]?.error ?? "the step failed"} — nothing was written for this file`,
          });
          continue;
        }

        const bytes = await h.bake(docId);
        const name = `${stem(input.name)}.pdf`;
        files.push({ name, bytes });
        results.push({
          input: input.name,
          outputs: [name],
          steps: report.outcomes,
          durationMs: Date.now() - startedAt,
          ...(failed.length
            ? {
                note:
                  `${failed.length} of ${report.ran} step(s) failed and the run continued: ` +
                  failed.map((f) => `step ${f.index + 1} ${f.name} (${f.error})`).join(" · "),
              }
            : {}),
        });
      } catch (e) {
        results.push({
          input: input.name,
          outputs: [],
          steps: [],
          durationMs: Date.now() - startedAt,
          error: describeWriteFailure(e),
        });
      } finally {
        // ⚠ Every file that OPENED is closed, including the ones that threw
        // afterwards. `docId` stays null when `open` itself failed, and there is
        // then nothing to close.
        if (docId !== null) {
          try {
            await h.close(docId);
          } catch {
            /**
             * ⚠ Swallowed, and this is the one place in this file where that is
             * right. The file's outcome is already decided and already recorded;
             * replacing it with a teardown message would report a SUCCESSFUL
             * file as a failure, and the bytes are already in `files`.
             */
          }
        }
      }
    }
  });

  return { files, results };
}

/** One-line summary for the dialog: "38 of 40 files → 38 outputs, 2 failed". */
export function summarizeMacroBatch(r: MacroBatchResult): string {
  /**
   * ⚠⚠ **FAILED means an ERROR, not an empty output list** — `summarize`'s own
   * scar, copied deliberately rather than re-derived. Counting every file that
   * produced nothing as a failure is what made Batch Link report *"0 of 2 files
   * → 0 outputs, 2 failed"* over two files that were both fine.
   */
  const failed = r.results.filter((x) => x.error).length;
  const ok = r.results.length - failed;
  const partial = r.results.filter((x) => !x.error && x.note).length;
  return (
    `${ok} of ${r.results.length} file${r.results.length === 1 ? "" : "s"} → ` +
    `${r.files.length} output${r.files.length === 1 ? "" : "s"}` +
    (failed ? `, ${failed} failed` : "") +
    (partial ? `, ${partial} with failed steps` : "")
  );
}

function macroCsvCell(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/**
 * Serialize a multi-document macro batch result to RFC-4180 CSV for audit
 * archiving or sharing alongside processed drawing deliverables.
 */
export function buildMacroBatchReportCsv(macro: Macro, r: MacroBatchResult): string {
  const header = ["File", "Status", "Steps Ran", "Steps Passed", "Outputs", "Duration (ms)", "Detail"];
  const rows = r.results.map((item) => {
    const passed = item.steps.filter((s) => s.ok).length;
    const status = item.error ? (item.error === "cancelled" ? "Cancelled" : "Failed") : item.note ? "Partial" : "Passed";
    const detail = item.error || item.note || "";
    return [
      item.input,
      status,
      String(item.steps.length),
      String(passed),
      item.outputs.join("; "),
      String(item.durationMs ?? 0),
      detail,
    ]
      .map(macroCsvCell)
      .join(",");
  });
  return `# Script: ${macroCsvCell(macro.name)}\n${header.join(",")}\n${rows.join("\n")}\n`;
}

/**
 * Serialize a multi-document macro batch result with per-step outcomes to JSON.
 */
export function buildMacroBatchReportJson(macro: Macro, r: MacroBatchResult): string {
  return JSON.stringify(
    {
      macro: macro.name,
      generatedAt: new Date().toISOString(),
      summary: summarizeMacroBatch(r),
      results: r.results,
    },
    null,
    2,
  );
}

export interface MacroBatchDryRunReport {
  macroName: string;
  targetCount: number;
  activeSteps: string[];
  skippedSteps: string[];
  unknownSteps: string[];
  effectSteps: string[];
  secretStepCount: number;
  perFile: { name: string; plannedSteps: string[] }[];
}

/**
 * Preview what a macro batch would execute across `targetNames` without
 * opening, modifying, or writing any document.
 */
export function dryRunMacroBatch(
  macro: Macro,
  targetNames: readonly string[],
  hasAction: (name: string) => boolean,
): MacroBatchDryRunReport {
  const activeSteps: string[] = [];
  const skippedSteps: string[] = [];
  const unknownSteps: string[] = [];
  for (const st of macro.steps) {
    if (st.disabled) {
      skippedSteps.push(st.name);
      continue;
    }
    activeSteps.push(st.name);
    if (!hasAction(st.name)) unknownSteps.push(st.name);
  }
  const effects = effectSteps(macro)
    .filter((e) => !macro.steps[e.index]?.disabled)
    .map((e) => e.name);
  const perFile = targetNames.map((name) => ({
    name,
    plannedSteps: [...activeSteps],
  }));
  return {
    macroName: macro.name,
    targetCount: targetNames.length,
    activeSteps,
    skippedSteps,
    unknownSteps,
    effectSteps: effects,
    secretStepCount: 0,
    perFile,
  };
}
