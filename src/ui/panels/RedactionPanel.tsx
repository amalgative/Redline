import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../useT";
import type { DockviewPanelApi } from "dockview-react";
import { PanelTitle } from "./PanelTitle";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import { useDockOrientation } from "./useDockOrientation";
import { history } from "../../engine/commands/history";
import { DeleteMarkupsCommand } from "../../engine/commands/markupCommands";
import { useDocumentsStore } from "../../state/documentsStore";
import { EMPTY_SCENE, useSceneStore } from "../../state/sceneStore";
import { resolvePageLabel } from "../../state/pageModelStore";
import { markupBounds, markupRotation, type Markup, type RedactionMarkup } from "../../engine/scene/markup";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { PanelMenu, actionItem, usePanelMenu } from "./panelMenu";
import { docRegistry, replaceDocumentBytes } from "../../engine/documents/registry";
import { bus } from "../../ipc/bus";
import { applyRedactions, type ApplyRedactionsResult, type DocumentMark } from "../../engine/redaction/applyRedactions";
import { verifyRedactionBurn, type RedactionVerificationReport } from "../../engine/redaction/verifyRedaction";
import { summarizeRedactionQueue } from "../../engine/redaction/redactPresets";
import type { RasterDecoder } from "../../engine/redaction/maskImagePixels";

