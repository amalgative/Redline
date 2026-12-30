import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../useT";
import { PanelTitle } from "./PanelTitle";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import { buildDraftHandoffUrls } from "../../engine/interop/draftPickups";
import { hasTauri, openSuiteUrl } from "../../ipc/commands";
import type { DockviewPanelApi } from "dockview-react";
import { useDockOrientation } from "./useDockOrientation";
import { useDocumentsStore } from "../../state/documentsStore";
import { EMPTY_SCENE, useSceneStore } from "../../state/sceneStore";
import { useCalibrationStore } from "../../state/calibrationStore";
import { useSettingsStore } from "../../state/settingsStore";
import { resolveAssemblies, rollupAssemblies } from "../../engine/measure/assemblies";
import { computeBidRollup, exportBidRollupCsv } from "../../engine/measure/bidRollup";
import { saveTextViaPicker } from "../../ipc/commands";
import { useSpacesStore } from "../../state/spacesStore";
import { useModel3DStore } from "../../state/model3dStore";
import { matchSpaceToBimRoom, type BimRoomInfo } from "../../engine/model3d/roomLink";
import { bus } from "../../ipc/bus";

const EMPTY_BIM_ROOMS: BimRoomInfo[] = [];
import { history } from "../../engine/commands/history";
import { DeleteSpaceCommand, SpacesCommand } from "../../engine/commands/spaceCommands";
import { useFlagsStore } from "../../state/flagsStore";
import { useLinksStore } from "../../state/linksStore";
import { resolvePageLabel } from "../../state/pageModelStore";
import { applySpaceDelete, markupsInSpace, spaceBounds, type Space } from "../../engine/spaces/spaces";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { Select } from "../common/Select";
import { promptAction } from "../../state/promptStore";
import { conductor } from "../../engine/conductor/conductor";
import { PanelMenu, actionItem, usePanelMenu } from "./panelMenu";
import { SPACE_STATUS_COLORS, matchSpacesToSequenceSnapshot, readSequenceSheet } from "../../ipc/sequenceClient";
import {
  defaultSequenceServerUrl, loadStoredSequenceTarget, saveStoredSequenceTarget, tokenForSequenceServer,
} from "../SendToSequenceDialog";

/**
 * Spaces panel (Feature_list.md §137, §1630-1634).
 *
 * Spaces are thinly specified — there is no panel section for them the way there
 * is for Flags or Links. The definition is §137: **"visual rooms/zones for
 * auto-tagging markups"**. So the panel shows each zone and, crucially, **how
 * many markups fall inside it** — that count IS the auto-tagging, computed live
 * from geometry rather than stored, so it can't go stale when a markup or a zone
 * moves.
 *
 * **§1634 on delete:** an action that jumped to a deleted Space becomes a
 * Snapshot View of the area it occupied. Flags and hyperlinks are both rewritten
 * here, so no action is left pointing at nothing.
 *
 * ⚠ **This used to say Spaces were rectangles and Dynamic Fill was a separate
 * unbuilt feature. Both were wrong.** The model is a polygon, containment
 * handles concavity, the `spacepoly` tool draws one directly, and Dynamic Fill
 * (§649) creates Spaces from content-layer shapes via `spaceFromFill`.
 * `probe-spaces.mjs` and `probe-dynamicfill.mjs` drive both. Corrected 2026-08-05.
 */
