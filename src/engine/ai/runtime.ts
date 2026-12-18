import { conductor, type ActionTool } from "../conductor/conductor";
import { emitAiStream, newRunId } from "./stream";
import type { AiConfig } from "../settings/schema";
import { useSettingsStore } from "../../state/settingsStore";
import { useSecretsStore } from "../../state/secretsStore";
import {
  assertCacheable,
  baseUrlFor,
  modelFor,
  preflight,
  type ChatRequest,
  type ChatResponse,
  type ProviderId,
  type TextBlock,
} from "./gateway";
import { runAgentTurn, type AgentTurn, type ConfirmFn } from "./agent";
import { allProfiles, type AgentProfile } from "./profiles";
import { isAgentAction } from "./gate";

/**
 * What the app must supply before the AI can run, and the two entry points
 * §H1.5 asks for (`ai.ask`, `ai.runProfile`).
 *
 * `gateway.ts` shapes requests, `providers/anthropic.ts` speaks one wire format
 * and `agent.ts` runs the loop — none of them performs HTTP, because §H1.2 puts
 * the wire in Rust so the key is read from `secrets.json` there and never
 * returned to TS. So between "the loop is built" and "the assistant answers"
 * there is exactly one missing piece: something that carries a `ChatRequest` to
 * a provider. This file is the seam that piece plugs into.
 *
 * ⚠⚠ **When nothing is installed, the actions SAY SO rather than returning
 * nothing.** `tauriHost.ts` installs the real one in the desktop app;
 * in a browser there is no Tauri runtime and therefore no transport at all. That
 * makes `ai.ask` and `ai.runProfile` registered-and-honest instead of
 * registered-and-silent — §H1.2b's rule about an unconfigured adapter
 * (*"a provider that returns nothing looks identical to a model that had
 * nothing to say"*) generalises straight from a missing key to a missing
 * transport, and a missing transport is the one a user cannot fix by
 * configuring anything.
 */

// ── The host seam ────────────────────────────────────────────────────────

/**
 * Where a request is going.
 *
 * ⚠ **No API key.** §H1.2: the key lives in `secrets.json` and is read in Rust.
 * A key travelling through this struct would be a key in a webview-reachable
 * object, which §H1.6 gate 5 exists to prevent.
 */
export interface AiSendContext {
  provider: ProviderId;
  /** The resolved endpoint, honouring any configured override. */
  baseUrl: string;
  /**
   * Called with the assistant text accumulated SO FAR, as the stream arrives.
   *
   * ⚠ Optional, and a host that cannot stream simply never calls it — the
   * response still resolves the same way. That is what keeps this additive: the
   * browser build has no Tauri transport at all, and a required callback would
   * have made every non-streaming path a special case.
   * ⚠ The WHOLE text, not a fragment (see `Adapter.textSoFar`).
   */
  onText?: (soFar: string) => void;
}

/** One provider round-trip. The host owns the transport; this layer owns the shape. */
export type ChatSend = (
  req: ChatRequest,
  ctx: AiSendContext,
) => Promise<ChatResponse>;

export interface AiHost {
  send: ChatSend;
  /**
   * Why this host cannot serve a provider, or `null` if it can.
   *
   * ⚠⚠ **A host can exist and still not reach the configured provider**, which
   * before the browser transport could not happen: there was one host and it
   * served all six. `browserHost.ts` serves only the keyless local ones,
   * because the others need a key and §H1.6 gate 5 forbids one in the webview.
   * Without this seam that limit could only surface as a thrown error AFTER the
   * user pressed Run — {@link blockingReasons} exists precisely so reasons are
   * known before a turn starts, and a transport-shaped reason belongs in it.
   *
   * ⚠ Optional: a host that serves everything simply omits it.
   */
  unsupportedReason?: (provider: ProviderId) => string | null;
  /**
   * ⚠ §H1.3: shows the RESOLVED PARAMS, never the model's prose. Optional —
   * and when it is absent, calls that need confirmation are refused with a
   * reason saying exactly that (see {@link NO_APPROVAL_UI}), not run.
   */
  confirm?: ConfirmFn;
  /** Action names the user pre-approved for this session. */
  preApproved?: ReadonlySet<string>;
}

let installed: AiHost | null = null;

