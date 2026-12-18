import type { ActionTool } from "../conductor/conductor";
import type { AiConfig } from "../settings/schema";

/**
 * The provider-agnostic seam (`spec_hard.md` §H1.2b).
 *
 * §H1.2b settles that **all six providers ship in v1** and is candid that this
 * is "roughly 3× the gateway work of the two-provider path". The structure that
 * keeps the cost linear rather than compounding is this file: one
 * `ChatRequest` → `ChatResponse` shape that every adapter implements, so the
 * agent loop is written once against the seam and never against a provider.
 *
 * ⚠ **Three adapters cover six providers**, per §H1.2b: `custom` is an
 * OpenAI-compatible endpoint pointed at `baseUrl`, and `lmstudio` speaks the
 * OpenAI wire format with a different default URL — so both are `openai.ts`,
 * not hand-written adapters. Writing six would be the compounding version.
 *
 * ⚠ **Ordering, from §H1.2b:** *"build the seam and Anthropic first, prove the
 * agent loop against it, then add the other adapters. Adding providers to a
 * working loop is additive; debugging a new loop through an unproven adapter is
 * not."* This file and `providers/anthropic.ts` are that first step.
 *
 * ⚠⚠ **Nothing here performs HTTP.** §H1.2 puts the wire in Rust so the API key
 * is read from `secrets.json` there and never returned to TS. This layer shapes
 * requests and parses responses — which is exactly the part that can be tested
 * without a key, and it is the part where §H1.2a's six "each of which is a bug
 * if got wrong" details live.
 */

/** Which adapter serves a configured provider. Six entries, three adapters. */
export type AdapterId = "anthropic" | "openai" | "gemini";

export type ProviderId = AiConfig["provider"];

/**
 * ⚠ `lmstudio` and `custom` map to the OpenAI adapter deliberately (§H1.2b).
 * A sixth hand-written adapter for an OpenAI-compatible endpoint is duplicated
 * code that drifts; the difference between them is a default URL, not a wire
 * format.
 */
export const ADAPTER_FOR: Readonly<Record<ProviderId, AdapterId>> = Object.freeze({
  anthropic: "anthropic",
  openai: "openai",
  gemini: "gemini",
  ollama: "openai",
  lmstudio: "openai",
  custom: "openai",
});

/** Default endpoint per provider. Empty = the adapter's own default. */
export const DEFAULT_BASE_URL: Readonly<Record<ProviderId, string>> = Object.freeze({
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com",
  gemini: "https://generativelanguage.googleapis.com",
  // §H1.2: local providers need no key at all.
  ollama: "http://localhost:11434",
  lmstudio: "http://localhost:1234",
  custom: "",
});

/**
 * Providers that run locally and therefore need no API key (§H1.2).
 *
 * ⚠ Load-bearing for {@link missingKeyReason}: telling a user to configure a
 * key for Ollama is wrong advice, and "a local-first AEC tool that phones home
 * by default is the wrong product" is the reason both are in the list at all.
 */
export const KEYLESS_PROVIDERS: ReadonlySet<ProviderId> = new Set(["ollama", "lmstudio"]);

/** §H1.2 — Claude is the default, `claude-opus-5` the default model. */
export const DEFAULT_MODEL: Readonly<Record<ProviderId, string>> = Object.freeze({
  anthropic: "claude-opus-5",
  openai: "gpt-5",
  /**
   * ⚠ **`gemini-flash-latest`, not `gemini-2.5-pro`, and this was measured.**
   * Against a real key on 2026-07-28: `gemini-2.5-pro` returns **429 "You
   * exceeded your current quota"** — every `*-pro` model is paid-tier only — and
   * `gemini-2.5-flash` returns **404 "no longer available to new users"**. A
   * default that fails on the commonest kind of key is a broken first run.
   * ⚠ The models LIST is not a capability check: both of those are listed as
   * supporting `generateContent` and neither works.
   * ⚠ `-latest` tracks the current flash rather than pinning a generation that
   * gets retired under us, which is exactly how `2.5-flash` broke.
   * Anyone on a paid key should set a `*-pro` model in Settings.
   */
  gemini: "gemini-flash-latest",
  ollama: "llama3.1",
  lmstudio: "local-model",
  custom: "",
});

// ── The request/response shape every adapter implements ──────────────────

