import { z } from "zod";
import { conductor, WRITING_KINDS, type DispatchRecord } from "../conductor/conductor";
import { history } from "../commands/history";
import {
  anyRedactionIn,
  cannotAskMessage,
  redactParams,
  secretsNeeded,
  withSecret,
  type SecretRequest,
} from "./secrets";

/**
 * The Action Wizard (spec §39, `redline.actionWizard`) — record what was done,
 * replay it.
 *
 * ⚠ **It records CONDUCTOR ACTIONS, not input.** Spec §61 makes the conductor
 * the one schema-validated seam every capability is exposed through, so a macro
 * is a list of `(name, params)` pairs that the GUI, the AI and MCP all already
 * speak. The alternative — recording clicks and coordinates — produces a macro
 * that breaks when a panel moves, and cannot be read, edited or diffed.
 *
 * ⚠ This is the ENGINE. Spec §39 also describes a multi-document batch runner
 * and **§55** a hot-folder daemon; both are built ON this.
 *
 * ✅ The batch runner LANDED 2026-09-19 — `engine/batch/batchMacro.ts`, which
 * gives each file a worker context (open, replay, bake, close) and takes the
 * opening from a host rather than knowing how to do it.
 * ✅ The hot-folder daemon LANDED the same day — `engine/batch/hotFolder.ts`, with
 * `hotfolder.sweep` / `start` / `stop` / `status`. It adds stability polling, four
 * folders, the audit LOG FILE, and a deny-by-default refusal of every `NEVER_AUTO`
 * step plus the `ai.` namespace — a daemon runs whatever is dropped in front of it.
 * ⚠ This line said *"is still absent"*; it was true for about six hours.
 *
 * ⚠⚠ **THIS LINE SAID `§53` UNTIL 2026-09-19, AND §53 IS *SEPARATIONS PREVIEW &
 * OVERPRINT SIMULATION* — superseded by `spec_hard.md` §H9.** Anyone following
 * the pointer landed on colour separations and had no way to tell they were in
 * the wrong section: both are plausible TODOs in the same file. The hot folder
 * is **§55.0**, *Hot Folders (Macro Batch Directory Watcher)*, whose own banner
 * quotes this sentence back — so the error was being read as corroborated.
 * ⚠ `spec.md` §39.0 and §55.0 both QUOTE the old wording verbatim; correcting
 * them is a `spec.md` commit that is not this one (another session had the file
 * open).
 */

/* ── The format ──────────────────────────────────────────────────────────── */

export const MACRO_VERSION = 1;

export const MacroStepSchema = z.object({
  name: z.string().min(1),
  /** ⚠ `unknown`, not a per-action schema: the conductor re-validates on replay. */
  params: z.unknown().optional(),
  /** When true, replay and batch runs skip this step without removing it. */
  disabled: z.boolean().optional(),
});

export const MacroSchema = z.object({
  version: z.literal(MACRO_VERSION),
  name: z.string().min(1),
  /**
   * ⚠ ISO 8601, and OPTIONAL. A macro is a document a user may write by hand;
   * requiring a timestamp would make the simplest hand-written one invalid.
   */
  recordedOn: z.string().optional(),
  steps: z.array(MacroStepSchema),
});

export type MacroStep = z.infer<typeof MacroStepSchema>;
export type Macro = z.infer<typeof MacroSchema>;

/**
 * Parse a macro from JSON text, or explain why it is not one.
 *
 * ⚠ A macro is a file a user can email, edit and version. It is therefore
 * untrusted input, and the failure has to name the problem: "Unexpected token"
 * from a bare `JSON.parse` tells the user nothing about which line to look at.
 */
