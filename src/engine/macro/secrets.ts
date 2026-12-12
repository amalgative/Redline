import { conductor } from "../conductor/conductor";

/**
 * Secrets in recorded macros — **redact on record, prompt on replay**.
 *
 * ## ⚠⚠⚠ THE DEFECT THIS EXISTS FOR
 *
 * `security.set` takes an `ownerPassword` and a `userPassword`. A macro is a
 * list of `(name, params)` pairs, `macro.finishRecording` serialises it, and it
 * lands **on disk as JSON, in a file a user emails to a colleague**. Recording
 * "protect this drawing" therefore wrote the document's password into a
 * shareable text file in the clear, and nothing on screen said so.
 *
 * Four ID commands (`id_import`, `id_generate`, …) are kept out of the
 * conductor entirely for exactly this reason — see the note above `id.list` in
 * `actions.ts`. That answer does not work here: protecting a document before
 * issuing it is a thing people genuinely want to automate, so the action has to
 * exist and the secret has to not be written down.
 *
 * ## The shape
 *
 * - **Record** — the recorder replaces every declared secret with
 *   {@link REDACTED}. The step, the field names and the ORDER all survive, so
 *   the macro still reads and diffs; only the value is gone.
 * - **Replay** — a step carrying a sentinel is never dispatched. The runner
 *   asks for the value first, and a caller with no way to ask fails the step
 *   with a sentence naming the field.
 *
 * ⚠⚠ **The sentinel is a legible ASCII string, and it validates.**
 * `ownerPassword: z.string().min(1)` accepts `"__REDACTED__"` happily — Zod
 * cannot tell it from a password. **So the refusal cannot live in validation
 * and has to live in the runner**, before dispatch. That is the single most
 * important property in this file: a macro that reached `conductor.dispatch`
 * with a sentinel would have encrypted a PDF with the literal password
 * `__REDACTED__`, which is worse than failing and worse than not redacting —
 * the user would hold a file they cannot open and a password they never chose.
 *
 * ⚠ It is legible rather than a control character because a macro is a document
 * a person opens in an editor: seeing `"ownerPassword": "__REDACTED__"` explains
 * itself, and `"\u0000"` does not.
 */

/**
 * What stands in a recorded macro where a secret was.
 *
 * ⚠ Deliberately something a real password would not be. It is not impossible
 * to type — nothing can guarantee that — which is why {@link isRedacted} is
 * only ever used to decide *whether to ask*, never to decide whether a value is
 * safe. Asking for a password the user had genuinely set to `__REDACTED__`
 * costs one prompt; the reverse mistake costs the document.
 */
export const REDACTED = "__REDACTED__";

/** Whether a value is the redaction sentinel. */
export function isRedacted(v: unknown): boolean {
  return v === REDACTED;
}

/* ── Paths ───────────────────────────────────────────────────────────────── */

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Read a dotted path out of a params object. `undefined` when absent. */
function readPath(params: unknown, path: string): unknown {
  let cur: unknown = params;
  for (const key of path.split(".")) {
    if (!isPlainObject(cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

/**
 * Write a dotted path, returning a COPY.
 *
 * ⚠ Copies each object along the path rather than mutating. The recorder is
 * handed the conductor's own parsed params — the same object the handler ran
 * with and other observers will see — and redacting in place would blank the
 * password inside a call that is still in flight.
 */
function withPath(params: unknown, path: string, value: unknown): unknown {
  const [head, ...rest] = path.split(".");
  if (!isPlainObject(params)) return params;
  if (!(head in params)) return params;
  return {
    ...params,
    [head]: rest.length ? withPath(params[head], rest.join("."), value) : value,
  };
}

/* ── Record ──────────────────────────────────────────────────────────────── */

/**
 * Replace this action's declared secrets with {@link REDACTED}.
 *
 * ⚠ Absent fields stay absent. `userPassword` is optional and an omitted one
 * means "opens with no prompt" — writing a sentinel there would turn a file
 * that opens freely into one nobody can open, and replay would prompt for a
 * password the user never set.
 */
export function redactParams(name: string, params: unknown): unknown {
  const paths = conductor.secretsFor(name);
  if (!paths.length) return params;
  let out = params;
  for (const path of paths) {
    if (readPath(out, path) === undefined) continue;
    out = withPath(out, path, REDACTED);
  }
  return out;
}

/* ── Replay ──────────────────────────────────────────────────────────────── */

/** One value a replay must obtain before a step can run. */
export interface SecretRequest {
  /** 0-based step index. */
  index: number;
  /** The action's name, e.g. `security.set`. */
  action: string;
  /** The dotted param path, e.g. `ownerPassword`. */
  field: string;
}

/**
 * Every declared secret that was redacted out of this step.
 *
 * ⚠ Driven by the step's VALUES, not by the declaration alone: a macro written
 * by hand with a real password in it is left exactly as written. Redaction
 * protects the recording; it is not an attempt to stop anyone typing a password
 * into a file of their own.
 */
export function secretsNeeded(index: number, step: { name: string; params?: unknown }): SecretRequest[] {
  return conductor
    .secretsFor(step.name)
    .filter((field) => isRedacted(readPath(step.params, field)))
    .map((field) => ({ index, action: step.name, field }));
}

/**
 * ⚠⚠ **The catch-all: is there a sentinel ANYWHERE in these params?**
 *
 * {@link secretsNeeded} only looks where the action declared. This looks
 * everywhere, and the runner refuses on it. The two cases it catches are the
 * ones a declaration cannot: a macro recorded by a build that declared a field
 * this build no longer does, and a macro hand-edited by someone who redacted a
 * value themselves and expected to be asked. Both would otherwise be dispatched
 * with the literal string as the value.
 */
export function anyRedactionIn(value: unknown): boolean {
  if (isRedacted(value)) return true;
  if (Array.isArray(value)) return value.some(anyRedactionIn);
  if (isPlainObject(value)) return Object.values(value).some(anyRedactionIn);
  return false;
}

/** Put a supplied value back at its path, returning a copy. */
export function withSecret(params: unknown, field: string, value: string): unknown {
  return withPath(params, field, value);
}

/**
 * The sentence shown when a secret is needed and nothing can ask for it.
 *
 * ⚠ It names the step, the action and the field. "Invalid params" — which is
 * what a validation-shaped refusal would say — sends the user looking for a
 * malformed macro rather than for the password they were never asked for.
 */
export function cannotAskMessage(req: SecretRequest): string {
  return (
    `Step ${req.index + 1} (${req.action}) needs the ${req.field} that was left out ` +
    `when this macro was recorded — a macro file never stores passwords. ` +
    `Run it from a window that can prompt for it.`
  );
}
