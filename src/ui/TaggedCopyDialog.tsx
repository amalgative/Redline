import { useEffect, useRef, useState } from "react";
import { defaultSheetDescription, describeTagRefusal, readTagFacts, saveTaggedCopy, type TagFacts, type TaggedCopy } from "../engine/a11y/tagDocument";
import type { StreamRect } from "../engine/a11y/segmentPageStream";
import { DESCRIPTION_IS_YOURS, FIGURE_COST, STREAM_ORDER_NOTE, describeTaggedCopy, someOf } from "../engine/a11y/tagText";
import { useModalEscape } from "./useModalEscape";

/**
 * Document ▸ Save a Tagged Copy… — `spec.md` §34.6, Phase 1.
 *
 * READING → the FORM (language, title, a description per sheet) → TAGGING → DONE with
 * what was written and what was not, or REFUSED with the reason in words.
 *
 * ⚠⚠ **It writes nothing itself and never changes the open document**: Save hands the
 * bytes to the caller, which asks where (§58.1's Save a Copy as PDF/A, same rule).
 * ⚠⚠ **Every refusal that does not depend on what is typed is found BEFORE the form is
 * shown** — a user must not write forty sheet descriptions and then be told the document
 * was already tagged.
 * ⛔ **Nothing is pre-chosen that the user did not see chosen.** The language starts
 * EMPTY; this computer's language is offered as a button, because a German set tagged
 * `en-US` by pressing Enter is read aloud in the wrong voice. The title starts as the
 * document's own, or the file name — and SAYS which.
 */

interface Props {
  open: boolean;
  documentName: string;
  /** The document as Save would write it now — markups included. */
  bake: () => Promise<Uint8Array>;
  /** Each page's label as the Pages panel shows it (the sheet number), in order. */
  pageLabels: () => string[];
  /** This computer's language, OFFERED — never applied without a click. */
  appLanguage: string;
  /** Phase 3: user-picked title-block rectangle on canonical sheet coordinates. */
  titleBlockRect?: StreamRect | null;
  onPickTitleBlock?: () => void;
  onClearTitleBlock?: () => void;
  readTitleBlockTexts?: (rect: StreamRect) => Promise<string[]>;
  onSave: (bytes: Uint8Array, suggestedName: string) => void;
  onClose: () => void;
}

type Phase =
  | { kind: "reading" }
  | { kind: "form"; input: Uint8Array; facts: TagFacts; labels: string[] }
  | { kind: "tagging"; input: Uint8Array; facts: TagFacts; labels: string[] }
  | { kind: "done"; copy: TaggedCopy; labels: string[] }
  | { kind: "refused"; why: string }
  | { kind: "error"; message: string };

const exact = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

