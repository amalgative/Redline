import { useEffect, useRef, useState } from "react";
import { useT } from "./useT";
import { convertToPdfA, convertToPdfA3b, type PdfaOutcome, type PdfaReport, type PdfaStandard } from "../engine/pdfa/convertPdfA";
import type { FontProblem, PdfaFontSource } from "../engine/pdfa/pdfaFonts";
import { describeDocumentRefusal, describeFontProblem, describeReport, pageList } from "../engine/pdfa/pdfaText";
import { useModalEscape } from "./useModalEscape";

/**
 * File ▸ Save a Copy as PDF/A… — `spec.md` §58.1.
 *
 * Four states: WORKING → a QUESTION about fonts (§58.1.1: the owner's rule is ask,
 * never substitute silently) → DONE with the report, or REFUSED with each reason.
 * ⚠ It writes nothing itself: Save hands the bytes to the caller, which asks where.
 * ⚠⚠ It never says the copy "conforms" — that is veraPDF's word, run in the test
 * suite on this converter's output, not a claim this dialog can check.
 */

interface Props {
  open: boolean;
  documentName: string;
  /** The document as Save would write it now — markups included. */
  bake: () => Promise<Uint8Array>;
  fonts: () => Promise<PdfaFontSource>;
  producer: string;
  onSave: (bytes: Uint8Array, suggestedName: string) => void;
  onClose: () => void;
}

type Phase =
  | { kind: "working" }
  | { kind: "question"; input: Uint8Array; source: PdfaFontSource; fonts: Extract<FontProblem, { kind: "needs-lookalike" }>[] }
  | { kind: "done"; bytes: Uint8Array; report: PdfaReport }
  | { kind: "refused"; outcome: Extract<PdfaOutcome, { status: "refused" }> }
  | { kind: "error"; message: string };

/** The answer value for "do not substitute". */
const NO = "";

