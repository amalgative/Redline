import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

/**
 * Central App Conductor (spec §61) — the ONE schema-validated seam through which
 * every programmatic capability is exposed. The GUI, the local-LLM gateway
 * (spec §33), the Action Wizard macros, and the external MCP server all dispatch
 * the SAME named, Zod-validated actions, so "AI plug-in" is a thin adapter over
 * this registry rather than a parallel code path.
 *
 * An action has one of THREE kinds. Params are a Zod schema, which doubles as
 * the MCP tool's JSON Schema (see `manifest`).
 *
 *  - `read`   — a pure query of serializable state. Changes nothing.
 *  - `mutate` — changes scene state and **routes through the command bus**, so
 *               it is undoable with one ⌘Z (plan.md §3/§4, spec_hard §H1.8
 *               rule 1). This is absolute: there is no such thing as a
 *               non-undoable `mutate`.
 *  - `effect` — changes something the undo stack does NOT track: a file on
 *               disk, the system clipboard, persisted configuration, the
 *               armed tool, the viewport, the selection.
 *
 * ⚠ **`effect` exists so that rule 1 can stay absolute instead of acquiring an
 * exception.** Writing a PDF to disk is not undoable and never will be; before
 * this kind existed such actions were labelled `mutate`, which promised an AI
 * client a ⌘Z that does nothing. `effect` says exactly one thing — *the undo
 * stack will not bring this back* — and it is carried into `manifest()` so a
 * caller sees it before dispatching.
 *
 * ⚠ **`effect` is NOT a severity.** It spans `view.navigate` and "overwrite 40
 * PDFs in a directory", which are not comparably dangerous. Severity is
 * `NEVER_AUTO`'s job (spec_hard §H1.3) and must not be inferred from the kind:
 * an approval gate keyed on `kind === "effect"` would prompt before turning a
 * page. Two independent axes, deliberately.
 *
 * ⚠ Choosing the kind is a **load-bearing declaration, not a label**, and it is
 * the same family of silent whitelist as `markupPatch` and `TIER_A` (HANDOFF):
 * nothing at compile time checks that a `mutate` really does route the bus.
 * `actions.test.ts` guards it — see "rule 1".
 */

export type ActionKind = "read" | "mutate" | "effect";

/** Kinds that change something. `read` is free; these two are not. */
export const WRITING_KINDS: readonly ActionKind[] = ["mutate", "effect"];

/**
 * True when the app's undo history will NOT restore what this action changed.
 * ⚠ Not a danger signal — see the note on severity above.
 */
export function outsideUndoStack(kind: ActionKind): boolean {
  return kind === "effect";
}

export interface ActionDef<P extends z.ZodTypeAny = z.ZodTypeAny> {
  /** Dotted, stable id, e.g. "markup.draw", "view.navigate". */
  name: string;
  title: string;
  description: string;
  kind: ActionKind;
  /** Zod schema for the params object (also emitted as JSON Schema for MCP). */
  params: P;
  /**
   * ⚠⚠ **Param fields whose VALUE must never be written down** — a password, a
   * passphrase, a key. Dotted paths into the params object.
   *
   * An action's params do not stay in the call: they are announced on
   * `observe`, they cross the MCP bridge as tool arguments, and the Action
   * Wizard writes them into a macro **that lands on disk as JSON**. Declaring a
   * field here makes the recorder store a redaction sentinel in its place and
   * makes replay ask the user for it instead (`engine/macro/secrets.ts`).
   *
   * ⚠ It does NOT stop the value crossing MCP, and it is not meant to — the
   * caller supplied it. Four ID commands are kept out of this registry
   * altogether for that reason (see the note above `id.list` in `actions.ts`);
   * this is for the actions that must be reachable and still carry a secret.
   *
   * ⚠ Declaring is a manual whitelist, which is the failure mode this repo has
   * been bitten by repeatedly. `secrets.test.ts` sweeps every action's JSON
   * Schema for password-shaped field names and fails on an undeclared one.
   */
  secrets?: readonly string[];
  handler: (params: z.infer<P>) => unknown | Promise<unknown>;
}

/** Lightweight action listing (no schema). */
export interface ActionInfo {
  name: string;
  title: string;
  description: string;
  kind: ActionKind;
}