export function SpacesPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const spaces = useSpacesStore((s) => s.ofDoc(activeDocId).spaces);
  const scene = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId] : undefined) ?? EMPTY_SCENE);
  const [sel, setSel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [seqOpen, setSeqOpen] = useState(false);
  const [seqServer, setSeqServer] = useState(() => loadStoredSequenceTarget().serverUrl || defaultSequenceServerUrl());
  const [seqRoomId, setSeqRoomId] = useState(() => loadStoredSequenceTarget().roomId);
  const [seqSheetId, setSeqSheetId] = useState(() => loadStoredSequenceTarget().sheetId);
  const [seqBusy, setSeqBusy] = useState(false);
  const [savedColors, setSavedColors] = useState<Record<string, string> | null>(null);
  // ⚠ Carries the Space, not just its id: the row it was opened on is the thing
  // the items act on, and re-deriving it from `sel` would break the moment the
  // list re-sorts under an open menu.
  const [menu, setMenu] = useState<{ x: number; y: number; space: Space } | null>(null);

  /**
   * ⚠⚠ Forget the selection when the DOCUMENT changes.
   *
   * `sel` is a Space id and nothing cleared it, so it outlived the document it
   * belonged to. `disabled={!sel}` therefore stayed false: ✅ measured on the
   * pixels rather than by eye — with **no document open**, Rename and Delete
   * rendered at peak luminance **225** against the genuinely-disabled Draw Space
   * and Draw Polygon at **106**. Both handlers then `spaces.find(...)` a stale id
   * and silently do nothing, which is this repo's own §H7 rule inverted: a
   * control enabled for no reason that does nothing when pressed.
   *
   * ⚠ Also clears the row MENU. It carries the Space it was opened on, so a menu
   * left open across a document switch would act on a Space from the other one.
   */
  useEffect(() => {
    setSel(null);
    setMenu(null);
  }, [activeDocId]);

  const docCal = useCalibrationStore((s) => (activeDocId ? s.byDoc[activeDocId] : undefined));
  const customAssemblies = useSettingsStore((s) => s.settings.takeoffAssemblies);
  const spaceTakeoff = useMemo(() => {
    if (!spaces.length || !scene.markups.length) return null;
    const asms = resolveAssemblies(customAssemblies);
    const bom = rollupAssemblies(scene.markups, asms, docCal ?? null);
    if (!bom.length) return null;
    return computeBidRollup(bom, scene.markups, {
      groupBy: "space",
      spaces,
      overheadPct: 0,
      profitPct: 0,
      taxPct: 0,
    });
  }, [spaces, scene.markups, customAssemblies, docCal]);

  /** The live tag counts — recomputed, never cached (see the module comment). */
  const counts = useMemo(() => {
    const by = new Map<string, number>();
    for (const s of spaces) by.set(s.id, markupsInSpace(spaces, scene.markups, s).length);
    return by;
  }, [spaces, scene.markups]);

  // ⚠ Through the conductor (convention rule 5), not `setActiveTool` directly.
  // The background menu below arms the same two tools, and rule 6 is that the
  // toolbar and the menu dispatch the SAME action rather than two calls that
  // happen to agree today.
  const draw = () => void conductor.dispatch("tool.setActive", { tool: "space" });
  /** §137 — rooms are L-shaped more often than rectangular, and the model has
   *  always stored a polygon; only the tool was the limit. */
  const drawPoly = () => void conductor.dispatch("tool.setActive", { tool: "spacepoly" });

  const goTo = (s: Space) => {
    if (!activeDocId) return;
    setSel(s.id);
    const bounds = spaceBounds(s);
    revealOnPage({ docId: activeDocId, page: s.page, rect: bounds, mode: "fit" });
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    const sheetLabel = resolvePageLabel(activeDocId, s.page, null);
    bus.emit("model3d:syncFrom2D", {
      xPt: cx,
      yPt: cy,
      pageW: Math.max(612, bounds.maxX),
      pageH: Math.max(792, bounds.maxY),
      sheetLabel: sheetLabel || `Page ${s.page + 1}`,
      spaceName: s.name,
      ...(s.bimStorey ? { storeyName: s.bimStorey } : {}),
    });
  };

  useEffect(() => {
    return bus.on("model3d:roomSelected", ({ roomName, roomId, docId }) => {
      if (!activeDocId || (docId && docId !== activeDocId)) return;
      const list = useSpacesStore.getState().ofDoc(activeDocId).spaces;
      const norm = roomName.trim().toLowerCase();
      const matched =
        (roomId ? list.find((sp) => sp.bimRoomId === roomId) : undefined) ??
        list.find((sp) => (sp.bimRoomName ?? "").trim().toLowerCase() === norm) ??
        list.find((sp) => sp.name.trim().toLowerCase() === norm);
      if (matched) {
        setSel(matched.id);
        revealOnPage({ docId: activeDocId, page: matched.page, rect: spaceBounds(matched), mode: "fit" });
      }
    });
  }, [activeDocId]);

  const rename = async (s: Space) => {
    if (!activeDocId) return;
    const next = await promptAction({
      title: "Rename Space",
      label: "Space name",
      initial: s.name,
      confirmLabel: "Save",
    });
    if (next === null) return;
    const name = next.trim();
    if (!name) return;
    history.execute(
      new SpacesCommand(activeDocId, "Rename space", () => {
        useSpacesStore.getState().replace(activeDocId, { ...s, name });
      }),
    );
  };

  /**
   * §1634 — deleting a Space converts actions that jumped to it into a Snapshot
   * View of its area. Done for flags AND hyperlinks, so nothing is left dangling.
   */
  const remove = (s: Space) => {
    if (!activeDocId) return;
    // ⚠ The §1634 conversion now lives in `engine/spaces` (`applySpaceDelete`)
    // so the conductor's `space.delete` cannot ship without it. One command
    // across all three stores: undoing the delete must put the converted
    // actions back too, or a ⌘Z restores the Space while every flag that
    // jumped to it stays degraded to a Snapshot View.
    const flags = useFlagsStore.getState().ofDoc(activeDocId);
    const links = useLinksStore.getState().ofDoc(activeDocId);
    const { flags: nextFlags, links: nextLinks, converted } = applySpaceDelete(s, flags, links);

    history.execute(
      new DeleteSpaceCommand(activeDocId, () => {
        if (converted) {
          useFlagsStore.getState().setDoc(activeDocId, nextFlags);
          useLinksStore.getState().setDoc(activeDocId, nextLinks);
        }
        useSpacesStore.getState().remove(activeDocId, s.id);
      }),
    );
    if (sel === s.id) setSel(null);
    if (converted) {
      setNotice(
        `Deleted “${s.name}”. ${converted} linked action${converted === 1 ? "" : "s"} converted to Snapshot View.`,
      );
    }
  };

  /**
   * The row menu (ROADMAP "Standard panel-row menu": primary · CRUD · panel
   * verbs). Every item calls the SAME handler the toolbar button calls — the
   * convention's rule 6 in miniature, and the reason Delete keeps §1634's
   * action-conversion behaviour instead of quietly removing the zone.
   */
  const bimRooms = useModel3DStore((st) =>
    activeDocId ? (st.activeRoomsByDoc[activeDocId] ?? EMPTY_BIM_ROOMS) : EMPTY_BIM_ROOMS,
  );
  const linkSpaceToRoom = (s: Space, room: BimRoomInfo | null) => {
    if (!activeDocId) return;
    history.execute(
      new SpacesCommand(activeDocId, room ? "Link space to 3D room" : "Unlink 3D room", () => {
        const next: Space = { ...s };
        if (room) {
          next.bimRoomId = room.nodeId;
          next.bimRoomName = room.name;
          if (room.storey) next.bimStorey = room.storey;
          next.bimAreaSqM = room.areaSqM;
          next.bimVolumeCuM = room.volumeCuM;
          next.bimHeightM = room.heightM;
        } else {
          delete next.bimRoomId;
          delete next.bimRoomName;
          delete next.bimStorey;
          delete next.bimAreaSqM;
          delete next.bimVolumeCuM;
          delete next.bimHeightM;
        }
        useSpacesStore.getState().replace(activeDocId, next);
      }),
    );
  };

  const rowMenuItems = (s: Space): ContextMenuItem[] => [
    { label: "Go to space", onClick: () => goTo(s) },
    ...(s.bimRoomId
      ? [
          {
            label: "Show Linked 3D Room",
            onClick: () => {
              bus.emit("panel:open", { id: "3d-model" });
              window.setTimeout(() => bus.emit("model3d:focusElement", { elementId: s.bimRoomId! }), 80);
            },
          },
          {
            label: "Unlink 3D Room",
            onClick: () => linkSpaceToRoom(s, null),
          },
        ]
      : bimRooms.length > 0
        ? [
            {
              label: "Auto-Link Matching 3D Room",
              onClick: () => {
                const match = matchSpaceToBimRoom(s.name, bimRooms);
                if (match) linkSpaceToRoom(s, match);
                else setNotice(`No matching 3D room found for “${s.name}”.`);
              },
            },
          ]
        : []),
    { label: "Rename…", separatorBefore: true, onClick: () => void rename(s) },
    { label: "Delete", onClick: () => remove(s) },
    // Panel-specific verbs last. Drawing is not row-scoped, but a menu that can
    // only act on what already exists leaves the empty panel with no menu at
    // all — the Bookmarks panel's "Add is unreachable on exactly the documents
    // that need it" lesson, which is why these are here rather than gated.
    { label: "Draw Space", separatorBefore: true, onClick: draw, disabled: !activeDocId },
    { label: "Draw Polygon", onClick: drawPoly, disabled: !activeDocId },
  ];

  /**
   * The BACKGROUND menu — the space around the rows, and the whole panel while
   * the list is empty.
   *
   * ⚠ This panel is the one that spelled the problem out: the row menu's own
   * comment says drawing is offered there because "a menu that can only act on
   * what already exists leaves the empty panel with no menu at all". That was a
   * workaround for a surface nobody had wired. With the empty surface answering
   * for itself the two verbs are reachable where a drafter reaches for them, and
   * the row menu keeps them because a right-click on a row should not be a worse
   * menu than a right-click beside it.
   */
  const bgMenu = usePanelMenu();
  const bgItems: ContextMenuItem[] = [
    actionItem("tool.setActive", { tool: "space" }, {
      label: "Draw Space",
      disabled: !activeDocId,
      title: activeDocId ? undefined : "Open a document first",
    }),
    actionItem("tool.setActive", { tool: "spacepoly" }, {
      label: "Draw Polygon",
      disabled: !activeDocId,
      title: activeDocId ? undefined : "Open a document first",
    }),
  ];

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
      <div className="pnl-head">
        <span className="pnl-title"><PanelTitle id="panel.spaces" /></span>
        <span className="pnl-count">{spaces.length}</span>
      </div>

      <div className="pnl-toolbar">
        <button className="tool" onClick={draw} disabled={!activeDocId} title={tr("spc.dragRectTitle")}>
          {tr("spaces.rectangle")}
        </button>
        <button
          className="tool"
          onClick={drawPoly}
          disabled={!activeDocId}
          title={tr("spc.drawPolyTitle")}
        >
          {tr("spaces.polygon")}
        </button>
        <button
          className="tool"
          disabled={!sel}
          onClick={() => {
            const s = spaces.find((x) => x.id === sel);
            if (s) void rename(s);
          }}
        >
          Rename
        </button>
        <button
          className="tool"
          disabled={!sel}
          onClick={() => {
            const s = spaces.find((x) => x.id === sel);
            if (s) remove(s);
          }}
        >
          Delete
        </button>
        <button
          type="button"
          className={seqOpen ? "tool active" : "tool"}
          data-testid="spaces-sequence-sync-toggle"
          onClick={() => setSeqOpen((o) => !o)}
          title={tr("spc.sync4dTitle")}
        >
          4D Sync
        </button>
      </div>
      <div className="pnl-row-wrap" data-testid="spaces-suite-jumps">
        <button
          type="button"
          className="tool"
          disabled={!activeDocId}
          title={tr("spc.openDraftTitle")}
          onClick={() => {
            if (!activeDocId) return;
            const picked = spaces.find((s) => s.id === sel);
            const docName = useDocumentsStore.getState().documents.find((d) => d.id === activeDocId)?.name ?? "Sheet.pdf";
            const urls = buildDraftHandoffUrls({
              docName,
              markupCount: picked ? (counts.get(picked.id) ?? 0) : spaces.length,
            });
            void openSuiteUrl(hasTauri() ? urls.desktopUrl : urls.webUrl);
          }}
        >
          Open in Draft
        </button>
        <button
          type="button"
          className="tool"
          disabled={!activeDocId}
          title={tr("spc.openSequenceTitle")}
          onClick={() => {
            const picked = spaces.find((s) => s.id === sel);
            const target = loadStoredSequenceTarget();
            const label = picked ? picked.name : (useDocumentsStore.getState().documents.find((d) => d.id === activeDocId)?.name ?? "Sheet");
            const url = hasTauri()
              ? `amalgative-sequence://open?label=${encodeURIComponent(label)}`
              : target.serverUrl || "https://sequence.amalgative.com";
            void openSuiteUrl(url);
          }}
        >
          Open in Sequence
        </button>
      </div>

      {spaceTakeoff && spaceTakeoff.lines.length > 0 && (
        <div className="pnl-section" data-testid="spaces-takeoff-summary">
          <div className="pnl-subhead">
            <span>{tr("spaces.takeoffBySpace")}</span>
            <button
              type="button"
              className="tool"
              onClick={() => {
                void saveTextViaPicker("space-takeoff.csv", "csv", exportBidRollupCsv(spaceTakeoff), "text/csv;charset=utf-8");
              }}
            >
              Export CSV
            </button>
          </div>
          {spaceTakeoff.lines.slice(0, 8).map((line) => (
            <div key={`${line.key}:${line.unit}`} className="pnl-kv">
              <span>{line.label}</span>
              <span>
                {line.quantity} {line.unit}
                {line.directCost > 0 ? ` · $${line.directCost.toFixed(0)}` : ""}
              </span>
            </div>
          ))}
        </div>
      )}

      {seqOpen && (
        <div className="pnl-section" data-testid="spaces-sequence-sync">
          <div className="pnl-subhead">
            <span>4D Sequence Sync</span>
          </div>
          <div style={{ display: "grid", gap: 4 }}>
            <input
              type="url"
              className="pnl-inp"
              value={seqServer}
              onChange={(e) => setSeqServer(e.target.value)}
              placeholder={tr("spc.seqServerPlaceholder")}
              aria-label={tr("spc.seqServerAria")}
            />
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
              <input
                type="text"
                className="pnl-inp"
                value={seqRoomId}
                onChange={(e) => setSeqRoomId(e.target.value)}
                placeholder={tr("spc.roomIdPlaceholder")}
                aria-label={tr("spc.roomIdAria")}
              />
              <input
                type="text"
                className="pnl-inp"
                value={seqSheetId}
                onChange={(e) => setSeqSheetId(e.target.value)}
                placeholder={tr("spc.sheetIdPlaceholder")}
                aria-label={tr("spc.sheetIdAria")}
              />
            </div>
            <div className="pnl-btnrow pnl-btnrow--wrap">
              <button
                type="button"
                className="pnl-btn pnl-btn--sm"
                disabled={seqBusy || !activeDocId || spaces.length === 0 || !seqRoomId.trim() || !seqSheetId.trim()}
                onClick={() => {
                  if (!activeDocId) return;
                  const srv = seqServer.trim() || defaultSequenceServerUrl();
                  const roomId = seqRoomId.trim();
                  const sheetId = seqSheetId.trim();
                  setSeqBusy(true);
                  setError(null);
                  setNotice(null);
                  void (async () => {
                    try {
                      const token = tokenForSequenceServer(srv);
                      const snap = await readSequenceSheet(srv, token, { roomId, sheetId });
                      saveStoredSequenceTarget({ serverUrl: srv, roomId, sheetId });
                      const matches = matchSpacesToSequenceSnapshot(spaces, snap);
                      if (matches.length === 0) {
                        setNotice("No Space names matched Sequence rows.");
                        return;
                      }
                      const byId = new Map(matches.map((m) => [m.spaceId, m]));
                      if (!savedColors) {
                        const snapshotColors: Record<string, string> = {};
                        for (const s of spaces) snapshotColors[s.id] = s.color;
                        setSavedColors(snapshotColors);
                      }
                      history.execute(
                        new SpacesCommand(activeDocId, "4D Sequence Sync", () => {
                          const store = useSpacesStore.getState();
                          for (const s of spaces) {
                            const hit = byId.get(s.id);
                            if (hit) store.replace(activeDocId, { ...s, color: SPACE_STATUS_COLORS[hit.status] });
                          }
                        }),
                      );
                      setNotice(`Synced ${matches.length} Space${matches.length === 1 ? "" : "s"} from Sequence.`);
                    } catch (e) {
                      setError(e instanceof Error ? e.message : String(e));
                    } finally {
                      setSeqBusy(false);
                    }
                  })();
                }}
              >
                {seqBusy ? "Syncing…" : "Sync Colours"}
              </button>
              {savedColors && activeDocId ? (
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  onClick={() => {
                    const restore = savedColors;
                    history.execute(
                      new SpacesCommand(activeDocId, "Restore Space Colours", () => {
                        const store = useSpacesStore.getState();
                        for (const s of store.ofDoc(activeDocId).spaces) {
                          if (restore[s.id]) store.replace(activeDocId, { ...s, color: restore[s.id]! });
                        }
                      }),
                    );
                    setSavedColors(null);
                    setNotice("Restored original Space colours.");
                  }}
                >
                  Restore Colours
                </button>
              ) : null}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, fontSize: 10 }}>
              <span><span className="pnl-flag-chip" style={{ background: SPACE_STATUS_COLORS.complete }} /> Complete</span>
              <span><span className="pnl-flag-chip" style={{ background: SPACE_STATUS_COLORS["in-progress"] }} /> Active</span>
              <span><span className="pnl-flag-chip" style={{ background: SPACE_STATUS_COLORS.delayed }} /> Delayed</span>
              <span><span className="pnl-flag-chip" style={{ background: SPACE_STATUS_COLORS["not-started"] }} /> Upcoming</span>
            </div>
          </div>
        </div>
      )}

      {spaces.length >= 4 && (
        <div className="pnl-toolbar">
          <input
            type="text"
            className="pnl-search-input"
            placeholder={tr("spc.filterPlaceholder")}
            aria-label={tr("spc.filterAria")}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {filter && (
            <button type="button" className="tool" onClick={() => setFilter("")} aria-label={tr("spc.clearFilterAria")} title={tr("spc.clearTitle")}>
              ×
            </button>
          )}
        </div>
      )}

      {error && <p className="pnl-note err" onClick={() => setError(null)}>{error}</p>}
      {notice && <p className="pnl-note" onClick={() => setNotice(null)}>{notice}</p>}

      <div className="pnl-body pnl-scroll" onContextMenu={bgMenu.open}>
        {!activeDocId ? (
          <p className="pnl-note">Open a document to define Spaces.</p>
        ) : spaces.length === 0 ? (
          <p className="pnl-note">
            No Spaces. Draw a rectangle or polygon to tag markups by room.
          </p>
        ) : (() => {
          const fq = filter.trim().toLowerCase();
          const shownSpaces = fq ? spaces.filter((s) => s.name.toLowerCase().includes(fq)) : spaces;
          if (!shownSpaces.length) {
            return <p className="pnl-note">No Spaces match “{filter.trim()}”.</p>;
          }
          return (
            <ul className="pnl-flags" role="list">
              {shownSpaces.map((s) => (
                <li key={s.id} className="space-list-item">
                  <button
                    className={`pnl-flag-row${s.id === sel ? " sel" : ""}`}
                    onClick={() => goTo(s)}
                    onDoubleClick={() => rename(s)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setSel(s.id);
                      setMenu({ x: e.clientX, y: e.clientY, space: s });
                    }}
                    title={`${counts.get(s.id) ?? 0} markup(s) inside`}
                  >
                    <span className="pnl-flag-chip" style={{ background: s.color }} aria-hidden="true" />
                    <span className="pnl-flag-label">{s.name}</span>
                    {s.bimRoomId && (
                      <span
                        className="space-bim-badge"
                        data-testid="space-bim-badge"
                        title={`${s.bimRoomName ?? "3D Room"}${s.bimAreaSqM ? ` · ${s.bimAreaSqM} m²` : ""}${s.bimVolumeCuM ? ` · ${s.bimVolumeCuM} m³` : ""} — click to focus in 3D`}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          bus.emit("panel:open", { id: "3d-model" });
                          window.setTimeout(
                            () => bus.emit("model3d:focusElement", { elementId: s.bimRoomId! }),
                            80,
                          );
                        }}
                      >
                        3D
                      </span>
                    )}
                    <span className="pnl-flag-page">
                      {counts.get(s.id) ?? 0} · p. {resolvePageLabel(activeDocId, s.page, null)}
                    </span>
                  </button>
                  {s.id === sel && bimRooms.length > 0 && (
                    <div className="pnl-row-wrap">
                      <span data-testid="space-bim-room-select">
                        <Select
                          className="pnl-inp"
                          ariaLabel="Link to 3D BIM room"
                          value={s.bimRoomId ?? ""}
                          onChange={(v) => {
                            const target = bimRooms.find((r) => r.nodeId === v) ?? null;
                            linkSpaceToRoom(s, target);
                          }}
                          options={[
                            { value: "", label: "Link to 3D room…" },
                            ...bimRooms.map((r) => ({
                              value: r.nodeId,
                              label: `${r.name}${r.areaSqM > 0 ? ` (${r.areaSqM} m²)` : ""}`,
                            })),
                          ]}
                        />
                      </span>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          );
        })()}
      </div>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={rowMenuItems(menu.space)} onClose={() => setMenu(null)} />
      )}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}
