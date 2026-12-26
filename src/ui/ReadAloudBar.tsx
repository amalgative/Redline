import { useEffect, useState } from "react";
import {
  loadReadingOrderForPage,
  pauseOrResumeReadAloud,
  setReadAloudRate,
  setReadAloudScope,
  setReadAloudVoice,
  startReadAloud,
  stepReadAloud,
  stopReadAloud,
  toggleReadingOrderOverlay,
} from "../engine/a11y/speechController";
import { useDocumentsStore } from "../state/documentsStore";
import { useReadAloudStore } from "../state/readAloudStore";
import { useT } from "./useT";

const RATES = [0.75, 1, 1.25, 1.5, 2] as const;

/**
 * Accessible Read Out Loud speech control toolbar docked above the status bar.
 */
export function ReadAloudBar() {
  const t = useT();
  const st = useReadAloudStore();
  const activeDoc = useDocumentsStore((s) => s.documents.find((d) => d.id === s.activeDocId) ?? null);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [liveStatus, setLiveStatus] = useState("");

  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const sync = () => {
      try {
        setVoices(window.speechSynthesis.getVoices());
      } catch {
        setVoices([]);
      }
    };
    sync();
    window.speechSynthesis.addEventListener?.("voiceschanged", sync);
    return () => window.speechSynthesis.removeEventListener?.("voiceschanged", sync);
  }, []);

  // Stop active reading if its document is closed.
  useEffect(() => {
    if (st.docId && !useDocumentsStore.getState().documents.some((d) => d.id === st.docId)) {
      stopReadAloud(true);
    }
  }, [st.docId, activeDoc]);

  if (!st.open) return null;

  const targetDocId = st.docId ?? activeDoc?.id ?? null;
  const targetPage = st.docId ? st.page : (activeDoc?.currentPage ?? 0);
  const blocks = targetDocId ? st.getPageBlocks(targetDocId, targetPage) : [];
  const blockLabel =
    st.status !== "idle" && blocks.length > 0 && st.blockIndex >= 0
      ? t("raloud.blockOf", { idx: st.blockIndex + 1, total: blocks.length, page: targetPage + 1 })
      : blocks.length > 0
        ? t("raloud.blocksCount", { total: blocks.length, page: targetPage + 1 })
        : `p.${targetPage + 1}`;

  return (
    <>
      <div className="read-aloud-bar" role="toolbar" aria-label={t("raloud.title")}>
        <span className="read-aloud-title">{t("raloud.title")}</span>
        <div role="group" aria-label={t("raloud.playback")} className="read-aloud-group">
          <button
            type="button"
            className="tool"
            disabled={!targetDocId}
            aria-label={t("raloud.prevLabel")}
            title={t("raloud.prevLabel")}
            onClick={() => {
              stepReadAloud(-1);
              setLiveStatus(t("raloud.prevLabel"));
            }}
          >
            {t("raloud.prev")}
          </button>
          <button
            type="button"
            className={`tool${st.status === "playing" ? " sel" : ""}`}
            disabled={!targetDocId}
            onClick={() => {
              if (st.status === "idle" && targetDocId) {
                void startReadAloud(targetDocId, targetPage, st.scope);
                setLiveStatus("Reading started");
              } else {
                pauseOrResumeReadAloud();
                setLiveStatus(st.status === "playing" ? "Paused" : "Resumed");
              }
            }}
          >
            {st.status === "playing" ? t("raloud.pause") : st.status === "paused" ? t("raloud.resume") : t("raloud.play")}
          </button>
          <button
            type="button"
            className="tool"
            disabled={st.status === "idle"}
            onClick={() => {
              stopReadAloud(false);
              setLiveStatus("Stopped reading");
            }}
          >
            {t("raloud.stop")}
          </button>
          <button
            type="button"
            className="tool"
            disabled={!targetDocId}
            aria-label={t("raloud.nextLabel")}
            title={t("raloud.nextLabel")}
            onClick={() => {
              stepReadAloud(1);
              setLiveStatus(t("raloud.nextLabel"));
            }}
          >
            {t("raloud.next")}
          </button>
        </div>

        <span role="separator" aria-orientation="vertical" className="read-aloud-sep" />

        <div role="group" aria-label={t("raloud.scope")} className="read-aloud-group">
          <button
            type="button"
            className={`tool${st.scope === "page" ? " sel" : ""}`}
            aria-pressed={st.scope === "page"}
            onClick={() => {
              setReadAloudScope("page");
              setLiveStatus("Scope set to current page");
            }}
          >
            {t("raloud.thisPage")}
          </button>
          <button
            type="button"
            className={`tool${st.scope === "document" ? " sel" : ""}`}
            aria-pressed={st.scope === "document"}
            onClick={() => {
              setReadAloudScope("document");
              setLiveStatus("Scope set to full document");
            }}
          >
            {t("raloud.toEnd")}
          </button>
        </div>

        <span role="separator" aria-orientation="vertical" className="read-aloud-sep" />

        <label className="read-aloud-field">
          <span>{t("raloud.speed")}</span>
          <select
            aria-label={t("raloud.speedLabel")}
            value={st.rate}
            onChange={(e) => setReadAloudRate(Number(e.target.value))}
          >
            {RATES.map((r) => (
              <option key={r} value={r}>
                {r}×
              </option>
            ))}
          </select>
        </label>

        {voices.length > 0 && (
          <label className="read-aloud-field">
            <span>{t("raloud.voice")}</span>
            <select
              aria-label={t("raloud.voiceLabel")}
              value={st.voiceURI}
              onChange={(e) => setReadAloudVoice(e.target.value)}
              style={{ maxWidth: 160 }}
            >
              <option value="">{t("raloud.defaultVoice")}</option>
              {voices.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
          </label>
        )}

        <button
          type="button"
          className={`tool${st.readingOrderVisible ? " sel" : ""}`}
          aria-pressed={st.readingOrderVisible}
          onClick={() => {
            const next = toggleReadingOrderOverlay(targetDocId, targetPage);
            setLiveStatus(next ? "Reading order overlay shown" : "Reading order overlay hidden");
          }}
        >
          {t("raloud.readingOrder")}
        </button>

        {st.readingOrderVisible && targetDocId && blocks.length > 1 && (
          <div role="group" aria-label={t("raloud.orderAdj")} className="read-aloud-group">
            <button
              type="button"
              className="tool"
              aria-label={t("raloud.moveUp")}
              title={t("raloud.moveUp")}
              disabled={(st.blockIndex >= 0 ? st.blockIndex : 0) <= 0}
              onClick={() => {
                const idx = st.blockIndex >= 0 ? st.blockIndex : 0;
                if (idx <= 0) return;
                st.reorderPageBlock(targetDocId, targetPage, idx, idx - 1);
                setLiveStatus(`Moved reading block ${idx + 1} up to ${idx}`);
              }}
            >
              ↑
            </button>
            <button
              type="button"
              className="tool"
              aria-label={t("raloud.moveDown")}
              title={t("raloud.moveDown")}
              disabled={(st.blockIndex >= 0 ? st.blockIndex : 0) >= blocks.length - 1}
              onClick={() => {
                const idx = st.blockIndex >= 0 ? st.blockIndex : 0;
                if (idx >= blocks.length - 1) return;
                st.reorderPageBlock(targetDocId, targetPage, idx, idx + 1);
                setLiveStatus(`Moved reading block ${idx + 1} down to ${idx + 2}`);
              }}
            >
              ↓
            </button>
            <button
              type="button"
              className="tool"
              aria-label={t("raloud.resetLabel")}
              title={t("raloud.resetLabel")}
              disabled={!st.customOrderPages[`${targetDocId}:${targetPage}`]}
              onClick={() => {
                st.resetPageOrder(targetDocId, targetPage);
                void loadReadingOrderForPage(targetDocId, targetPage);
                setLiveStatus("Reading order reset to automatic layout");
              }}
            >
              {t("raloud.reset")}
            </button>
          </div>
        )}

        <span className="read-aloud-meta">{blockLabel}</span>
        {st.error && <span className="read-aloud-err">{st.error}</span>}
        <button
          type="button"
          className="tool"
          aria-label={t("raloud.close")}
          title={t("raloud.close")}
          style={{ marginLeft: "auto" }}
          onClick={() => stopReadAloud(true)}
        >
          ×
        </button>
      </div>
      <span role="status" className="sr-only">
        {liveStatus}
      </span>
    </>
  );
}
