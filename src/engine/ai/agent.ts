import { conductor } from "../conductor/conductor";
import { history } from "../commands/history";
import { policyFor } from "./gate";
import type { AgentProfile } from "./profiles";
import type { ChatMessage, ChatRequest, ChatResponse, ContentBlock, ToolUseBlock } from "./gateway";

/**
 * The agent loop (`spec_hard.md` §H1.2, §H1.5).
 *
 * §H1.2: *"TS owns the loop: build request → receive tool calls → gate →
 * `conductor.dispatch` → feed results back → repeat."* §H1.1 is blunt that this
 * — not the tool API — is the hard part.
 *
 * ⚠⚠ **Every dispatch passes the gate, and the gate is consulted per CALL, not
 * per turn.** §H1.3: a model that can call `markup.delete` on a signed drawing
 * set is a liability. A model that was allowed one `markup.modify` has not
 * thereby been allowed the next one.
 *
 * ⚠⚠ **The whole turn is ONE undo entry** (§H1.3, and §H1.6's gate 3: *"one ⌘Z
 * reverses an entire multi-tool agent turn"*). Six separate entries would mean
 * six presses, and stopping halfway leaves the document in a state the model
 * reached and the user never approved.
 *
 * ⚠ **A blocked call is REPORTED, not silently dropped** (§H1.6 gate 4: "the
 * gate blocks `markup.delete` and the transcript shows the blocked call"). A
 * model that had a call refused and a model that never made one look identical
 * otherwise, and the first is the one worth seeing.
 */

/** Everything that happened, in order — the transcript the panel renders. */
export type TurnEvent =
  | { kind: "text"; text: string }
  | { kind: "tool"; name: string; input: Record<string, unknown>; ok: boolean; result: unknown }
  | { kind: "blocked"; name: string; input: Record<string, unknown>; reason: string }
  | { kind: "stopped"; reason: string };

export interface AgentTurn {
  events: TurnEvent[];
  /** Assistant text, concatenated across steps. */
  text: string;
  /** Steps taken — one provider round-trip each. */
  steps: number;
  /** Commands collapsed into this turn's single undo entry. */
  mutations: number;
  stopReason: ChatResponse["stopReason"] | "max_steps" | "cancelled";
}

/**
 * Ask the user about one call. Return `true` to allow, `false` to refuse — or a
 * REASON STRING to refuse with an explanation.
 *
 * ⚠ The string form exists because the default refusal below reads *"You
 * declined X"*, and that sentence is a lie when there was no approval UI to
 * decline with. A headless caller (the MCP bridge, an Action Wizard macro) that
 * refuses everything needing confirmation must be able to say SO — a transcript
 * blaming the user for a refusal they were never offered is worse than no
 * transcript, because it sends them looking for a dialog they never saw.
 */
export type ConfirmFn = (call: {
  name: string;
  input: Record<string, unknown>;
}) => Promise<boolean | string>;

export interface AgentDeps {
  /** One provider round-trip. Injected, so the loop is testable without a key. */
  send: (req: ChatRequest) => Promise<ChatResponse>;
  /**
   * ⚠ §H1.3: the confirm UI shows **the resolved params**, not the model's
   * prose — *"the model saying 'I'll tidy up a few strays' while dispatching
   * `markup.delete` with 400 ids is exactly the failure to design against."*
   * So this receives the params and never the assistant text.
   */
  confirm: ConfirmFn;
  /** Action names the user pre-approved for this session. */
  preApproved?: ReadonlySet<string>;
  /** Hard stop on runaway loops. */
  maxSteps?: number;
  signal?: { aborted: boolean };
}

/** Default step cap. A turn that needs more than this is looping, not working. */
export const MAX_STEPS = 12;

/**
 * Run one agent turn to completion.
 *
 * ⚠ The loop terminates on `end_turn`, a refusal, an error, the step cap, or
 * cancellation — never on "no tool calls came back", which would spin when a
 * provider returns an empty tool-use message.
 */
