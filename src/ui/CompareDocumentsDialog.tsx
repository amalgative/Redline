import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "./useT";
import { Select } from "./common/Select";
import { useModalEscape } from "./useModalEscape";
import { Toggle } from "./common/Toggle";
import { ColorField } from "./common/ColorField";
import { useColorFieldText } from "./colorFieldText";
import {
  allMarkups,
  pairByIndex,
  pairByLabel,
  runCompare,
  summarize,
  type CompareRun,
  type CompareSummary,
  type PagePair,
} from "../engine/compare/compareRun";
import { docRegistry, ensurePageLabels } from "../engine/documents/registry";
import { openDocSource } from "../engine/compare/rasterSource";
import { useRegistrationStore, TOTAL_POINTS } from "../state/registrationStore";
import { alignmentTolerance, isNearIdentity } from "../engine/compare/registration";
import { DEFAULT_CLOUD_STYLE, type CloudStyle } from "../engine/compare/compareMarkups";
import type { RectangleMarkup } from "../engine/scene/markup";
import { buildPlanroomRecordBlobRef, promoteDiffRegionsToRecordBundle, type DiffRegionInput } from "../engine/interop/recordBridge";
import { hasTauri, pickSaveAnyFile, writeFileBytes } from "../ipc/commands";
import { currentPlanroomSession, usePlanroomStore } from "./planroomSession";
import { useSettingsStore } from "../state/settingsStore";
import type { ComparePrefill } from "./shell/ShellContext";

/**
 * Document ▸ Compare Documents (Feature_list.md §275, §172).
 *
 * Highlights the differences between two documents by clouding them, so they can
 * be reviewed from the Markups List like any other markup.
 *
 * ## Where the clouds land, and why it is stated twice
 *
 * On the REVISED document, not the original. That is the only choice that makes
 * sense — you review the drawing you were just issued — but it is not guessable
 * from a dialog with two file pickers, so the labels say it and the summary says
 * it again. Getting it wrong means clouding the superseded sheet and filing it.
 *
 * ## Running, not previewing
 *
 * Pressing Compare does the work and adds the markups as ONE undoable step, then
 * reports. A preview stage would mean holding a second raster of every page to
 * redraw from, and the result is one Ctrl+Z away regardless.
 */

/** Structurally satisfied by `state/documentsStore`'s `Document`. */
interface DocOption {
  id: string;
  name: string;
  pageCount: number;
  currentPage: number;
}

interface Props {
  open: boolean;
  /** Pass the store's own array — see the seeding effect for why identity matters. */
  documents: readonly DocOption[];
  activeDocId: string | null;
  author: string;
  prefill?: ComparePrefill | null;
  onClose: () => void;
  /** Apply the run's clouds as one undoable step on the revised document. */
  onApply: (revisedDocId: string, markups: RectangleMarkup[]) => void;
  /** §171 — dismiss and hand over to the canvas for six picks. */
  onStartRegistration: (base: DocOption, over: DocOption) => void;
}

type Scope = "current" | "all";
type Sensitivity = "low" | "normal" | "high";

/**
 * Sensitivity presets.
 *
 * `tolerance` is how far ink may move and still count as unchanged, in raster
 * pixels at 2 px/pt — so Normal forgives one point of registration error, which
 * is about what two plots of the same sheet differ by. Low forgives two, for
 * scans and re-plots; High forgives half, and will report hairline moves along
 * with more noise. `minPixels` moves with it because the two decide the same
 * thing from opposite ends: what is too small to be worth a cloud.
 */
const SENSITIVITY: Record<Sensitivity, { tolerance: number; minPixels: number }> = {
  low: { tolerance: 4, minPixels: 24 },
  normal: { tolerance: 2, minPixels: 12 },
  high: { tolerance: 1, minPixels: 6 },
};

