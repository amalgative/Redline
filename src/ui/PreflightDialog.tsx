import { useEffect, useRef, useState } from "react";
import {
  STANDARD_LABEL,
  describePreflight,
  preflight,
  type PreflightReport,
  type PreflightStandard,
} from "../engine/preflight/rules";
import {
  applyPreflightFixup,
  fixupForRule,
  inspectPageBoxes,
  type PageBoxReport,
  type PreflightFixupId,
} from "../engine/preflight/fixups";
import { Select } from "./common/Select";
import { useModalEscape } from "./useModalEscape";

/**
 * Document ▸ Preflight… — `spec_hard.md` §H9.3 item 1.
 *
 * ## ⚠⚠⚠ WHY THIS EXISTS, AND IT IS NOT A NEW FEATURE
 *
 * The verification engine has been finished, unit-tested and mutation-proved for
 * some time. Measured 2026-09-02, **its only caller was
 * `conductor.register({ name: "preflight.check" })`** — the AI action registry.
 * No menu item, no command, no panel, no dialog, no tool row; and the browser
 * build has no AI transport by design, so **a user without an API key could not
 * run it at all**. §138's shape exactly, and the ruling then was the one that
 * applies here: *the register is right by its own definition; the product is the
 * thing that is wrong.* ▶ the owner chose this surface, 2026-09-02.
 *
 * ## ⚠⚠ A REPORT, NEVER A CONVERSION
 *
 * §H9.3 says *"PDF/X, PDF/A, PDF/E as a report, not a conversion"*, so there is
 * no Fix button and no Save As. Nothing here writes bytes. Converting a file to
 * PDF/A is a different job that can damage it, and offering it beside the report
 * would invite exactly the click that does.
 *
 * ## ⚠⚠ `notChecked` IS ON SCREEN, NOT IN A TOOLTIP
 *
 * *"No findings" means nothing unless you know what was looked at.* This build
 * cannot evaluate image effective resolution or subset completeness — both need
 * content-stream parsing — so **`conformant` is never true**, and a clean
 * findings list is not a clean bill of health. The dialog says which rules did
 * not run, with the reason, in the same place as the ones that did.
 */

interface Props {
  open: boolean;
  documentName: string;
  /** The open document's bytes. */
  bytes: ArrayBuffer | null;
  onApplyFixup?: (bytes: Uint8Array, message: string) => void;
  onOpenPdfA?: () => void;
  onOpenA11y?: () => void;
  onClose: () => void;
}

/**
 * ⚠ PDF/UA last, and it is a different KIND of check from the other three: they ask
 * whether a file renders the same everywhere, it asks whether a document can be
 * understood by someone who cannot see it. §34 — `docs/SPIKE_A11Y.md`.
 */
const STANDARDS: PreflightStandard[] = ["pdfx1a", "pdfa1b", "pdfe1", "pdfua1"];

