import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { applyCollapseState, collapsedKeysOf, moveTo, nodeAt, removeAt, updateAt } from "../../engine/bookmarks/bookmarks";
import {
  auditBookmarks,
  bookmarksToCsv,
  bookmarksToMarkdown,
  buildBookmarksFromPageLabels,
  repairBookmarks,
  type BookmarkAuditReport,
} from "../../engine/bookmarks/bookmarkAudit";
import { pickSaveAnyFile, writeFileBytes } from "../../ipc/commands";
import { resolvePageLabel } from "../../state/pageModelStore";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { DockviewPanelApi } from "dockview-react";
import { docRegistry } from "../../engine/documents/registry";
import type { OutlineNode } from "../../engine/render/PdfRenderer";
import { useDocumentsStore } from "../../state/documentsStore";
import { bus } from "../../ipc/bus";
import { useDockOrientation } from "./useDockOrientation";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { useSettingsStore } from "../../state/settingsStore";
import { ManageStructuresDialog } from "../ManageStructuresDialog";
import {
  allTitles,
  bookmarksForNode,
  mergeChain,
  nextDynamicName,
  pathToNode,
  type BookmarkStructure,
  type StructureNode,
} from "../../engine/bookmarks/structures";
import { confirmAction } from "../../state/confirmStore";
import { promptAction } from "../../state/promptStore";
import { conductor } from "../../engine/conductor/conductor";
import { PanelMenu, actionItem, uiItem, usePanelMenu } from "./panelMenu";
import { useT } from "../useT";

const ROW_H = 24; // row height (px, before interface-size scale)
const INDENT = 14; // per-depth indent (px)

/** A single visible row of the flattened outline tree. */
interface FlatRow {
  key: string; // stable index-path, e.g. "0.2.1"
  node: OutlineNode;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
}

/**
 * Flatten the outline into the list of currently-VISIBLE rows (a collapsed node
 * hides its subtree), tagging each with depth + expand state. `collapsed` holds
 * the keys of collapsed nodes (default: everything expanded).
 */
function flatten(
  nodes: OutlineNode[],
  collapsed: Set<string>,
  depth = 0,
  prefix = "",
): FlatRow[] {
  const rows: FlatRow[] = [];
  nodes.forEach((node, i) => {
    const key = prefix ? `${prefix}.${i}` : String(i);
    const hasChildren = node.children.length > 0;
    const expanded = hasChildren && !collapsed.has(key);
    rows.push({ key, node, depth, hasChildren, expanded });
    if (expanded) rows.push(...flatten(node.children, collapsed, depth + 1, key));
  });
  return rows;
}

/**
 * Bookmarks panel — the active document's PDF outline as a virtualized,
 * collapsible tree. Clicking a bookmark navigates to its page. Chrome only:
 * reads the documents store + the imperative docRegistry; the outline (with
 * destinations already resolved to page indices) comes from the renderer and is
 * cached per doc. Read-only for now (add/rename/delete/reorder come later).
 */