/** Install (or, with `null`, remove) the transport and approval UI. */
export function setAiHost(host: AiHost | null): void {
  installed = host;
}

export function aiHost(): AiHost | null {
  return installed;
}

/**
 * ⚠ Deliberately not phrased as a configuration problem. Adding an API key
 * will not fix it, and a message that implies otherwise sends the user to
 * Settings to try.
 */
export const NO_TRANSPORT_REASON =
  "No AI transport is installed, so nothing can reach a model from here. This is a missing " +
  "capability, not a setting — adding an API key will not change it.";

/**
 * ⚠ The refusal reason used when a call needs approval and no approval UI is
 * attached — a headless dispatch from the MCP bridge or an Action Wizard macro.
 * Refusing is right; refusing while the transcript says *"you declined"* is not,
 * which is why {@link ConfirmFn} takes a reason string.
 */
export const NO_APPROVAL_UI: ConfirmFn = async ({ name }) =>
  `${name} needs your approval, and this run has no approval UI attached — it was refused rather ` +
  `than run unattended. Run the profile from the AI panel, where each call is shown with its ` +
  `resolved parameters before it goes ahead.`;

// ── Environment ──────────────────────────────────────────────────────────

/** Everything outside this module that a run depends on. Injected, so it is testable. */
export interface AiEnv {
  cfg: Pick<AiConfig, "provider" | "baseUrl" | "model" | "enabled">;
  /**
   * ⚠ Whether a key exists — **never the key**. §H1.6 gate 5: TypeScript does
   * not hold one, and since §H1.2 it has no use for one either, because Rust
   * reads `secrets.json` and attaches the credential itself.
   */
  hasKey: boolean;
  host: AiHost | null;
}

export function currentAiEnv(): AiEnv {
  const cfg = useSettingsStore.getState().settings.ai;
  return {
    cfg,
    hasKey: useSecretsStore.getState().has(cfg.provider),
    host: installed,
  };
}

/**
 * Every reason this run cannot start, in one list.
 *
 * ⚠ **Both halves, not the first one.** Reporting only the preflight failure
 * would tell a user with the feature switched off to turn it on — after which
 * they would discover there is no transport either. Two round trips to learn
 * one thing.
 */
export function blockingReasons(env: AiEnv): string[] {
  const reasons = preflight(env.cfg, env.hasKey).reasons;
  if (!env.host) {
    reasons.push(NO_TRANSPORT_REASON);
    return reasons;
  }
  // ⚠ Asked of the INSTALLED host rather than decided here. This layer does not
  // know which providers a transport can carry, and a check written here would
  // have to be kept in step with every host that ever exists.
  const unsupported = env.host.unsupportedReason?.(env.cfg.provider);
  if (unsupported) reasons.push(unsupported);
  return reasons;
}

interface Resolved {
  host: AiHost;
  ctx: AiSendContext;
  model: string;
}

function resolve(env: AiEnv): Resolved {
  const reasons = blockingReasons(env);
  if (reasons.length) throw new Error(reasons.join(" "));
  // ⚠ `blockingReasons` has already established the host is present; the
  // non-null assertion is avoided so a future edit to that function cannot turn
  // a missing host into a `TypeError` at the call site.
  const host = env.host;
  if (!host) throw new Error(NO_TRANSPORT_REASON);
  return {
    host,
    ctx: { provider: env.cfg.provider, baseUrl: baseUrlFor(env.cfg) },
    model: modelFor(env.cfg),
  };
}

// ── The tool list an agent turn sees ─────────────────────────────────────

/**
 * `conductor.manifest()` minus the agent's own namespace, then narrowed to what
 * the profile actually allows.
 *
 * ⚠ **Two separate jobs, and only one of them is enforcement.** Dropping
 * `ai.*` is a guard (see {@link isAgentAction}); narrowing to the allow-list is
 * not — `agent.ts`'s `decide` is what enforces it, and it re-checks every call.
 * This is about not showing the model 103 doors when the profile opens 40: a
 * tool list a profile will refuse is an invitation to spend a round-trip
 * getting refused.
 */
export function toolsForProfile(profile: AgentProfile): ActionTool[] {
  return conductor
    .manifest()
    .filter((t) => !isAgentAction(t.name) && profile.allowed.has(t.name));
}