export function PreflightDialog({ open, documentName, bytes, onApplyFixup, onOpenPdfA, onOpenA11y, onClose }: Props) {
  /** ⚠ PDF/X-1a first, matching the conductor action's own default. */
  const [standard, setStandard] = useState<PreflightStandard>("pdfx1a");
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<PreflightReport | null>(null);
  const [boxes, setBoxes] = useState<PageBoxReport | null>(null);
  const [fixNotice, setFixNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progressText, setProgressText] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const started = useRef(false);
  useEffect(() => {
    if (!open) {
      started.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
      return;
    }
    if (started.current) return;
    started.current = true;
    setReport(null);
    setBoxes(null);
    setFixNotice(null);
    setError(null);
    setProgressText("");
  }, [open]);

  const handleClose = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    onClose();
  };

  useModalEscape(open && !busy, handleClose);

  if (!open) return null;

  const runWithBytes = async (target: ArrayBuffer) => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setBusy(true);
    setError(null);
    setProgressText("Checking…");
    try {
      const [rep, boxInfo] = await Promise.all([
        preflight(target.slice(0), standard, {
          signal: ac.signal,
          onProgress: (done, total, phase) => {
            setProgressText(total > 0 ? `${phase ?? "Checking"}… (${done}/${total} pages)` : `${phase ?? "Checking"}…`);
          },
        }),
        inspectPageBoxes(target.slice(0), 0),
      ]);
      if (ac.signal.aborted) return;
      setReport(rep);
      setBoxes(boxInfo);
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (abortRef.current === ac) abortRef.current = null;
      setBusy(false);
      setProgressText("");
    }
  };

  const run = async () => {
    if (!bytes) return;
    setReport(null);
    setBoxes(null);
    setFixNotice(null);
    await runWithBytes(bytes);
  };

  const runFixup = async (fixupId: PreflightFixupId) => {
    if (!bytes || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await applyPreflightFixup(bytes.slice(0), fixupId, {
        standard,
        title: documentName.replace(/\.pdf$/i, ""),
        lang: "en-US",
      });
      setFixNotice(res.message);
      if (res.changed && onApplyFixup) {
        onApplyFixup(res.bytes, res.message);
      }
      const nextBuf = res.bytes.buffer.slice(res.bytes.byteOffset, res.bytes.byteOffset + res.bytes.byteLength) as ArrayBuffer;
      const [rep, boxInfo] = await Promise.all([
        preflight(nextBuf, standard),
        inspectPageBoxes(nextBuf, 0),
      ]);
      setReport(rep);
      setBoxes(boxInfo);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const fails = report?.findings.filter((f) => f.severity === "fail") ?? [];
  const warns = report?.findings.filter((f) => f.severity === "warn") ?? [];
  const hasAutoFix = [...fails, ...warns].some((f) => fixupForRule(f.rule)?.kind === "apply");

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : handleClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Preflight" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>Preflight</strong>
          <span className="hint">{documentName}</span>
        </header>
        <div className="modal-body">
          <label className="frow">
            <span>Standard</span>
            <Select<PreflightStandard>
              value={standard}
              ariaLabel="Standard"
              disabled={busy}
              onChange={(next) => {
                setStandard(next);
                // ⚠ The old report is for the old standard. Leaving it on screen
                // beside a changed dropdown is a findings list that says it is
                // about something it is not.
                setReport(null);
                setBoxes(null);
                setFixNotice(null);
              }}
              options={STANDARDS.map((s) => ({ value: s, label: STANDARD_LABEL[s] }))}
            />
          </label>
          <p className="hint">
            Reports standard compliance issues without modifying or converting the file unless you apply a fixup.
          </p>

          {error && <p className="hint warn">{error}</p>}
          {busy && <p className="hint">{progressText || "Checking…"}</p>}

          {report && (
            <div className="compare-result">
              <div className="frow">
                <span className="hint">
                  <strong>{describePreflight(report)}</strong>
                </span>
                {hasAutoFix && onApplyFixup && (
                  <button
                    type="button"
                    className="tool"
                    disabled={busy}
                    onClick={() => void runFixup("fix-all-safe")}
                    title="Apply automatic safe fixups for fixable rules above"
                  >
                    Apply safe fixups
                  </button>
                )}
              </div>

              {fixNotice && <p className="hint">{fixNotice}</p>}

              {fails.length + warns.length === 0 && (
                <p className="hint">No failures against the rules this build can evaluate.</p>
              )}

              <div className="opt-list">
                {[...fails, ...warns].map((f, i) => {
                  const fix = fixupForRule(f.rule);
                  return (
                    <div className="opt-row" key={`${f.rule}-${i}`}>
                      <span className="opt-text">
                        <span className="opt-label">
                          {f.severity === "fail" ? "✗ " : "⚠ "}
                          {f.label}
                          {f.detail && <em> — {f.detail}</em>}
                        </span>
                        <span className="hint">{f.rule}</span>
                      </span>
                      {fix && fix.kind === "apply" && onApplyFixup && (
                        <button
                          type="button"
                          className="tool"
                          disabled={busy}
                          title={fix.hint}
                          onClick={() => void runFixup(fix.id as PreflightFixupId)}
                        >
                          {fix.label}
                        </button>
                      )}
                      {fix && fix.kind === "open-pdfa" && onOpenPdfA && (
                        <button
                          type="button"
                          className="tool"
                          disabled={busy}
                          title={fix.hint}
                          onClick={onOpenPdfA}
                        >
                          {fix.label}
                        </button>
                      )}
                      {fix && fix.kind === "open-a11y" && onOpenA11y && (
                        <button
                          type="button"
                          className="tool"
                          disabled={busy}
                          title={fix.hint}
                          onClick={onOpenA11y}
                        >
                          {fix.label}
                        </button>
                      )}
                    </div>
                  );
                })}
                {/*
                  ⚠⚠ The SKIPPED rules render in the same list as the findings,
                  greyed the way an absent option is. A report that prints its
                  failures loudly and its blind spots elsewhere is the one this
                  module's header calls dishonest.
                */}
                {report.notChecked.map((s) => (
                  <div className="opt-row opt-absent" key={s.rule}>
                    <span className="opt-text">
                      <span className="opt-label">
                        {s.label}
                        <em> — not checked by this build</em>
                      </span>
                      <span className="hint">{s.reason}</span>
                    </span>
                  </div>
                ))}
              </div>

              {/*
                * ⚠⚠⚠ **THIS USED TO CARRY AN ELSE-BRANCH THAT COULD NEVER
                * RENDER**, and the 2026-09-03 coverage report is what said so —
                * *"This document does not conform to the selected standard."*
                * `preflight()` returns `notChecked: NOT_CHECKED`, a module-level
                * const of two entries, unconditionally. So the length is always
                * 2, the ternary always took its first arm, and the other string
                * was dead code wearing a user-facing message.
                *
                * ⚠ It becomes reachable again the day this build can evaluate
                * image effective resolution and subset completeness and
                * `NOT_CHECKED` empties — which is what
                * `rules.test.ts`'s pin is for: it fails then, and tells whoever
                * did it that this dialog needs the other sentence back.
                */}
              {!report.conformant && (
                <p className="hint warn">
                  {`This is not a conformance certificate: ${report.notChecked.length} rule${report.notChecked.length === 1 ? " was" : "s were"} not evaluated, so a clean list above is not a clean bill of health.`}
                </p>
              )}

              {boxes && boxes.pageCount > 0 && (
                <p className="hint">
                  <strong>Print Production (p.{boxes.pageNumber}/{boxes.pageCount}):</strong>{" "}
                  MediaBox [{boxes.mediaBox.join(", ")}]
                  {boxes.cropBox ? ` · CropBox [${boxes.cropBox.join(", ")}]` : ""}
                  {boxes.trimBox ? ` · TrimBox [${boxes.trimBox.join(", ")}]` : ""}
                  {boxes.bleedBox ? ` · BleedBox [${boxes.bleedBox.join(", ")}]` : ""}
                  {` · Colour: ${boxes.colorSpaces.length ? boxes.colorSpaces.join(", ") : "none"}`}
                  {` · OutputIntent: ${boxes.hasOutputIntent ? "present" : "missing"}`}
                </p>
              )}
            </div>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={handleClose}>
            {report && !busy ? "Close" : "Cancel"}
          </button>
          <button
            className="btn"
            onClick={() => void run()}
            disabled={busy || !bytes}
            title={!bytes ? "Open a document first" : busy ? "Checking…" : undefined}
          >
            {report ? "Check again" : "Check"}
          </button>
        </footer>
      </div>
    </div>
  );
}
