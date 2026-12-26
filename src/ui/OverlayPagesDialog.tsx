import { useEffect, useState } from "react";
import { useT } from "./useT";
import { Select } from "./common/Select";
import { Toggle } from "./common/Toggle";
import { useRegistrationStore, TOTAL_POINTS } from "../state/registrationStore";
import { isNearIdentity, type Affine } from "../engine/compare/registration";
import { useModalEscape } from "./useModalEscape";

/**
 * Document ▸ Overlay Pages (Feature_list.md §277).
 *
 * *"Reveals the differences between the pages of two PDF files by creating a
 * single layered PDF from those pages."*
 *
 * ⚠ **A sibling of Compare Documents, not a variant of it.** Compare rasterizes
 * and clouds — it answers "where did it change". This produces a DOCUMENT: the
 * two sheets stacked with a real optional-content group each, so a reviewer
 * toggles a layer and watches the drawing change under it. Neither replaces the
 * other, and offering them as one dialog with a mode switch would hide that the
 * outputs are different kinds of thing.
 *
 * ⚠ **The result opens as a NEW, untitled document** rather than modifying
 * either source. Both inputs are someone's issued drawing; §277 says the output
 * is "a single layered PDF", which is a third file, and Save then asks where to
 * put it rather than silently overwriting an issue.
 */

interface DocOption {
  id: string;
  name: string;
  pageCount: number;
}

interface Props {
  open: boolean;
  documents: readonly DocOption[];
  activeDocId: string | null;
  onClose: () => void;
  /** Build the overlay and open it; the dialog owns only the choosing. */
  onRun: (baseId: string, overId: string, align: Affine | null) => Promise<void>;
  /** §171 — dismiss and hand over to the canvas for six picks. */
  onStartRegistration: (base: DocOption, over: DocOption) => void;
}