// ── §H1.5: ai.ask ────────────────────────────────────────────────────────

/**
 * ⚠ Rule 2 — *"`max_tokens` above ~16k risks an HTTP timeout on a
 * non-streaming request"*. This layer does not know whether the host streams,
 * so the default stays under that line and the caller may raise it knowingly.
 * Rule 4 — on `claude-opus-5` this caps thinking PLUS text, so it is sized for
 * both rather than for the answer alone.
 */
export const DEFAULT_MAX_TOKENS = 8192;

/** ⚠ Rule 4: `high` is the right default here; `low` is for mechanical passes. */
export const DEFAULT_EFFORT = "high" as const;

const ASK_SYSTEM =
  "You are the assistant built into an AEC PDF editor. Answer the question you are asked, " +
  "concisely and in plain language. You have NO access to the open document in this mode and " +
  "no tools: if the question is about the document on screen, say that you cannot see it and " +
  "that the Doc Explainer profile can.";

export interface ImageAttachment {
  mediaType: "image/png" | "image/jpeg" | "image/webp";
  data: string;
  label?: string;
}

export interface AskParams {
  prompt: string;
  /** Overrides the default system prompt. */
  system?: string;
  maxTokens?: number;
  effort?: ChatRequest["effort"];
  images?: ImageAttachment[];
}

export interface AskResult {
  text: string;
  stopReason: ChatResponse["stopReason"] | "cancelled";
  /** Present on a refusal or an error — show it, do not throw it (rule 5). */
  message?: string;
  usage?: ChatResponse["usage"];
  model: string;
  provider: ProviderId;
}

/**
 * One question, one answer, no tools (§H1.5: *"`ai.ask` (read — one-shot, no
 * tools)"*).
 *
 * ⚠ **The empty tool list is the action's definition, not an omission.** With
 * tools it would be an agent turn that dispatches conductor actions while
 * declaring itself a `read` — the kind promises the caller that nothing
 * changes, and `read` → `auto` in the gate means nothing would ask.
 */
export async function aiAsk(
  params: AskParams,
  env: AiEnv = currentAiEnv(),
): Promise<AskResult> {
  const { host, ctx, model } = resolve(env);
  // ⚠ NOT marked `cache: true`, and `assertCacheable` is deliberately not
  // called here. A one-shot has no second call to hit the cache, so there is
  // nothing to protect: a volatile system prompt costs this action nothing.
  // Calling the check on an uncached block would be a no-op that reads as a
  // guard — and a guard that cannot fail is decoration.
  const system: TextBlock[] = [
    { type: "text", text: params.system?.trim() || ASK_SYSTEM },
  ];

  const runId = newRunId();
  const handle = { aborted: false };
  running.set(runId, handle);
  emitAiStream({ kind: "start", runId });

  try {
    const res = await host.send(
      {
        model,
        system,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: params.prompt },
              ...(params.images ?? []).map((im) => ({
                type: "image" as const,
                mediaType: im.mediaType,
                data: im.data,
                ...(im.label ? { label: im.label } : {}),
              })),
            ],
          },
        ],
        tools: [],
        maxTokens: params.maxTokens ?? DEFAULT_MAX_TOKENS,
        effort: params.effort ?? DEFAULT_EFFORT,
      },
      {
        ...ctx,
        onText: (text) => emitAiStream({ kind: "text", runId, text }),
      },
    );

    if (handle.aborted) {
      return {
        text: res.text,
        stopReason: "cancelled",
        message: "Cancelled by user.",
        ...(res.usage ? { usage: res.usage } : {}),
        model,
        provider: env.cfg.provider,
      };
    }

    return {
      text: res.text,
      stopReason: res.stopReason,
      ...(res.message ? { message: res.message } : {}),
      ...(res.usage ? { usage: res.usage } : {}),
      model,
      provider: env.cfg.provider,
    };
  } finally {
    running.delete(runId);
    emitAiStream({ kind: "end", runId });
  }
}

/* ── §H1.5: cancelling a turn in flight ───────────────────────────────────── */

