/**
 * Offline local-model (Ollama / LM Studio) reliability & discovery helpers (`Track G4`).
 */

export const LOCAL_MODEL_DEFAULTS = {
  maxContextChars: 16_000,
  maxRetries: 2,
  baseRetryDelayMs: 600,
  coldStartTimeoutMs: 120_000,
} as const;

export function trimContextForLocalModel(
  text: string,
  maxChars: number = LOCAL_MODEL_DEFAULTS.maxContextChars,
): string {
  if (text.length <= maxChars) return text;
  const keepHead = Math.floor(maxChars * 0.7);
  const keepTail = Math.max(0, maxChars - keepHead - 40);
  return `${text.slice(0, keepHead)}\n…[trimmed for local model context]…\n${text.slice(text.length - keepTail)}`;
}

export function isRetryableLocalError(status: number, message: string): boolean {
  if (status === 408 || status === 429 || status === 502 || status === 503 || status === 504) return true;
  if (status === 0 && /timeout|network|fetch|reset|loading/i.test(message)) return true;
  return /model.*loading|cold start|temporarily unavailable/i.test(message);
}

export function computeLocalRetryDelayMs(attempt: number): number {
  const clamped = Math.max(0, Math.min(4, attempt));
  return LOCAL_MODEL_DEFAULTS.baseRetryDelayMs * 2 ** clamped;
}

export function parseOllamaTagsResponse(json: unknown): string[] {
  if (!json || typeof json !== "object") return [];
  const models = (json as { models?: unknown }).models;
  if (!Array.isArray(models)) return [];
  const out: string[] = [];
  for (const m of models) {
    if (m && typeof m === "object") {
      const name = (m as { name?: unknown; model?: unknown }).name ?? (m as { model?: unknown }).model;
      if (typeof name === "string" && name.trim()) out.push(name.trim());
    }
  }
  return out;
}

export function parseLmStudioModelsResponse(json: unknown): string[] {
  if (!json || typeof json !== "object") return [];
  const data = (json as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];
  const out: string[] = [];
  for (const m of data) {
    if (m && typeof m === "object") {
      const id = (m as { id?: unknown }).id;
      if (typeof id === "string" && id.trim()) out.push(id.trim());
    }
  }
  return out;
}

export async function probeLocalModels(
  provider: "ollama" | "lmstudio",
  baseUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; models: string[]; error?: string }> {
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  if (!cleanBase) return { ok: false, models: [], error: "No base URL configured." };
  const url = provider === "ollama" ? `${cleanBase}/api/tags` : `${cleanBase}/v1/models`;
  try {
    const res = await fetchFn(url, { method: "GET" });
    if (!res.ok) return { ok: false, models: [], error: `HTTP ${res.status} from ${provider}` };
    const json = await res.json();
    const models = provider === "ollama" ? parseOllamaTagsResponse(json) : parseLmStudioModelsResponse(json);
    return { ok: true, models };
  } catch (e) {
    return {
      ok: false,
      models: [],
      error: e instanceof Error ? e.message : `Unable to reach ${provider} at ${cleanBase}`,
    };
  }
}