export function parseMacro(text: string): { ok: true; macro: Macro } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: `That file is not valid JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
  const parsed = MacroSchema.safeParse(raw);
  if (!parsed.success) {
    // ⚠ The version mismatch is called out separately: it is the one failure
    // that is about the FILE being from another build rather than malformed,
    // and "expected literal 1" does not say that.
    const v = (raw as { version?: unknown } | null)?.version;
    if (v !== undefined && v !== MACRO_VERSION) {
      return {
        ok: false,
        error: `This macro is version ${JSON.stringify(v)}; this build reads version ${MACRO_VERSION}.`,
      };
    }
    return { ok: false, error: `That is not a macro: ${parsed.error.message}` };
  }
  return { ok: true, macro: parsed.data };
}

/* ── Recording ───────────────────────────────────────────────────────────── */

/**
 * ⚠⚠ **Set while a macro is replaying, and read by the recorder.**
 *
 * A recorder left running while a macro plays would append every replayed step
 * to itself: press record, play a 10-step macro, and the recording is 10 steps
 * longer than anything the user did. It compounds — record, play, play again —
 * and nothing on screen says why. The flag is module-level rather than passed
 * in because the recorder and the player never meet: one is on a panel button,
 * the other is a dispatch loop.
 */
let replaying = 0;

/** Whether a macro is currently being replayed. */
export function isReplaying(): boolean {
  return replaying > 0;
}

export interface RecorderOptions {
  /**
   * Record `read` actions too. Off by default.
   *
   * ⚠ A `read` changes nothing, so replaying one does nothing but cost a round
   * trip — a macro full of `search.text` and `pages.list` is noise that makes
   * the steps that matter hard to find. It is an option rather than a rule
   * because a macro built for its RESULTS (a report) legitimately wants them.
   */
  includeReads?: boolean;
}

export class MacroRecorder {
  private readonly steps: MacroStep[] = [];
  private stop: (() => void) | null = null;

  constructor(private readonly opts: RecorderOptions = {}) {}

  get recording(): boolean {
    return this.stop !== null;
  }

  get count(): number {
    return this.steps.length;
  }

  /** ⚠ Idempotent: starting twice must not subscribe twice and double every step. */
  start(): void {
    if (this.stop) return;
    this.steps.length = 0;
    this.stop = conductor.observe((rec) => this.take(rec));
  }

  private take(rec: DispatchRecord): void {
    // ⚠⚠ The compounding guard. See `replaying`.
    if (isReplaying()) return;
    /**
     * ⚠⚠⚠ **THE RECORDER CATCHES THE ACTION THAT CREATED IT.**
     *
     * `macro.startRecording`'s handler constructs this recorder and subscribes
     * it; `conductor.dispatch` announces **after** the handler returns — which
     * is deliberate and correct, so that a step only enters a macro once it has
     * actually run. The consequence was that the brand-new subscriber received
     * the announce for `macro.startRecording` itself.
     *
     * **Every macro this app had ever recorded began with a step that turns
     * recording on**, so replaying one left the app silently in recording mode,
     * and a user who then pressed Finish got a macro of whatever they had done
     * since. Nothing failed and nothing said so.
     *
     * ⚠ Found by `probe-macrosecret.mjs` on 2026-09-09 — it asserted the prompt
     * would name "step 1" and was told "step 2". The unit suite could not see
     * it: its fixtures call `recorder.start()` directly instead of dispatching
     * the action, so the announce that causes this never happens.
     *
     * ⚠ `macro.finishRecording` needs no such guard — its handler unsubscribes
     * before returning, so its own announce arrives with nobody listening.
     * `records_neither_of_its_own_control_actions` pins BOTH halves, because
     * the second one holds by an ordering nothing else states.
     *
     * ⚠ `macro.run` is deliberately NOT excluded: a macro that runs another
     * macro is a real thing to want, and `replaying` already stops the inner
     * steps being recorded twice.
     */
    if (rec.name === "macro.startRecording") return;
    if (!this.opts.includeReads && !WRITING_KINDS.includes(rec.kind)) return;
    // ⚠⚠ **REDACTED HERE, at the one place params enter a macro.** A macro is
    // written to disk as JSON and emailed; `security.set`'s `ownerPassword`
    // would otherwise be in it in the clear. See `secrets.ts` — and note the
    // redaction returns a COPY, because `rec.params` is the conductor's own
    // parsed object, shared with the handler and every other observer.
    this.steps.push(
      rec.params === undefined || rec.params === null
        ? { name: rec.name }
        : { name: rec.name, params: redactParams(rec.name, rec.params) },
    );
  }

  /** Stop and return what was recorded. */
  finish(name: string, now?: string): Macro {
    this.stop?.();
    this.stop = null;
    return {
      version: MACRO_VERSION,
      name,
      ...(now ? { recordedOn: now } : {}),
      // ⚠ A COPY. The recorder can be restarted, and a returned live array would
      // be emptied under a caller still holding it.
      steps: [...this.steps],
    };
  }

  /** Stop without producing a macro. */
  cancel(): void {
    this.stop?.();
    this.stop = null;
    this.steps.length = 0;
  }
}

/* ── Replay ──────────────────────────────────────────────────────────────── */

export interface StepOutcome {
  index: number;
  name: string;
  ok: boolean;
  /** True when the step was disabled and skipped cleanly. */
  skipped?: boolean;
  /** Present when `ok` is false. */
  error?: string;
}

export interface ReplayReport {
  macro: string;
  ran: number;
  outcomes: StepOutcome[];
  /** True when every step succeeded. */
  ok: boolean;
  /** Present when replay stopped early — the index it stopped at. */
  stoppedAt?: number;
}

export interface ReplayOptions {
  /**
   * Keep going after a step fails. Off by default.
   *
   * ⚠⚠ **Stopping is the safe default and continuing is the dangerous option.**
   * Step 4 of a macro was recorded against the state step 3 produced. If 3
   * failed, 4 runs against a document that never existed in the recorded run —
   * and it will usually SUCCEED, doing the wrong thing quietly. Continuing is
   * offered because a per-page sweep where one page legitimately has nothing to
   * do is a real case; it is not the default because it cannot tell the two
   * apart.
   */
  continueOnError?: boolean;
  /** Called before each step, for a progress display. */
  onStep?: (index: number, step: MacroStep) => void;
  /**
   * ⚠⚠ **Asked for each secret the recording deliberately did not keep.**
   * Return the value, or `null` to refuse — which fails that step rather than
   * running it with nothing.
   *
   * ⚠ **Omitting this is SAFE and is the default.** A caller with no way to
   * reach the user — the MCP bridge, an AI turn, a future hot-folder daemon —
   * simply fails the step with {@link cannotAskMessage}. The dangerous default
   * would have been to dispatch the sentinel; see `secrets.ts`.
   *
   * ⚠ The value is used for exactly one dispatch. It is never written back into
   * the macro, so running the same macro twice asks twice.
   */
  secret?: (req: SecretRequest) => Promise<string | null>;
}

/**
 * Replay a macro. Never throws — the report carries every outcome.
 *
 * ⚠ **The whole macro is ONE undo entry.** `history.batchAsync` collects every
 * command the steps push, so a 30-step macro is reversed by one ⌘Z rather than
 * thirty — the same guarantee `runAgentTurn` gives an AI turn, and for the same
 * reason: a user who runs a macro by mistake should not have to count.
 *
 * ⚠⚠ **`effect` steps are NOT covered by that.** Writing a PDF to disk, setting
 * the clipboard or changing persisted configuration is outside the undo stack
 * by definition (`outsideUndoStack`), so a macro containing them is only
 * partly reversible. This is stated rather than hidden: {@link effectSteps}
 * lets a caller show which steps those are BEFORE running.
 */
export async function replayMacro(macro: Macro, opts: ReplayOptions = {}): Promise<ReplayReport> {
  const outcomes: StepOutcome[] = [];
  let stoppedAt: number | undefined;

  // ⚠ Incremented for the WHOLE replay, including the awaits inside it, so a
  // recorder cannot pick up a step from a macro that is mid-flight.
  replaying++;
  try {
    await history.batchAsync(`Macro: ${macro.name}`, async () => {
      for (let i = 0; i < macro.steps.length; i++) {
        const step = macro.steps[i];
        opts.onStep?.(i, step);
        if (step.disabled) {
          outcomes.push({ index: i, name: step.name, ok: true, skipped: true });
          continue;
        }

        // ⚠⚠⚠ BEFORE the dispatch, and this ordering is the whole point. The
        // sentinel is a legal string that passes every schema, so a step that
        // reached `dispatch` with one would encrypt a PDF with the literal
        // password `__REDACTED__` — a file the user cannot open, protected by a
        // password they never chose. See `secrets.ts`.
        const filled = await supplySecrets(i, step, opts.secret);
        if (!filled.ok) {
          outcomes.push({ index: i, name: step.name, ok: false, error: filled.error });
          if (!opts.continueOnError) {
            stoppedAt = i;
            return;
          }
          continue;
        }

        const res = await conductor.dispatch(step.name, filled.params);
        outcomes.push(
          res.ok
            ? { index: i, name: step.name, ok: true }
            : { index: i, name: step.name, ok: false, error: res.error },
        );
        if (!res.ok && !opts.continueOnError) {
          stoppedAt = i;
          return;
        }
      }
    });
  } finally {
    replaying--;
  }

  return {
    macro: macro.name,
    ran: outcomes.length,
    outcomes,
    ok: outcomes.every((o) => o.ok),
    ...(stoppedAt !== undefined ? { stoppedAt } : {}),
  };
}

/**
 * Obtain the secrets this step needs, or explain why it cannot run.
 *
 * ⚠ The second check is not the first one repeated. {@link secretsNeeded} asks
 * the action what it declared; {@link anyRedactionIn} then sweeps the WHOLE
 * params object, which catches a sentinel the current build no longer declares
 * — a macro from an older build, or one edited by hand. A step that still
 * carries one after filling is refused rather than sent.
 */
async function supplySecrets(
  index: number,
  step: MacroStep,
  ask: ReplayOptions["secret"],
): Promise<{ ok: true; params: unknown } | { ok: false; error: string }> {
  const needed = secretsNeeded(index, step);
  let params = step.params;

  for (const req of needed) {
    if (!ask) return { ok: false, error: cannotAskMessage(req) };
    const value = await ask(req);
    if (value === null) {
      return {
        ok: false,
        error: `Step ${index + 1} (${step.name}) was not given the ${req.field} it needs, so it did not run.`,
      };
    }
    params = withSecret(params, req.field, value);
  }

  if (anyRedactionIn(params)) {
    return {
      ok: false,
      error:
        `Step ${index + 1} (${step.name}) still contains a redacted value that this build ` +
        `does not know how to ask for. It was not run — sending it would have used the ` +
        `placeholder text as the real value.`,
    };
  }
  return { ok: true, params };
}

/**
 * The steps a ⌘Z will NOT undo, and the ones that name no registered action.
 *
 * ⚠ Meant to be shown BEFORE a run. A macro that overwrites 40 files is not
 * distinguishable from one that turns a page by looking at its length, and the
 * kind is the only thing that says so.
 */
export function effectSteps(macro: Macro): { index: number; name: string }[] {
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  return macro.steps
    .map((s, index) => ({ index, name: s.name, kind: kinds.get(s.name) }))
    .filter((s) => s.kind === "effect")
    .map(({ index, name }) => ({ index, name }));
}

/**
 * Step names this build does not have an action for.
 *
 * ⚠ Checked up front rather than discovered at step 27. A macro from a newer
 * build, or one naming a renamed action, fails HALFWAY otherwise — after it has
 * already changed the document.
 */
export function unknownSteps(macro: Macro): { index: number; name: string }[] {
  return macro.steps
    .map((s, index) => ({ index, name: s.name }))
    .filter((s) => !conductor.has(s.name));
}