export function BookmarksPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const doc = useDocumentsStore((s) => s.documents.find((d) => d.id === s.activeDocId) ?? null);
  const setCurrentPage = useDocumentsStore((s) => s.setCurrentPage);
  const currentPage = doc?.currentPage ?? 0;
  // §1463 — read here, with the other hooks, because the toolbar and the
  // Structures section below both need it. ⚠ Above every early return (rule 50).
  const structures = useSettingsStore((st) => st.settings.bookmarkStructures);

  const rt = activeDocId ? docRegistry.get(activeDocId) : undefined;
  const [, bump] = useReducer((n: number) => n + 1, 0);

  // ⚠ The outline lives on the imperative `docRegistry`, so an edit made
  // ANYWHERE ELSE — a conductor dispatch from the AI, the MCP bridge or an
  // Action Wizard macro — changes nothing this component watches. Without this
  // the panel showed "No bookmarks" while the document held one. Measured.
  useEffect(
    () => bus.on("bookmarks:changed", ({ docId }) => { if (docId === activeDocId) bump(); }),
    [activeDocId],
  );
  // Collapsed node keys, reset when the document changes.
  /** Why this document's outline could not be READ — never "it has none". */
  const [readError, setReadError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [editing, setEditing] = useState<{ key: string; value: string } | null>(null);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ key: string; pos: "before" | "inside" | "after" } | null>(null);
  const skipBlurRef = useRef(false);
  const isDescendantKey = (ancestor: string, candidate: string) =>
    candidate === ancestor || candidate.startsWith(`${ancestor}.`);

  const scrollRef = useRef<HTMLDivElement>(null);
  const focusedBtnRef = useRef<HTMLButtonElement | null>(null);

  // Fetch + cache the outline once per doc (undefined = not yet fetched).
  useEffect(() => {
    // §1453 — seed from the document's OWN collapse state rather than opening
    // everything. ⚠ Without this half, Save Collapse State writes the state
    // into the file and the panel still opens flat, so the command looks broken
    // and a Revu file's own collapse state is invisible.
    setCollapsed(collapsedKeysOf(rt?.outline ?? []));
    setFocusedKey(null);
    setEditing(null);
    setFilter("");
    setReadError(null);
    if (!rt || rt.outline !== undefined) return;
    let cancelled = false;
    rt.renderer
      .getOutline()
      .then((o) => {
        if (cancelled) return;
        rt.outline = o;
        bump();
      })
      .catch((e) => {
        if (cancelled) return;
        /**
         * ⚠⚠⚠ **DO NOT CACHE THE FAILURE.** This wrote `rt.outline = null`,
         * which every reader of that cache — `currentOutline`, `bookmark.list`,
         * the conductor, this panel — takes as *"this document has no
         * bookmarks"*. Leaving it `undefined` means the next reader tries again,
         * which is the whole point of `bookmarks/outlineState.ts`.
         *
         * ⚠ `docs/CATCH_SITE_AUDIT.md` names this site as the reason its own
         * inventory is a FLOOR: the `.catch` has a BODY, so no grep keyed on an
         * empty fallback value will ever find it.
         */
        setReadError(e instanceof Error ? e.message : String(e));
        bump();
      });
    return () => {
      cancelled = true;
    };
  }, [rt]);

  const outline = rt?.outline;
  const q = filter.trim().toLowerCase();
  const rows = useMemo(() => {
    if (!outline) return [];
    const flat = flatten(outline, q ? new Set() : collapsed);
    return q ? flat.filter((r) => r.node.title.toLowerCase().includes(q)) : flat;
  }, [outline, collapsed, q]);
  const hasAnyChildren = useMemo(() => {
    const walk = (ns: readonly OutlineNode[]): boolean =>
      ns.some((n) => n.children.length > 0 || walk(n.children));
    return outline ? walk(outline) : false;
  }, [outline]);
  const toggleAllCollapsed = () => {
    if (!outline) return;
    if (collapsed.size > 0) {
      setCollapsed(new Set());
      return;
    }
    const keys = new Set<string>();
    const collect = (ns: readonly OutlineNode[], prefix = "") => {
      ns.forEach((n, i) => {
        const k = prefix ? `${prefix}.${i}` : String(i);
        if (n.children.length > 0) {
          keys.add(k);
          collect(n.children, k);
        }
      });
    };
    collect(outline);
    setCollapsed(keys);
  };
  const indexOfKey = useMemo(() => {
    const m = new Map<string, number>();
    rows.forEach((r, i) => m.set(r.key, i));
    return m;
  }, [rows]);

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_H,
    overscan: 8,
  });

  // Move DOM focus to the focused row when it changes (after the virtualizer has
  // a chance to render it), but only while the panel already holds focus.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !el.contains(document.activeElement)) return;
    const raf = requestAnimationFrame(() => focusedBtnRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [focusedKey]);

  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  /**
   * Apply a pure tree operation and mark the outline EDITED.
   *
   * ⚠ The flag is what makes a save bake `/Outlines`. Without it an edit lives
   * only in this session's cache and is lost the moment the file is written —
   * which is exactly the trap of building editing on a read-only model.
   */
  const edit = (fn: (t: OutlineNode[]) => OutlineNode[]) => {
    if (!rt) return;
    rt.outline = fn(rt.outline ?? []);
    rt.outlineEdited = true;
    bump();
  };

  /**
   * §1453 Save Collapse State — write the panel's current expand/collapse into
   * the outline, so the next save bakes it as the sign of `/Count`.
   *
   * ⚠ Goes through `edit`, which sets `outlineEdited` — the gate that makes a
   * save bake `/Outlines` at all. Mutating `rt.outline` directly would look
   * correct until the user saved and lost it.
   */
  const saveCollapseState = () => {
    edit((tree) => applyCollapseState(tree, collapsed));
  };

  const pathOfKey = (key: string): number[] => key.split(".").map(Number);

  /**
   * §1461 Add Bookmark's params — the prompt, and where the new node goes.
   * `null` when the drafter dismissed the prompt.
   *
   * ⚠ Split out from `addBookmark` so the toolbar button and the background
   * menu are ONE definition of what adding a bookmark here means. The §1461 rule
   * — "relative to the one that is currently selected", i.e. as its next
   * sibling, or at the end when nothing is — is the part worth not having two
   * copies of; a menu that appended while the button inserted would be a
   * difference nobody could see until they used both.
   */
  const newBookmarkParams = async (): Promise<Record<string, unknown> | null> => {
    if (!activeDocId) return null;
    const title = await promptAction({
      title: "Add Bookmark",
      label: "Name",
      initial: `Page ${(currentPage ?? 0) + 1}`,
      confirmLabel: "Add",
    });
    if (title === null || !title.trim()) return null;
    const p = focusedKey ? pathOfKey(focusedKey) : null;
    return {
      docId: activeDocId,
      title: title.trim(),
      page: currentPage ?? 0,
      ...(p ? { path: [...p.slice(0, -1), p[p.length - 1] + 1] } : {}),
    };
  };

  /**
   * §1461 Add Bookmark — added to the current page, after the selected row.
   *
   * ⚠⚠ Through the conductor (convention rule 5), which used to be `edit(...)`
   * with a locally-built node. Not a tidy-up: `editOutline` EMITS
   * `bookmarks:changed` and this panel's own `edit` only calls `bump()`, so the
   * two paths were already unequal — anything else that watches the outline saw
   * an AI-added bookmark and not a drafter-added one.
   */
  const addBookmark = () => {
    void newBookmarkParams().then(async (params) => {
      if (!params) return;
      const res = await conductor.dispatch("bookmark.create", params);
      if (res.ok) {
        const createdPath = (res.result as { path?: number[] } | null)?.path;
        if (Array.isArray(createdPath) && createdPath.length > 0) {
          setFocusedKey(createdPath.join("."));
        }
      }
    });
  };

  const renameBookmark = () => {
    if (!focusedKey || !rt) return;
    const p = pathOfKey(focusedKey);
    const cur = nodeAt(rt.outline ?? [], p);
    if (!cur) return;
    setEditing({ key: focusedKey, value: cur.title });
  };

  const commitRename = () => {
    if (!editing) return;
    const title = editing.value.trim();
    const key = editing.key;
    setEditing(null);
    if (!title) return;
    const p = pathOfKey(key);
    edit((t) => updateAt(t, p, (n) => ({ ...n, title })));
  };

  const deleteBookmark = async () => {
    if (!focusedKey || !rt) return;
    const p = pathOfKey(focusedKey);
    const cur = nodeAt(rt.outline ?? [], p);
    if (!cur) return;
    // Deleting a parent takes its branch, so say how much is going.
    const n = cur.children.length;
    const msg = n
      ? `Delete “${cur.title}” and its ${n} child bookmark${n === 1 ? "" : "s"}?`
      : `Delete “${cur.title}”?`;
    if (!(await confirmAction({ message: msg, confirmLabel: "Delete" }))) return;
    edit((t) => removeAt(t, p));
    setFocusedKey(null);
  };

  /** Retarget the selected bookmark at the page currently on screen. */
  const setDestination = () => {
    if (!focusedKey || currentPage == null) return;
    const p = pathOfKey(focusedKey);
    edit((t) => updateAt(t, p, (n) => ({ ...n, pageIndex: currentPage })));
  };

  /** Move within the sibling list; `delta` is -1 (up) or +1 (down). */
  const nudge = (delta: number) => {
    if (!focusedKey) return;
    const p = pathOfKey(focusedKey);
    const i = p[p.length - 1];
    if (i + delta < 0) return;
    const to = [...p.slice(0, -1), i + delta];
    edit((t) => moveTo(t, p, to));
    setFocusedKey(to.join("."));
  };

  /** Indent: become the last child of the previous sibling. */
  const indent = () => {
    if (!focusedKey || !rt) return;
    const p = pathOfKey(focusedKey);
    const i = p[p.length - 1];
    if (i === 0) return; // nothing to nest under
    const prevPath = [...p.slice(0, -1), i - 1];
    const prev = nodeAt(rt.outline ?? [], prevPath);
    if (!prev) return;
    const to = [...prevPath, prev.children.length];
    edit((t) => moveTo(t, p, to));
    setFocusedKey(to.join("."));
  };

  /** Outdent: become the next sibling of the parent. */
  const outdent = () => {
    if (!focusedKey) return;
    const p = pathOfKey(focusedKey);
    if (p.length < 2) return; // already at the root
    const to = [...p.slice(0, -2), p[p.length - 2] + 1];
    edit((t) => moveTo(t, p, to));
    setFocusedKey(to.join("."));
  };

  const navigate = (row: FlatRow) => {
    if (row.node.pageIndex != null && activeDocId) {
      setCurrentPage(activeDocId, row.node.pageIndex);
    }
  };

  const parentKeyOf = (key: string) => {
    const dot = key.lastIndexOf(".");
    return dot === -1 ? null : key.slice(0, dot);
  };

  // Tree keyboard model: ↑/↓ move, ←/→ collapse/expand (or hop to parent/child),
  // Enter/Space navigate, Home/End jump.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (rows.length === 0) return;
    const cur = focusedKey != null ? indexOfKey.get(focusedKey) ?? -1 : -1;
    const focusAt = (i: number) => {
      const clamped = Math.max(0, Math.min(rows.length - 1, i));
      setFocusedKey(rows[clamped].key);
      rowVirtualizer.scrollToIndex(clamped, { align: "auto" });
    };
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        focusAt(cur < 0 ? 0 : cur + 1);
        break;
      case "ArrowUp":
        e.preventDefault();
        focusAt(cur < 0 ? 0 : cur - 1);
        break;
      case "Home":
        e.preventDefault();
        focusAt(0);
        break;
      case "End":
        e.preventDefault();
        focusAt(rows.length - 1);
        break;
      case "ArrowRight": {
        if (cur < 0) return;
        e.preventDefault();
        const row = rows[cur];
        if (row.hasChildren && !row.expanded) toggle(row.key);
        else if (row.hasChildren) focusAt(cur + 1); // expanded → first child
        break;
      }
      case "ArrowLeft": {
        if (cur < 0) return;
        e.preventDefault();
        const row = rows[cur];
        if (row.hasChildren && row.expanded) toggle(row.key);
        else {
          const parent = parentKeyOf(row.key);
          if (parent != null && indexOfKey.has(parent)) setFocusedKey(parent);
        }
        break;
      }
      case "Enter":
      case " ":
        if (cur < 0) return;
        e.preventDefault();
        navigate(rows[cur]);
        break;
      case "F2":
        if (cur < 0) return;
        e.preventDefault();
        renameBookmark();
        break;
      default:
        break;
    }
  };

  /**
   * §ROADMAP "Right-click convention" rule 3 — a row menu for a list panel.
   *
   * ⚠ Rule 6, "mirror to the menu bar", applies sideways here: every item calls
   * **the same handler the toolbar button calls**, so the two cannot drift into
   * doing different things under the same name. That is why this is a menu of
   * existing verbs and not a second implementation of them.
   */
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  const hasSel = focusedKey != null;

  /**
   * ⚠ Shaped to the ROADMAP's "standard panel-row menu" baseline: primary
   * action, then CRUD, then move, then panel-specific verbs. Keeping the order
   * identical across panels is what makes a right-click predictable.
   */
  const rowMenuItems = (): ContextMenuItem[] => [
    { label: "Go to page", onClick: () => { const r = rows.find((x) => x.key === focusedKey); if (r) navigate(r); }, disabled: !hasSel },
    { label: "Add bookmark…", separatorBefore: true, onClick: addBookmark, disabled: !activeDocId },
    { label: "Rename…", onClick: renameBookmark, disabled: !hasSel },
    { label: "Delete", onClick: () => void deleteBookmark(), disabled: !hasSel },
    { label: "Move up", separatorBefore: true, onClick: () => nudge(-1), disabled: !hasSel },
    { label: "Move down", onClick: () => nudge(1), disabled: !hasSel },
    { label: "Indent", onClick: indent, disabled: !hasSel },
    { label: "Outdent", onClick: outdent, disabled: !hasSel },
    // ⚠ Panel-specific verb last, per the baseline. "Set Target" is the one
    // thing this panel does that no other list panel does.
    { label: "Set target to current page", separatorBefore: true, onClick: setDestination, disabled: !hasSel },
  ];

  /**
   * §1449's editing toolbar.
   *
   * ⚠ Rendered in the EMPTY state too. It sat below the "no bookmarks in this
   * document" early-return at first, which put Add out of reach on exactly the
   * documents that have none — the only ones where you must start from nothing.
   */
  /**
   * §1539 — the chosen Structure's tree, shown in the panel with an **Add** on
   * each object. `null` ⇒ the section is closed, which is the default: a panel
   * that always showed a structure tree would push the bookmarks down for every
   * user who never uses one.
   */
  const [openStructureId, setOpenStructureId] = useState<string | null>(null);
  const [manageOpen, setManageOpen] = useState(false);
  const [auditReport, setAuditReport] = useState<BookmarkAuditReport | null>(null);
  const [exportMenu, setExportMenu] = useState<{ x: number; y: number } | null>(null);
  const openStructure = structures.find((s) => s.id === openStructureId) ?? null;

  const runAudit = () => {
    if (!doc) return;
    setAuditReport(auditBookmarks(outline ?? [], doc.pageCount));
  };

  const runRepair = () => {
    if (!doc || !rt) return;
    const res = repairBookmarks(outline ?? [], doc.pageCount);
    edit(() => res.tree);
    setAuditReport(auditBookmarks(res.tree, doc.pageCount));
  };

  const generateFromLabels = () => {
    if (!doc || !activeDocId || !rt) return;
    const labelOf = (p: number) => resolvePageLabel(activeDocId, p, rt.pageLabels ?? null);
    const next = buildBookmarksFromPageLabels(doc.pageCount, labelOf);
    edit(() => next);
    setAuditReport(null);
  };

  const exportOutline = async (format: "markdown" | "csv") => {
    if (!doc || !activeDocId || !outline?.length) return;
    const pageLabel = (p: number) => resolvePageLabel(activeDocId, p, rt?.pageLabels ?? null);
    const content =
      format === "csv" ? bookmarksToCsv(outline, pageLabel) : bookmarksToMarkdown(outline, pageLabel);
    const ext = format === "csv" ? "csv" : "md";
    const stem = (doc.name || "document").replace(/\.pdf$/i, "");
    const target = await pickSaveAnyFile(`${stem} — bookmarks.${ext}`);
    if (!target) return;
    await writeFileBytes(target, new TextEncoder().encode(content));
  };

  const exportMenuItems: ContextMenuItem[] = [
    {
      label: tr("bmk.exportMarkdown"),
      disabled: !outline?.length,
      onClick: () => void exportOutline("markdown"),
    },
    {
      label: tr("bmk.exportCsv"),
      disabled: !outline?.length,
      onClick: () => void exportOutline("csv"),
    },
    {
      label: tr("bmk.generateFromLabels"),
      disabled: !activeDocId || !doc?.pageCount,
      onClick: generateFromLabels,
    },
  ];

  const auditCard = auditReport && (
    <div
      className={`pnl-note${auditReport.findings.length > 0 ? " pnl-note--warn" : ""}`}
      data-testid="bmk-audit-card"
    >
      <div className="pnl-row-wrap">
        <strong>
          {auditReport.findings.length === 0
            ? `All ${auditReport.total} bookmark${auditReport.total === 1 ? "" : "s"} valid`
            : `${auditReport.findings.length} issue${auditReport.findings.length === 1 ? "" : "s"} in ${auditReport.total} bookmark${auditReport.total === 1 ? "" : "s"}`}
        </strong>
        {auditReport.findings.length > 0 && (
          <button
            type="button"
            className="pnl-linkbtn"
            data-testid="bmk-audit-repair-btn"
            onClick={runRepair}
            title="Trim titles, remove broken/blank leaf bookmarks, clear out-of-range parent targets, and deduplicate sibling titles"
          >
            {tr("bmk.fixIssues")}
          </button>
        )}
        <button
          type="button"
          className="pnl-linkbtn"
          aria-label="Close bookmark audit"
          onClick={() => setAuditReport(null)}
        >
          {tr("bmk.close")}
        </button>
      </div>
      {auditReport.findings.map((f, idx) => {
        const key = f.path.join(".");
        return (
          <div key={`${f.kind}-${key}-${idx}`} className="pnl-row-wrap">
            <button
              type="button"
              className="pnl-linkbtn"
              onClick={() => {
                setFocusedKey(key);
                if (f.pageIndex !== null && f.pageIndex >= 0 && doc && f.pageIndex < doc.pageCount && activeDocId) {
                  setCurrentPage(activeDocId, f.pageIndex);
                }
              }}
            >
              [{f.path.map((n) => n + 1).join(".")}] {f.title || "(untitled)"}
            </button>
            <span className="hint">{f.detail}</span>
          </div>
        );
      })}
    </div>
  );

  /** Flattened rows of the open structure, with the name each WILL create. */
  const structureRows = useMemo(() => {
    if (!openStructure) return [];
    const titles = allTitles(outline ?? []);
    const out: { node: StructureNode; depth: number; willBe: string }[] = [];
    const walk = (ns: readonly StructureNode[], depth: number) => {
      for (const nd of ns) {
        out.push({
          node: nd,
          depth,
          // ⚠ The name it will create, not the raw one — the same rule the
          // background menu follows. A row offering G-000 that produces G-001
          // is wrong in the one place the user looks before clicking.
          willBe: nd.dynamic ? nextDynamicName(nd.name, titles) : nd.name,
        });
        walk(nd.children, depth + 1);
      }
    };
    walk(openStructure.nodes, 0);
    return out;
  }, [openStructure, outline]);

  const structuresSection = openStructure && (
    <div className="bmk-structure" role="tree" aria-label={`Structure: ${openStructure.title}`}>
      <div className="pnl-toolbar">
        <span className="pnl-title">{openStructure.title}</span>
        <span className="spacer" style={{ flex: 1 }} />
        <button className="tool" onClick={() => setManageOpen(true)} title="Add, edit and delete structures">Manage…</button>
        <button className="tool" onClick={() => setOpenStructureId(null)} aria-label="Close structure">Close</button>
      </div>
      {openStructure.nodes.length === 0 ? (
        <p className="pnl-note">No items. Use <strong>Manage…</strong> to add some.</p>
      ) : (
        structureRows.map(({ node, depth, willBe }) => (
          <div
            key={node.id}
            role="treeitem"
            aria-level={depth + 1}
            aria-label={willBe}
            data-structure-node={node.id}
            className="bmk-structure-row"
            style={{ paddingLeft: `${depth * 14 + 8}px`, display: "flex", gap: "0.5rem", alignItems: "center" }}
          >
            <span>{willBe}</span>
            <span className="spacer" style={{ flex: 1 }} />
            {/* §1542 — "Hover over the desired object … the Add button appears".
                ⚠ Always rendered rather than hover-only: a control that exists
                only under the pointer is unreachable by keyboard, and
                `probe-occlusion.mjs` exists because of exactly that class. */}
            <button
              className="tool"
              aria-label={`Add ${willBe}`}
              title={`Add a bookmark to page ${(currentPage ?? 0) + 1}`}
              disabled={!activeDocId}
              onClick={() => addFromStructure(openStructure, node.id)}
            >
              Add
            </button>
          </div>
        ))
      )}
    </div>
  );

  const toolbar = (
    <>
      <div className="pnl-toolbar">
        <button className="tool" onClick={addBookmark} disabled={!activeDocId} title="Add bookmark on current page">Add</button>
        <button className="tool" onClick={renameBookmark} disabled={!hasSel} title="Rename selected (F2)">Rename</button>
        <button className="tool" onClick={() => void deleteBookmark()} disabled={!hasSel} title="Delete selected">Delete</button>
        <button className="tool" onClick={setDestination} disabled={!hasSel} title="Point at current page">Target</button>
        <button className="tool" onClick={saveCollapseState} disabled={!outline?.length} title="Save expand/collapse state into document">Save State</button>
        <button
          className="tool"
          data-testid="bm-auto-titleblock"
          disabled={!activeDocId}
          title="Auto-generate bookmarks from sheet title blocks"
          onClick={() => bus.emit("titleblockWizard:open", undefined)}
        >
          Auto…
        </button>
      </div>
      <div className="pnl-toolbar">
        <button className="tool" onClick={() => nudge(-1)} disabled={!hasSel} title="Move up">↑</button>
        <button className="tool" onClick={() => nudge(1)} disabled={!hasSel} title="Move down">↓</button>
        <button className="tool" onClick={outdent} disabled={!hasSel} title="Outdent">←</button>
        <button className="tool" onClick={indent} disabled={!hasSel} title="Indent">→</button>
        <button
          className="tool"
          onClick={toggleAllCollapsed}
          disabled={!hasAnyChildren}
          title={collapsed.size > 0 ? "Expand all" : "Collapse all"}
        >
          {collapsed.size > 0 ? "Expand All" : "Collapse All"}
        </button>
        <span className="spacer" style={{ flex: 1 }} />
        <button
          className="tool"
          data-testid="bmk-audit-btn"
          onClick={runAudit}
          disabled={!activeDocId}
          title="Audit bookmarks for blank titles, missing targets, out-of-range pages, and duplicates"
        >
          {tr("bmk.audit")}
        </button>
        <button
          className="tool"
          data-testid="bmk-export-btn"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setExportMenu({ x: r.left, y: r.bottom + 2 });
          }}
          disabled={!activeDocId}
          title="Export bookmark outline as Markdown/CSV or generate from page labels"
        >
          {tr("bmk.export")}
        </button>
        <button
          className="tool"
          aria-label="Structures"
          title="Bookmark structures"
          onClick={() => setOpenStructureId((cur) => (cur ? null : structures[0]?.id ?? null))}
          disabled={!structures.length}
        >
          Structures
        </button>
      </div>
      {outline && outline.length >= 4 && (
        <div style={{ padding: "4px 6px" }}>
          <input
            className="pnl-inp"
            type="text"
            value={filter}
            placeholder="Filter bookmarks…"
            aria-label="Filter bookmarks"
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
      )}
    </>
  );

  /**
   * ⚠⚠ **THESE HOOKS MUST STAY ABOVE THE EARLY RETURNS BELOW.**
   * `usePanelMenu` and `useSettingsStore` are hooks, and they used to sit AFTER
   * the `!doc` / `outline === undefined` / no-rows returns — so a render with no
   * document called fewer hooks than one with a document, which is React's
   * "rendered more hooks than during the previous render" the moment a file is
   * opened or closed. It survived because nothing here re-rendered across that
   * boundary often enough to be noticed.
   */
  const bgMenu = usePanelMenu();

  /**
   * §1463 **Bookmark Structures** — apply a predefined tree's object to the
   * current page.
   *
   * ⚠ Every LEAF of every structure is offered as `Branch ▸ Leaf`, because
   * `ContextMenu` has no submenus and a leaf is what the spec's Add button acts
   * on. ⚠⚠ The dynamic name is computed at MENU-BUILD time so the item shows
   * the name it will actually create — `G-001` after `G-000` exists. A menu
   * saying `G-000` and producing `G-001` is a control that does something other
   * than what its label says, which is the F11 defect this codebase keeps
   * meeting.
   *
   * ⚠ The full Structures tree in the panel, plus Manage / Import / Export, are
   * the next slice — costed in `docs/TODO.md` F5 rather than half-built here.
   */

  const addFromStructure = (structure: BookmarkStructure, nodeId: string) => {
    if (!rt || currentPage == null) return;
    edit((tree) => {
      const made = bookmarksForNode(structure, nodeId, currentPage, allTitles(tree));
      return made ? mergeChain(tree, made.chain) : tree;
    });
  };

  /** Every leaf of a structure, with the label it would create right now. */
  const structureLeaves = (structure: BookmarkStructure): ContextMenuItem[] => {
    const out: ContextMenuItem[] = [];
    const titles = allTitles(outline ?? []);
    const walk = (nodes: readonly StructureNode[]) => {
      for (const n of nodes) {
        if (n.children.length) {
          walk(n.children);
          continue;
        }
        const chain = pathToNode(structure.nodes, n.id) ?? [n];
        const branch = chain.slice(0, -1).map((c) => c.name).join(" ▸ ");
        const willBe = n.dynamic ? nextDynamicName(n.name, titles) : n.name;
        out.push({
          label: branch ? `${branch} ▸ ${willBe}` : willBe,
          title: `Add a bookmark to page ${(currentPage ?? 0) + 1}${n.dynamic ? " — the number advances each time" : ""}`,
          onClick: () => addFromStructure(structure, n.id),
        });
      }
    };
    walk(structure.nodes);
    return out;
  };

  const bgItems: ContextMenuItem[] = [
    actionItem("bookmark.create", newBookmarkParams, {
      label: "Add bookmark…",
      disabled: !activeDocId,
      title: activeDocId ? "Add a bookmark to the current page" : "Open a document first",
    }),
    uiItem(
      "Save collapse state",
      "§1453's state is the PANEL's — which rows this drafter has collapsed — and " +
        "lives in local `collapsed` state, not in the document. A conductor action " +
        "would have to be handed a set of view keys by whoever called it, which is " +
        "not a capability an AI or a macro can meaningfully hold.",
      saveCollapseState,
      {
        separatorBefore: true,
        disabled: !outline?.length,
        title: "Save the current expand/collapse state into the document",
      },
    ),
    actionItem("bookmark.audit", () => ({ docId: activeDocId ?? undefined }), {
      label: "Audit bookmarks",
      disabled: !activeDocId,
      title: "Check bookmarks for blank titles, missing targets, out-of-range pages, and duplicates",
    }),
    ...exportMenuItems.map((it) =>
      uiItem(
        String(it.label),
        "Triggers the browser/desktop save picker for the exported bookmark outline file.",
        it.onClick,
        { disabled: it.disabled },
      ),
    ),
    ...structures.flatMap((st, i): ContextMenuItem[] => {
      const leaves = structureLeaves(st);
      if (!leaves.length) return [];
      return [
        {
          label: `Structure: ${st.title}`,
          separatorBefore: i === 0,
          disabled: true,
          title: "Add a bookmark from this predefined structure",
          onClick: () => {},
        },
        ...leaves.map((l) => ({ ...l, disabled: !activeDocId })),
      ];
    }),
  ];

  if (!doc) {
    return (
      <div ref={wrapRef} className={`bmk-wrap bmk-wrap--${orientation} bmk-empty`}>
        No document open
      </div>
    );
  }
  if (outline === undefined) {
    return (
      <div ref={wrapRef} className={`bmk-wrap bmk-wrap--${orientation} bmk-empty`}>
        Loading bookmarks…
      </div>
    );
  }
  if (outline === null || rows.length === 0) {
    /**
     * ⚠⚠ **THIS BRANCH USED TO RETURN BEFORE THE BACKGROUND MENU EXISTED.**
     * `onContextMenu={bgMenu.open}` and `<PanelMenu>` live on `.bmk-panel`
     * below, which this early return skips — so on a document with **no
     * bookmarks**, right-clicking the panel answered nothing. That is the state
     * in which Add bookmark and §1463's Structures are MOST wanted, and it is
     * the Markups List's defect exactly: *"nothing to select is exactly when a
     * background menu is wanted"*.
     *
     * ⚠ The docstring on `.bmk-panel` below already claimed this menu covered
     * *"the whole body on a document with no bookmarks at all"*. It did not.
     * Rule 3 — a comment in the codebase is not evidence.
     */
    return (
      <div ref={wrapRef} className={`bmk-wrap bmk-wrap--${orientation}`}>
        {toolbar}
        {structuresSection}
        {auditCard}
        <p
          className={`pnl-note bmk-empty-body${readError ? " err" : ""}`}
          onContextMenu={bgMenu.open}
          style={{ minHeight: "6rem" }}
        >
          {readError ? (
            <>
              Could not read bookmarks ({readError}).
            </>
          ) : q ? (
            <>No matching bookmarks.</>
          ) : (
            <>No bookmarks in this document. Click <strong>Add</strong> to add one.</>
          )}
        </p>
        <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
        {exportMenu && (
          <ContextMenu x={exportMenu.x} y={exportMenu.y} items={exportMenuItems} onClose={() => setExportMenu(null)} />
        )}
        <ManageStructuresDialog open={manageOpen} onClose={() => setManageOpen(false)} />
      </div>
    );
  }

  /**
   * The BACKGROUND menu — below the rows, and the whole body on a document with
   * no bookmarks at all.
   *
   * ⚠⚠ This panel is where the lesson was first written down: the toolbar sat
   * below an early-return for the empty state, which "put Add out of reach on
   * exactly the documents that have none — the only ones where you must start
   * from nothing". The row menu carries Add for the same reason. The empty
   * SURFACE was the last place still holding the original shape of that bug: no
   * bookmarks means no rows, which meant no right-click menu.
   */

  const virtualRows = rowVirtualizer.getVirtualItems();

  return (
    <div ref={wrapRef} className={`bmk-wrap bmk-wrap--${orientation}`}>
      {toolbar}
      {structuresSection}
      {auditCard}
      <div
        className="bmk-panel"
        ref={scrollRef}
        role="tree"
        aria-label="Bookmarks"
        onKeyDown={onKeyDown}
        onContextMenu={bgMenu.open}
      >
        <div className="bmk-inner" style={{ height: rowVirtualizer.getTotalSize() }}>
          {virtualRows.map((v) => {
            const row = rows[v.index];
            const { node, depth, hasChildren, expanded, key } = row;
            const focused = key === focusedKey;
            const active = node.pageIndex != null && node.pageIndex === currentPage;
            return (
              <div
                key={key}
                role="treeitem"
                aria-level={depth + 1}
                aria-expanded={hasChildren ? expanded : undefined}
                aria-selected={active}
                className="bmk-row-outer"
                style={{ transform: `translateY(${v.start}px)`, height: v.size }}
              >
                {editing?.key === key ? (
                  <div
                    className={`bmk-row${active ? " active" : ""}`}
                    style={{ paddingLeft: 4 + (q ? 0 : depth) * INDENT }}
                  >
                    <input
                      className="pnl-inp"
                      autoFocus
                      value={editing.value}
                      aria-label={`Rename ${node.title}`}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setEditing({ key, value: e.target.value })}
                      onBlur={() => {
                        if (skipBlurRef.current) {
                          skipBlurRef.current = false;
                          return;
                        }
                        commitRename();
                      }}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") {
                          skipBlurRef.current = true;
                          commitRename();
                        }
                        if (e.key === "Escape") {
                          skipBlurRef.current = true;
                          setEditing(null);
                        }
                      }}
                    />
                  </div>
                ) : (
                  <button
                    ref={focused ? focusedBtnRef : undefined}
                    tabIndex={focused ? 0 : -1}
                    draggable={!q && editing === null}
                    className={`bmk-row${active ? " active" : ""}${node.pageIndex == null ? " header" : ""}`}
                    style={{
                      paddingLeft: 4 + (q ? 0 : depth) * INDENT,
                      ...(dragKey === key ? { opacity: 0.45 } : {}),
                      ...(dropTarget?.key === key && dropTarget.pos === "before"
                        ? { boxShadow: "inset 0 2px 0 var(--accent)" }
                        : dropTarget?.key === key && dropTarget.pos === "after"
                          ? { boxShadow: "inset 0 -2px 0 var(--accent)" }
                          : dropTarget?.key === key && dropTarget.pos === "inside"
                            ? { outline: "1px solid var(--accent)" }
                            : {}),
                    }}
                    onDragStart={(e) => {
                      setDragKey(key);
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", key);
                    }}
                    onDragOver={(e) => {
                      if (!dragKey || isDescendantKey(dragKey, key)) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      const rect = e.currentTarget.getBoundingClientRect();
                      const ratio = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
                      const pos: "before" | "inside" | "after" =
                        ratio < 0.25 ? "before" : ratio > 0.75 ? "after" : "inside";
                      if (dropTarget?.key !== key || dropTarget.pos !== pos) {
                        setDropTarget({ key, pos });
                      }
                    }}
                    onDragLeave={() => {
                      if (dropTarget?.key === key) setDropTarget(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragKey && dropTarget && !isDescendantKey(dragKey, dropTarget.key)) {
                        const from = pathOfKey(dragKey);
                        const targetPath = pathOfKey(dropTarget.key);
                        const to =
                          dropTarget.pos === "before"
                            ? targetPath
                            : dropTarget.pos === "after"
                              ? [...targetPath.slice(0, -1), targetPath[targetPath.length - 1] + 1]
                              : [...targetPath, node.children.length];
                        edit((t) => moveTo(t, from, to));
                        if (dropTarget.pos === "inside") {
                          setCollapsed((prev) => {
                            const next = new Set(prev);
                            next.delete(dropTarget.key);
                            return next;
                          });
                        }
                      }
                      setDragKey(null);
                      setDropTarget(null);
                    }}
                    onDragEnd={() => {
                      setDragKey(null);
                      setDropTarget(null);
                    }}
                    onClick={() => {
                      setFocusedKey(key);
                      navigate(row);
                    }}
                    // ⚠ SELECT FIRST, then open. Every item acts on the focused
                    // row, so a menu opened on a row the user had not selected
                    // would silently act on a different bookmark — the Pages
                    // panel sets the current page here for exactly this reason.
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setFocusedKey(key);
                      setMenu({ x: e.clientX, y: e.clientY });
                    }}
                    onFocus={() => setFocusedKey(key)}
                    title={node.title}
                  >
                    {!q && (
                      <span
                        className="bmk-twisty"
                        role="presentation"
                        onClick={(e) => {
                          if (!hasChildren) return;
                          e.stopPropagation();
                          toggle(key);
                        }}
                      >
                        {hasChildren && (
                          <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true">
                            <path
                              d={expanded ? "M3 5.5 8 10.5 13 5.5" : "M5.5 3 10.5 8 5.5 13"}
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        )}
                      </span>
                    )}
                    {/* §1516 — the bookmark's own colour. */}
                    <span
                      className="bmk-label"
                      style={{
                        fontWeight: node.bold ? 600 : undefined,
                        fontStyle: node.italic ? "italic" : undefined,
                        color: node.color || undefined,
                      }}
                    >
                      {node.title || "(untitled)"}
                    </span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={rowMenuItems()} onClose={() => setMenu(null)} />
      )}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
      {exportMenu && (
        <ContextMenu x={exportMenu.x} y={exportMenu.y} items={exportMenuItems} onClose={() => setExportMenu(null)} />
      )}
      <ManageStructuresDialog open={manageOpen} onClose={() => setManageOpen(false)} />
    </div>
  );
}