export interface TextBlock {
  type: "text";
  text: string;
  /**
   * §H1.2a rule 3 — mark the last STABLE block so the provider caches the
   * prefix. ⚠ The prefix must be byte-identical between calls or it silently
   * never caches; see {@link assertCacheable}.
   */
  cache?: boolean;
}

export interface ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  /** ⚠ Already PARSED. §H1.2a rule 6: never string-match a serialized input. */
  input: Record<string, unknown>;
  /**
   * Provider-opaque data that MUST be echoed back verbatim with the assistant's
   * turn.
   *
   * ⚠⚠ **Found against the live API, and it could not have been found any other
   * way.** Gemini attaches a `thoughtSignature` to a `functionCall` part, and
   * rejects the NEXT request with a 400 if it is missing: *"Function call is
   * missing a thought_signature in functionCall parts. This is required for
   * tools to work correctly."* Every shaping test passed, the conformance suite
   * passed, and **step two of every tool turn failed on the wire** — so the
   * agent loop could make one call and never use its result.
   *
   * ⚠ Deliberately untyped and provider-specific. The seam's job is to carry it
   * from parse to re-emit without understanding it; inventing a normalized
   * field would mean inventing meaning for an opaque token.
   *
   * ⚠ Anthropic and OpenAI leave this unset and ignore it. Do not "tidy" it
   * away because two of three adapters have no use for it.
   */
  meta?: Record<string, unknown>;
}

export interface ToolResultBlock {
  type: "tool_result";
  toolUseId: string;
  /** The conductor's `DispatchResult`, serialized by the caller. */
  content: string;
  isError?: boolean;
}

export interface ImageBlock {
  type: "image";
  mediaType: "image/png" | "image/jpeg" | "image/webp";
  /** Base64-encoded image bytes (without `data:...;base64,` prefix). */
  data: string;
  label?: string;
}

export type ContentBlock = TextBlock | ImageBlock | ToolUseBlock | ToolResultBlock;

export interface ChatMessage {
  role: "user" | "assistant";
  content: ContentBlock[];
}

export interface ChatRequest {
  model: string;
  /** Stable prefix — see rule 3. */
  system: TextBlock[];
  messages: ChatMessage[];
  /** `conductor.manifest()`, verbatim (§H1.2a rule 1). */
  tools: ActionTool[];
  /** ⚠ Caps thinking PLUS text on `claude-opus-5` (rule 4). Size for both. */
  maxTokens: number;
  /** Reasoning depth. ⚠ `high` by default; `low` for mechanical passes (rule 4). */
  effort?: "low" | "medium" | "high";
}

/**
 * Why a turn ended. ⚠ `refusal` is its own case because §H1.2a rule 5 says it
 * arrives as a normal HTTP 200 with empty or partial content — code that reads
 * `content[0]` crashes on it.
 */
export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "refusal" | "error";

export interface ChatResponse {
  stopReason: StopReason;
  text: string;
  toolCalls: ToolUseBlock[];
  /** Present when `stopReason` is `refusal` or `error` — show it, don't throw. */
  message?: string;
  usage?: { input: number; output: number; cacheRead?: number };
}

// ── §H1.2a rule 1: the tool list IS the manifest ─────────────────────────

/** A tool as the Messages API takes it. */
export interface WireTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  /** ⚠ rule 1 — validate params BEFORE dispatch rather than after. */
  strict: true;
}

/**
 * `conductor.manifest()` → the wire `tools` array.
 *
 * §H1.2a rule 1: *"The tool list is `conductor.manifest()`, verbatim. It
 * already emits `{name, description, inputSchema}` as JSON Schema — the exact
 * shape the Messages API `tools` array takes. This is the payoff for §0.3."*
 *
 * ⚠ So this function is deliberately a rename, not a translation. Any mapping
 * done here is a second source of truth for what the model can call, and the
 * whole point of §0.3 is that there is exactly one.
 */
export function toolsFromManifest(manifest: readonly ActionTool[]): WireTool[] {
  return manifest.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema,
    strict: true,
  }));
}

// ── §H1.2a rule 3: the cache prefix must be byte-identical ───────────────

