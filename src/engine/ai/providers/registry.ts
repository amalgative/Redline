import { ADAPTER_FOR, type AdapterId, type ProviderId } from "../gateway";
import type { ProviderAdapter } from "./adapter";
import { anthropicAdapter } from "./anthropic";
import { openaiAdapter } from "./openai";
import { geminiAdapter } from "./gemini";

/**
 * Six providers, three adapters (`spec_hard.md` §H1.2b).
 *
 * ⚠ `ADAPTER_FOR` in `gateway.ts` is the mapping, and it stays there because it
 * is configuration; this file is the lookup, and it exists so `tauriHost.ts`
 * never names a provider. A `switch` at the call site would be a fourth place
 * that has to know about Gemini.
 */
const ADAPTERS: Readonly<Record<AdapterId, ProviderAdapter>> = Object.freeze({
  anthropic: anthropicAdapter,
  openai: openaiAdapter,
  gemini: geminiAdapter,
});

export function adapterFor(provider: ProviderId): ProviderAdapter {
  return ADAPTERS[ADAPTER_FOR[provider]];
}

/** Every adapter, for the conformance suite to iterate. */
export function allAdapters(): ProviderAdapter[] {
  return [anthropicAdapter, openaiAdapter, geminiAdapter];
}

/**
 * ⚠⚠ **Gemini matches a tool result to its call BY NAME** — it issues no call
 * id at all. `agent.ts` echoes `call.id` verbatim into the tool result, so the
 * invariant that keeps the round trip working is that **an adapter's parsed
 * `id` must be whatever its own wire format needs echoed back**: the real id
 * for Anthropic and OpenAI, and the function NAME for Gemini.
 *
 * ⚠ This was briefly a helper, `toolResultIdFor(adapter, call)`, re-deriving
 * the name for Gemini. It was **decoration**: `agent.ts` never called it, so it
 * changed nothing, and — worse — a mutation test proved it actively HID the
 * bug, because the test used the helper and the helper recomputed the right
 * answer from `name` whatever `parseResponse` had put in `id`. The invariant is
 * now asserted directly on `parseResponse` in the conformance suite, where it
 * can fail.
 */
