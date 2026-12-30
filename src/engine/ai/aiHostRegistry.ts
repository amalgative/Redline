import type { ChatRequest, ChatResponse, ProviderId } from "./gateway";
import type { ConfirmFn } from "./agent";

/**
 * Where a request is going.
 *
 * No API key travels through this struct — the key lives in `secrets.json`
 * and is read in Rust.
 */
export interface AiSendContext {
  provider: ProviderId;
  /** The resolved endpoint, honouring any configured override. */
  baseUrl: string;
  /** Called with the assistant text accumulated SO FAR, as the stream arrives. */
  onText?: (soFar: string) => void;
  /** Optional abort signal triggered immediately when the user clicks Stop. */
  abortSignal?: AbortSignal;
}

/** One provider round-trip. The host owns the transport; this layer owns the shape. */
export type ChatSend = (
  req: ChatRequest,
  ctx: AiSendContext,
) => Promise<ChatResponse>;

export interface AiHost {
  send: ChatSend;
  /** Why this host cannot serve a provider, or `null` if it can. */
  unsupportedReason?: (provider: ProviderId) => string | null;
  /** Shows the resolved params, never the model's prose. */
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