/**
 * Turns currently running, by the `runId` `stream.ts` announces.
 *
 * ⚠⚠ A REGISTRY RATHER THAN A PARAMETER, and the reason is the same one that
 * forced the stream side channel: `runAgentTurn` already takes a `signal`, but
 * an abort handle is not expressible in a zod object crossing the MCP wire, so
 * no caller could ever hand one in. The panel's own header called this out —
 * *"adding cancel means adding a run registry to `runtime.ts`, which is a
 * decision, not an oversight"*. This is that registry.
 *
 * ⚠ Keyed on the id the stream already publishes, so a caller that can SEE a
 * turn can stop it. Inventing a second identifier would have meant the panel
 * showing one id and cancelling by another.
 */
const running = new Map<string, { aborted: boolean }>();

/** Ids of the turns currently in flight. */
export function runningTurns(): string[] {
  return [...running.keys()];
}

/**
 * Ask a turn to stop. Returns whether that run existed.
 *
 * ⚠⚠ **IT STOPS AT THE NEXT STEP BOUNDARY, not mid-request.** The agent loop
 * checks the flag at the top of each iteration, so a turn waiting on a provider
 * round-trip finishes THAT round-trip first — the HTTP call lives in Rust
 * behind `ai_chat_stream` and is not abortable from here. A long reasoning step
 * can therefore take a while to notice. This is stated rather than hidden: a
 * Cancel that looked instant and was not would be worse than one that says what
 * it does.
 *
 * ⚠ It does NOT roll anything back. The turn runs in `history.batchAsync`, so
 * whatever it had already dispatched stays applied and reversible as one ⌘Z —
 * cancelling is stopping, not undoing, and conflating them would silently
 * discard work the user watched happen.
 */
export function cancelTurn(runId: string): boolean {
  const h = running.get(runId);
  if (!h) return false;
  h.aborted = true;
  return true;
}

// ── §H1.5: ai.runProfile ─────────────────────────────────────────────────

/**
 * One earlier exchange, as TEXT.
 *
 * ⚠⚠ **Flattened on purpose, and this is the honest trade.** A full
 * `ChatMessage[]` would carry `tool_use` / `tool_result` blocks whose ids must
 * pair up exactly; an MCP client replaying those by hand would produce a
 * request the provider rejects, or worse, one it accepts with mismatched ids.
 * So the history is what was SAID, not what was DONE: the assistant sees its
 * own prior answers, not the actions it dispatched to reach them.
 *
 * ⚠ The consequence, stated rather than discovered: "do that again to the next
 * sheet" works, because the answer is in the text — but the model cannot
 * inspect the arguments of a call it made two turns ago. If that becomes the
 * thing users want, it needs the real block shape and a way to validate id
 * pairing, which is a bigger change than this one.
 */
export interface HistoryTurn {
  role: "user" | "assistant";
  text: string;
}

/**
 * The most exchanges `ai.runProfile` will accept.
 *
 * ⚠ A CAP THAT REFUSES rather than one that truncates. Silently dropping the
 * oldest turns would make a long conversation quietly lose its beginning — the
 * model would answer as though it had never been told, and nothing on screen
 * would say why. The panel trims to this deliberately; an MCP client that sends
 * more gets a zod error naming the limit.
 */
export const MAX_HISTORY_TURNS = 40;

export interface RunProfileParams {
  /** A profile id from {@link profileIds}. */
  profile: string;
  prompt: string;
  /** Earlier exchanges, oldest first. Absent means a fresh conversation. */
  history?: HistoryTurn[];
  maxSteps?: number;
  maxTokens?: number;
  effort?: ChatRequest["effort"];
  images?: ImageAttachment[];
}

export interface RunProfileResult extends AgentTurn {
  profile: string;
  model: string;
  provider: ProviderId;
}

export function profileIds(): string[] {
  return allProfiles().map((p) => p.id);
}

/**
 * ⚠ An unknown id names the valid ones. The alternative — falling back to a
 * default profile — would silently run the Auto-Drafter for a caller who asked
 * for the auditor, which is the `getTool` fallback trap (HANDOFF trap 12) in a
 * place where it can draw on a drawing.
 */
export function profileById(id: string): AgentProfile {
  const found = allProfiles().find((p) => p.id === id);
  if (!found)
    throw new Error(
      `Unknown agent profile: ${id}. Available: ${profileIds().join(", ")}.`,
    );
  return found;
}