export async function runAgentTurn(
  profile: AgentProfile,
  request: Omit<ChatRequest, "tools" | "system"> & { tools: ChatRequest["tools"]; system: ChatRequest["system"] },
  deps: AgentDeps,
): Promise<AgentTurn> {
  const events: TurnEvent[] = [];
  const messages: ChatMessage[] = [...request.messages];
  const maxSteps = deps.maxSteps ?? MAX_STEPS;
  let text = "";
  let steps = 0;
  let mutations = 0;
  let stopReason: AgentTurn["stopReason"] = "end_turn";

  // ⚠ The ENTIRE turn is one batch, opened before the first round-trip and
  // closed after the last — including steps that turn out to make no changes.
  await history.batchAsync(
    `AI: ${profile.name}`,
    async () => {
      for (;;) {
        if (deps.signal?.aborted) {
          stopReason = "cancelled";
          events.push({ kind: "stopped", reason: "Cancelled." });
          return;
        }
        if (steps >= maxSteps) {
          stopReason = "max_steps";
          events.push({
            kind: "stopped",
            reason: `Stopped after ${maxSteps} steps — the assistant was still going. Nothing further was run.`,
          });
          return;
        }

        steps++;
        const res = await deps.send({ ...request, messages });
        if (res.text) {
          text += res.text;
          events.push({ kind: "text", text: res.text });
        }

        // ⚠ Rule 5's consequence at the loop level: a refusal or an error ends
        // the turn with something to SHOW, never an exception.
        if (res.stopReason === "refusal" || res.stopReason === "error") {
          stopReason = res.stopReason;
          events.push({ kind: "stopped", reason: res.message ?? "The assistant stopped." });
          return;
        }
        if (!res.toolCalls.length) {
          stopReason = res.stopReason === "max_tokens" ? "max_tokens" : "end_turn";
          return;
        }

        // The assistant's own turn goes back verbatim, tool calls included —
        // the provider requires its own message before the results.
        messages.push({ role: "assistant", content: assistantContent(res) });

        const results: ContentBlock[] = [];
        for (const call of res.toolCalls) {
          const verdict = await decide(call, profile, deps);
          if (verdict.blocked) {
            events.push({ kind: "blocked", name: call.name, input: call.input, reason: verdict.reason });
            // ⚠ The model is TOLD it was refused, in the tool result. Silence
            // here makes it retry the same call, which is how a blocked agent
            // turns into a loop against the gate.
            results.push({
              type: "tool_result",
              toolUseId: call.id,
              content: JSON.stringify({ ok: false, blocked: true, reason: verdict.reason }),
              isError: true,
            });
            continue;
          }

          const r = await conductor.dispatch(call.name, call.input);
          // ⚠ Counted from the action's KIND, not from the undo-stack depth.
          // Inside a batch `history.execute` collects rather than pushes, so
          // `entries().length` never moves and a depth check reports zero
          // however many commands ran — measured, after this test failed.
          // `mutate` ⇔ routes the command bus is rule 1, and `actions.test.ts`
          // enforces it, so the kind is the honest source.
          if (r.ok && conductor.list().find((a) => a.name === call.name)?.kind === "mutate") mutations++;
          events.push({ kind: "tool", name: call.name, input: call.input, ok: r.ok, result: r.ok ? r.result : r.error });
          results.push({
            type: "tool_result",
            toolUseId: call.id,
            // ⚠ `dispatch` never throws and always returns something
            // serializable, so a failed action is DATA the model can react to
            // rather than an exception that ends the turn.
            content: JSON.stringify(r.ok ? r.result : { ok: false, error: r.error }),
            ...(r.ok ? {} : { isError: true }),
          });
        }
        messages.push({ role: "user", content: results });
      }
    },
    profile.name,
  );

  return { events, text, steps, mutations, stopReason };
}

/** The assistant's message as the provider needs it echoed back. */
function assistantContent(res: ChatResponse): ContentBlock[] {
  const out: ContentBlock[] = [];
  if (res.text) out.push({ type: "text", text: res.text });
  for (const c of res.toolCalls) out.push(c);
  return out;
}

interface Verdict {
  blocked: boolean;
  reason: string;
}

/**
 * Whether one call may run.
 *
 * ⚠⚠ **Three gates, and the order matters.**
 * 1. **The profile's allow-list**, because §H1.4 says *"the allow-list is the
 *    profile's real definition"* — a Markup Auditor that edits is not an
 *    auditor, whatever its prompt says.
 * 2. **`policyFor`**, which knows `NEVER_AUTO`. ⚠ A session pre-approval
 *    cannot downgrade it.
 * 3. **The user**, for anything `confirm`.
 *
 * Checking the allow-list first means an out-of-profile call never reaches a
 * confirmation dialog — the user is not asked to approve something the profile
 * already forbids.
 */
async function decide(call: ToolUseBlock, profile: AgentProfile, deps: AgentDeps): Promise<Verdict> {
  // 1. The allow-list, first and on its own — §H1.4's "the allow-list is the
  //    profile's real definition". Checked before anything else so an
  //    out-of-profile call never reaches a confirmation dialog: the user is not
  //    asked to approve something the profile already forbids.
  if (!profile.allowed.has(call.name)) {
    return { blocked: true, reason: `${call.name} is not available to the ${profile.name} profile.` };
  }

  // 2. ⚠ ONE policy evaluation, over the union of the profile's pre-approvals
  //    and the session's. Evaluating `profilePolicy` and `policyFor` separately
  //    and requiring both to be `auto` looks stricter and is really just
  //    broken: the session set can then never upgrade anything, so passing it
  //    is dead code. `policyFor` checks NEVER_AUTO first, so neither set can
  //    downgrade a destructive action — that guarantee lives in one place.
  const preApproved = new Set([...profile.preApproved, ...(deps.preApproved ?? [])]);
  const policy = policyFor(call.name, preApproved);
  if (policy === "deny") {
    return { blocked: true, reason: `${call.name} is not an action this app exposes.` };
  }
  if (policy === "auto") return { blocked: false, reason: "" };

  // 3. The user, for everything else.
  const answer = await deps.confirm({ name: call.name, input: call.input });
  if (answer === true) return { blocked: false, reason: "" };
  // ⚠ A non-empty string is the refuser's OWN reason and replaces the default.
  // Anything else — `false`, or an empty string from a sloppy handler — falls
  // back to the wording that assumes a person said no.
  const given = typeof answer === "string" ? answer.trim() : "";
  return { blocked: true, reason: given || `You declined ${call.name}.` };
}