/**
 * Throw if a stable block contains something that changes between calls.
 *
 * §H1.2a rule 3: *"The prefix must be byte-identical between calls — no
 * timestamp, no cursor position, no `Date.now()` in the system prompt, or it
 * silently never caches."*
 *
 * ⚠⚠ **"Silently" is the whole problem.** A cache that never hits costs ~10×
 * on every round-trip of a multi-tool turn and looks exactly like a cache that
 * is working: same answers, same latency profile, a bigger bill at the end of
 * the month. There is no error to notice, so the check has to be here, before
 * the request goes out.
 */
const VOLATILE_PATTERNS: readonly { re: RegExp; what: string }[] = [
  { re: /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/, what: "an ISO timestamp" },
  { re: /\b\d{2}:\d{2}:\d{2}\b/, what: "a clock time" },
  { re: /\b1[6-9]\d{11}\b/, what: "an epoch-milliseconds value" },
  { re: /\bpage \d+ of \d+, cursor\b/i, what: "a cursor position" },
];

export function assertCacheable(blocks: readonly TextBlock[]): void {
  for (const b of blocks) {
    if (!b.cache) continue;
    for (const { re, what } of VOLATILE_PATTERNS) {
      const m = re.exec(b.text);
      if (m) {
        throw new Error(
          `A cached prompt block contains ${what} (${JSON.stringify(m[0])}). The prefix must be ` +
            `byte-identical between calls or the prompt cache silently never hits — same answers, ` +
            `same latency, ~10× the input cost. Move it out of the cached block.`,
        );
      }
    }
  }
}

// ── §H1.2b: an unconfigured adapter must say so ──────────────────────────

/**
 * The message to show when a provider cannot run, or `undefined` when it can.
 *
 * §H1.2b: *"An adapter with no key configured must report exactly that. A
 * provider that returns nothing looks identical to a model that had nothing to
 * say — and with six providers that failure mode is five times more likely to
 * be hit."*
 *
 * ⚠ Local providers are exempt (§H1.2): Ollama and LM Studio need no key, and
 * telling a user to configure one is wrong advice, not merely unhelpful.
 */
export function missingKeyReason(provider: ProviderId, hasKey: boolean): string | undefined {
  if (KEYLESS_PROVIDERS.has(provider)) return undefined;
  if (hasKey) return undefined;
  return (
    `No API key is configured for ${LABEL[provider]}. This app ships with no key and never sends one ` +
    `it was not given — add yours in Settings, or switch to Ollama or LM Studio, which run locally and ` +
    `need no key.`
  );
}

const LABEL: Readonly<Record<ProviderId, string>> = Object.freeze({
  anthropic: "Anthropic",
  openai: "OpenAI",
  gemini: "Gemini",
  ollama: "Ollama",
  lmstudio: "LM Studio",
  custom: "the custom endpoint",
});

/** The endpoint a provider should be called on, honouring a configured override. */
export function baseUrlFor(cfg: Pick<AiConfig, "provider" | "baseUrl">): string {
  const override = cfg.baseUrl.trim();
  if (override) return override.replace(/\/+$/, "");
  return DEFAULT_BASE_URL[cfg.provider];
}

/** The model to use, honouring a configured override. */
export function modelFor(cfg: Pick<AiConfig, "provider" | "model">): string {
  return cfg.model.trim() || DEFAULT_MODEL[cfg.provider];
}

/**
 * Everything that must be true before a request can be built.
 *
 * ⚠ Returns reasons rather than throwing: the panel shows them, and §H1.2b's
 * point is that a provider which silently returns nothing is the failure mode
 * to design against.
 */
export function preflight(
  cfg: Pick<AiConfig, "provider" | "baseUrl" | "model" | "enabled">,
  /**
   * ⚠ A BOOLEAN, not the key. §H1.6 gate 5 — TypeScript never holds the value,
   * so presence is all it can reason about, and all it needs to.
   */
  hasKey: boolean,
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!cfg.enabled) reasons.push("The AI Command Center is turned off in Settings.");
  const key = missingKeyReason(cfg.provider, hasKey);
  if (key) reasons.push(key);
  if (cfg.provider === "custom" && !cfg.baseUrl.trim()) {
    reasons.push("The custom provider needs a base URL — it is an OpenAI-compatible endpoint of your choosing.");
  }
  if (!modelFor(cfg)) {
    reasons.push(`No model is set for ${LABEL[cfg.provider]}, and this provider has no default.`);
  }
  return { ok: reasons.length === 0, reasons };
}
