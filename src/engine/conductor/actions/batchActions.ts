import { readBatchInputs, writeBatchOutputs } from "./shared";
import { z } from "zod";
import { MacroRecorder, effectSteps, parseMacro, replayMacro, unknownSteps } from "../../macro/macro";
import { secretsNeeded } from "../../macro/secrets";
import { conductor } from "../conductor";
import { askPassword } from "../../../state/passwordStore";
import { DEFAULT_WATERMARK } from "../../watermark/watermark";
import { pageRangeIsParseable } from "../../export/pageOps";
import { DEFAULT_HEADER_FOOTER, isEmptyHeaderFooter } from "../../headers/headers";
import type { BatchOp } from "../../batch/batch";
import { describeMacroRun, effectStepNote, macroBatchHost, macroBatchProblem, runMacroBatch, summarizeMacroBatch } from "../../batch/batchMacro";
import type { HotFolderConfig, HotFolderState, MacroWorkflow } from "../../batch/hotFolder";
import { getSymbol } from "../../symbols/symbols";
import { DEFAULT_OPTIMIZE_OPTIONS } from "../../documents/optimize";
import { useSettingsStore } from "../../../state/settingsStore";

export function registerBatchActions(): void {
  // ── §H1.8 the remaining Automate entries ───────────────────────────────────
  // ⚠ Per-entry actions over ONE runner, not a single `batch.run` dispatcher.
  // §H1.8 proposes `batch.run`; rule 4 says the description is the model's only
  // documentation, and a discriminated-union tool gets exactly one. The owner
  // settled this: per-entry. `runBatch` is shared, so each registration is thin.
  //
  // ⚠ These take ABSOLUTE PATHS, like the other batch actions and unlike
  // everything else on this surface — a batch runs over files that were never
  // opened, so there is no docId to name them by. They never pop a picker: an
  // action that opened a file dialog would hang an MCP client waiting for a
  // human who cannot see it.

  /** Read, run, write, report — the shape every Automate entry shares. */
  async function runBatchAction(files: string[], outputDir: string, op: BatchOp) {
    const [{ runBatch, summarize: summarizeBatch, describeOp }, inputs] = await Promise.all([
      import("../../batch/batch"),
      readBatchInputs(files),
    ]);
    const res = await runBatch(inputs, op);
    const written = await writeBatchOutputs(outputDir, res.files);
    return {
      written,
      summary: summarizeBatch(res),
      operation: describeOp(op),
      /** ⚠ Per-file outcomes. A batch that quietly skipped two files looks
       *  exactly like one that worked, which is this engine's whole premise. */
      results: res.results.map((r) => ({
        input: r.input,
        outputs: r.outputs,
        ...(r.error ? { error: r.error } : {}),
      })),
      failed: res.results.filter((r) => r.error).length,
    };
  }

  const BATCH_FILES = z.array(z.string()).min(1);
  /**
   * Which pages a per-file batch op touches — a 1-based range, or absent for
   * every page.
   *
   * ⚠⚠ **Validated as a RANGE, not merely as a string.** `batch.stamp` used to
   * take `z.enum(["all", "first"])`, and the day that field became a range the
   * word "all" stopped naming any page at all — the batch ran, copied every
   * file and reported success having stamped nothing. A model that has read the
   * old description, or an older transcript, will send `"all"` again; this is
   * what turns that into an error the model can read and correct instead of a
   * silent no-op across a whole set.
   */
  const PAGE_SCOPE = z
    .string()
    .optional()
    .refine((v) => v === undefined || v.trim() === "" || pageRangeIsParseable(v), {
      message: 'not a page range — use 1-based numbers like "1-3,7,12-", or omit for every page',
    });

  conductor.register({
    name: "batch.rotate",
    title: "Batch rotate pages",
    description:
      "Rotate pages of many PDFs at once (§366). Call this when a set was scanned or plotted sideways. Takes ABSOLUTE PATHS — a batch runs over files that were never opened — and writes new files to `outputDir`, never modifying an input. `pages` is a 1-based range (\"1-3,7,12-\"); OMIT it for every page. ⚠ It is read against EACH FILE separately, so a page past the end of a shorter file is skipped and that file is copied unchanged — the per-file `note` says which. ⚠ Check `failed` and the per-file `results`: a file that could not be read is reported, not skipped silently.",
    kind: "effect",
    params: z.object({
      files: BATCH_FILES,
      outputDir: z.string(),
      /** Quarter turns clockwise. */
      by: z.union([z.literal(90), z.literal(180), z.literal(270)]),
      pages: PAGE_SCOPE,
    }),
    handler: ({ files, outputDir, by, pages }) =>
      runBatchAction(files, outputDir, { kind: "rotate", by: by as never, ...(pages ? { pages } : {}) }),
  });

  conductor.register({
    name: "batch.crop",
    title: "Batch crop pages",
    description:
      "Crop pages of many PDFs by the same inset (§368). Call this when a set was plotted with a border that needs trimming, or when the user wants a title block cut off a batch of sheets. Insets are in POINTS from each edge. `pages` is a 1-based range (\"1-3,7,12-\"); OMIT it for every page, and it is read against EACH FILE separately. Takes absolute paths and writes new files; never modifies an input. ⚠ Read the per-file `note`: a page whose inset would leave nothing is left UNCROPPED rather than collapsed, and a file where every page in range was too small is written unchanged — which is the inset being wrong, not the range.",
    kind: "effect",
    params: z.object({
      files: BATCH_FILES,
      outputDir: z.string(),
      inset: z.object({
        left: z.number().min(0),
        right: z.number().min(0),
        top: z.number().min(0),
        bottom: z.number().min(0),
      }),
      pages: PAGE_SCOPE,
    }),
    handler: ({ files, outputDir, inset, pages }) =>
      runBatchAction(files, outputDir, { kind: "crop", inset, ...(pages ? { pages } : {}) }),
  });

  conductor.register({
    name: "batch.split",
    title: "Batch split PDFs",
    description:
      "Break each PDF into several smaller ones (§370) — by a fixed page count, or by a maximum file size. Call this when a set is too big to email or exceeds an upload limit. Pass `mode: \"count\"` with `pagesPerFile`, or `mode: \"size\"` with `maxBytes`. Writes numbered files to `outputDir`. ⚠ Splitting by SIZE is approximate: pages are packed until the next would exceed the limit, so a single oversized page still produces a file over it — the per-file results say what was actually written.",
    kind: "effect",
    // ⚠ Flat, not a top-level discriminated union. A union at the top makes the
    // published JSON Schema an `anyOf` with no properties, which is markedly
    // harder for a model to read and inconsistent with every other batch
    // action. The pairing is enforced in the handler with a named error.
    params: z.object({
      files: BATCH_FILES,
      outputDir: z.string(),
      mode: z.enum(["count", "size"]),
      /** Required when mode is "count". */
      pagesPerFile: z.number().int().min(1).optional(),
      /** Required when mode is "size". */
      maxBytes: z.number().int().min(1024).optional(),
    }),
    handler: ({ files, outputDir, mode, pagesPerFile, maxBytes }) => {
      if (mode === "count" && pagesPerFile == null) {
        throw new Error('mode "count" needs `pagesPerFile`.');
      }
      if (mode === "size" && maxBytes == null) {
        throw new Error('mode "size" needs `maxBytes`.');
      }
      return runBatchAction(
        files,
        outputDir,
        mode === "count"
          ? { kind: "split", mode: "count", pagesPerFile: pagesPerFile! }
          : { kind: "split", mode: "size", maxBytes: maxBytes! },
      );
    },
  });

  conductor.register({
    name: "batch.headers",
    title: "Batch apply headers and footers",
    description:
      "Stamp the same header and footer onto many PDFs (§372) — a revision note, an issue date, 'Page N of M' across a whole set. Call this when a set is being prepared for issue and every sheet needs the same marking. `pages` is a 1-based range (\"1-3,7,12-\"); OMIT it for every page, and it is read against EACH FILE separately. ⚠ A range picks which pages are MARKED and does not renumber the file: `{page}` and `{pages}` always count the whole document, so a run scoped to \"5-8\" of a 10-page file draws 'Page 5 of 10'. ⚠ `user` and `title` must be passed in: a batch has no open document to read a signature from, and a `{user}` token resolving to nothing across an entire set is worse than being asked for it once. ⚠ The date and time are resolved ONCE for the run, so an eighty-sheet batch that straddles midnight is not half-dated to each day.",
    kind: "effect",
    params: z.object({
      files: BATCH_FILES,
      outputDir: z.string(),
      headerLeft: z.string().optional(),
      headerCenter: z.string().optional(),
      headerRight: z.string().optional(),
      footerLeft: z.string().optional(),
      footerCenter: z.string().optional(),
      footerRight: z.string().optional(),
      margin: z.number().min(0).optional(),
      fontSize: z.number().min(4).optional(),
      color: z.string().optional(),
      user: z.string().optional(),
      title: z.string().optional(),
      pages: PAGE_SCOPE,
    }),
    handler: ({ files, outputDir, user, title, margin, fontSize, color, pages, ...slots }) => {
      const config = {
        ...DEFAULT_HEADER_FOOTER,
        header: {
          left: slots.headerLeft ?? "",
          center: slots.headerCenter ?? "",
          right: slots.headerRight ?? "",
        },
        footer: {
          left: slots.footerLeft ?? "",
          center: slots.footerCenter ?? "",
          right: slots.footerRight ?? "",
        },
        margin: margin ?? DEFAULT_HEADER_FOOTER.margin,
        fontSize: fontSize ?? DEFAULT_HEADER_FOOTER.fontSize,
        color: color ?? DEFAULT_HEADER_FOOTER.color,
      };
      // ⚠ Six empty slots would run over every file and draw nothing.
      if (isEmptyHeaderFooter(config)) {
        throw new Error("Every header and footer slot is empty — nothing would be drawn.");
      }
      return runBatchAction(files, outputDir, {
        kind: "headers",
        config,
        ...(user ? { user } : {}),
        ...(title ? { title } : {}),
        ...(pages ? { pages } : {}),
      });
    },
  });

  conductor.register({
    name: "batch.watermark",
    title: "Batch apply a watermark",
    description:
      "Stamp the same watermark across many PDFs (\u00a7372; the spec lists WATERMARK as a MacroStep type at line 2068) \u2014 DRAFT, SUPERSEDED, NOT FOR CONSTRUCTION across a whole set. Call this when a set is being issued or withdrawn and every sheet needs the same mark. `pages` is a 1-based range (\"1-3,7,12-\"); OMIT it for every page, and it is read against EACH FILE separately. \u26a0 `behind` draws the mark UNDER the page's own content rather than over it \u2014 legible on a dense drawing where an overlay is not. \u26a0\u26a0 The mark is stored as CONFIGURATION as well as drawn, so it stays editable and REMOVABLE in the output. A batch that only drew it would leave marks nobody could take off. \u26a0 An existing document's markups, layers and links are carried through untouched.",
    kind: "effect",
    params: z.object({
      files: BATCH_FILES,
      outputDir: z.string(),
      text: z.string().min(1),
      /** ⚠ Degrees counter-clockwise, matching `degrees()` — 45 is the classic
       *  bottom-left-to-top-right DRAFT. */
      rotation: z.number().optional(),
      fontSize: z.number().min(4).optional(),
      color: z.string().optional(),
      /** ⚠ 1 obscures the drawing it is stamped on, which on a construction
       *  sheet is worse than no watermark. */
      opacity: z.number().min(0).max(1).optional(),
      behind: z.boolean().optional(),
      pages: PAGE_SCOPE,
    }),
    handler: ({ files, outputDir, pages, ...w }) =>
      runBatchAction(files, outputDir, {
        kind: "watermark",
        config: {
          ...DEFAULT_WATERMARK,
          text: w.text,
          ...(w.rotation != null ? { rotation: w.rotation } : {}),
          ...(w.fontSize != null ? { fontSize: w.fontSize } : {}),
          ...(w.color != null ? { color: w.color } : {}),
          ...(w.opacity != null ? { opacity: w.opacity } : {}),
          ...(w.behind != null ? { behind: w.behind } : {}),
        },
        ...(pages ? { pages } : {}),
      }),
  });

  conductor.register({
    name: "batch.stamp",
    title: "Batch apply a stamp",
    description:
      "Put a stamp from the symbol library on many PDFs at once (§376) — an APPROVED mark, a reviewer's seal, a revision triangle. Call this when a whole set needs the same stamp before it goes out. Anchored to one of nine positions with a margin, so it lands consistently without needing coordinates for files nobody opened. `pages` is a 1-based range (\"1\" for the cover sheet only, \"1-3,7\", \"12-\"); OMIT it to stamp every page. ⚠ It is read against EACH FILE separately, so a page past the end of a shorter file is skipped and that file is copied unchanged. Use symbol.list to find the id.",
    kind: "effect",
    params: z.object({
      files: BATCH_FILES,
      outputDir: z.string(),
      symbolId: z.string(),
      anchor: z.enum([
        "topLeft", "topCenter", "topRight",
        "midLeft", "center", "midRight",
        "bottomLeft", "bottomCenter", "bottomRight",
      ]),
      /** Points from the page edge. */
      margin: z.number().min(0),
      /** Width in points; height follows the symbol's own aspect. */
      width: z.number().min(1),
      pages: PAGE_SCOPE,
      label: z.string().optional(),
    }),
    handler: ({ files, outputDir, symbolId, anchor, margin, width, pages, label }) => {
      // ⚠ Same reason as symbol.place: an unknown id stamps nothing at all, on
      // every file in the batch, and reports success.
      if (!getSymbol(symbolId)) {
        throw new Error(`No symbol "${symbolId}". Use symbol.list to find valid ids.`);
      }
      return runBatchAction(files, outputDir, {
        kind: "stamp",
        symbolId,
        anchor,
        margin,
        width,
        ...(pages ? { pages } : {}),
        ...(label ? { label } : {}),
      });
    },
  });

  conductor.register({
    name: "batch.slipSheet",
    title: "Slip Sheet",
    description:
      "Replace old sheets with their new revisions across a set (§378), pairing them by name once a revision suffix is stripped — A-101_Rev C replaces A-101. Call this when a resubmittal arrives and the user wants the current set updated. ⚠ Read `notReplaced`: a revision that paired with nothing is the thing a reviewer most needs told, because it means either a new sheet or a naming mistake, and silently ignoring it is how a set goes out half-updated. It lists BOTH kinds of leftover — a sheet nobody reissued and a revision that matched nothing — each with its reason.",
    kind: "effect",
    params: z.object({
      /** The current set. Absolute paths. */
      originals: BATCH_FILES,
      /** The incoming revisions. Absolute paths. */
      revisions: BATCH_FILES,
      outputDir: z.string(),
    }),
    handler: async ({ originals, revisions, outputDir }) => {
      const [{ runSlipSheet, summarize: summarizeBatch }, a, b] = await Promise.all([
        import("../../batch/batch"),
        readBatchInputs(originals),
        readBatchInputs(revisions),
      ]);
      const res = await runSlipSheet(a, b);
      const written = await writeBatchOutputs(outputDir, res.files);
      // ⚠ The engine reports BOTH kinds of leftover as `results` entries with
      // no outputs and a reason — a sheet nobody reissued and a revision that
      // matched nothing are different problems and silence hides both. Surfaced
      // verbatim rather than re-derived from the message text, which would
      // couple this to wording that is free to change.
      const leftovers = res.results.filter((r) => !r.outputs.length);
      return {
        written,
        summary: summarizeBatch(res),
        results: res.results.map((r) => ({
          input: r.input,
          outputs: r.outputs,
          ...(r.error ? { note: r.error } : {}),
        })),
        replaced: res.results.filter((r) => r.outputs.length).length,
        /** ⚠ Sheets and revisions that produced nothing, each with its reason. */
        notReplaced: leftovers.map((r) => ({ input: r.input, reason: r.error ?? "unknown" })),
      };
    },
  });

  /* ── §39 Action Wizard ─────────────────────────────────────────────────── */

  conductor.register({
    name: "macro.run",
    title: "Run a macro",
    description:
      "MACRO_RUN: replay a recorded macro — a saved list of actions — against the open document. Call this when the user asks to run, play or apply a macro, or to repeat a saved sequence of steps. Pass the macro as JSON text, in the format the recording actions return. The whole macro is a single undo entry, so one undo reverses all of it, EXCEPT steps that write a file, set the clipboard or change saved settings, which the undo stack does not track. It stops at the first step that fails unless continueOnError is set, because a later step was recorded against the state the failed one would have produced. Returns the outcome of every step that ran.",
    // ⚠ `effect`, not `mutate`. The macro's own document edits ARE undoable and
    // are batched into one entry — but a macro may contain `effect` steps, and
    // the kind must describe the worst case a caller is signing up for, not the
    // best. Declaring `mutate` would promise a ⌘Z that does not cover the run.
    kind: "effect",
    params: z.object({
      macro: z.string().min(1).describe("The macro, as JSON text."),
      continueOnError: z.boolean().optional(),
    }),
    handler: async ({ macro, continueOnError }) => {
      const parsed = parseMacro(macro);
      if (!parsed.ok) throw new Error(parsed.error);
      // ⚠⚠ Checked BEFORE anything runs. A macro naming an action this build
      // does not have would otherwise fail at step 27, after 26 steps had
      // already changed the document — and `macro.run` is exactly the action an
      // MCP client or an older macro file reaches with a stale name.
      const unknown = unknownSteps(parsed.macro);
      if (unknown.length) {
        throw new Error(
          `This macro names ${unknown.length} action(s) this build does not have: ` +
            `${unknown.map((u) => `step ${u.index + 1} ${JSON.stringify(u.name)}`).join(", ")}. ` +
            `Nothing was run — a macro that failed partway would have left the document half-changed.`,
        );
      }
      return await replayMacro(parsed.macro, {
        ...(continueOnError ? { continueOnError } : {}),
        /**
         * ⚠⚠ **"Prompt on replay" — the other half of redact-on-record.** A
         * recorded `security.set` carries no password, so the person at the
         * keyboard is asked for it through the always-mounted `PasswordDialog`.
         *
         * ⚠ The value goes straight into ONE dispatch. It is not written back
         * into the macro, not returned in the report, and never becomes a param
         * of `macro.run` itself — which is why `macro.run` has no `secrets`
         * field to declare. A `macro.run` that ACCEPTED passwords would put
         * "supply a password" in the MCP tool list, which is the shape an
         * injected instruction goes looking for; the same reasoning refused a
         * path-only `id.import` (see the note above `id.list`).
         *
         * ⚠ Nobody at the keyboard means nobody answers. `cancelAll` resolves
         * the request `null` on teardown and the step fails, named. Any runner
         * with no window — §55's hot folder, whenever it arrives — has to pass
         * its own provider or accept that these steps do not run.
         * ⚠ Said `§53` until 2026-09-19; that section is Separations Preview.
         * The second copy of the same wrong number was in `macro/macro.ts`'s
         * header — see the note there, which records why one was fixed alone.
         */
        secret: (req) =>
          askPassword({
            name: `step ${req.index + 1} — ${req.action}`,
            reason: "macro",
            attempt: 1,
            question:
              `This macro's step ${req.index + 1} (${req.action}) needs the ${req.field}. ` +
              `Macro files never store passwords, so it was not saved with the recording.`,
          }),
      });
    },
  });

  /**
   * ⚠ ONE recorder, module-level, because recording is a mode the application
   * is in rather than a value a caller holds. Two concurrent recordings would
   * both capture every dispatch — including each other's — and neither the
   * panel nor an MCP client could say which one a step belonged to.
   */
  let recorder: MacroRecorder | null = null;

  conductor.register({
    name: "macro.startRecording",
    title: "Start recording a macro",
    description:
      "MACRO_START_RECORDING: begin capturing the actions that follow, so they can be replayed later. Call this when the user asks to record a macro, or to remember a sequence of steps to repeat. Reads are skipped unless includeReads is set, because replaying a query changes nothing. Recording captures actions dispatched from anywhere — the toolbar, the assistant, or this interface. Finish with the finish-recording action, which returns the macro.",
    // ⚠ `effect`: it changes nothing in the document and nothing the undo stack
    // tracks — it changes a mode the app is in. Undo must not switch recording
    // back on.
    kind: "effect",
    params: z.object({ includeReads: z.boolean().optional() }),
    handler: ({ includeReads }) => {
      // ⚠ Restarting REPLACES rather than erroring. A user who presses Record
      // twice means "start again", and a refusal here would leave them with a
      // recording they thought they had discarded.
      recorder?.cancel();
      recorder = new MacroRecorder(includeReads ? { includeReads } : {});
      recorder.start();
      return { recording: true };
    },
  });

  conductor.register({
    name: "macro.finishRecording",
    title: "Finish recording a macro",
    description:
      "MACRO_FINISH_RECORDING: stop recording and return the macro as JSON text, ready to save or replay. Call this when the user says they are done recording, or asks for the macro they have just recorded. Pass a name to label it. Discard instead of keeping it by setting discard, which stops recording and returns nothing.",
    kind: "effect",
    params: z.object({
      name: z.string().min(1).optional(),
      discard: z.boolean().optional(),
    }),
    handler: ({ name, discard }) => {
      if (!recorder) throw new Error("Nothing is being recorded — start a recording first.");
      if (discard) {
        recorder.cancel();
        recorder = null;
        return { discarded: true };
      }
      const macro = recorder.finish(name?.trim() || "Untitled macro", new Date().toISOString());
      recorder = null;
      // ⚠ Returned as TEXT, not as an object, because that is what `macro.run`
      // and `macro.inspect` take. Handing back a shape the next action cannot
      // accept makes the caller serialise it and guess at the format.
      return { macro: JSON.stringify(macro, null, 2), steps: macro.steps.length };
    },
  });

  conductor.register({
    name: "macro.recordingStatus",
    title: "Whether a macro is being recorded",
    description:
      "MACRO_RECORDING_STATUS: report whether a recording is in progress and how many steps it has captured so far. Call this when the user asks whether anything is being recorded, or before starting a recording that would replace one already running.",
    kind: "read",
    params: z.object({}),
    handler: () => ({
      recording: recorder?.recording ?? false,
      steps: recorder?.count ?? 0,
    }),
  });

  conductor.register({
    name: "macro.inspect",
    title: "Inspect a macro before running it",
    description:
      "MACRO_INSPECT: read a macro without running it. Call this before running a macro that came from somewhere else, so the user can be told what it will do first. Returns its name, how many steps it has, which steps name actions this build does not have, and which steps do something an undo will NOT reverse — writing a file, the clipboard, saved settings.",
    kind: "read",
    params: z.object({ macro: z.string().min(1).describe("The macro, as JSON text.") }),
    handler: ({ macro }) => {
      const parsed = parseMacro(macro);
      if (!parsed.ok) throw new Error(parsed.error);
      return {
        name: parsed.macro.name,
        steps: parsed.macro.steps.length,
        stepNames: parsed.macro.steps.map((s) => s.name),
        unknown: unknownSteps(parsed.macro),
        notUndoable: effectSteps(parsed.macro),
        /** ⚠ Shown BEFORE a run, like `notUndoable`: a macro that will stop and
         *  ask for a password halfway is not distinguishable from one that runs
         *  straight through by looking at its steps. */
        needsSecrets: parsed.macro.steps.flatMap((step, i) => secretsNeeded(i, step)),
        ...(parsed.macro.recordedOn ? { recordedOn: parsed.macro.recordedOn } : {}),
      };
    },
  });

  /**
   * §39.0's OTHER HALF — the multi-document runner (`Feature_list.md` §203,
   * and §394's *"Script"* row in the Automate menu).
   *
   * ⚠ Absolute paths and an output directory, like every other `batch.*` action
   * and unlike everything else on this surface: a batch runs over files that
   * were never opened, so there is no docId to name them by. It never pops a
   * picker.
   *
   * ⚠⚠ **It needs a HOST, and says so when it has none.** Replaying a macro
   * requires each file to become a real open document (`batchMacro.ts` explains
   * why there is no bytes-to-bytes form of it), and only the app can open one.
   * A build with no host must refuse — NOT fall back to running the macro once
   * against whatever happens to be in front of the user, which is a forty-file
   * instruction carried out on one wrong document and reported as a success.
   */
  conductor.register({
    name: "batch.macro",
    title: "Run a macro over many PDFs",
    description:
      "BATCH_MACRO: replay a recorded macro against each of many PDFs, writing a new file per input (§39 Action Wizard, §203). Call this when the user asks to run a macro, script or action over a folder, a set, or several drawings at once. Takes ABSOLUTE PATHS — a batch runs over files that were never opened — and writes to `outputDir`, never modifying an input. Pass the macro as JSON text, the format the recording actions return. ⚠ Every step name is checked FIRST: a macro naming an action this build does not have runs on NO file at all, rather than leaving a folder in which each document ran a different part of it. ⚠ By default a file stops at its first failed step and NO output is written for it, because a document that ran 3 of 11 steps is indistinguishable afterwards from one that ran all 11; set continueOnError to write it anyway with a note saying which steps failed. ⚠ Steps that write a file, set the clipboard or change saved settings are NOT undoable and are listed in `notUndoable` — and a step carrying a fixed output path will write to it once PER FILE, overwriting itself. ⚠ Check `failed` and the per-file `results`: a file that could not be read is reported, not skipped silently.",
    // ⚠ `effect`, for the reason `macro.run` gives one level down — a macro may
    // contain effect steps and the kind must describe the worst case a caller is
    // signing up for. Here it is doubly true: the run's whole product is FILES,
    // which no undo stack has ever reached.
    kind: "effect",
    params: z.object({
      files: BATCH_FILES,
      outputDir: z.string(),
      macro: z.string().min(1).describe("The macro, as JSON text."),
      continueOnError: z.boolean().optional(),
    }),
    handler: async ({ files, outputDir, macro, continueOnError }) => {
      const parsed = parseMacro(macro);
      if (!parsed.ok) throw new Error(parsed.error);
      const problem = macroBatchProblem(parsed.macro, (n) => conductor.has(n));
      if (problem) throw new Error(problem);

      const host = macroBatchHost();
      if (!host) {
        throw new Error(
          "Running a macro over many files needs the desktop app: each file is opened as a " +
            "real document, and this build has nowhere to open one.",
        );
      }

      const inputs = await readBatchInputs(files);
      const res = await runMacroBatch(inputs, parsed.macro, host, {
        ...(continueOnError ? { continueOnError: true } : {}),
        // ⚠ The same prompt `macro.run` uses, and the same rule: the value goes
        // into ONE dispatch and is never written back into the macro. A batch
        // therefore asks once per FILE — see `MacroBatchOptions.secret` for why
        // the runner deliberately does not cache it.
        secret: (req) =>
          askPassword({
            name: `step ${req.index + 1} — ${req.action}`,
            reason: "macro",
            attempt: 1,
            question:
              `This macro's step ${req.index + 1} (${req.action}) needs the ${req.field}. ` +
              `Macro files never store passwords, so it was not saved with the recording.`,
          }),
      });
      const written = await writeBatchOutputs(outputDir, res.files);
      return {
        written,
        summary: summarizeMacroBatch(res),
        operation: describeMacroRun(parsed.macro, inputs.length),
        /** ⚠ Stated before the caller has to ask. See `effectStepNote`. */
        ...(effectStepNote(parsed.macro) ? { notUndoable: effectStepNote(parsed.macro) } : {}),
        /** ⚠ Per-file outcomes, with every STEP — a macro has more ways to
         *  half-fail than a crop does, and "it failed" names none of them. */
        results: res.results.map((r) => ({
          input: r.input,
          outputs: r.outputs,
          steps: r.steps,
          ...(r.stoppedAt !== undefined ? { stoppedAt: r.stoppedAt } : {}),
          ...(r.note ? { note: r.note } : {}),
          ...(r.error ? { error: r.error } : {}),
        })),
        failed: res.results.filter((r) => r.error).length,
      };
    },
  });

  /* ── Hot Folders (spec §55.0, Feature_list.md §216) ───────────────────────
   *
   * ⚠⚠⚠ **THE DAEMON ACTS WHILE NOBODY IS LOOKING, and every decision in
   * `engine/batch/hotFolder.ts` follows from that.** Read its header before
   * changing anything here. The three that matter at this seam:
   *
   *  1. `hotfolder.start` and `hotfolder.sweep` are `effect` AND in
   *     `NEVER_AUTO`. Starting an unattended daemon is the single worst
   *     auto-approve in this registry — `batch.macro` runs somebody's macro over
   *     a folder once; this runs it over every file anyone puts there, for ever.
   *  2. The configuration is REFUSED before anything starts, by name, with the
   *     reason — overlapping folders, a relative path, and every action whose
   *     effect reaches outside the document the daemon opened.
   *  3. The filesystem is `hotFolderFs`, which has no delete.
   */

  /** Shared between `sweep` and `start` — the shape §55 defines. */
  const HOT_FOLDER_PARAMS = {
    id: z.string().min(1).describe("This hot folder's own id, written into every audit line."),
    watchPath: z.string().describe("Absolute path to the watched folder."),
    workflowId: z.string().min(1).describe("The workflow's id. §55's foreign key; written into every audit line."),
    workflowName: z.string().min(1),
    macro: z.string().min(1).describe("The macro, as JSON text — the format the recording actions return."),
    successPath: z.string().describe("Absolute path. Where the macro's OUTPUT is written."),
    errorPath: z.string().describe("Absolute path. Where a FAILED input is moved."),
    processedPath: z.string().describe("Absolute path. Where a SUCCEEDED input is moved."),
    logPath: z.string().describe("Absolute path to the append-only JSONL audit log."),
    continueOnError: z.boolean().optional(),
    maxBytes: z.number().int().positive().optional(),
  };

  /**
   * Build and vet a config + workflow, or throw with the reason.
   *
   * ⚠ One owner for the refusal, called by both doors. Two copies is how one of
   * them gets a new check and the other does not.
   */
  async function vetHotFolder(p: {
    id: string;
    watchPath: string;
    workflowId: string;
    workflowName: string;
    macro: string;
    successPath: string;
    errorPath: string;
    processedPath: string;
    logPath: string;
    continueOnError?: boolean;
    maxBytes?: number;
    sweepMs?: number;
  }): Promise<{ config: HotFolderConfig; workflow: MacroWorkflow }> {
    const { hotFolderConfigProblem } = await import("../../batch/hotFolder");
    const parsed = parseMacro(p.macro);
    if (!parsed.ok) throw new Error(parsed.error);
    const workflow: MacroWorkflow = {
      id: p.workflowId,
      name: p.workflowName,
      macro: parsed.macro,
      ...(p.continueOnError ? { continueOnError: true } : {}),
    };
    const config: HotFolderConfig = {
      id: p.id,
      watchPath: p.watchPath,
      workflowId: p.workflowId,
      successPath: p.successPath,
      errorPath: p.errorPath,
      processedPath: p.processedPath,
      logPath: p.logPath,
      ...(p.maxBytes !== undefined ? { maxBytes: p.maxBytes } : {}),
      ...(p.sweepMs !== undefined ? { sweepMs: p.sweepMs } : {}),
    };
    const problem = hotFolderConfigProblem(config, workflow, (n) => conductor.has(n));
    if (problem) throw new Error(problem);
    return { config, workflow };
  }

  /** A daemon and a sweep both need somewhere to open documents. */
  function hotFolderHost() {
    const host = macroBatchHost();
    if (!host) {
      throw new Error(
        "A hot folder needs the desktop app: each dropped file is opened as a real document, " +
          "and this build has nowhere to open one.",
      );
    }
    return host;
  }

  function reportState(s: HotFolderState) {
    return {
      id: s.configId,
      workflowId: s.workflowId,
      running: s.running,
      sweeps: s.sweeps,
      processed: s.processed,
      failed: s.failed,
      waiting: s.waiting,
      lastSweepAt: s.lastSweepAt,
      ...(s.lastError ? { lastError: s.lastError } : {}),
    };
  }

  conductor.register({
    name: "hotfolder.sweep",
    title: "Sweep a hot folder once",
    description:
      "HOTFOLDER_SWEEP: run ONE pass of a hot folder (§55) — list the watched folder, run the workflow's macro over every PDF that has finished being copied, write the results to the output folder, append an audit line per file and move each input to the processed or error folder. Call this to test a hot folder's configuration before leaving it running, or to run one from a scheduler instead of a daemon. ⚠ A file still being written is LEFT ALONE and reported as `waiting` — that is not a failure, the copy is still in progress. ⚠ An input is never modified or deleted: it is renamed out of the watch folder, and a rename that would overwrite is refused. ⚠ The configuration is checked FIRST and the whole sweep refused if the folders overlap, a path is relative, or the macro contains a step a daemon may not run (anything writing a filesystem path, printing, touching the trust store, or calling the AI) — the message names the step.",
    kind: "effect",
    params: z.object(HOT_FOLDER_PARAMS),
    handler: async (p) => {
      const { config, workflow } = await vetHotFolder(p);
      const host = hotFolderHost();
      const state: HotFolderState = {
        configId: config.id,
        workflowId: workflow.id,
        running: true,
        startedAt: Date.now(),
        sweeps: 0,
        processed: 0,
        failed: 0,
        waiting: 0,
        lastSweepAt: null,
        lastError: null,
      };
      const [{ describeHotFolder, summarizeSweep, sweepHotFolder }, { hotFolderFs }] = await Promise.all([
        import("../../batch/hotFolder"),
        import("../../../ipc/hotFolderFs"),
      ]);
      const sweep = await sweepHotFolder(config, workflow, { fs: hotFolderFs, host }, state);
      return {
        operation: describeHotFolder(config, workflow),
        summary: summarizeSweep(sweep),
        processed: sweep.processed,
        failed: sweep.failed,
        /** ⚠ Files still being copied. NOT failures — see the description. */
        waiting: sweep.waiting,
        /** The audit lines this sweep appended, as they were written. */
        entries: sweep.entries,
        ...(state.lastError ? { warning: state.lastError } : {}),
      };
    },
  });

  conductor.register({
    name: "hotfolder.start",
    title: "Start watching a hot folder",
    description:
      "HOTFOLDER_START: leave a hot folder (§55) RUNNING — it sweeps the watched folder every few seconds and runs the workflow's macro over each PDF dropped in, unattended, until it is stopped. ⚠⚠ This starts a process that acts on files nobody has chosen, with nobody watching; prefer hotfolder.sweep to check a configuration first. ⚠ Refuses a second daemon on the same id. ⚠ Stop it with hotfolder.stop, which finishes the file in flight rather than abandoning it. ⚠ Everything hotfolder.sweep refuses, this refuses too, before it starts.",
    /* ⚠ `effect`: the product is files, and no undo stack has ever reached one —
       and unlike every other effect here it keeps producing them after the call
       has returned. */
    kind: "effect",
    params: z.object({
      ...HOT_FOLDER_PARAMS,
      sweepMs: z.number().int().min(250).optional().describe("Gap between sweeps. Default 2000 ms."),
    }),
    handler: async (p) => {
      const { config, workflow } = await vetHotFolder(p);
      const host = hotFolderHost();
      const [{ describeHotFolder, startHotFolder }, { hotFolderFs }] = await Promise.all([
        import("../../batch/hotFolder"),
        import("../../../ipc/hotFolderFs"),
      ]);
      const h = startHotFolder(config, workflow, { fs: hotFolderFs, host }, (n) => conductor.has(n));
      return {
        operation: describeHotFolder(config, workflow),
        started: h.state.configId,
        logPath: config.logPath,
        state: reportState(h.state),
      };
    },
  });

  conductor.register({
    name: "hotfolder.stop",
    title: "Stop a hot folder",
    description:
      "HOTFOLDER_STOP: stop a running hot folder by id (§55). Call this when the user wants a watched folder to stop processing — before editing its workflow, before unmounting the share it watches, or when they ask what is running and then want one of them off. ⚠ Graceful — it waits for the file being processed to finish and be recorded, so a stop never leaves an input with a half-written output beside it and no audit line. Returns false if nothing was running under that id.",
    kind: "effect",
    params: z.object({ id: z.string().min(1) }),
    handler: async ({ id }) => {
      const { hotFolder, stopHotFolder } = await import("../../batch/hotFolder");
      const h = hotFolder(id);
      const before = h ? reportState(h.state) : null;
      const stopped = await stopHotFolder(id);
      return { stopped, ...(before ? { state: { ...before, running: false } } : {}) };
    },
  });

  conductor.register({
    name: "batch.flatten",
    title: "Batch flatten markups",
    description:
      "Flatten embedded Redline markups into PDF page content across many files at once (Automate ▸ Flatten). Call this when a set of marked-up PDFs must be issued or archived with markups baked into the page streams. Takes ABSOLUTE PATHS and writes outputs into `outputDir`, never altering the originals. With `allowRecovery` (default true), tagged content streams and recovery metadata are saved so Unflatten can restore markups later; with `allowRecovery: false` markups are flattened permanently.",
    kind: "effect",
    params: z.object({
      files: BATCH_FILES,
      outputDir: z.string(),
      allowRecovery: z.boolean().optional(),
    }),
    handler: ({ files, outputDir, allowRecovery }) =>
      runBatchAction(files, outputDir, {
        kind: "flatten",
        allowRecovery: allowRecovery ?? true,
        units: useSettingsStore.getState().settings.units,
      }),
  });

  conductor.register({
    name: "batch.reduce",
    title: "Batch reduce PDF file size",
    description:
      "Losslessly compress and reclaim unreferenced PDF objects across many files at once (Automate ▸ Reduce File Size, §289). Call this when a folder of drawings needs smaller file sizes without re-encoding page content. Takes ABSOLUTE PATHS and writes shrunk outputs into `outputDir`, skipping files that would grow or are encrypted. Every boolean option defaults to the conservative lossless preset (`objectStreams`, `javascript`, `thumbnails`, `pieceInfo` on; `attachments`, `metadata`, `structureTree` off).",
    kind: "effect",
    params: z.object({
      files: BATCH_FILES,
      outputDir: z.string(),
      objectStreams: z.boolean().optional(),
      javascript: z.boolean().optional(),
      thumbnails: z.boolean().optional(),
      pieceInfo: z.boolean().optional(),
      attachments: z.boolean().optional(),
      metadata: z.boolean().optional(),
      structureTree: z.boolean().optional(),
    }),
    handler: ({
      files,
      outputDir,
      objectStreams,
      javascript,
      thumbnails,
      pieceInfo,
      attachments,
      metadata,
      structureTree,
    }) =>
      runBatchAction(files, outputDir, {
        kind: "reduce",
        options: {
          ...DEFAULT_OPTIMIZE_OPTIONS,
          ...(objectStreams !== undefined ? { objectStreams } : {}),
          ...(javascript !== undefined ? { javascript } : {}),
          ...(thumbnails !== undefined ? { thumbnails } : {}),
          ...(pieceInfo !== undefined ? { pieceInfo } : {}),
          ...(attachments !== undefined ? { attachments } : {}),
          ...(metadata !== undefined ? { metadata } : {}),
          ...(structureTree !== undefined ? { structureTree } : {}),
        },
      }),
  });

  conductor.register({
    name: "batch.ocr",
    title: "Batch OCR scanned PDFs",
    description:
      "Run Tesseract OCR across many scanned PDFs at once and write searchable PDFs with an invisible text layer (Automate ▸ OCR). Call this when a folder of rasterized or scanned drawings needs searchable text. Requires the desktop OCR engine (`ocrEngine().available`). Takes ABSOLUTE PATHS and writes outputs into `outputDir`, reporting pages processed or skipped per file (files that already have searchable text or fail are reported in `results`).",
    kind: "effect",
    params: z.object({
      files: BATCH_FILES,
      outputDir: z.string(),
      lang: z.string().optional(),
      dpi: z.number().min(72).max(600).optional(),
      deskew: z.boolean().optional(),
    }),
    handler: async ({ files, outputDir, lang, dpi, deskew }) => {
      const { ocrEngine, ocrPage } = await import("../../../ipc/commands");
      const engine = await ocrEngine();
      if (!engine.available) {
        throw new Error(engine.reason ?? "OCR engine is not available in this environment.");
      }
      const [{ loadPdfJsOcrDoc, runBatchOcr }, { summarize }, inputs] = await Promise.all([
        import("../../batch/batchOcr"),
        import("../../batch/batch"),
        readBatchInputs(files),
      ]);
      const opts = {
        lang: lang?.trim() || "eng",
        dpi: dpi ?? 300,
        deskew: deskew ?? true,
      };
      const res = await runBatchOcr(inputs, opts, {
        loadDoc: loadPdfJsOcrDoc,
        recognise: (imageBase64, l, d, rot) => ocrPage({ imageBase64, lang: l, dpi: d, pageRotation: rot }),
      });
      const written = await writeBatchOutputs(outputDir, res.files);
      return {
        written,
        summary: summarize(res),
        operation: `Run OCR (${opts.lang}, ${opts.dpi} DPI)`,
        results: res.results.map((r) => ({
          input: r.input,
          outputs: r.outputs,
          ...(r.note ? { note: r.note } : {}),
          ...(r.error ? { error: r.error } : {}),
        })),
        failed: res.results.filter((r) => r.error).length,
      };
    },
  });

  conductor.register({
    name: "hotfolder.status",
    title: "Running hot folders",
    description:
      "HOTFOLDER_STATUS: every hot folder currently running (§55), with what each has done — sweeps, files processed, files failed, files still being copied, and the last sweep-level error such as an unmounted share. Call this to find out whether a daemon is alive and keeping up. ⚠ `waiting` is files mid-copy, which is normal; a `lastError` that persists is not.",
    kind: "read",
    params: z.object({}),
    handler: async () => {
      const { runningHotFolders } = await import("../../batch/hotFolder");
      return runningHotFolders().map((h) => ({
        ...reportState(h.state),
        watchPath: h.config.watchPath,
        logPath: h.config.logPath,
        workflow: h.workflow.name,
      }));
    },
  });
}
