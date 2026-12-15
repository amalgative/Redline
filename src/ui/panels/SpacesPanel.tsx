import { useEffect, useMemo, useRef, useState } from "react";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import type { DockviewPanelApi } from "dockview-react";
import { useDockOrientation } from "./useDockOrientation";
import { useDocumentsStore } from "../../state/documentsStore";
import { EMPTY_SCENE, useSceneStore } from "../../state/sceneStore";
import { useSpacesStore } from "../../state/spacesStore";
import { history } from "../../engine/commands/history";
import { DeleteSpaceCommand, SpacesCommand } from "../../engine/commands/spaceCommands";
import { useFlagsStore } from "../../state/flagsStore";
import { useLinksStore } from "../../state/linksStore";
import { resolvePageLabel } from "../../state/pageModelStore";
import {
  applySpaceDelete,
  markupsInSpace,
  spaceBounds, type Space,
} from "../../engine/spaces/spaces";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { promptAction } from "../../state/promptStore";
import { conductor } from "../../engine/conductor/conductor";
import { PanelMenu, actionItem, usePanelMenu } from "./panelMenu";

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
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const spaces = useSpacesStore((s) => s.ofDoc(activeDocId).spaces);
  const scene = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId] : undefined) ?? EMPTY_SCENE);
  const [sel, setSel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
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
    revealOnPage({ docId: activeDocId, page: s.page, rect: spaceBounds(s), mode: "fit" });
  };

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
  const rowMenuItems = (s: Space): ContextMenuItem[] => [
    { label: "Go to space", onClick: () => goTo(s) },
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
        <span className="pnl-title">Spaces</span>
        <span className="pnl-count">{spaces.length}</span>
      </div>

      <div className="pnl-toolbar">
        <button className="tool" onClick={draw} disabled={!activeDocId} title="Drag rectangle to define a Space">
          Rectangle
        </button>
        <button
          className="tool"
          onClick={drawPoly}
          disabled={!activeDocId}
          title="Draw a polygonal Space (click corners, double-click to close)"
        >
          Polygon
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
      </div>

      {spaces.length >= 4 && (
        <div className="pnl-toolbar">
          <input
            type="text"
            className="pnl-search-input"
            placeholder="Filter spaces…"
            aria-label="Filter spaces"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {filter && (
            <button type="button" className="tool" onClick={() => setFilter("")} aria-label="Clear filter" title="Clear">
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
                <li key={s.id}>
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
                    <span className="pnl-flag-page">
                      {counts.get(s.id) ?? 0} · p. {resolvePageLabel(activeDocId, s.page, null)}
                    </span>
                  </button>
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