export function CompareDocumentsDialog({
  open,
  documents,
  activeDocId,
  author,
  prefill,
  onClose,
  onApply,
  onStartRegistration,
}: Props) {
  const tr = useT();
  const colorFieldText = useColorFieldText();
  const [originalId, setOriginalId] = useState<string | null>(null);
  const [revisedId, setRevisedId] = useState<string | null>(null);
  // Explicit page numbers rather than each document's current page.
  // ⚠ Not a nicety: a revision is often bound into the SAME PDF as the sheet it
  // supersedes, and "the current page" cannot express page 3 against page 4 of
  // one file — the single most common single-document comparison there is.
  const [originalPage, setOriginalPage] = useState(1);
  const [revisedPage, setRevisedPage] = useState(1);
  const [scope, setScope] = useState<Scope>("current");
  const [sensitivity, setSensitivity] = useState<Sensitivity>("normal");
  const [autoAlign, setAutoAlign] = useState(true);
  const [matchByLabel, setMatchByLabel] = useState(false);
  const [labelsTick, setLabelsTick] = useState(0);
  const [revisionTag, setRevisionTag] = useState("");
  const [style, setStyle] = useState<CloudStyle>(DEFAULT_CLOUD_STYLE);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [summary, setSummary] = useState<CompareSummary | null>(null);
  const runRef = useRef<CompareRun | null>(null);

  /**
   * Seed the pickers ONCE per opening: the revised document is the one you are
   * looking at, and the original is the other open document when there is an
   * obvious candidate.
   *
   * ⚠ The ref guard is not belt-and-braces. This effect calls `setState`, and
   * `documents` is a prop — if a caller ever passes a freshly-mapped array the
   * effect would re-run on every render and loop the component to death. Keying
   * the work to the open TRANSITION rather than to the dependency list makes
   * that impossible regardless of what the caller passes, and also stops a
   * document opening in the background from resetting a dialog mid-edit.
   */
  const seeded = useRef(false);
  useEffect(() => {
    if (!open) {
      seeded.current = false;
      return;
    }
    if (seeded.current) return;
    seeded.current = true;
    const active = prefill?.revisedId ?? activeDocId ?? documents[0]?.id ?? null;
    const others = documents.filter((d) => d.id !== active);
    const orig = prefill?.originalId ?? (others.length ? others[0].id : active);
    setRevisedId(active);
    setOriginalId(orig);
    const cur = documents.find((d) => d.id === active);
    const origDoc = documents.find((d) => d.id === orig);
    setRevisedPage(prefill?.revisedPage ?? (cur?.currentPage ?? 0) + 1);
    // With one document open, seed the ORIGINAL to the previous page so the
    // dialog opens on a comparison that means something rather than on the
    // disabled page-against-itself state.
    setOriginalPage(
      prefill?.originalPage ??
        (orig && orig !== active ? (origDoc?.currentPage ?? 0) + 1 : Math.max(1, cur?.currentPage ?? 1)),
    );
    if (prefill?.scope) setScope(prefill.scope);
    setProgress(null);
    setSummary(null);
  }, [open, activeDocId, documents, prefill]);

  const original = documents.find((d) => d.id === originalId) ?? null;
  const revised = documents.find((d) => d.id === revisedId) ?? null;

  // Clamp the typed page numbers to each document, so a stale value from a
  // previous pick can't ask for a page that isn't there.
  const oPage = Math.min(Math.max(1, originalPage), original?.pageCount ?? 1);
  const rPage = Math.min(Math.max(1, revisedPage), revised?.pageCount ?? 1);

  useEffect(() => {
    if (!open || !matchByLabel || !originalId || !revisedId) return;
    let alive = true;
    void Promise.all([ensurePageLabels(originalId), ensurePageLabels(revisedId)]).then(() => {
      if (alive) setLabelsTick((n) => n + 1);
    });
    return () => { alive = false; };
  }, [open, matchByLabel, originalId, revisedId]);

  const pairing = useMemo((): { pairs: PagePair[]; unpaired: number } => {
    if (!original || !revised) return { pairs: [], unpaired: 0 };
    if (scope === "all") {
      if (matchByLabel) {
        return pairByLabel(
          docRegistry.get(original.id)?.pageLabels,
          original.pageCount,
          docRegistry.get(revised.id)?.pageLabels,
          revised.pageCount,
        );
      }
      return pairByIndex(original.pageCount, revised.pageCount);
    }
    return { pairs: [{ original: oPage - 1, revised: rPage - 1 }], unpaired: 0 };
  }, [original, revised, scope, oPage, rPage, matchByLabel, labelsTick]);

  // Comparing a page with itself is the one combination that cannot mean
  // anything, and it is easy to arrive at by accident with one document open.
  const sameSheet =
    !!original &&
    !!revised &&
    original.id === revised.id &&
    (scope === "all" || oPage === rPage);

  const session = useRegistrationStore((s) => s.session);
  /**
   * The finished registration, but only if it belongs to the pair on screen.
   *
   * ⚠ §171 aligns the REVISED sheet onto the ORIGINAL, so the session's base is
   * the original. A session picked for one pair and silently applied to another
   * would align by a transform that solves perfectly and means nothing.
   */
  const registration =
    session && session.result && original && revised &&
    session.baseDocId === original.id && session.overDocId === revised.id
      ? session.result
      : null;

  const running = progress !== null;
  const canRun = !!original && !!revised && !sameSheet && pairing.pairs.length > 0 && !running;

  useEffect(() => {
    // Abandoning the dialog mid-run must stop the work, not leave it burning a
    // core and then applying markups to a document nobody is looking at.
    if (!open && runRef.current) {
      runRef.current.cancel();
      runRef.current = null;
    }
  }, [open]);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalEscape(open && !running, onClose, { capture: true });

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  if (!open) return null;

  const start = () => {
    if (!canRun || !original || !revised) return;
    setSummary(null);
    setProgress({ done: 0, total: pairing.pairs.length });
    runRef.current = runCompare(
      {
        // ⚠ `openDocSource`, not the bytes source: this comparison is of what is
        // ON SCREEN, so it must go through the live page model — inserted,
        // reordered and blank pages included. The file on disk is not always the
        // document the user is looking at.
        original: openDocSource(original.id, original.pageCount),
        revised: openDocSource(revised.id, revised.pageCount),
        pages: pairing.pairs,
        diff: { ...SENSITIVITY[sensitivity], maxShift: autoAlign ? 24 : 0 },
        autoAlign,
        style,
        ...(revisionTag.trim() ? { revisionTag: revisionTag.trim() } : {}),
        // §171 — the user's stated correspondence. `runCompare` inverts it and
        // carries it into raster pixels itself.
        ...(registration ? { align: registration.transform } : {}),
        author,
      },
      {
        onProgress: (done, total) => setProgress({ done, total }),
        onDone: (result) => {
          runRef.current = null;
          setProgress(null);
          setSummary(result);
          const marks = allMarkups(result);
          if (marks.length) onApply(revised.id, marks);
        },
      },
    );
  };

  const cancel = () => {
    runRef.current?.cancel();
    runRef.current = null;
    setProgress(null);
  };

  const docOptions = documents.map((d) => ({ value: d.id, label: d.name }));
  const totals = summary ? summarize(summary) : null;

  const exportDiffForRecord = async () => {
    if (!summary || !revised) return;
    const regions: DiffRegionInput[] = [];
    for (const pg of summary.pages) {
      for (const m of pg.markups) {
        const sub = (m.subject ?? "").toLowerCase();
        const kind: DiffRegionInput["kind"] = sub.includes("added")
          ? "added"
          : sub.includes("deleted") || sub.includes("removed")
            ? "removed"
            : "changed";
        regions.push({
          page: m.page,
          kind,
          rect: [m.x, m.y, m.x + m.width, m.y + m.height],
        });
      }
    }
    if (regions.length === 0) return;
    const pr = currentPlanroomSession();
    const prState = usePlanroomStore.getState();
    const prEntry = pr ? Object.entries(prState.rooms).find(([, r]) => r.localDocId === revised.id) : undefined;
    const prFile = prEntry ? prState.summary?.files.find((f) => f.fileId === prEntry[0]) : undefined;
    const savedPr = pr
      ? useSettingsStore.getState().settings.collab.planrooms.find((p) => p.planroomId === pr.planroomId)
      : undefined;
    const blobRef =
      pr && prFile
        ? buildPlanroomRecordBlobRef({
            server: pr.base,
            planroomId: pr.planroomId,
            planroomCode: savedPr?.code,
            fileId: prFile.fileId,
            version: prFile.currentVersion,
            fileName: prFile.name,
            pdfSha256: prFile.pdfHash,
            bytes: prFile.bytes,
          })
        : undefined;
    const pkg = promoteDiffRegionsToRecordBundle(regions, {
      documentName: revised.name,
      ...(revisionTag.trim() ? { revision: revisionTag.trim() } : {}),
      ...(blobRef ? { blobRef } : {}),
    });
    const json = JSON.stringify(pkg, null, 2);
    const fileName = `${revised.name.replace(/\.pdf$/i, "")}-diff.record-issues.json`;
    if (hasTauri()) {
      const target = await pickSaveAnyFile(fileName);
      if (!target) return;
      await writeFileBytes(target, new TextEncoder().encode(json));
    } else {
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  return (
    <div className="modal-backdrop" onClick={running ? undefined : onClose}>
      <div
        ref={dialogRef}
        className="modal"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.compare.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{tr("dlg.compare.title")}</strong>
        </header>
        <div className="modal-body">
          <p className="hint">
            Clouds the differences between two drawings. The clouds are added to the{" "}
            <strong>revised</strong> document and listed in the Markups List.
          </p>

          <div className="frow">
            <span>Original</span>
            <span className="compare-pick">
              <Select<string>
                value={originalId ?? ""}
                ariaLabel="Original document"
                onChange={setOriginalId}
                options={docOptions}
              />
              {scope === "current" && (
                <input
                  type="number"
                  min={1}
                  max={original?.pageCount ?? 1}
                  aria-label="Original page"
                  value={originalPage}
                  onChange={(e) => setOriginalPage(Number(e.target.value) || 1)}
                />
              )}
            </span>
          </div>
          <div className="frow">
            <span>Revised</span>
            <span className="compare-pick">
              <Select<string>
                value={revisedId ?? ""}
                ariaLabel="Revised document (clouds land here)"
                onChange={setRevisedId}
                options={docOptions}
              />
              {scope === "current" && (
                <input
                  type="number"
                  min={1}
                  max={revised?.pageCount ?? 1}
                  aria-label="Revised page"
                  value={revisedPage}
                  onChange={(e) => setRevisedPage(Number(e.target.value) || 1)}
                />
              )}
            </span>
          </div>
          <label className="frow">
            <span>Pages</span>
            <Select<Scope>
              value={scope}
              ariaLabel="Pages to compare"
              onChange={setScope}
              options={[
                { value: "current", label: "One page from each" },
                { value: "all", label: "All pages, paired in order" },
              ]}
            />
          </label>
          <label className="frow">
            <span>Sensitivity</span>
            <Select<Sensitivity>
              value={sensitivity}
              ariaLabel="Sensitivity"
              onChange={setSensitivity}
              options={[
                { value: "low", label: "Low — ignore small shifts" },
                { value: "normal", label: "Normal" },
                { value: "high", label: "High — catch hairlines" },
              ]}
            />
          </label>
          <label className="frow">
            <span>Revision tag</span>
            <input
              type="text"
              data-testid="compare-rev-tag"
              placeholder="Optional (e.g. ASI-01, Add. 2)"
              value={revisionTag}
              onChange={(e) => setRevisionTag(e.target.value)}
            />
          </label>
          <div data-testid="compare-auto-align">
            <Toggle
              label="Align pages automatically"
              checked={autoAlign}
              onChange={setAutoAlign}
              note="Corrects a small offset between the two plots before comparing."
            />
          </div>
          <div data-testid="compare-match-labels">
            <Toggle
              label="Match sheets by page label"
              checked={matchByLabel}
              onChange={(next) => {
                setMatchByLabel(next);
                if (next) setScope("all");
              }}
              note="Pairs shifted sheet revisions across documents using embedded PDF page labels."
            />
          </div>

          <div className="frow">
            <span>Cloud colors</span>
            <span className="compare-swatches">
              <ColorField
                text={colorFieldText}
                value={style.added}
                allowNone={false}
                ariaLabel="Color for added content"
                onChange={(v) => setStyle((s) => ({ ...s, added: v ?? s.added }))}
              />
              <ColorField
                text={colorFieldText}
                value={style.removed}
                allowNone={false}
                ariaLabel="Color for deleted content"
                onChange={(v) => setStyle((s) => ({ ...s, removed: v ?? s.removed }))}
              />
              <ColorField
                text={colorFieldText}
                value={style.changed}
                allowNone={false}
                ariaLabel="Color for modified content"
                onChange={(v) => setStyle((s) => ({ ...s, changed: v ?? s.changed }))}
              />
            </span>
          </div>
          <p className="hint">Added · Deleted · Modified</p>

          {/* §171 — "align skewed/scaled sheets for comparison". Without it, two
              plots of one drawing at different scales are reported as changed
              almost everywhere, which is noise rather than a review. */}
          {!sameSheet && original && revised && (
            <div className="pnl-search-opts">
              {registration ? (
                <p className="hint">
                  <strong>Aligning the revised sheet</strong> by your six points: scale{" "}
                  {(registration.scaleX * 100).toFixed(1)}% × {(registration.scaleY * 100).toFixed(1)}%,
                  rotation {registration.rotationDeg.toFixed(2)}°, shear{" "}
                  {registration.shearDeg.toFixed(2)}°.
                  {/* ⚠ Said out loud, using the SAME formula the run uses. A
                      registration resamples the revised sheet, which costs
                      tolerance; becoming quietly less sensitive than the user
                      asked for is worse than a sentence explaining why. */}
                  {(() => {
                    const asked = SENSITIVITY[sensitivity].tolerance;
                    const used = alignmentTolerance(asked, registration);
                    return used > asked + 0.01 ? (
                      <>
                        {" "}Tolerance raised from {asked} to{" "}
                        <strong>{used.toFixed(1)}px</strong> to absorb the resampling this
                        alignment needs — otherwise the points you picked are themselves
                        reported as changed.
                      </>
                    ) : null;
                  })()}
                  {isNearIdentity(registration) && " These sheets already line up, so it changes nothing."}
                  {" "}
                  <button className="tool" onClick={() => onStartRegistration(original, revised)} disabled={running}>
                    Pick again…
                  </button>
                </p>
              ) : (
                <p className="hint">
                  <strong>Plotted at different scales, or scanned crooked?</strong> Pick three
                  points that are the same feature on both sheets — otherwise the scale
                  difference is reported as a change on almost every line.{" "}
                  <button className="tool" onClick={() => onStartRegistration(original, revised)} disabled={running}>
                    Align sheets — pick {TOTAL_POINTS} points…
                  </button>
                  <br />
                  ⚠ This dialog closes while you pick, because the canvas is behind it.
                </p>
              )}
              {totals && totals.total > 0 && (
                <div className="pnl-btnrow" style={{ marginTop: 6 }}>
                  <button
                    type="button"
                    className="tool"
                    data-testid="compare-export-record"
                    onClick={() => void exportDiffForRecord()}
                  >
                    {tr("rec.exportDiffRegions")}
                  </button>
                </div>
              )}
            </div>
          )}

          {sameSheet && (
            <p className="hint warn">
              Pick two different documents, or two different pages of one document — a page
              compared with itself has no differences.
            </p>
          )}
          {pairing.unpaired > 0 && !running && (
            <p className="hint warn">
              {pairing.unpaired} {pairing.unpaired === 1 ? "page has" : "pages have"} no
              counterpart and will not be compared.
            </p>
          )}

          {running && (
            <p className="hint">
              Comparing page {progress.done + 1} of {progress.total}…
            </p>
          )}

          {totals && (
            <div className="compare-result">
              {totals.total === 0 ? (
                <p className="hint">
                  {summary?.cancelled
                    ? "Cancelled — nothing was added."
                    : "No differences found."}
                </p>
              ) : (
                <p className="hint">
                  Clouded <strong>{totals.total}</strong>{" "}
                  {totals.total === 1 ? "difference" : "differences"} on{" "}
                  {totals.pagesWithChanges}{" "}
                  {totals.pagesWithChanges === 1 ? "page" : "pages"} of {revised?.name} —{" "}
                  {totals.added} added, {totals.removed} deleted, {totals.changed} modified.
                </p>
              )}
              {summary?.cancelled && totals.total > 0 && (
                <p className="hint warn">
                  Cancelled part-way — only the pages already compared were clouded.
                </p>
              )}
              {totals.dropped > 0 && (
                <p className="hint warn">
                  {totals.dropped} further {totals.dropped === 1 ? "difference was" : "differences were"}{" "}
                  found but not clouded (the per-page limit). Lower the sensitivity if the
                  drawings really are this different.
                </p>
              )}
              {totals.mismatched > 0 && (
                <p className="hint warn">
                  {totals.mismatched} {totals.mismatched === 1 ? "page pair differs" : "page pairs differ"} in
                  sheet size, so most of the page reads as changed. Use{" "}
                  <strong>3-point registration</strong> above to align them — it is what
                  makes differently scaled sheets comparable.
                </p>
              )}
              {totals.skipped > 0 && (
                <p className="hint warn">
                  {totals.skipped} {totals.skipped === 1 ? "page" : "pages"} could not be
                  rendered and {totals.skipped === 1 ? "was" : "were"} not compared.
                </p>
              )}
              {totals && totals.total > 0 && (
                <div className="pnl-btnrow" style={{ marginTop: 6 }}>
                  <button
                    type="button"
                    className="tool"
                    data-testid="compare-export-record"
                    onClick={() => void exportDiffForRecord()}
                  >
                    {tr("rec.exportDiffRegions")}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          {running ? (
            <button className="tool" onClick={cancel}>
              {tr("submittal.cancel")}
            </button>
          ) : (
            <button className="tool" onClick={onClose}>
              {summary ? tr("sigreq.close") : tr("submittal.cancel")}
            </button>
          )}
          <button
            className="btn"
            onClick={start}
            disabled={!canRun}
            title={
              running
                ? "Comparison in progress…"
                : sameSheet
                  ? "Pick two different documents or pages"
                  : !original || !revised
                    ? "Select both documents first"
                    : undefined
            }
          >
            {summary ? "Compare again" : "Compare"}
          </button>
        </footer>
      </div>
    </div>
  );
}