/** An action plus its JSON Schema — the shape an MCP server registers as a tool. */
export interface ActionTool extends ActionInfo {
  inputSchema: Record<string, unknown>;
}

export type DispatchResult =
  | { ok: true; result: unknown }
  | { ok: false; error: string };

/**
 * One dispatch that actually happened, as an observer sees it.
 *
 * ⚠ **`params` are the PARSED ones, not the caller's raw object.** Zod applies
 * defaults and coercions, so the raw form and the validated form are not the
 * same value — recording the raw one produces a macro that replays something
 * subtly different from what the user watched happen, and only when a default
 * is involved.
 */
export interface DispatchRecord {
  name: string;
  kind: ActionKind;
  params: unknown;
  result: unknown;
}

/** Notified after a dispatch SUCCEEDS. See {@link Conductor.observe}. */
export type DispatchObserver = (rec: DispatchRecord) => void;

class Conductor {
  private readonly actions = new Map<string, ActionDef>();
  private readonly observers = new Set<DispatchObserver>();

  /**
   * Watch every successful dispatch. Returns an unsubscribe.
   *
   * ⚠ **Only successes are reported.** A rejected dispatch did not happen, and
   * recording it would put a step into a macro that was never performed — which
   * then fails again on every replay, or worse, succeeds on a document where the
   * params happen to be valid.
   *
   * ⚠ An observer that throws is ISOLATED: a broken recorder must not turn a
   * working action into a failed dispatch. The error is reported and the
   * dispatch's own result stands.
   */
  observe(fn: DispatchObserver): () => void {
    this.observers.add(fn);
    return () => {
      this.observers.delete(fn);
    };
  }

  private announce(rec: DispatchRecord): void {
    for (const fn of [...this.observers]) {
      try {
        fn(rec);
      } catch (e) {
        // ⚠ Reported, not rethrown, and not silent either — a recorder that
        // stops recording without saying so produces a macro missing a step,
        // which is the failure mode hardest to notice from the result.
        console.error(`conductor observer threw for ${rec.name}:`, e);
      }
    }
  }

  /** Register an action. Throws on duplicate names (they must be unique ids). */
  register<P extends z.ZodTypeAny>(def: ActionDef<P>): void {
    if (this.actions.has(def.name)) throw new Error(`Duplicate action: ${def.name}`);
    this.actions.set(def.name, def as unknown as ActionDef);
  }

  has(name: string): boolean {
    return this.actions.has(name);
  }

  /**
   * The param paths this action declares as secrets. Empty for most.
   * See {@link ActionDef.secrets}.
   */
  secretsFor(name: string): readonly string[] {
    return this.actions.get(name)?.secrets ?? [];
  }

  /** All actions, sans schema (cheap enumeration). */
  list(): ActionInfo[] {
    return [...this.actions.values()].map(({ name, title, description, kind }) => ({
      name,
      title,
      description,
      kind,
    }));
  }

  /** MCP-ready tool manifest: every action with its JSON Schema input. */
  manifest(): ActionTool[] {
    return [...this.actions.values()].map((a) => ({
      name: a.name,
      title: a.title,
      description: a.description,
      kind: a.kind,
      inputSchema: zodToJsonSchema(a.params, {
        target: "jsonSchema7",
        $refStrategy: "none",
      }) as Record<string, unknown>,
    }));
  }

  /**
   * Validate params against the action's schema and run its handler. Never
   * throws — every outcome is a serializable DispatchResult (so a remote caller,
   * e.g. the MCP bridge, always gets a clean value back).
   */
  async dispatch(name: string, rawParams?: unknown): Promise<DispatchResult> {
    const action = this.actions.get(name);
    if (!action) return { ok: false, error: `Unknown action: ${name}` };
    const parsed = action.params.safeParse(rawParams ?? {});
    if (!parsed.success) {
      return { ok: false, error: `Invalid params for ${name}: ${parsed.error.message}` };
    }
    try {
      const result = await action.handler(parsed.data);
      // ⚠ AFTER the handler, so a step only enters a macro once it has actually
      // run. Announcing before would record work that then threw.
      this.announce({ name, kind: action.kind, params: parsed.data, result: result ?? null });
      return { ok: true, result: result ?? null };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
}

/** App-wide conductor singleton. Actions are registered in ./actions. */
export const conductor = new Conductor();
