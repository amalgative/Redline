export type ContextMeterLevel = "ok" | "warn" | "high";

export interface PromptTokenEstimate {
  textChars: number;
  textTokens: number;
  imageCount: number;
  imageTokens: number;
  totalTokens: number;
  level: ContextMeterLevel;
  label: string;
  warning?: string;
}

const CHARS_PER_TOKEN = 4;
const TOKENS_PER_IMAGE = 1000;

/**
 * Fast, offline token estimate for the AI composer footer (`~1.4k tok · 1 img`).
 * Flags smaller context windows earlier when using local providers (Ollama / LM Studio).
 */
export function estimatePromptTokens(opts: {
  draftText: string;
  contextText?: string;
  historyText?: string;
  imageCount?: number;
  isLocalModel?: boolean;
}): PromptTokenEstimate {
  const textChars =
    opts.draftText.length +
    (opts.contextText?.length ?? 0) +
    (opts.historyText?.length ?? 0);
  const textTokens = Math.ceil(textChars / CHARS_PER_TOKEN);
  const imageCount = Math.max(0, opts.imageCount ?? 0);
  const imageTokens = imageCount * TOKENS_PER_IMAGE;
  const totalTokens = textTokens + imageTokens;

  const warnThreshold = opts.isLocalModel ? 6000 : 24000;
  const highThreshold = opts.isLocalModel ? 12000 : 64000;

  let level: ContextMeterLevel = "ok";
  let warning: string | undefined;
  if (totalTokens >= highThreshold) {
    level = "high";
    warning = opts.isLocalModel
      ? "Large payload for a local model — consider lowering context scope or removing images."
      : "Very large prompt payload — response may be slower or more costly.";
  } else if (totalTokens >= warnThreshold) {
    level = "warn";
    warning = opts.isLocalModel
      ? "Approaching typical local model context window."
      : "Moderately large prompt context.";
  }

  const tokStr =
    totalTokens >= 1000 ? `${(totalTokens / 1000).toFixed(1)}k` : String(totalTokens);
  const label =
    imageCount > 0
      ? `~${tokStr} tok · ${imageCount} img`
      : `~${tokStr} tok`;

  return {
    textChars,
    textTokens,
    imageCount,
    imageTokens,
    totalTokens,
    level,
    label,
    ...(warning ? { warning } : {}),
  };
}
