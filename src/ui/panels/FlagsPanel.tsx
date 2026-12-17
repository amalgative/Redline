import { useEffect, useMemo, useRef, useState } from "react";
import type { DockviewPanelApi } from "dockview-react";
import { PanelTitle } from "./PanelTitle";
import { useDockOrientation } from "./useDockOrientation";
import { history } from "../../engine/commands/history";
import { DeleteMarkupsCommand, ModifyMarkupsCommand } from "../../engine/commands/markupCommands";
import { CompositeCommand, FlagsCommand } from "../../engine/commands/flagCommands";
import { useDocumentsStore } from "../../state/documentsStore";
import { EMPTY_SCENE, useSceneStore } from "../../state/sceneStore";
import { useFlagsStore } from "../../state/flagsStore";
import { useSettingsStore } from "../../state/settingsStore";
import { resolvePageLabel } from "../../state/pageModelStore";
import { type FlagMarkup, type MarkupAudio, type MarkupPhoto, type MarkupVideo } from "../../engine/scene/markup";
import { addPhotoToMarkup, removePhotoFromMarkup } from "../../engine/scene/markupPhotos";
import {
  addAudioToMarkup,
  MAX_VOICE_NOTE_SECONDS,
  formatAudioDuration,
  removeAudioFromMarkup,
  updateAudioLabel,
} from "../../engine/scene/markupAudio";
import {
  addVideoToMarkup,
  removeVideoFromMarkup,
  updateVideoLabel,
} from "../../engine/scene/markupVideo";
import { CameraCaptureButton, useVoiceRecorder } from "../MediaCaptureControls";
import {
  describeFlagAction,
  flagViews,
  reorderedKeys,
  type FlagRect,
  type FlagView,
} from "../../engine/flags/flags";
import { runFlagAction } from "../../engine/flags/runFlagAction";
import { FlagPropertiesDialog, type FlagProps } from "../FlagPropertiesDialog";
import { FlagActionDialog } from "../FlagActionDialog";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { useShell } from "../shell/ShellContext";
import { redlineHost } from "../../licensing/redlineHost";
import { useAppStore } from "../../state/store";
import { launchExternal } from "../launchExternal";
import { bus } from "../../ipc/bus";
import { conductor } from "../../engine/conductor/conductor";
import { PanelMenu, actionItem, usePanelMenu } from "./panelMenu";

const FLAG_COLORS = ["#ef4a4a", "#f59e0b", "#22c55e", "#3b82f6", "#a855f7"] as const;

/**
 * Flags panel (Feature_list.md §1554-1651).
 *
 * A flag is NOT necessarily a markup, so this panel is not a filter over
 * `scene.markups`: it merges LINKED flags (flag markups, owned by the scene)
 * with UNLINKED flags (panel-only records in `flagsStore`) into one ordered
 * list — see `engine/flags/flags.ts`.
 *
 * Toolbar (§1560-1570): Flag (add linked) · Add (add unlinked) · Delete ·
 * Action · Properties. Rows show a link symbol on linked flags (§1576) and
 * extend to full width on the current page (§1644); drag a row to reorder
 * (§1647).
 */
