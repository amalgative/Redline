import { conductor, type ActionKind } from "../conductor/conductor";
import { NEVER_AUTO } from "./neverAuto";

export { NEVER_AUTO };

/**
 * The approval gate for AI-dispatched actions (spec_hard §H1.3).
 *
 * ⚠ **This is the other half of the `effect` kind.** `ActionKind` says whether
 * the undo stack will bring something back; it deliberately says nothing about
 * DANGER, because it spans `view.navigate` and "overwrite forty PDFs in a
 * directory". Severity lives here. A gate keyed on `kind === "effect"` would
 * prompt before turning a page and would auto-approve a batch overwrite.
 *
 * ⚠ **§H1.8 rule 3 says destructive names go in `NEVER_AUTO` AS THEY ARE
 * REGISTERED, not afterwards.** Forty-six actions were registered before this
 * file existed, so this is that debt paid — and the test beside it exists so
 * the debt cannot be re-incurred silently: a NEVER_AUTO entry naming an action
 * that does not exist protects nothing, and a destructive action missing from
 * the list is auto-approved. Both failures are invisible.
 */

/**
 * The namespace the AGENT ITSELF is registered under (§H1.5: `ai.ask`,
 * `ai.runProfile`).
 *
 * ⚠⚠ **No agent profile may contain an `ai.*` action, and no agent turn is sent
 * `ai.*` in its tool list.** §H1.5 registers the agent as an action precisely so
 * Action Wizard and the MCP bridge can invoke it — which also means it appears
 * in `conductor.list()`, and `Doc Explainer`'s allow-list is defined as *every
 * `read`*. `ai.ask` is a `read`. Without this constant the profile would allow
 * the model to call the model, `read` → `auto` would wave it through unattended,
 * and each nested call would inherit the same allow-list: unbounded recursion
 * billed per token, with no step cap between the layers because the cap is
 * per-turn.
 *
 * ⚠ It is a `startsWith` on the namespace rather than a two-name list on
 * purpose — the third `ai.*` action must be excluded by default, not by
 * somebody remembering. This is the same silent-whitelist shape as `NEVER_AUTO`
 * and `markupPatch`, and the failure would be just as quiet.
 */
export const AI_NAMESPACE_PREFIX = "ai.";

/** True when a name belongs to the agent's own action namespace. */
export function isAgentAction(name: string): boolean {
  return name.startsWith(AI_NAMESPACE_PREFIX);
}

export type GatePolicy =
  /** Dispatch without asking. */
  | "auto"
  /** Ask, showing the RESOLVED PARAMS — never the model's prose. */
  | "confirm"
  /** Refuse; not reachable by an agent at all. */
  | "deny";

/**
 * The policy for an action, by name.
 *
 * `read` → auto. Everything else → confirm. `NEVER_AUTO` is confirm that a
 * session-level pre-approval cannot downgrade — which is why it is a separate
 * list rather than just "the confirm set".
 *
 * ⚠ An UNKNOWN name is `deny`, not `confirm`. A typo or a stale allow-list
 * entry must not become a prompt the user waves through.
 */
export function policyFor(name: string, preApproved: ReadonlySet<string> = new Set()): GatePolicy {
  const action = conductor.list().find((a) => a.name === name);
  if (!action) return "deny";
  if (NEVER_AUTO.has(name)) return "confirm";
  if (action.kind === "read") return "auto";
  return preApproved.has(name) ? "auto" : "confirm";
}

/** True when no pre-approval can make this run unattended. */
export const alwaysConfirms = (name: string): boolean => NEVER_AUTO.has(name);

/** Every registered action with its default policy — for a settings UI. */
export function gateTable(): { name: string; kind: ActionKind; policy: GatePolicy; neverAuto: boolean }[] {
  return conductor.list().map((a) => ({
    name: a.name,
    kind: a.kind,
    policy: policyFor(a.name),
    neverAuto: NEVER_AUTO.has(a.name),
  }));
}