/**
 * Run one full agent turn under a profile (§H1.5: *"`ai.runProfile` (mutate —
 * full loop)"*).
 *
 * ⚠ `mutate` is the honest kind: `runAgentTurn` wraps the whole turn in
 * `history.batchAsync`, so every action it dispatches routes the command bus
 * and one ⌘Z reverses the turn atomically (§H1.3, §H1.6 gate 3). That is rule 1
 * satisfied, not waived.
 */
export async function aiRunProfile(
  params: RunProfileParams,
  env: AiEnv = currentAiEnv(),
): Promise<RunProfileResult> {
  const profile = profileById(params.profile);
  const { host, ctx, model } = resolve(env);
  // ⚠ Announced BEFORE the first round-trip, so a listener can adopt this run
  // before any text arrives. A subscriber that waited for the first `text`
  // event could not tell whose text it was.
  const runId = newRunId();
  const handle = { aborted: false };
  running.set(runId, handle);
  emitAiStream({ kind: "start", runId });

  // ⚠ Rule 3: the profile's system prompt is the stable prefix of a turn that
  // will make several round-trips, so it IS worth a cache breakpoint — and it
  // is a constant string, so it is byte-identical by construction. The check
  // guards the day someone interpolates the document name into it.
  const system: TextBlock[] = [
    { type: "text", text: profile.systemPrompt, cache: true },
  ];
  assertCacheable(system);

  /**
   * ⚠ `end` in a FINALLY. `runAgentTurn` is documented not to throw for a
   * refusal or a provider error — both come back as a stop reason with
   * something to show — but a transport failure below it still can, and a
   * listener that never sees `end` keeps rendering a stream that has stopped.
   * The turn's own result is what carries the outcome; this only closes the
   * channel.
   */
  try {
    const turn = await runAgentTurn(
      profile,
      {
        model,
        system,
        /**
         * ⚠ History first, THEN this turn's prompt. The order is the whole
         * meaning of a conversation: a provider given them the other way round
         * answers the OLDEST question with the newest context.
         * ⚠ Empty text is dropped — a turn that only ran tools, or was
         * cancelled before it spoke, is not a message, and some providers
         * reject an empty content block outright.
         * ⚠ `aiAsk` deliberately does NOT do this. Its own mode summary is
         * "One question, no tools and no access to the open drawing", and
         * quietly giving it a memory would make two modes that look different
         * behave the same.
         */
        messages: [
          ...(params.history ?? [])
            .filter((h) => h.text.trim().length > 0)
            .map((h) => ({
              role: h.role,
              content: [{ type: "text" as const, text: h.text }],
            })),
          {
            role: "user" as const,
            content: [
              { type: "text" as const, text: params.prompt },
              ...(params.images ?? []).map((im) => ({
                type: "image" as const,
                mediaType: im.mediaType,
                data: im.data,
                ...(im.label ? { label: im.label } : {}),
              })),
            ],
          },
        ],
        tools: toolsForProfile(profile),
        maxTokens: params.maxTokens ?? DEFAULT_MAX_TOKENS,
        effort: params.effort ?? DEFAULT_EFFORT,
      },
      {
        /**
         * ⚠ The tokens leave through `stream.ts`, NOT through these params.
         * `RunProfileParams` is a zod object on the MCP wire and cannot carry a
         * callback — and the panel dispatches through the conductor by design, so
         * it could not pass one anyway. The side channel is what serves both.
         */
        send: (req) =>
          host.send(req, {
            ...ctx,
            onText: (text) => emitAiStream({ kind: "text", runId, text }),
          }),
        confirm: host.confirm ?? NO_APPROVAL_UI,
      signal: handle,
        ...(host.preApproved ? { preApproved: host.preApproved } : {}),
        ...(params.maxSteps !== undefined ? { maxSteps: params.maxSteps } : {}),
      },
    );

    return { ...turn, profile: profile.id, model, provider: env.cfg.provider };
  } finally {
    // ⚠ Deregistered in the SAME finally that closes the stream. A handle left
    // behind would make `runningTurns()` grow for ever and let a later cancel
    // "succeed" against a turn that ended minutes ago.
    running.delete(runId);
    emitAiStream({ kind: "end", runId });
  }
}