export function PdfaDialog({ open, documentName, bake, fonts, producer, onSave, onClose }: Props) {
  const tr = useT();
  const [standard, setStandard] = useState<PdfaStandard>("PDF/A-3b");
  const [phase, setPhase] = useState<Phase>({ kind: "working" });
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const started = useRef(false);
  const loadedRef = useRef<{ input: Uint8Array; source: PdfaFontSource } | null>(null);

  const run = async (
    input: Uint8Array,
    source: PdfaFontSource,
    approved: Record<string, string | null>,
    targetStandard: PdfaStandard = standard,
  ) => {
    setPhase({ kind: "working" });
    try {
      const baseOpts = {
        producer,
        nowMs: Date.now(),
        fonts: source,
        approved,
      };
      const out =
        targetStandard === "PDF/A-3b"
          ? await convertToPdfA3b(input, baseOpts)
          : await convertToPdfA(input, { ...baseOpts, standard: targetStandard });
      if (out.status === "converted") setPhase({ kind: "done", bytes: out.bytes, report: out.report });
      else if (out.status === "refused") setPhase({ kind: "refused", outcome: out });
      else {
        // ⚠ Pre-selected to the FIRST lookalike, but nothing happens until the user
        // presses Convert on a screen that names every substitution — the answer is
        // the button, not the default.
        setAnswers(Object.fromEntries(out.fonts.map((f) => [f.use.name, f.lookalikes[0] ?? NO])));
        setPhase({ kind: "question", input, source, fonts: out.fonts });
      }
    } catch (e) {
      setPhase({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    }
  };

  // ⚠ Started on the open TRANSITION only (PreflightDialog's rule).
  useEffect(() => {
    if (!open) {
      started.current = false;
      return;
    }
    if (started.current) return;
    started.current = true;
    void (async () => {
      setPhase({ kind: "working" });
      try {
        const [input, source] = await Promise.all([bake(), fonts()]);
        loadedRef.current = { input, source };
        await run(input, source, {}, standard);
      } catch (e) {
        setPhase({ kind: "error", message: e instanceof Error ? e.message : String(e) });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const busy = phase.kind === "working";
  useModalEscape(open && !busy, onClose);

  if (!open) return null;
  const stem = documentName.replace(/\.pdf$/i, "");

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal pdfa-dialog" role="dialog" aria-modal="true" aria-label={tr("dlg.pdfa.title")} data-pdfa-dialog onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>{tr("dlg.pdfa.title")}</strong>
        </header>
        <div className="modal-body">
          <p className="hint">
            Writes a {standard} archive copy of <strong>{documentName}</strong> (fonts embedded, colors defined
            {standard === "PDF/A-3b" ? ", markups preserved" : ", non-PDF/A attachments removed"}). The open document
            stays unchanged.
          </p>
          <label className="frow">
            <span>Archival Standard</span>
            <select
              data-testid="pdfa-standard-select"
              aria-label="Archival Standard"
              disabled={busy}
              value={standard}
              onChange={(e) => {
                const next = (e.target.value === "PDF/A-2b" ? "PDF/A-2b" : "PDF/A-3b") as PdfaStandard;
                setStandard(next);
                if (loadedRef.current) {
                  void run(loadedRef.current.input, loadedRef.current.source, {}, next);
                }
              }}
            >
              <option value="PDF/A-3b">PDF/A-3b (Preserves editable markups &amp; attachments)</option>
              <option value="PDF/A-2b">PDF/A-2b (Strict ISO 19005-2, strips non-PDF/A attachments)</option>
            </select>
          </label>

          {phase.kind === "working" && <p className="hint" data-pdfa-state="working">Converting…</p>}

          {phase.kind === "question" && (
            <div data-pdfa-state="question">
              <p>
                {phase.fonts.length === 1 ? "This font is" : "These fonts are"} used in the document but not
                installed on this computer. PDF/A needs every font inside the file. Use a similar installed font
                instead?
              </p>
              {phase.fonts.map((f) => (
                <label key={f.use.name} className="frow pdfa-font" data-pdfa-font={f.use.name}>
                  <span>
                    <strong>{f.use.name}</strong> <em className="hint">({pageList(f.use.pages)})</em>
                  </span>
                  <select
                    aria-label={`Instead of ${f.use.name}`}
                    value={answers[f.use.name] ?? NO}
                    onChange={(e) => setAnswers((a) => ({ ...a, [f.use.name]: e.target.value }))}
                  >
                    {f.lookalikes.map((l) => (
                      <option key={l} value={l}>
                        Use {l}
                      </option>
                    ))}
                    <option value={NO}>Don't substitute — stop</option>
                  </select>
                </label>
              ))}
              <p className="hint">
                Similar fonts match character widths so layout holds; all substitutions are listed in the report.
              </p>
            </div>
          )}

          {phase.kind === "done" && (
            <div data-pdfa-state="done">
              <ul className="pdfa-report">
                {describeReport(phase.report).map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            </div>
          )}

          {phase.kind === "refused" && (
            <div data-pdfa-state="refused">
              <p>The copy was not made:</p>
              <ul className="pdfa-report">
                {phase.outcome.document.map((r) => (
                  <li key={r}>{describeDocumentRefusal(r)}</li>
                ))}
                {phase.outcome.fonts.map((p) => (
                  <li key={`${p.kind}:${p.use.name}`}>{describeFontProblem(p)}</li>
                ))}
              </ul>
            </div>
          )}

          {phase.kind === "error" && (
            <p className="error" data-pdfa-state="error">
              The copy could not be made: {phase.message}
            </p>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose} disabled={busy}>
            {phase.kind === "done" ? "Close" : "Cancel"}
          </button>
          {phase.kind === "question" && (
            <button
              className="btn"
              onClick={() =>
                void run(
                  phase.input,
                  phase.source,
                  Object.fromEntries(phase.fonts.map((f) => [f.use.name, answers[f.use.name] ? answers[f.use.name] : null])),
                )
              }
            >
              Convert
            </button>
          )}
          {phase.kind === "done" && (
            <button className="btn" onClick={() => onSave(phase.bytes, `${stem} (PDF-A).pdf`)}>
              Save…
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