export function OverlayPagesDialog({ open, documents, activeDocId, onClose, onRun, onStartRegistration }: Props) {
  const tr = useT();
  const [baseId, setBaseId] = useState<string>("");
  const [overId, setOverId] = useState<string>("");
  const [running, setRunning] = useState(false);
  const session = useRegistrationStore((s) => s.session);
  const [useAlign, setUseAlign] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Seeded each time it opens: the active document as the base, and the first
  // other document on top — the overwhelmingly common case is "this sheet
  // against the other one I have open".
  useEffect(() => {
    if (!open) return;
    setError(null);
    const active = activeDocId ?? documents[0]?.id ?? "";
    setBaseId(active);
    setOverId(documents.find((d) => d.id !== active)?.id ?? "");
  }, [open, activeDocId, documents]);

  useModalEscape(open && !running, onClose);

  if (!open) return null;

  const base = documents.find((d) => d.id === baseId) ?? null;
  const over = documents.find((d) => d.id === overId) ?? null;
  // ⚠ Overlaying a document with itself produces a file whose two layers are
  // identical — legal, and completely useless. It is easy to reach by accident
  // with one document open, so it is refused rather than explained afterwards.
  const same = !!base && !!over && base.id === over.id;
  /**
   * The finished registration, but only if it belongs to the pair on screen.
   *
   * ⚠ Checked against the CURRENT selection. A session picked for A↔B and then
   * silently applied after the user switched to A↔C would move the wrong sheet
   * by a transform that solves perfectly — the most confident kind of wrong.
   */
  const registration =
    session &&
    session.result &&
    base &&
    over &&
    session.baseDocId === base.id &&
    session.overDocId === over.id
      ? session.result
      : null;
  const canRun = !!base && !!over && !same && !running;
  const pages = base && over ? Math.max(base.pageCount, over.pageCount) : 0;

  const run = async () => {
    if (!canRun || !base || !over) return;
    setRunning(true);
    setError(null);
    try {
      await onRun(base.id, over.id, useAlign ? (registration?.transform ?? null) : null);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  const options = documents.map((d) => ({ value: d.id, label: d.name }));

  return (
    <div className="modal-backdrop" onClick={running ? undefined : onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={tr("dlg.overlay.title")} onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>{tr("dlg.overlay.title")}</strong>
        </header>
        <div className="modal-body">
          {documents.length < 2 ? (
            <p className="hint">
              Overlay Pages layers the pages of <strong>two</strong> documents into one
              file, so it needs two open. Open the other drawing and try again.
            </p>
          ) : (
            <>
              <label className="frow">
                <span>Bottom layer</span>
                <Select value={baseId} ariaLabel="Bottom layer" onChange={setBaseId} options={options} />
              </label>
              <label className="frow">
                <span>Top layer</span>
                <Select value={overId} ariaLabel="Top layer" onChange={setOverId} options={options} />
              </label>

              {same ? (
                <p className="hint">
                  <strong>Pick two different documents.</strong> Overlaying a drawing on
                  itself makes a file whose layers are identical.
                </p>
              ) : (
                <p className="hint">
                  {pages} page{pages === 1 ? "" : "s"} — each one carries both sheets as
                  named layers you can switch on and off. Pages beyond the shorter
                  document appear with that layer missing, which is reported.
                </p>
              )}

              {/* §171 — "align skewed/scaled sheets for comparison". */}
              {!same && base && over && (
                <div className="pnl-search-opts">
                  {registration ? (
                    <>
                      <Toggle
                        label="Align the top layer onto the bottom"
                        checked={useAlign}
                        onChange={setUseAlign}
                        title="Apply the 3-point registration you picked"
                        note={isNearIdentity(registration) ? "these sheets already align" : undefined}
                      />
                      {/* ⚠ The numbers are shown BEFORE it is applied. A
                          registration is a claim about two drawings, and only
                          the user can say whether this is a plot difference or
                          three mis-clicked points. */}
                      <p className="hint">
                        Measured from your six points: scale{" "}
                        <strong>
                          {(registration.scaleX * 100).toFixed(1)}% × {(registration.scaleY * 100).toFixed(1)}%
                        </strong>
                        , rotation <strong>{registration.rotationDeg.toFixed(2)}°</strong>, shear{" "}
                        <strong>{registration.shearDeg.toFixed(2)}°</strong>.{" "}
                        {isNearIdentity(registration)
                          ? "That is within a thousandth of nothing — these sheets already line up."
                          : "If that does not match what you know about these plots, pick the points again."}
                      </p>
                      <button className="tool" onClick={() => onStartRegistration(base, over)} disabled={running}>
                        Pick the points again…
                      </button>
                    </>
                  ) : (
                    <>
                      <p className="hint">
                        <strong>Sheets at different scales, or a crooked scan?</strong> Pick three
                        points that are the same feature on both sheets and they will be aligned.{" "}
                        {session?.failure === "collinear" && (
                          <strong>
                            Your last three points lay on a line — pick three that form a triangle.
                          </strong>
                        )}
                      </p>
                      <button className="tool" onClick={() => onStartRegistration(base, over)} disabled={running}>
                        Align sheets — pick {TOTAL_POINTS} points…
                      </button>
                      <p className="hint">
                        ⚠ This dialog closes while you pick, because the canvas is behind it. It
                        reopens once all {TOTAL_POINTS} are in.
                      </p>
                    </>
                  )}
                </div>
              )}

              <p className="hint">
                ⚠ Sheets keep their <strong>natural size</strong> (never rescaled). White-filled sheets can obscure lower layers — swap order if needed.
              </p>
              <p className="hint">
                Opens as a new, untitled document; originals stay untouched.
              </p>
              {error && (
                <p className="hint">
                  <strong>{error}</strong>
                </p>
              )}
            </>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose} disabled={running}>
            {tr("submittal.cancel")}
          </button>
          <button
            className="btn"
            onClick={() => void run()}
            disabled={!canRun}
            title={
              running
                ? "Building overlay…"
                : documents.length < 2
                  ? "Open at least two documents to overlay"
                  : same
                    ? "Pick two different documents"
                    : !base || !over
                      ? "Select both layers first"
                      : undefined
            }
          >
            {running ? "Building…" : "Overlay"}
          </button>
        </footer>
      </div>
    </div>
  );
}
