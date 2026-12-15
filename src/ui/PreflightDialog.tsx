import { useEffect, useRef, useState } from "react";
import {
  STANDARD_LABEL,
  describePreflight,
  preflight,
  type PreflightReport,
  type PreflightStandard,
} from "../engine/preflight/rules";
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
  onClose: () => void;
}

/**
 * ⚠ PDF/UA last, and it is a different KIND of check from the other three: they ask
 * whether a file renders the same everywhere, it asks whether a document can be
 * understood by someone who cannot see it. §34 — `docs/SPIKE_A11Y.md`.
 */
const STANDARDS: PreflightStandard[] = ["pdfx1a", "pdfa1b", "pdfe1", "pdfua1"];

export function PreflightDialog({ open, documentName, bytes, onClose }: Props) {
  /** ⚠ PDF/X-1a first, matching the conductor action's own default. */
  const [standard, setStandard] = useState<PreflightStandard>("pdfx1a");
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<PreflightReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  // ⚠ Reset on the open TRANSITION, not on `bytes` — the buffer identity changes
  // on unrelated renders, and an effect that both depends on it and calls
  // setState would loop the component. (The same trap `OptimizeDialog` records.)
  const started = useRef(false);
  useEffect(() => {
    if (!open) {
      started.current = false;
      return;
    }
    if (started.current) return;
    started.current = true;
    setReport(null);
    setError(null);
  }, [open]);

  useModalEscape(open && !busy, onClose);

  if (!open) return null;

  const run = async () => {
    if (!bytes) return;
    setBusy(true);
    setError(null);
    setReport(null);
    try {
      setReport(await preflight(bytes.slice(0), standard));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const fails = report?.findings.filter((f) => f.severity === "fail") ?? [];
  const warns = report?.findings.filter((f) => f.severity === "warn") ?? [];

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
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
              }}
              options={STANDARDS.map((s) => ({ value: s, label: STANDARD_LABEL[s] }))}
            />
          </label>
          <p className="hint">
            Reports standard compliance issues without modifying or converting the file.
          </p>

          {error && <p className="hint warn">{error}</p>}
          {busy && <p className="hint">Checking…</p>}

          {report && (
            <div className="compare-result">
              <p className="hint">
                <strong>{describePreflight(report)}</strong>
              </p>

              {fails.length + warns.length === 0 && (
                <p className="hint">No failures against the rules this build can evaluate.</p>
              )}

              <div className="opt-list">
                {[...fails, ...warns].map((f, i) => (
                  <div className="opt-row" key={`${f.rule}-${i}`}>
                    <span className="opt-text">
                      <span className="opt-label">
                        {f.severity === "fail" ? "✗ " : "⚠ "}
                        {f.label}
                        {f.detail && <em> — {f.detail}</em>}
                      </span>
                      <span className="hint">{f.rule}</span>
                    </span>
                  </div>
                ))}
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
            </div>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>
            {report ? "Close" : "Cancel"}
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