export function FlagsPanel({ api }: { api: DockviewPanelApi }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const shell = useShell();
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const doc = useDocumentsStore((s) => s.documents.find((d) => d.id === s.activeDocId));
  const scene = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId] : undefined) ?? EMPTY_SCENE);
  const activeTool = useSceneStore((s) => s.activeTool);
  const activeFlagDefaults = useSceneStore((s) => s.activeFlagDefaults);
  const docFlags = useFlagsStore((s) => s.ofDoc(activeDocId));

  const [selected, setSelected] = useState<string | null>(null);
  const [propsFor, setPropsFor] = useState<FlagView | null>(null);
  const [actionFor, setActionFor] = useState<FlagView | null>(null);
  const [pickedRect, setPickedRect] = useState<{ page: number; rect: FlagRect } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; flag: FlagView } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [thisPageOnly, setThisPageOnly] = useState(false);
  const dragKey = useRef<string | null>(null);

  useEffect(() => {
    setSelected(null);
    setMenu(null);
    setPropsFor(null);
    setActionFor(null);
  }, [activeDocId]);

  const flagMarkups = useMemo(
    () => scene.markups.filter((m): m is FlagMarkup => m.type === "flag"),
    [scene.markups],
  );
  const views = useMemo(() => flagViews(docFlags, flagMarkups), [docFlags, flagMarkups]);
  const markupById = useMemo(() => new Map(flagMarkups.map((m) => [m.id, m])), [flagMarkups]);
  const sel = views.find((v) => v.key === selected) ?? null;
  const activeFlag = propsFor ? (views.find((v) => v.key === propsFor.key) ?? propsFor) : null;

  const patchFlagMedia = (
    v: FlagView,
    patchFn: <T extends { photos?: MarkupPhoto[]; audioNotes?: MarkupAudio[]; videos?: MarkupVideo[] }>(item: T) => T,
    label: string,
  ) => {
    if (!activeDocId) return;
    if (v.linked) {
      const m = markupById.get(v.id);
      if (!m) return;
      history.execute(new ModifyMarkupsCommand(activeDocId, [m], [patchFn(m)]));
      return;
    }
    const rec = docFlags.unlinked.find((r) => r.id === v.id);
    if (!rec) return;
    history.execute(
      new FlagsCommand(activeDocId, label, () => {
        useFlagsStore.getState().replaceUnlinked(activeDocId, patchFn(rec));
      }),
    );
  };

  const flagVoiceTargetRef = useRef<FlagView | null>(null);
  const voiceRec = useVoiceRecorder((clip) => {
    const target = flagVoiceTargetRef.current ?? sel;
    flagVoiceTargetRef.current = null;
    if (target) patchFlagMedia(target, (it) => addAudioToMarkup(it, clip), "Flag voice note");
  });

  // A rectangle dragged for Snapshot View comes back on the bus; reopen the
  // Action dialog on the flag that asked for it, with the rect filled in.
  const awaitingRect = useRef<FlagView | null>(null);
  useEffect(
    () =>
      bus.on("flags:snapshotPicked", (p) => {
        if (p.docId !== activeDocId) return;
        const target = awaitingRect.current;
        awaitingRect.current = null;
        useSceneStore.getState().setActiveTool("select");
        if (!target) return;
        setPickedRect({ page: p.page, rect: p.rect });
        setActionFor(target);
      }),
    [activeDocId],
  );

  // Auto-clear a failed action's message (also click-to-dismiss, like the menu bar).
  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 6000);
    return () => clearTimeout(t);
  }, [error]);

  /** Place a LINKED flag: toggle Flag placement mode on/off. */
  const togglePlaceMode = () =>
    void conductor.dispatch("tool.setActive", { tool: activeTool === "flag" ? "select" : "flag" });

  /**
   * Add an UNLINKED flag on the current page (§1597-1599) — panel-only.
   *
   * ⚠ Through `flag.create` (convention rule 5) rather than the `FlagsCommand`
   * this built inline. The action's unlinked branch is the same `newFlagRecord`
   * and the same command with the same label, so nothing about the flag changes;
   * what changes is that the toolbar, the background menu and an AI client all
   * make one.
   *
   * ⚠ The panel still SELECTS the new row, and it has to read the id back out of
   * the dispatch to do it — the action mints it. Selecting a flag is view state
   * and stays here.
   */
  const addUnlinked = () => {
    if (!activeDocId) return;
    void conductor
      .dispatch("flag.create", { docId: activeDocId, page: doc?.currentPage ?? 0 })
      .then((r) => {
        if (r.ok) setSelected(`u:${(r.result as { id: string }).id}`);
      });
  };

  const remove = (v: FlagView) => {
    if (!activeDocId) return;
    if (v.linked) history.execute(new DeleteMarkupsCommand(activeDocId, [v.id]));
    else
      history.execute(
        new FlagsCommand(activeDocId, "Delete flag", () => {
          useFlagsStore.getState().removeUnlinked(activeDocId, v.id);
        }, v.title),
      );
    if (selected === v.key) setSelected(null);
  };

  /** Run the flag's Action (§1614) — the row's primary click. */
  const activate = (v: FlagView) => {
    if (!activeDocId) return;
    setSelected(v.key);
    if (v.linked) useSceneStore.getState().setSelection(activeDocId, [v.id]);
    const err = runFlagAction(activeDocId, v, markupById.get(v.id), {
      openFile: shell.openRecent,
      openExternal: (url) =>
        launchExternal(url, () => redlineHost.openExternal(url), (m) =>
          useAppStore.getState().setError?.(m),
        ),
    });
    if (err) setError(err);
  };

  /** Apply Flag Properties. Title/colour write through to a linked flag's markup
   *  (they cannot differ, §1607-1608); bold/italic is panel-only either way. */
  const applyProps = (v: FlagView, p: FlagProps, setAsDefault: boolean) => {
    if (!activeDocId) return;
    const styleCmd = new FlagsCommand(activeDocId, "Flag properties", () => {
      if (v.linked) useFlagsStore.getState().setLinkedStyle(activeDocId, v.id, { bold: p.bold, italic: p.italic });
      else {
        const rec = docFlags.unlinked.find((r) => r.id === v.id);
        if (rec)
          useFlagsStore
            .getState()
            .replaceUnlinked(activeDocId, { ...rec, title: p.title, color: p.color, bold: p.bold, italic: p.italic });
      }
    }, p.title);

    const markup = v.linked ? markupById.get(v.id) : undefined;
    if (markup) {
      const next: FlagMarkup = { ...markup, label: p.title || undefined, strokeColor: p.color };
      history.execute(
        new CompositeCommand("Flag properties", [
          new ModifyMarkupsCommand(activeDocId, [markup], [next]),
          styleCmd,
        ], p.title),
      );
    } else {
      history.execute(styleCmd);
    }

    // §1610-1612: Set as Default is for unlinked flags only.
    if (setAsDefault && !v.linked) {
      useSettingsStore
        .getState()
        .update((s) => ({ ...s, flagDefaults: { color: p.color, bold: p.bold, italic: p.italic } }));
    }
  };

  const applyAction = (v: FlagView, action: FlagView["action"]) => {
    if (!activeDocId || v.linked) return; // linked actions are fixed (§1615)
    const rec = docFlags.unlinked.find((r) => r.id === v.id);
    if (!rec) return;
    history.execute(
      new FlagsCommand(activeDocId, "Flag action", () => {
        useFlagsStore.getState().replaceUnlinked(activeDocId, { ...rec, action });
      }),
    );
  };

  /** Get Rectangle: close the dialog, arm the snapshot-region tool, and wait for
   *  the drag to come back on the bus. */
  const getRectangle = (v: FlagView) => {
    awaitingRect.current = v;
    setActionFor(null);
    setPickedRect(null);
    useSceneStore.getState().setActiveTool("snapshotregion");
  };

  const onDrop = (targetKey: string) => {
    const key = dragKey.current;
    dragKey.current = null;
    if (!activeDocId || !key || key === targetKey) return;
    const to = views.findIndex((v) => v.key === targetKey);
    if (to < 0) return;
    const order = reorderedKeys(views, key, to);
    history.execute(
      new FlagsCommand(activeDocId, "Reorder flags", () => {
        useFlagsStore.getState().setOrder(activeDocId, order);
      }),
    );
  };

  const menuItems = (v: FlagView): ContextMenuItem[] => [
    { label: "Go to flag", onClick: () => activate(v) },
    ...(v.linked
      ? []
      : [{ label: "Action…", onClick: () => { setPickedRect(null); setActionFor(v); } }]),
    { label: "Properties…", onClick: () => setPropsFor(v) },
    {
      label: "Send to Sequence…",
      onClick: () =>
        bus.emit("sequence:sendOpen", {
          title: v.title || "Flag",
          notes: `Flag on page ${v.page + 1}`,
          page: v.page,
        }),
    },
    { label: "Delete", onClick: () => remove(v), separatorBefore: true },
  ];

  /**
   * The BACKGROUND menu — the two ways to make a flag, on the surface a document
   * with no flags is entirely made of.
   *
   * ⚠ Both are offered, and their labels say which is which. §1554's two kinds
   * are not interchangeable — one marks the DRAWING, one marks the SHEET — and a
   * single "Add flag" here would pick one of them on the drafter's behalf.
   */
  const bgMenu = usePanelMenu();
  const bgItems: ContextMenuItem[] = [
    actionItem("tool.setActive", { tool: "flag" }, {
      label: "Place Flag",
      disabled: !activeDocId,
      title: activeDocId ? "Place flag on page (Shift+F)" : "Open a document first",
    }),
    actionItem("flag.create", () => ({ docId: activeDocId, page: doc?.currentPage ?? 0 }), {
      label: "Page Flag",
      disabled: !activeDocId,
      title: activeDocId ? "Add panel-only flag for this page" : "Open a document first",
    }),
  ];

  const currentPage = doc?.currentPage ?? -1;
  const fq = filter.trim().toLowerCase();
  const shownViews = views.filter((v) => {
    if (thisPageOnly && v.page !== currentPage) return false;
    if (fq && !v.title.toLowerCase().includes(fq) && !describeFlagAction(v.action).toLowerCase().includes(fq)) return false;
    return true;
  });

  const stepFlag = (dir: -1 | 1) => {
    if (!shownViews.length) return;
    const idx = sel ? shownViews.findIndex((v) => v.key === sel.key) : -1;
    const nextIdx = idx < 0 ? (dir > 0 ? 0 : shownViews.length - 1) : (idx + dir + shownViews.length) % shownViews.length;
    activate(shownViews[nextIdx]!);
  };

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
      <div className="pnl-head">
        <span className="pnl-title"><PanelTitle id="panel.flags" /></span>
        <span className="pnl-count">{views.length}</span>
      </div>
      {/* Flags toolbar — §1560-1570. */}
      <div className="pnl-toolbar">
        <button
          className={`tool${activeTool === "flag" ? " sel" : ""}`}
          onClick={togglePlaceMode}
          disabled={!activeDocId}
          title={activeTool === "flag" ? "Exit flag placement mode" : "Place flag on page (Shift+F)"}
        >
          Place Flag
        </button>
        <button className="tool" onClick={addUnlinked} disabled={!activeDocId} title="Add panel-only flag for this page">
          Page Flag
        </button>
        <button className="tool" onClick={() => sel && remove(sel)} disabled={!sel} title="Delete selected flag">
          Delete
        </button>
        <button
          className="tool"
          onClick={() => { setPickedRect(null); if (sel) setActionFor(sel); }}
          disabled={!sel || sel.linked}
          title={sel?.linked ? "Linked flags always jump to their marker" : "Set selected flag's action"}
        >
          Action
        </button>
        <button className="tool" onClick={() => sel && setPropsFor(sel)} disabled={!sel} title="Flag properties">
          Properties
        </button>
        <CameraCaptureButton
          label="📷"
          disabled={!sel}
          title={sel ? "Capture or attach site photo to selected flag" : "Select a flag first"}
          onCaptured={(ph) => sel && patchFlagMedia(sel, (it) => addPhotoToMarkup(it, ph), "Flag photo")}
          onError={(msg) => setError(msg)}
        />
        <button
          type="button"
          className={`tool${voiceRec.recording ? " sel" : ""}`}
          aria-pressed={voiceRec.recording}
          disabled={!sel || voiceRec.busy}
          title={
            voiceRec.recording
              ? "Stop and attach voice note to flag"
              : sel
                ? "Record voice note on selected flag"
                : "Select a flag first"
          }
          onClick={() => {
            if (voiceRec.recording) {
              voiceRec.stop();
            } else if (sel) {
              flagVoiceTargetRef.current = sel;
              void voiceRec.start();
            }
          }}
        >
          {voiceRec.recording
            ? `■ ${formatAudioDuration(voiceRec.elapsedSec)}/${formatAudioDuration(MAX_VOICE_NOTE_SECONDS)}`
            : voiceRec.busy
              ? "Saving…"
              : "🎙"}
        </button>
        {shownViews.length > 1 && (
          <>
            <button className="tool" onClick={() => stepFlag(-1)} title="Previous flag">
              ‹
            </button>
            <button className="tool" onClick={() => stepFlag(1)} title="Next flag">
              ›
            </button>
          </>
        )}
      </div>
      {activeTool === "flag" && activeDocId && (
        <div className="pnl-place-bar">
          <input
            type="text"
            className="pnl-inp"
            placeholder="Flag label (optional) — click sheet to place…"
            aria-label="Next flag label"
            value={activeFlagDefaults.label}
            onChange={(e) => useSceneStore.getState().setActiveFlagDefaults({ label: e.target.value })}
          />
          <div className="pnl-place-colors" role="group" aria-label="Next flag colour">
            {FLAG_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className={`pnl-color-dot${activeFlagDefaults.color === c ? " sel" : ""}`}
                style={{ backgroundColor: c }}
                onClick={() =>
                  useSceneStore.getState().setActiveFlagDefaults({
                    color: activeFlagDefaults.color === c ? null : c,
                  })
                }
                title={activeFlagDefaults.color === c ? "Use default flag colour" : `Set next flag colour ${c}`}
                aria-label={`Flag colour ${c}`}
              />
            ))}
            <button
              type="button"
              className="tool"
              onClick={() => void conductor.dispatch("tool.setActive", { tool: "select" })}
              title="Finish placing flags"
            >
              Done
            </button>
          </div>
        </div>
      )}
      {views.length > 0 && (
        <div className="pnl-toolbar">
          <input
            type="text"
            className="pnl-search-input"
            placeholder="Filter flags…"
            aria-label="Filter flags"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {filter && (
            <button type="button" className="tool" onClick={() => setFilter("")} aria-label="Clear filter" title="Clear filter">
              ×
            </button>
          )}
          <label className="pnl-check" title="Show only flags on this page">
            <input type="checkbox" checked={thisPageOnly} onChange={(e) => setThisPageOnly(e.target.checked)} />
            This page
          </label>
        </div>
      )}
      {error && <p className="pnl-note err" onClick={() => setError(null)}>{error}</p>}
      {voiceRec.error && (
        <p className="pnl-note err" onClick={voiceRec.clearError}>{voiceRec.error}</p>
      )}
      <div className="pnl-body pnl-scroll" onContextMenu={bgMenu.open}>
        {!activeDocId ? (
          <p className="pnl-note">Open a document to see its flags.</p>
        ) : views.length === 0 ? (
          <p className="pnl-note">
            No flags. Place a flag on the page (Shift+F) or add a page flag.
          </p>
        ) : shownViews.length === 0 ? (
          <p className="pnl-note">No flags match that filter.</p>
        ) : (
          <ul className="pnl-flags" role="list">
            {shownViews.map((v) => (
              <li
                key={v.key}
                draggable
                onDragStart={() => (dragKey.current = v.key)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  onDrop(v.key);
                }}
              >
                <button
                  className={
                    `pnl-flag-row${v.key === selected ? " sel" : ""}` +
                    // §1644: a flag on the page you're looking at runs full width.
                    (v.page === currentPage ? " oncur" : "")
                  }
                  onClick={() => activate(v)}
                  onDoubleClick={() => setPropsFor(v)}
                  onKeyDown={(e) => {
                    if (e.key === "F2") {
                      e.preventDefault();
                      setPropsFor(v);
                    } else if (e.key === "Delete" || e.key === "Backspace") {
                      e.preventDefault();
                      remove(v);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setSelected(v.key);
                    setMenu({ x: e.clientX, y: e.clientY, flag: v });
                  }}
                  title={describeFlagAction(v.action)}
                >
                  <span className="pnl-flag-chip" style={{ background: v.color }} aria-hidden="true" />
                  <span
                    className="pnl-flag-label"
                    style={{ fontWeight: v.bold ? 700 : undefined, fontStyle: v.italic ? "italic" : undefined }}
                  >
                    {v.title}
                  </span>
                  <span className="pnl-flag-page">p. {resolvePageLabel(activeDocId, v.page, null)}</span>
                  {(v.photos?.length ?? 0) > 0 && (
                    <span className="pnl-photo-badge" title={`${v.photos!.length} photo${v.photos!.length === 1 ? "" : "s"}`}>
                      📷 {v.photos!.length}
                    </span>
                  )}
                  {(v.audioNotes?.length ?? 0) > 0 && (
                    <span className="pnl-photo-badge" title={`${v.audioNotes!.length} voice note${v.audioNotes!.length === 1 ? "" : "s"}`}>
                      🎙 {v.audioNotes!.length}
                    </span>
                  )}
                  {(v.videos?.length ?? 0) > 0 && (
                    <span className="pnl-photo-badge" title={`${v.videos!.length} video clip${v.videos!.length === 1 ? "" : "s"}`}>
                      🎥 {v.videos!.length}
                    </span>
                  )}
                  {/* §1576: linked flags carry a symbol, unlinked ones don't. */}
                  {v.linked && <span className="pnl-flag-link" title="Linked to page marker">⛓</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems(menu.flag)}
          onClose={() => setMenu(null)}
        />
      )}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
      <FlagPropertiesDialog
        flag={activeFlag}
        onClose={() => setPropsFor(null)}
        onApply={(p, asDefault) => propsFor && applyProps(propsFor, p, asDefault)}
        onAddPhoto={(f, ph) => patchFlagMedia(f, (it) => addPhotoToMarkup(it, ph), "Flag photo")}
        onRemovePhoto={(f, pid) => patchFlagMedia(f, (it) => removePhotoFromMarkup(it, pid), "Remove flag photo")}
        onAddAudio={(f, clip) => patchFlagMedia(f, (it) => addAudioToMarkup(it, clip), "Flag voice note")}
        onRemoveAudio={(f, aid) => patchFlagMedia(f, (it) => removeAudioFromMarkup(it, aid), "Remove voice note")}
        onRenameAudio={(f, aid, lbl) => patchFlagMedia(f, (it) => updateAudioLabel(it, aid, lbl), "Rename voice note")}
        onAddVideo={(f, clip) => patchFlagMedia(f, (it) => addVideoToMarkup(it, clip), "Flag video clip")}
        onRemoveVideo={(f, vid) => patchFlagMedia(f, (it) => removeVideoFromMarkup(it, vid), "Remove video clip")}
        onRenameVideo={(f, vid, lbl) => patchFlagMedia(f, (it) => updateVideoLabel(it, vid, lbl), "Rename video clip")}
      />
      <FlagActionDialog
        flag={actionFor}
        pageCount={doc?.pageCount ?? 1}
        pickedRect={pickedRect}
        onGetRectangle={() => actionFor && getRectangle(actionFor)}
        onClose={() => { setActionFor(null); setPickedRect(null); }}
        onApply={(a) => actionFor && applyAction(actionFor, a)}
      />
    </div>
  );
}