export function TaggedCopyDialog({
  open,
  documentName,
  bake,
  pageLabels,
  appLanguage,
  titleBlockRect,
  onPickTitleBlock,
  onClearTitleBlock,
  readTitleBlockTexts,
  onSave,
  onClose,
}: Props) {
  const [phase, setPhase] = useState<Phase>({ kind: "reading" });
  const [lang, setLang] = useState("");
  const [title, setTitle] = useState("");
  const [titleIsFileName, setTitleIsFileName] = useState(false);
  const [descriptions, setDescriptions] = useState<Record<number, string>>({});
  const [exposeTextRuns, setExposeTextRuns] = useState(true);
  const [titleBlockSample, setTitleBlockSample] = useState<string>("");
  const started = useRef(false);
  const stem = documentName.replace(/\.pdf$/i, "");

  useEffect(() => {
    if (!open || !titleBlockRect || !readTitleBlockTexts) {
      setTitleBlockSample("");
      return;
    }
    let cancelled = false;
    void readTitleBlockTexts(titleBlockRect).then((texts) => {
      if (cancelled) return;
      const sample = texts.find((t) => t.trim())?.trim() ?? "";
      setTitleBlockSample(sample);
    }).catch(() => {
      if (!cancelled) setTitleBlockSample("");
    });
    return () => { cancelled = true; };
  }, [open, titleBlockRect, readTitleBlockTexts]);

  // ⚠ Started on the open TRANSITION only (PreflightDialog's rule).
  useEffect(() => {
    if (!open) {
      started.current = false;
      return;
    }
    if (started.current) return;
    started.current = true;
    setPhase({ kind: "reading" });
    setLang("");
    setDescriptions({});
    void (async () => {
      try {
        const input = await bake();
        const shown = pageLabels();
        const read = await readTagFacts(exact(input), shown);
        if (!read.ok) return setPhase({ kind: "refused", why: describeTagRefusal(read.refusal) });
        /* ⚠ A label list that does not match the file is not used at all: half a list
           would title sheet 12 with sheet 11's number. */
        const labels = shown.length === read.facts.pages ? shown : Array.from({ length: read.facts.pages }, (_, i) => `page ${i + 1}`);
        setTitle(read.facts.title ?? stem);
        setTitleIsFileName(!read.facts.title);
        setPhase({ kind: "form", input, facts: read.facts, labels });
      } catch (e) {
        setPhase({ kind: "error", message: e instanceof Error ? e.message : String(e) });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const busy = phase.kind === "reading" || phase.kind === "tagging";
  useModalEscape(open && !busy, onClose);

  if (!open) return null;

  const tag = async () => {
    if (phase.kind !== "form") return;
    const { input, facts, labels } = phase;
    setPhase({ kind: "tagging", input, facts, labels });
    try {
      const titleBlockTexts =
        titleBlockRect && readTitleBlockTexts ? await readTitleBlockTexts(titleBlockRect) : undefined;
      const r = await saveTaggedCopy(exact(input), {
        lang,
        title,
        pageLabels: labels,
        sheetDescriptions: labels.map((_, i) => descriptions[i] ?? ""),
        exposeTextRuns: exposeTextRuns || Boolean(titleBlockRect),
        ...(titleBlockRect ? { titleBlockRect, titleBlockTexts } : {}),
      });
      if (r.ok) setPhase({ kind: "done", copy: r.copy, labels });
      else setPhase({ kind: "refused", why: describeTagRefusal(r.refusal) });
    } catch (e) {
      setPhase({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    }
  };

  const form = phase.kind === "form" || phase.kind === "tagging" ? phase : null;
  const undescribed = form ? form.labels.filter((_, i) => !(descriptions[i] ?? "").trim()).length : 0;

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal pdfa-dialog" role="dialog" aria-modal="true" aria-label="Save a Tagged Copy" data-tagcopy-dialog onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>Save a Tagged Copy</strong>
          <span className="hint">{documentName}</span>
        </header>
        <div className="modal-body">
          <p className="hint">
            Writes a copy of <strong>{documentName}</strong> with accessibility tags: each sheet becomes a figure
            with a description, and markups, links and form fields join the reading structure. The open document
            is not changed.
          </p>

          {phase.kind === "reading" && <p className="hint" data-tagcopy-state="reading">Reading the document…</p>}

          {form && (
            <div data-tagcopy-state={phase.kind}>
              <label className="frow">
                <span>Document language</span>
                <input
                  value={lang}
                  disabled={busy}
                  placeholder="e.g. en-US, de, fr-CA"
                  aria-label="Document language"
                  onChange={(e) => setLang(e.target.value)}
                />
              </label>
              <p className="hint">
                A screen reader picks its voice from this, so it is the language the DRAWINGS are written in. It is
                never guessed.{" "}
                {appLanguage && lang.trim() !== appLanguage && (
                  <button type="button" className="tool" data-tagcopy-uselang disabled={busy} onClick={() => setLang(appLanguage)}>
                    Use {appLanguage}
                  </button>
                )}
              </p>

              <label className="frow">
                <span>Title</span>
                <input
                  value={title}
                  disabled={busy}
                  aria-label="Title"
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setTitleIsFileName(false);
                  }}
                />
              </label>
              <p className="hint" data-tagcopy-titlenote>
                {titleIsFileName
                  ? "This is the FILE NAME — the document has no title of its own. Change it if the set is called something else."
                  : "Announced instead of the file name."}
              </p>

              <p className="hint" data-tagcopy-yours>
                <strong>Sheet descriptions</strong> — {DESCRIPTION_IS_YOURS}
              </p>
              <div className="opt-list" data-tagcopy-sheets>
                {form.labels.map((label, i) => (
                  <label className="frow" key={i}>
                    <span>{label}</span>
                    <input
                      value={descriptions[i] ?? ""}
                      disabled={busy}
                      placeholder={defaultSheetDescription(label)}
                      aria-label={`Description of sheet ${label}`}
                      onChange={(e) => setDescriptions((d) => ({ ...d, [i]: e.target.value }))}
                    />
                  </label>
                ))}
              </div>
              <p className="hint" data-tagcopy-undescribed>
                {undescribed === 0
                  ? "Every sheet has a description."
                  : `${undescribed} of ${form.labels.length} ${form.labels.length === 1 ? "sheet" : "sheets"} will say only “Drawing sheet” and its number.`}
              </p>

              {form.facts.unlabelledWidgets.length > 0 && (
                <p className="hint warn" data-tagcopy-widgets>
                  {form.facts.unlabelledWidgets.length} form {form.facts.unlabelledWidgets.length === 1 ? "field has" : "fields have"} no label (
                  {someOf(form.facts.unlabelledWidgets)}). The copy will be written, but it will not be marked as PDF/UA until they
                  are labelled in Document ▸ Accessibility… — a label is never made up from a field's name.
                </p>
              )}

              <label className="frow">
                <span>Expose sheet text</span>
                <label className="pnl-check">
                  <input
                    type="checkbox"
                    checked={exposeTextRuns || Boolean(titleBlockRect)}
                    disabled={busy || Boolean(titleBlockRect)}
                    onChange={(e) => setExposeTextRuns(e.target.checked)}
                  />
                  <span>Tag text objects as paragraphs (/P) in content-stream order</span>
                </label>
              </label>

              {onPickTitleBlock && (
                <div className="frow">
                  <span>Title block region</span>
                  <div className="pnl-toolbar">
                    <button
                      type="button"
                      className="tool"
                      disabled={busy}
                      onClick={onPickTitleBlock}
                      title="Drag a rectangle on the drawing around its title block"
                    >
                      {titleBlockRect ? "Re-pick on Sheet…" : "Pick on Sheet…"}
                    </button>
                    {titleBlockRect && onClearTitleBlock && (
                      <button type="button" className="tool" disabled={busy} onClick={onClearTitleBlock}>
                        Clear
                      </button>
                    )}
                    {titleBlockRect && (
                      <span className="hint">
                        {`${Math.round(titleBlockRect.maxX - titleBlockRect.minX)}×${Math.round(titleBlockRect.maxY - titleBlockRect.minY)} pt`}
                        {titleBlockSample ? ` · “${titleBlockSample.slice(0, 40)}${titleBlockSample.length > 40 ? "…" : ""}”` : ""}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* ⚠⚠ THE HONEST HALF, before anything is written: what tagging does and does not do. */}
              <p className="hint" data-tagcopy-limits>
                ⚠ {exposeTextRuns || titleBlockRect ? STREAM_ORDER_NOTE : `${FIGURE_COST} Headings, reading order and tables are not generated: they say what a document MEANS, and a guessed one is read aloud as fact.`}
              </p>
              {phase.kind === "tagging" && <p className="hint">Tagging…</p>}
            </div>
          )}

          {phase.kind === "done" && (
            <div data-tagcopy-state="done">
              <ul className="pdfa-report" data-tagcopy-report>
                {describeTaggedCopy(phase.copy, phase.labels).map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            </div>
          )}

          {phase.kind === "refused" && (
            <div data-tagcopy-state="refused">
              <p>The copy was not made.</p>
              <p className="hint warn" data-tagcopy-refusal>
                {phase.why}
              </p>
            </div>
          )}

          {phase.kind === "error" && (
            <p className="error" data-tagcopy-state="error">
              The copy could not be made: {phase.message}
            </p>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button type="button" className="tool" onClick={onClose} disabled={busy}>
            {phase.kind === "done" || phase.kind === "refused" ? "Close" : "Cancel"}
          </button>
          {form && (
            <button
              type="button"
              className="btn"
              data-tagcopy-go
              disabled={busy || !lang.trim() || !title.trim()}
              title={!lang.trim() ? "Choose the document's language first" : !title.trim() ? "Give the document a title first" : undefined}
              onClick={() => void tag()}
            >
              Tag
            </button>
          )}
          {phase.kind === "done" && (
            <button type="button" className="btn" onClick={() => onSave(phase.copy.bytes, `${stem} (tagged).pdf`)}>
              Save…
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
