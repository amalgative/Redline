/**
 * Read Out Loud (Web Speech API) & Visual Reading-Order controller.
 *
 * Speaks reading-order blocks sequentially so the active canvas highlight tracks
 * live and optional Document scope advances smoothly across pages.
 */

import { docRegistry } from "../documents/registry";
import { revealOnPage } from "../viewport/revealOnPage";
import { useDocumentsStore } from "../../state/documentsStore";
import { useReadAloudStore, type ReadAloudScope } from "../../state/readAloudStore";
import { buildReadingOrder, type ReadingBlock } from "./readingOrder";

let sessionToken = 0;

function hasSpeechSynthesis(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

/** Extract (and cache) numbered reading-order blocks for `(docId, page)`. */
export async function loadReadingOrderForPage(docId: string, page: number): Promise<ReadingBlock[]> {
  const store = useReadAloudStore.getState();
  const cached = store.blocksByPage[`${docId}:${page}`];
  if (cached) return cached;
  const rt = docRegistry.get(docId);
  if (!rt) return [];
  try {
    const runs = await rt.renderer.getPageTextRuns(page);
    const blocks = buildReadingOrder(runs, page);
    useReadAloudStore.getState().setPageBlocks(docId, page, blocks);
    return blocks;
  } catch {
    return [];
  }
}

export function toggleReadingOrderOverlay(docId?: string | null, page = 0): boolean {
  const store = useReadAloudStore.getState();
  const next = !store.readingOrderVisible;
  store.setReadingOrderVisible(next);
  if (next && docId) {
    void loadReadingOrderForPage(docId, page);
  }
  return next;
}

function speakCurrentBlock(token: number): void {
  if (token !== sessionToken) return;
  const st = useReadAloudStore.getState();
  if (!st.docId || st.status !== "playing") return;
  if (!hasSpeechSynthesis()) {
    st.setError("Read Out Loud is unavailable in this browser.");
    st.setStatus("idle");
    return;
  }

  const blocks = st.getPageBlocks(st.docId, st.page);
  if (st.blockIndex < 0 || st.blockIndex >= blocks.length) {
    if (st.scope === "document") {
      void advanceToNextReadablePage(st.docId, st.page + 1, token);
    } else {
      st.setStatus("idle");
      st.setTarget(st.docId, st.page, -1);
    }
    return;
  }

  const block = blocks[st.blockIndex]!;
  revealOnPage({
    docId: st.docId,
    page: block.page,
    rect: {
      minX: block.rect.x,
      minY: block.rect.y,
      maxX: block.rect.x + block.rect.width,
      maxY: block.rect.y + block.rect.height,
    },
    mode: "center",
  });

  const utt = new SpeechSynthesisUtterance(block.text);
  utt.rate = st.rate;
  if (st.voiceURI) {
    const voice = window.speechSynthesis.getVoices().find((v) => v.voiceURI === st.voiceURI);
    if (voice) utt.voice = voice;
  }

  utt.onend = () => {
    if (token !== sessionToken) return;
    const latest = useReadAloudStore.getState();
    if (latest.status !== "playing") return;
    latest.setTarget(latest.docId, latest.page, latest.blockIndex + 1);
    speakCurrentBlock(token);
  };
  utt.onerror = (ev) => {
    if (token !== sessionToken) return;
    if (ev.error === "interrupted" || ev.error === "canceled") return;
    useReadAloudStore.getState().setError(`Speech error: ${ev.error || "playback failed"}`);
    useReadAloudStore.getState().setStatus("idle");
  };

  window.speechSynthesis.speak(utt);
}

async function advanceToNextReadablePage(docId: string, startPage: number, token: number): Promise<void> {
  const doc = useDocumentsStore.getState().documents.find((d) => d.id === docId);
  const pageCount = doc?.pageCount ?? 0;
  for (let p = startPage; p < pageCount; p++) {
    if (token !== sessionToken) return;
    const blocks = await loadReadingOrderForPage(docId, p);
    if (token !== sessionToken) return;
    if (blocks.length > 0) {
      useDocumentsStore.getState().setCurrentPage(docId, p);
      useReadAloudStore.getState().setTarget(docId, p, 0);
      speakCurrentBlock(token);
      return;
    }
  }
  if (token === sessionToken) {
    const store = useReadAloudStore.getState();
    store.setStatus("idle");
    store.setTarget(docId, Math.max(0, startPage - 1), -1);
  }
}

export async function startReadAloud(
  docId: string,
  page: number,
  scope: ReadAloudScope = useReadAloudStore.getState().scope,
): Promise<void> {
  sessionToken++;
  const token = sessionToken;
  if (hasSpeechSynthesis()) {
    window.speechSynthesis.cancel();
  }

  const store = useReadAloudStore.getState();
  store.setError(null);
  store.setOpen(true);
  store.setScope(scope);

  if (!hasSpeechSynthesis()) {
    store.setError("Read Out Loud requires Web Speech API support, which is unavailable here.");
    store.setStatus("idle");
    return;
  }

  let blocks = await loadReadingOrderForPage(docId, page);
  if (token !== sessionToken) return;

  if (blocks.length === 0) {
    if (scope === "document") {
      store.setStatus("playing");
      await advanceToNextReadablePage(docId, page + 1, token);
      if (useReadAloudStore.getState().status !== "idle") return;
    }
    store.setError("No readable text found on this page.");
    store.setStatus("idle");
    store.setTarget(docId, page, -1);
    return;
  }

  store.setTarget(docId, page, 0);
  store.setStatus("playing");
  speakCurrentBlock(token);
}

export function pauseOrResumeReadAloud(): void {
  const st = useReadAloudStore.getState();
  if (!st.docId) return;
  if (st.status === "idle") {
    void startReadAloud(st.docId, st.page, st.scope);
    return;
  }
  if (!hasSpeechSynthesis()) return;
  if (st.status === "playing") {
    sessionToken++;
    window.speechSynthesis.cancel();
    st.setStatus("paused");
  } else if (st.status === "paused") {
    sessionToken++;
    const token = sessionToken;
    st.setStatus("playing");
    speakCurrentBlock(token);
  }
}

export function stopReadAloud(closeBar = false): void {
  sessionToken++;
  if (hasSpeechSynthesis()) {
    window.speechSynthesis.cancel();
  }
  const st = useReadAloudStore.getState();
  st.setStatus("idle");
  st.setTarget(st.docId, st.page, -1);
  if (closeBar) st.setOpen(false);
}

export function stepReadAloud(delta: -1 | 1): void {
  const st = useReadAloudStore.getState();
  if (!st.docId) return;
  const blocks = st.getPageBlocks(st.docId, st.page);
  if (blocks.length === 0) return;

  const baseIdx = st.blockIndex < 0 ? 0 : st.blockIndex + delta;
  const clamped = Math.max(0, Math.min(blocks.length - 1, baseIdx));
  const wasPlaying = st.status === "playing";
  sessionToken++;
  if (hasSpeechSynthesis()) window.speechSynthesis.cancel();
  st.setTarget(st.docId, st.page, clamped);
  if (wasPlaying) {
    const token = sessionToken;
    speakCurrentBlock(token);
  }
}

export function setReadAloudRate(rate: number): void {
  const st = useReadAloudStore.getState();
  st.setRate(rate);
  if (st.status === "playing") {
    sessionToken++;
    if (hasSpeechSynthesis()) window.speechSynthesis.cancel();
    speakCurrentBlock(sessionToken);
  }
}

export function setReadAloudVoice(voiceURI: string): void {
  const st = useReadAloudStore.getState();
  st.setVoiceURI(voiceURI);
  if (st.status === "playing") {
    sessionToken++;
    if (hasSpeechSynthesis()) window.speechSynthesis.cancel();
    speakCurrentBlock(sessionToken);
  }
}

export function setReadAloudScope(scope: ReadAloudScope): void {
  useReadAloudStore.getState().setScope(scope);
}
