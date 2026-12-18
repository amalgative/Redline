import { useEffect, useRef, useState } from "react";
import { startReadAloud, toggleReadingOrderOverlay } from "../engine/a11y/speechController";
import { useDocumentsStore } from "../state/documentsStore";
import { useReadAloudStore } from "../state/readAloudStore";
import { useModalEscape } from "./useModalEscape";
import {
  authorA11yMetadata,
  describeA11yWrite,
  readA11yFields,
  type A11yFieldState,
} from "../engine/a11y/authorMetadata";

/**
 * `spec.md` §34 — **the accessibility facts a user can supply, and nowhere to invent
 * any.**
 *
 * §34.1 measured that no document this app opens carries structure. This dialog asks for
 * the things that genuinely help a screen reader and that only a person can know — the
 * document's language, its title, and a label for each form field — and writes them into
 * the OPEN document. Structure tags are §34.6's job, in Document ▸ Save a Tagged Copy…,
 * which writes a NEW file and reads the field labels typed here.
 *
 * ⚠⚠ **It says what it does NOT do, on screen.** A dialog called "Accessibility" that
 * quietly did less than its name suggests would leave a user believing a drawing had been
 * made accessible. The note is not decoration — it is the honest half, the same way
 * Preflight's skipped rules are.
 * ⚠ No field label is ever pre-filled from a field's internal name (`Text1`, `f_04`): a
 * guess here is read aloud to a blind user as fact.
 */

interface Props {
  open: boolean;
  documentName: string;
  bytes: ArrayBuffer | null;
  /** Given the new bytes to swap into the open document. */
  onApply: (bytes: Uint8Array, message: string) => void;
  onClose: () => void;
}

export function AccessibilityDialog({ open, documentName, bytes, onApply, onClose }: Props) {
  const [lang, setLang] = useState("");
  const [title, setTitle] = useState("");
  const [fields, setFields] = useState<A11yFieldState[]>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const readingOrderVisible = useReadAloudStore((s) => s.readingOrderVisible);
  const activeDoc = useDocumentsStore((s) => s.documents.find((d) => d.id === s.activeDocId) ?? null);

  // ⚠ On the open TRANSITION, not on `bytes` — the buffer identity changes on unrelated
  // renders, and an effect depending on it that also calls setState loops the component.
  // (PreflightDialog and OptimizeDialog record the same trap.)
  const started = useRef(false);
  useEffect(() => {
    if (!open) {
      started.current = false;
      return;
    }
    if (started.current) return;
    started.current = true;
    setError(null);
    setBusy(false);
    if (!bytes) return;
    void (async () => {
      try {
        const found = await readA11yFields(bytes.slice(0));
        setFields(found);
        /* ⚠ Pre-filled from the EXISTING /TU only. A field with no label starts empty. */
        setLabels(Object.fromEntries(found.map((f) => [f.name, f.label ?? ""])));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
  }, [open, bytes]);

  useModalEscape(open && !busy, onClose);

  if (!open) return null;

  const apply = async () => {
    if (!bytes) return;
    setBusy(true);
    setError(null);
    try {
      const r = await authorA11yMetadata(bytes.slice(0), {
        lang,
        title,
        fields: fields.map((f) => ({ name: f.name, label: labels[f.name] ?? "" })),
      });
      onApply(r.bytes, describeA11yWrite(r));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Accessibility" data-a11y-dialog onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>Accessibility</strong>
          <span className="hint">{documentName}</span>
        </header>
        <div className="modal-body">
          <label className="frow">
            <span>Document language</span>
            <input
              value={lang}
              autoFocus
              disabled={busy}
              placeholder="en-US"
              aria-label="Document language"
              onChange={(e) => setLang(e.target.value)}
            />
          </label>
          <p className="hint">
            A screen reader chooses a voice and a pronunciation from this. Without it, it guesses.
          </p>

          <label className="frow">
            <span>Title</span>
            <input
              value={title}
              disabled={busy}
              aria-label="Title"
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <p className="hint">
            Announced instead of the filename. Setting a title also sets the flag that makes a
            reader say it.
          </p>

          {fields.length > 0 && (
            <>
              <div className="pnl-toolbar" style={{ justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <span>
                  <strong>Form field labels</strong> — what a reader speaks for each field. Leave one
                  empty to remove its label.
                </span>
                <button
                  type="button"
                  className="tool"
                  disabled={busy || fields.every((f) => (labels[f.name] ?? "").trim().length > 0)}
                  onClick={() => {
                    const next = { ...labels };
                    for (const f of fields) {
                      if (!(next[f.name] ?? "").trim()) {
                        next[f.name] = f.name.replace(/[_-]+/g, " ").trim() || f.name;
                      }
                    }
                    setLabels(next);
                  }}
                >
                  Fill Empty from Field Names
                </button>
              </div>
              <div className="opt-list" data-a11y-fields>
                {fields.map((f) => (
                  <label className="frow" key={f.name}>
                    <span>
                      {f.name} <span className="hint">page {f.page}</span>
                    </span>
                    <input
                      value={labels[f.name] ?? ""}
                      disabled={busy}
                      aria-label={`Label for ${f.name}`}
                      onChange={(e) => setLabels({ ...labels, [f.name]: e.target.value })}
                    />
                  </label>
                ))}
              </div>
            </>
          )}

          {/*
            ⚠⚠ THE HONEST HALF: this writes facts, it does not tag a document, and it does not
            claim conformance. Tagging is the next item on the menu and writes a separate file.
            Document ▸ Preflight's PDF/UA-1 report is where conformance is discussed, and
            it never says "conformant" either.
          */}
          <p className="hint" data-a11y-limits>
            ⚠ This writes what you supply into the open document. It does <strong>not</strong> add
            structure tags — Document ▸ Save a Tagged Copy… does that, into a new file, using the
            field labels you type here. It also does not mark the file as PDF/UA: that is a claim,
            not a setting. Check what a document still lacks with Document ▸ Preflight ▸ PDF/UA-1.
          </p>

          {error && <p className="hint warn">{error}</p>}
          {busy && <p className="hint">Writing…</p>}
        </div>
        <footer className="modal-foot">
          <button
            type="button"
            className={`tool${readingOrderVisible ? " sel" : ""}`}
            disabled={!activeDoc}
            onClick={() => activeDoc && toggleReadingOrderOverlay(activeDoc.id, activeDoc.currentPage)}
            title="Show visual reading-order block boxes on the current page"
          >
            {readingOrderVisible ? "Hide Reading Order" : "Show Reading Order"}
          </button>
          <button
            type="button"
            className="tool"
            disabled={!activeDoc}
            onClick={() => {
              if (!activeDoc) return;
              void startReadAloud(activeDoc.id, activeDoc.currentPage, "page");
              onClose();
            }}
            title="Open Read Out Loud speech toolbar for the current page"
          >
            Read Out Loud
          </button>
          {/* ⚠ `tool` and `btn`, which are what every other dialog's footer uses. An
              earlier draft wrote `className="primary"` — a name defined NOWHERE in
              `tokens.css` and used nowhere else, which would have rendered an unstyled
              button. That is the defect rule 81 exists for, and `ui/classNames.test.ts`
              is the instrument that answers it. */}
          <button type="button" className="tool" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void apply()}
            disabled={busy || !bytes}
            title={!bytes ? "Open a document first" : busy ? "Writing accessibility metadata…" : undefined}
          >
            Apply
          </button>
        </footer>
      </div>
    </div>
  );
}