const decodeBrowserRasterImage: RasterDecoder = async (bytes, mime) => {
  if (typeof createImageBitmap !== "function") return null;
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const bmp = await createImageBitmap(new Blob([copy], { type: mime }));
    try {
      const width = bmp.width;
      const height = bmp.height;
      if (width <= 0 || height <= 0) return null;
      if (typeof OffscreenCanvas !== "undefined") {
        const canvas = new OffscreenCanvas(width, height);
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        ctx.drawImage(bmp, 0, 0);
        const data = ctx.getImageData(0, 0, width, height).data;
        return { width, height, rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
      }
      if (typeof document !== "undefined") {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        ctx.drawImage(bmp, 0, 0);
        const data = ctx.getImageData(0, 0, width, height).data;
        return { width, height, rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
      }
      return null;
    } finally {
      bmp.close();
    }
  } catch {
    return null;
  }
};
import { SearchRedact } from "./SearchRedact";

/**
 * Redaction panel — the list of regions MARKED for redaction
 * (Feature_list.md §348-352, §866-871).
 *
 * The spec describes a redaction *toolbar* rather than a panel; the panel is
 * ours, and the useful thing to put in it is what's queued: every mark, where it
 * is, and what text it covers, so a reviewer can audit the queue before anything
 * destructive happens.
 *
 * ✅ **APPLY REDACTIONS IS LIVE — §179 step 5b, 2026-08-31.** It purges text,
 * vector paths, images and annotations from the page's byte stream through
 * `applyRedactions`, and the words are gone from the FILE rather than from the
 * live objects a reader happens to look at.
 *
 * ⚠⚠ **It is DESTRUCTIVE AND NOT UNDOABLE.** `replaceDocumentBytes` swaps the
 * document's bytes and `history` knows nothing about it, so Apply asks first and
 * says so. It stayed disabled for as long as it did because a redaction that
 * merely draws an opaque box tells the user their data is gone when it is not —
 * for this feature that is a disclosure risk, not a rough edge.
 *
 * ⚠⚠ **A PAGE THIS BUILD CANNOT PROVE IT REDACTED IS REFUSED, BY NAME — the owner's
 * ruling, 2026-08-31 — and the refusal is shown at the same volume as the
 * success.** A refused page is left untouched AND KEEPS ITS MARK, so the queue
 * still shows the work outstanding. Dropping the mark would turn a stated
 * limitation into an invisible one, which is the one outcome this feature exists
 * to prevent.
 */
type RedactionMark = Extract<Markup, { type: "redaction" }>;

export function RedactionPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const [menu, setMenu] = useState<{ x: number; y: number; mark: RedactionMarkup } | null>(null);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const activeTool = useSceneStore((s) => s.activeTool);
  const scene = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId] : undefined) ?? EMPTY_SCENE);

  const marks = useMemo(
    () =>
      scene.markups
        .filter((m): m is RedactionMark => m.type === "redaction")
        .slice()
        .sort((a, b) => a.page - b.page || b.y - a.y || a.x - b.x),
    [scene.markups],
  );

  /**
   * ⚠⚠ **BOTH gestures, and they produce the SAME mark.** Select Redact builds
   * `type: "redaction"` markups out of a text selection; Rectangle Redact builds
   * one from a drag. `marks` above collects on `m.type === "redaction"`, so both
   * land in this list, in this count, and in the same Apply — **nothing here
   * needs to know which tool drew a mark, and nothing here asks.**
   */
  const rectTool = () => useSceneStore.getState().setActiveTool("redaction");
  const selectTool = () => useSceneStore.getState().setActiveTool("redactselect");

  /**
   * Apply — §179 step 5b.
   *
   * ⚠⚠ **DESTRUCTIVE AND NOT UNDOABLE.** `replaceDocumentBytes` swaps the
   * document's bytes; `history` knows nothing about it. So Apply asks first, in
   * the panel rather than through a dialog, and says which of the two things it
   * is about to do cannot be taken back.
   *
   * ⚠⚠ **A REFUSED PAGE IS NAMED, at the same volume as a success — the owner's
   * ruling, 2026-08-31.** A page this build cannot prove it redacted is left
   * untouched, and its mark is KEPT so the queue still shows work outstanding.
   * Silently dropping the mark would turn a stated limitation into an invisible
   * one, which is the failure this whole feature exists to avoid.
   */
  const [confirming, setConfirming] = useState(false);
  /**
   * ⚠⚠ **THE REPORT IS DERIVED FROM BYTES THAT SOMETHING ELSE CAN REPLACE.**
   * A conductor action — the AI, the MCP bridge, an Action Wizard macro —
   * swaps the document's bytes without telling this panel, so a report reading
   * *"redacted 1 page"* would go on describing a document that no longer
   * exists. On this panel that is not a display bug: it is a claim about what
   * was purged from a file, left standing over a different file.
   *
   * ⚠ Our OWN write emits the same event, so it is ignored once — otherwise the
   * report is cleared by the very apply that produced it.
   */
  const ownWrite = useRef(false);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<ApplyRedactionsResult | null>(null);
  const [verifyReport, setVerifyReport] = useState<RedactionVerificationReport | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [excludedIds, setExcludedIds] = useState<ReadonlySet<string>>(new Set());

  const burnMarks = useMemo(
    () => marks.filter((m) => !excludedIds.has(m.id)),
    [marks, excludedIds],
  );
  const queueSummary = useMemo(() => summarizeRedactionQueue(burnMarks), [burnMarks]);

  useEffect(() => {
    if (marks.length === 0) {
      setConfirming(false);
      setExcludedIds(new Set());
    } else {
      const liveIds = new Set(marks.map((m) => m.id));
      setExcludedIds((prev) => {
        const next = new Set([...prev].filter((id) => liveIds.has(id)));
        return next.size === prev.size ? prev : next;
      });
    }
  }, [marks]);

  /*
   * ⚠ The Menu Bar's Apply Redactions asks through the bus rather than doing the
   * work itself, so the confirmation below is the ONLY confirmation and there is
   * one implementation of the destructive path. ⚠⚠ It is ignored when nothing is
   * queued — a confirmation offering to purge zero marks is a dialog that can
   * only be answered wrongly.
   */
  useEffect(
    () => bus.on("redaction:apply", () => { if (activeDocId && marks.length > 0) setConfirming(true); }),
    [activeDocId, marks.length],
  );

  useEffect(
    () =>
      bus.on("document:bytesChanged", (e) => {
        if (e.docId !== activeDocId) return;
        if (ownWrite.current) { ownWrite.current = false; return; }
        setReport(null);
        setVerifyReport(null);
        setFailure(null);
      }),
    [activeDocId],
  );

  const runApply = async () => {
    if (!activeDocId) return;
    const runtime = docRegistry.get(activeDocId) as { pdfBytes?: ArrayBuffer } | undefined;
    const source = runtime?.pdfBytes;
    if (!source) {
      setFailure("This document's bytes are not available, so nothing was changed.");
      setConfirming(false);
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      /*
       * ⚠⚠ **`markupRotation`, not `m.rotation` — `RedactionMarkup` does not
       * DECLARE a rotation and can still carry one.** `setMarkupRotation` writes
       * the field onto any markup through a cast, and `exportPdf`'s bake reads it
       * back with this same accessor, so a rotated mark is drawn rotated. Reading
       * the undeclared field directly does not typecheck; ignoring it would
       * redact the unrotated box — a different region from the one on screen,
       * which is the exact bug the bake shipped with once.
       */
      const docMarks: DocumentMark[] = burnMarks.map((m) => {
        const rotation = markupRotation(m);
        return {
          page: m.page,
          x: m.x,
          y: m.y,
          width: m.width,
          height: m.height,
          ...(rotation ? { rotation } : {}),
        };
      });
      if (docMarks.length === 0) {
        setFailure("Select at least one redaction mark in the review checklist before applying.");
        setConfirming(false);
        return;
      }
      const expectations = burnMarks
        .filter((m) => (m.coveredText ?? "").trim().length >= 2)
        .map((m) => ({
          page: m.page,
          coveredText: [(m.coveredText ?? "").trim()],
          rect: { x: m.x, y: m.y, width: m.width, height: m.height },
        }));
      const result = await applyRedactions(new Uint8Array(source), docMarks, {
        decodeRasterImage: decodeBrowserRasterImage,
      });
      ownWrite.current = true;
      // ⚠ EXACTLY these bytes, never `.buffer.slice(0)` — see `sourceHygiene.test.ts`.
      const out = result.bytes;
      await replaceDocumentBytes(activeDocId, out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer);

      /* ⚠ Only the marks whose page was actually applied are spent. A mark over
         a refused page still describes work that has not happened. */
      const done = new Set(result.pages.filter((p) => p.applied).map((p) => p.page));
      const spent = burnMarks.filter((m) => done.has(m.page)).map((m) => m.id);
      if (spent.length) history.execute(new DeleteMarkupsCommand(activeDocId, spent));

      setReport(result);
      const vr = await verifyRedactionBurn(out, expectations.filter((e) => done.has(e.page)));
      setVerifyReport(vr);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  /**
   * The BACKGROUND menu — and on this panel it is nearly always the only one,
   * because a document with nothing marked has no rows to right-click.
   *
   * ⚠ Apply Redactions is carried here too, enabled on the same condition as the
   * toolbar button. The three surfaces must agree: this is the one panel where a
   * control that disagrees with its neighbour about what will happen to the
   * file is the most dangerous thing in the app.
   */
  const bgMenu = usePanelMenu();
  const bgItems: ContextMenuItem[] = [
    actionItem("tool.setActive", { tool: "redaction" }, {
      label: "Mark for redaction",
      disabled: !activeDocId,
      title: activeDocId ? "Drag a box over content to mark it" : "Open a document first",
    }),
    {
      label: "Apply Redactions…",
      separatorBefore: true,
      disabled: !activeDocId || marks.length === 0 || busy,
      onClick: () => setConfirming(true),
      title:
        marks.length === 0
          ? "Nothing is marked"
          : "Purge the marked content from the file. This cannot be undone.",
    },
  ];

  const goTo = (m: RedactionMark) => {
    if (!activeDocId) return;
    useDocumentsStore.getState().setCurrentPage(activeDocId, m.page);
    useSceneStore.getState().setSelection(activeDocId, [m.id]);
    revealOnPage({ docId: activeDocId, page: m.page, rect: markupBounds(m), mode: "center" });
  };

  const remove = (m: RedactionMark) => {
    if (!activeDocId) return;
    history.execute(new DeleteMarkupsCommand(activeDocId, [m.id]));
  };

  const clearAll = () => {
    setConfirming(false);
    if (!activeDocId || !marks.length) return;
    history.execute(new DeleteMarkupsCommand(activeDocId, marks.map((m) => m.id)));
  };

  /**
   * The row menu. ⚠ Apply acts on the WHOLE queue rather than on the row it was
   * opened from — the same operation the toolbar runs, so the label must not
   * read as "apply this one". It is enabled on the same condition as the other
   * two surfaces.
   */
  const rowMenuItems = (m: RedactionMarkup): ContextMenuItem[] => [
    { label: "Go to mark", onClick: () => goTo(m) },
    { label: "Remove mark", separatorBefore: true, onClick: () => remove(m) },
    { label: "Rectangle Redact", separatorBefore: true, onClick: rectTool, disabled: !activeDocId },
    { label: "Select Redact", onClick: selectTool, disabled: !activeDocId },
    {
      label: "Apply Redactions…",
      separatorBefore: true,
      onClick: () => setConfirming(true),
      disabled: !activeDocId || marks.length === 0 || busy,
    },
  ];

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
      <div className="pnl-head">
        <span className="pnl-title"><PanelTitle id="panel.redaction" /></span>
        <span className="pnl-count">{marks.length}</span>
      </div>

      <div className="pnl-toolbar">
        {/*
          ⚠ Both titles keep the sentence the tool hints keep: a mark COVERS and
          does not REMOVE until Apply. The panel is where somebody arrives
          already intending to redact, which is exactly where the distinction is
          easiest to assume and worst to get wrong.
        */}
        <button
          className={`tool${activeTool === "redaction" ? " active" : ""}`}
          onClick={rectTool}
          disabled={!activeDocId}
          title="Drag to mark an area for redaction"
        >
          Rectangle
        </button>
        <button
          className={`tool${activeTool === "redactselect" ? " active" : ""}`}
          onClick={selectTool}
          disabled={!activeDocId}
          title="Select text to mark for redaction"
        >
          Select Text
        </button>
        <button
          className={marks.length > 0 ? "btn" : "tool"}
          onClick={() => setConfirming(true)}
          disabled={!activeDocId || marks.length === 0 || busy}
          title={
            marks.length === 0
              ? "Nothing is marked"
              : "Purge marked content from the file. This cannot be undone."
          }
        >
          {busy ? "Applying…" : marks.length > 0 ? `Apply (${marks.length})…` : "Apply…"}
        </button>
        {marks.length > 0 && (
          <button
            className="tool"
            onClick={clearAll}
            disabled={busy}
            title="Remove all queued redaction marks (undoable)"
          >
            {tr("redact.clearAll")}
          </button>
        )}
      </div>

      {/*
        ⚠ BELOW the two drawing gestures and ABOVE the "a mark covers" warning:
        Search and Redact is a third way to MARK, so it belongs with the other
        two, and the warning has to sit under all three rather than between them.
      */}
      <SearchRedact activeDocId={activeDocId} />

      {/* ⚠⚠ Stated plainly and permanently, not as a dismissible toast. */}
      <p className={marks.length > 0 ? "pnl-note err" : "pnl-note"}>
        Marks only preview redactions — content stays in the file until you click{" "}
        <strong>Apply</strong>.
      </p>
      {verifyReport && (
        <p
          className={verifyReport.passed ? "pnl-note" : "pnl-note err"}
          data-testid="redact-verify-badge"
        >
          {verifyReport.passed
            ? verifyReport.checkedCount > 0
              ? `Verified burn: 0 residual strings across ${verifyReport.checkedCount} checked.`
              : "Burn complete (no captured text strings to re-check)."
            : `Warning: ${verifyReport.residualCount} residual string(s) still detected in content stream.`}
        </p>
      )}

      {confirming && (
        <div className="pnl-note--warn">
          <p className="pnl-note err">
            Permanently redact {burnMarks.length} of {marks.length} mark{marks.length === 1 ? "" : "s"} across {queueSummary.pages.length} page{queueSummary.pages.length === 1 ? "" : "s"}?{" "}
            <strong>This cannot be undone.</strong>
          </p>
          <div className="pnl-section" data-testid="redact-review-drawer">
            <div className="pnl-subhead">
              Pre-Burn Review ({queueSummary.pages.map((p) => `p.${p.page + 1}: ${p.count}`).join(" · ") || "0 selected"})
            </div>
            <ul className="pnl-list" role="list" style={{ maxHeight: 140, overflowY: "auto" }}>
              {marks.map((m) => {
                const include = !excludedIds.has(m.id);
                return (
                  <li key={m.id}>
                    <label className="pnl-check">
                      <input
                        type="checkbox"
                        checked={include}
                        onChange={(e) => {
                          setExcludedIds((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.delete(m.id);
                            else next.add(m.id);
                            return next;
                          });
                        }}
                      />
                      <span>
                        p.{resolvePageLabel(activeDocId, m.page, null)} —{" "}
                        {m.overlayText || m.coveredText || `${Math.round(m.width)}×${Math.round(m.height)} pt`}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
          <div className="pnl-btnrow">
            <button className="btn" onClick={runApply} disabled={busy || burnMarks.length === 0}>
              {busy ? "Applying…" : `Purge ${burnMarks.length} now`}
            </button>
            <button className="tool" onClick={() => setConfirming(false)} disabled={busy}>
              {tr("redact.cancel")}
            </button>
          </div>
        </div>
      )}

      {failure && <p className="pnl-note err">Nothing was changed: {failure}</p>}

      {report && (
        <>
          <p className="pnl-note">
            Redacted {report.pagesApplied} page{report.pagesApplied === 1 ? "" : "s"}
            {report.imagesMasked > 0 ? `, masked ${report.imagesMasked} scanned image${report.imagesMasked === 1 ? "" : "s"}` : ""}
            {report.annotsRemoved > 0 ? `, removed ${report.annotsRemoved} annotation${report.annotsRemoved === 1 ? "" : "s"}` : ""}
            {/* ⚠⚠ §34 — A DESCRIPTION OF REDACTED CONTENT IS SOMETHING TAKEN, so it is
                reported like the annotations rather than done quietly. A tagged figure's
                `/Alt` survived a redaction until 2026-09-18 and was extractable from the
                saved file with the picture gone (`docs/SPIKE_A11Y.md` §2). */}
            {report.altTextsStripped > 0
              ? `, stripped ${report.altTextsStripped} alt-text description${report.altTextsStripped === 1 ? "" : "s"}`
              : ""}
            {report.pieceInfoStripped > 0
              ? `, purged ${report.pieceInfoStripped} PieceInfo block${report.pieceInfoStripped === 1 ? "" : "s"}`
              : ""}
            .{" "}Save the document to keep the change.
          </p>
          {/* ⚠⚠ The refusals, at the same volume as the success — the owner's ruling.
              A page that could not be redacted is the thing a user most needs to
              be told, and it keeps its mark so the queue still shows it. */}
          {report.pagesRefused > 0 && (
            <p className="pnl-note err">
              <strong>{report.pagesRefused} page{report.pagesRefused === 1 ? "" : "s"} could not be redacted</strong> and
              {report.pagesRefused === 1 ? " was" : " were"} left unchanged — their marks are still queued.
              {report.pages.filter((p) => !p.applied).map((p) => (
                <span key={p.page}> Page {p.page + 1}: {p.refusals[0]?.reason ?? "no reason given"}.</span>
              ))}
            </p>
          )}
          {report.stranded.length > 0 && (
            <p className="pnl-note err">
              <strong>Incomplete:</strong> {report.stranded.length} comment
              {report.stranded.length === 1 ? "" : "s"} linked to redacted content could not be removed, because
              {report.stranded.length === 1 ? " its" : " their"} page was refused.
            </p>
          )}
          {report.thumbsStripped > 0 && (
            <p className="pnl-note--warn">
              Removed {report.thumbsStripped} cached page thumbnail{report.thumbsStripped === 1 ? "" : "s"} to prevent
              leaks (viewers regenerate them).
            </p>
          )}
          {report.inferredExtents > 0 && (
            <p className="pnl-note--warn">
              Note: {report.inferredExtents} inline image bound
              {report.inferredExtents === 1 ? " was" : "s were"} estimated; review redacted pages before sharing.
            </p>
          )}
        </>
      )}

      <div className="pnl-body pnl-scroll" onContextMenu={bgMenu.open}>
        {!activeDocId ? (
          <p className="pnl-note">Open a document to mark content for redaction.</p>
        ) : marks.length === 0 ? (
          <p className="pnl-note">
            No marks queued. Use <strong>Rectangle</strong>, <strong>Select Text</strong>, or <strong>Find</strong>{" "}
            above to mark content.
          </p>
        ) : (
          <ul className="pnl-flags" role="list">
            {marks.map((m) => (
              <li key={m.id}>
                <button
                  className={`pnl-flag-row${scene.selection.includes(m.id) ? " sel" : ""}`}
                  onClick={() => goTo(m)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setMenu({ x: e.clientX, y: e.clientY, mark: m });
                  }}
                  title={m.coveredText ? `Covers: ${m.coveredText}` : "Go to this mark"}
                >
                  <span className="pnl-flag-chip" style={{ background: "#000000" }} aria-hidden="true" />
                  <span className="pnl-flag-label">
                    {m.overlayText || m.coveredText || `${Math.round(m.width)}×${Math.round(m.height)} pt`}
                  </span>
                  <span className="pnl-flag-page">p. {resolvePageLabel(activeDocId, m.page, null)}</span>
                </button>
                <button className="pnl-flag-del" onClick={() => remove(m)} title="Remove this mark">
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={rowMenuItems(menu.mark)} onClose={() => setMenu(null)} />
      )}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}
