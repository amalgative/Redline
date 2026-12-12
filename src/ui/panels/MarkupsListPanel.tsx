import { Fragment, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import { createPortal } from "react-dom";
import { markupBounds, type Markup } from "../../engine/scene/markup";
import { DeleteMarkupsCommand, ModifyMarkupsCommand, ReorderMarkupsCommand } from "../../engine/commands/markupCommands";
import { AssignMarkupsToLayerCommand } from "../../engine/commands/layerCommands";
import { conductor } from "../../engine/conductor/conductor";
import { copySelection } from "../../engine/clipboard";
import { confirmAction } from "../../state/confirmStore";
import { history } from "../../engine/commands/history";
import { docRegistry, ensurePageLabels } from "../../engine/documents/registry";
import { bus } from "../../ipc/bus";
import { currentOutline } from "../../engine/bookmarks/outlineState";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { Tooltip } from "../common/Tooltip";
import { rowMenuExtras, type RowMenuDeps } from "./markupRowMenu";
import type { OutlineNode } from "../../engine/render/PdfRenderer";
import { ColorField } from "../common/ColorField";
import { COLOR_FIELD_TEXT } from "../colorFieldText";
import type { ScaleCalibration } from "../../engine/measure/calibration";
import { computeMeasurement, measureAnchor, measurementLabel, riseOf, slopeOf } from "../../engine/measure/measurement";
import {
  areaUnitLabel,
  formatArea,
  formatLength,
  formatVolume,
  formatWallArea,
  lengthUnitLabel,
} from "../../engine/measure/format";
import type { Units } from "../../engine/settings/schema";
import { EMPTY_SCENE, useSceneStore } from "../../state/sceneStore";
import { useCalibrationStore } from "../../state/calibrationStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { resolvePageLabel } from "../../state/pageModelStore";
import { useLayoutStore } from "../../state/layoutStore";
import { useSettingsStore } from "../../state/settingsStore";
import { Select } from "../common/Select";
import { PanelMenu, actionItem, uiItem, usePanelMenu } from "./panelMenu";
import { forgetDisplaced, pushToRoom, useCollabStore } from "../useCollabSession";
import { currentAuthor, useAuthorStore } from "../../state/authorStore";
import { labelPatch, markupLabel } from "../../engine/scene/markupLabel";
import { displayRows, groupRows } from "./markupGroups";
import { arrangementOf, removeView, saveView, updateView, viewState, type ListArrangement, type MarkupListView } from "./markupViews";

const TYPE_LABEL: Record<Markup["type"], string> = {
  /* A 3D model window — a frame the FILE owns, listed so it can be found and
     selected. `engine/model3d/window.ts` explains why it is not ours to write. */
  model3d: "3D Model Window",
  legend: "Legend",
  note: "Note",
  redaction: "Redaction",
  flag: "Flag",
  rectangle: "Rectangle",
  ellipse: "Ellipse",
  line: "Line",
  arrow: "Arrow",
  polyline: "Polyline",
  polygon: "Polygon",
  pen: "Pen",
  text: "Text",
  length: "Length",
  polylength: "Polylength",
  area: "Area",
  count: "Count",
  lengthdim: "Length Dim.",
  arc: "Arc",
  highlight: "Highlight",
  callout: "Callout",
  symbol: "Symbol",
  image: "Image",
};

/** Display type: `polylength` splits into Perimeter (closed) / Multi-Length. */
function typeLabel(m: Markup): string {
  if (m.type === "polylength") return m.closed ? "Perimeter" : "Multi-Length";
  return TYPE_LABEL[m.type];
}

function formatDate(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  // Local, compact: YYYY-MM-DD HH:MM
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Format a canonical point coordinate/size compactly (1 decimal, no trailing .0). */
const fmtPt = (v: number) => (Math.round(v * 10) / 10).toString();

/** A small stroke/fill colour chip for a markup row. Read-only unless `onColor`
 *  is given, in which case clicking it opens a native colour picker that edits
 *  the markup's stroke color. */
function ColorSwatch({ m, onColor }: { m: Markup; onColor?: (color: string) => void }) {
  const fill = m.fillColor ?? "transparent";
  const style = { background: fill, borderColor: m.strokeColor } as const;
  if (!onColor) {
    return <span className="mk-swatch" title={m.strokeColor} style={style} />;
  }
  return (
    <label
      className="mk-swatch mk-swatch-edit"
      title={`${m.strokeColor} — click to change`}
      style={style}
      onClick={(e) => e.stopPropagation()}
    >
      <input
        type="color"
        value={m.strokeColor}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => onColor(e.target.value)}
        style={{ position: "absolute", width: 0, height: 0, opacity: 0 }}
      />
    </label>
  );
}

/** A text cell that becomes an input on double-click; commits on Enter/blur,
 *  cancels on Escape. Used for user-editable columns (custom columns). */
function EditableCell({
  value,
  onCommit,
  requested,
  onDone,
}: {
  value: string;
  onCommit: (v: string) => void;
  /** Open for typing without the double-click — a menu's Rename or Edit Label asked for it. */
  requested?: boolean;
  /** The edit ended, saved or not. Called AFTER `onCommit`, which may still need the request. */
  onDone?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);
  useEffect(() => {
    if (requested) setEditing(true);
  }, [requested]);
  const end = () => {
    setEditing(false);
    onDone?.();
  };

  if (!editing) {
    return (
      <span
        className="mk-editable"
        title={value || "Double-click to edit"}
        onDoubleClick={(e) => {
          e.stopPropagation();
          setEditing(true);
        }}
      >
        {value || "—"}
      </span>
    );
  }
  return (
    <input
      className="mk-edit-input"
      autoFocus
      value={draft}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          onCommit(draft);
          end();
        } else if (e.key === "Escape") {
          setDraft(value);
          end();
        }
      }}
      onBlur={() => {
        onCommit(draft);
        end();
      }}
    />
  );
}

/** Per-markup canvas-visibility toggle (the gutter eye). Hidden markups aren't
 *  drawn on the PDF but stay in the list. */
function EyeToggle({ hidden, onToggle }: { hidden: boolean; onToggle: () => void }) {
  return (
    <button
      className={`mk-eye${hidden ? " off" : ""}`}
      aria-label={hidden ? "Show markup" : "Hide markup"}
      aria-pressed={hidden}
      title={hidden ? "Hidden — click to show" : "Visible — click to hide"}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
        <path
          d="M1.5 8S4 4 8 4s6.5 4 6.5 4-2.5 4-6.5 4-6.5-4-6.5-4z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
        />
        <circle cx="8" cy="8" r="1.7" fill="currentColor" />
        {hidden && <path d="M2.5 2.5l11 11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />}
      </svg>
    </button>
  );
}

/** Flatten an outline (pre-order) into a page-index → bookmark-title map. The
 *  first (top-most) bookmark that targets a page wins. */
function bookmarkTitlesByPage(outline: OutlineNode[] | null | undefined): Map<number, string> {
  const map = new Map<number, string>();
  const walk = (nodes: OutlineNode[]) => {
    for (const n of nodes) {
      if (n.pageIndex != null && !map.has(n.pageIndex) && n.title) map.set(n.pageIndex, n.title);
      if (n.children.length) walk(n.children);
    }
  };
  if (outline) walk(outline);
  return map;
}

/** Compare two sort keys: numeric when both are numbers, else case-insensitive
 *  string order. */
function compareKeys(a: string | number, b: string | number): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).toLowerCase().localeCompare(String(b).toLowerCase());
}

/** Helpers a column may consult for its value/sort key. */
interface ColCtx {
  bookmarkOf: (page: number) => string;
  pageLabelOf: (page: number) => string;
  /** Resolve a markup's layerId to its layer name (— if none/unknown). */
  layerNameOf: (layerId: string | null) => string;
  /** Effective scale for a markup (resolved at its anchor — region-aware). */
  calOf: (m: Markup) => ScaleCalibration | undefined;
  /** Active measurement units (for formatting length/area columns). */
  units: Units;
}

/** Formatted length for a length/polylength markup (— for others). */
function lengthText(m: Markup, c: ColCtx): string {
  const cal = c.calOf(m);
  const meas = computeMeasurement(m, cal);
  if (!meas || meas.kind !== "length") return "—";
  return cal ? formatLength(meas.value, cal, c.units) : `${meas.value.toFixed(1)} pt`;
}

/** Formatted area for an area markup (— for others). */
function areaText(m: Markup, c: ColCtx): string {
  const cal = c.calOf(m);
  const meas = computeMeasurement(m, cal);
  if (!meas || meas.kind !== "area") return "—";
  return cal ? formatArea(meas.value, cal, c.units) : `${meas.value.toFixed(1)} pt²`;
}

/** Numeric value for a measurement kind (for sorting); -1 when N/A. */
function measureValue(m: Markup, c: ColCtx, kind: "length" | "area"): number {
  const meas = computeMeasurement(m, c.calOf(m));
  return meas && meas.kind === kind ? meas.value : -1;
}

/** The measurement unit label for a row (EA for count, else length/area unit). */
function unitText(m: Markup, c: ColCtx): string {
  if (m.type === "count") return "EA";
  const meas = computeMeasurement(m, c.calOf(m));
  if (!meas) return "—";
  const calibrated = !!c.calOf(m);
  if (meas.kind === "area") return calibrated ? areaUnitLabel(c.units) : "pt²";
  return calibrated ? lengthUnitLabel(c.units) : "pt";
}

/** Calibrated real-world size of a markup's bounds along one axis (width uses
 *  scaleX, height scaleY — anisotropic-aware). null when uncalibrated / count. */
function calDimValue(m: Markup, c: ColCtx, axis: "w" | "h"): number | null {
  if (m.type === "count") return null; // marker bounds are a fixed screen size, not real
  const cal = c.calOf(m);
  if (!cal) return null;
  const b = markupBounds(m);
  const pts = axis === "w" ? b.maxX - b.minX : b.maxY - b.minY;
  return pts * (axis === "w" ? cal.scaleX : cal.scaleY);
}

/** Formatted calibrated width/height (— when uncalibrated). */
function calDimText(m: Markup, c: ColCtx, axis: "w" | "h"): string {
  const v = calDimValue(m, c, axis);
  if (v == null) return "—";
  return formatLength(v, c.calOf(m)!, c.units);
}

/** The primary takeoff quantity for a markup: length / area label, "1" for a
 *  count, "—" for non-measurement markups (Bluebeam's "Measurement" column). */
function measurementText(m: Markup, c: ColCtx): string {
  if (m.type === "count") return "1";
  return measurementLabel(m, c.calOf(m), c.units) ?? "—";
}

/** Markups whose `depth` is meaningful (area → thickness, linear → wall height). */
function supportsDepth(m: Markup): boolean {
  return m.type === "area" || m.type === "length" || m.type === "lengthdim" || m.type === "polylength";
}

/** Calibrated volume (area × depth) for an area markup with a depth set. */
function volumeText(m: Markup, c: ColCtx): string {
  if (m.type !== "area" || m.depth == null) return "—";
  const cal = c.calOf(m);
  const meas = computeMeasurement(m, cal);
  if (!cal || !meas) return "—";
  return formatVolume(meas.value, m.depth, cal, c.units);
}

/** Calibrated wall area (length × depth) for a linear markup with a depth set. */
function wallAreaText(m: Markup, c: ColCtx): string {
  if (m.type === "area" || !m.depth) return "—";
  const cal = c.calOf(m);
  const meas = computeMeasurement(m, cal);
  if (!cal || !meas || meas.kind !== "length") return "—";
  return formatWallArea(meas.value, m.depth, cal, c.units);
}

/** Signed real vertical change (rise/drop) of a linear markup, formatted. */
function riseText(m: Markup, c: ColCtx): string {
  const cal = c.calOf(m);
  const rise = riseOf(m, cal);
  if (rise == null || !cal) return "—";
  return formatLength(rise, cal, c.units);
}

/** Slope (rise/run) of a linear markup as a percentage. */
function slopeText(m: Markup, c: ColCtx): string {
  const s = slopeOf(m, c.calOf(m));
  if (s == null) return "—";
  return `${(s * 100).toFixed(c.units.decimalPlaces)}%`;
}

/** Context passed to each column's cell renderer. */
interface CellCtx extends ColCtx {
  index: number;
  setStatus: (m: Markup, status: string) => void;
  /** Status dropdown option values (leading "" = none), from settings. */
  statusValues: string[];
  setCustom: (m: Markup, colId: string, value: string) => void;
  /** Set a markup's Label (`engine/scene/markupLabel.ts`). */
  setLabel: (m: Markup, text: string) => void;
  setSubject: (m: Markup, text: string) => void;
  /** The cell the row menu asked to open for typing (Rename, Edit Label), if any. */
  editing: { id: string; col: "subject" | "label" } | null;
  endEdit: () => void;
  /** Undoable edit of a markup's checklist/lock/hidden/comment/depth/color fields. */
  patch: (
    m: Markup,
    patch: {
      checked?: boolean;
      locked?: boolean;
      hidden?: boolean;
      comments?: string;
      depth?: number;
      strokeColor?: string;
      fillColor?: string | null;
    },
  ) => void;
}

interface ColumnDef {
  id: string;
  label: string;
  /** Non-toggleable (always shown), e.g. the row number. */
  alwaysOn?: boolean;
  /** Whether the column shows by default when the user hasn't chosen (default
   *  true). Wide/secondary columns set this false so the list stays uncluttered. */
  defaultVisible?: boolean;
  thClass?: string;
  tdClass?: string;
  render: (m: Markup, ctx: CellCtx) => React.ReactNode;
  /** Sort key for this column. Absent → the column isn't sortable. */
  sort?: (m: Markup, ctx: ColCtx) => string | number;
  /**
   * Group-by key, where the sort key would make a useless one: Date sorts by the millisecond
   * and Page from zero. Absent → the sort key as text. A column with neither cannot be
   * grouped by.
   */
  group?: (m: Markup, ctx: ColCtx) => string;
}

/**
 * ⚠ Read outside React so the SORT key can use it — a sort comparator cannot
 * call a hook. The store is a module singleton, so this is the same value the
 * cell renders.
 */
const isDisplaced = (id: string): boolean =>
  useCollabStore.getState().displaced.some((d) => d.id === id);

/**
 * One markup's room state.
 *
 * ⚠⚠ **Three states, not two.** "In the room", "not in the room", and **"no
 * room"** — and the third is not a blank: a user looking at a dash wants to know
 * whether that means *absent* or *not applicable*.
 */
function RoomCell({ m }: { m: Markup }) {
  const displaced = useCollabStore((s) => s.displaced);
  const connected = useCollabStore((s) => s.state.phase === "joined");
  if (!connected) return <span className="pnl-sub" title="Not connected to a room">—</span>;
  const missing = displaced.some((d) => d.id === m.id);
  if (!missing) return <span className="pnl-sub" title="This markup is in the room">In room</span>;
  return (
    <button
      type="button"
      className="pnl-btn pnl-btn--sm"
      data-testid="mk-room-add"
      title={
        "This markup is not in the room. Sending it may restore something another person deleted — " +
        "the room cannot tell the two apart, which is why this is your decision and not automatic."
      }
      onClick={() => {
        if (pushToRoom([m.id]) > 0) forgetDisplaced([m.id]);
      }}
    >
      Add
    </button>
  );
}

// Built-in columns. The first group shows by default; the geometry/label group is
// available but hidden by default (toggle via the column chooser).
const BUILTIN_COLUMNS: ColumnDef[] = [
  { id: "num", label: "#", alwaysOn: true, thClass: "mk-num", tdClass: "mk-num", render: (_m, c) => c.index + 1 },
  { id: "type", label: "Type", render: (m) => typeLabel(m), sort: (m) => typeLabel(m) },
  {
    id: "subject",
    label: "Subject",
    tdClass: "mk-subject",
    // Typed in place, like Label: double-click, or Rename in the row's menu.
    render: (m, c) => (
      <EditableCell
        value={m.subject ?? ""}
        onCommit={(v) => c.setSubject(m, v)}
        requested={c.editing?.id === m.id && c.editing.col === "subject"}
        onDone={c.endEdit}
      />
    ),
    sort: (m) => m.subject ?? "",
  },
  /**
   * Label (owner, 2026-10-03) — a short name you give a markup to find it and group by it.
   * ⚠ For a flag and a symbol it IS the caption they already draw; for every other type it is
   * a list value kept in `custom`. One label per markup — `markupLabel.ts` says why.
   */
  {
    id: "label",
    label: "Label",
    tdClass: "mk-custom",
    render: (m, c) => (
      <EditableCell
        value={markupLabel(m)}
        onCommit={(v) => c.setLabel(m, v)}
        requested={c.editing?.id === m.id && c.editing.col === "label"}
        onDone={c.endEdit}
      />
    ),
    sort: (m) => markupLabel(m),
  },
  { id: "author", label: "Author", render: (m) => m.author || "—", sort: (m) => m.author ?? "" },
  /**
   * §H12 — is this markup in the collaboration room?
   *
   * ## ⚠⚠⚠ THE COLUMN IS THE OWNER'S ANSWER TO A QUESTION THE WIRE CANNOT SETTLE
   *
   * On joining, the room's snapshot replaces the scene and anything local the
   * room has never sent us is KEPT rather than dropped — because **the wire
   * cannot tell "the room never knew this" from "the room deleted it"**: a
   * snapshot lists live markups and tombstones are not in it. `ops.ts` stops
   * only an OLDER `put` with a tombstone, so a client re-minting on its own
   * would RESURRECT deleted work.
   *
   * ▶ So the markup stays, it is badged here, and **Add** sends it — the user
   * asserting intent, which is the one thing an LWW system cannot infer.
   * (Owner's call, 2026-09-10.)
   *
   * ⚠ Hidden by default: the column is meaningless with nobody in a room, and a
   * dash in every row of a list most people never collaborate on is noise. It
   * appears in the chooser and the panel points at it when there is something
   * to see.
   */
  {
    id: "room",
    label: "Room",
    defaultVisible: false,
    /* ⚠ No `tdClass`: `.mk-room` does not exist in `tokens.css`, and INVENTING
       one is the defect Rule 81 was written for — `SpellCheckDialog` shipped
       with eight class names defined nowhere. ⚠⚠ `classNames.test.ts` would NOT
       have caught this one: it scans literal `className="…"`, and a `tdClass`
       string is a prop. The cell's own children carry real classes. */
    render: (m) => <RoomCell m={m} />,
    /* ⚠ Sorts the missing ones to the top — with 200 markups and three
       displaced, that is the only way to find them. Correct rather than stale
       because the panel subscribes to `displaced` (see `MarkupsListPanel`), so a
       change re-renders the parent that runs this comparator. */
    sort: (m) => (isDisplaced(m.id) ? 0 : 1),
  },
  { id: "date", label: "Date", tdClass: "mk-date", render: (m) => formatDate(m.createdAt), sort: (m) => m.createdAt, group: (m) => formatDate(m.createdAt).slice(0, 10) },
  { id: "page", label: "Page", thClass: "mk-page", tdClass: "mk-page", render: (m) => m.page + 1, sort: (m) => m.page, group: (m) => String(m.page + 1) },
  {
    id: "bookmark",
    label: "Bookmark",
    tdClass: "mk-bookmark",
    render: (m, c) => {
      const t = c.bookmarkOf(m.page);
      return <span title={t}>{t}</span>;
    },
    sort: (m, c) => c.bookmarkOf(m.page),
  },
  { id: "color", label: "Color", thClass: "mk-color", tdClass: "mk-color", render: (m, c) => <ColorSwatch m={m} onColor={(color) => c.patch(m, { strokeColor: color })} /> },
  {
    id: "fill",
    label: "Fill",
    thClass: "mk-color",
    tdClass: "mk-color",
    render: (m, c) => (
      <span onClick={(e) => e.stopPropagation()}>
        <ColorField text={COLOR_FIELD_TEXT} value={m.fillColor} ariaLabel="Fill colour" onChange={(v) => c.patch(m, { fillColor: v })} />
      </span>
    ),
  },
  {
    id: "layer",
    label: "Layer",
    defaultVisible: false,
    render: (m, c) => {
      const t = c.layerNameOf(m.layerId);
      return <span title={t}>{t}</span>;
    },
    sort: (m, c) => c.layerNameOf(m.layerId),
  },
  {
    id: "status",
    label: "Status",
    thClass: "mk-status",
    tdClass: "mk-status",
    sort: (m) => m.status ?? "",
    render: (m, c) => {
      const cur = m.status ?? "";
      // Preserve a legacy/removed status still on a markup so it stays visible.
      const values = cur && !c.statusValues.includes(cur) ? [...c.statusValues, cur] : c.statusValues;
      return (
        <span onClick={(e) => e.stopPropagation()}>
          <Select
            value={cur}
            ariaLabel="Status"
            options={values.map((s) => ({ value: s, label: s || "—" }))}
            onChange={(v) => c.setStatus(m, v)}
          />
        </span>
      );
    },
  },
  // Available-but-hidden-by-default columns (page label + geometry, from the
  // canonical PDF-points bounds; origin bottom-left, Y-up).
  {
    id: "pageLabel",
    label: "Page Label",
    defaultVisible: false,
    render: (m, c) => c.pageLabelOf(m.page),
    sort: (m, c) => c.pageLabelOf(m.page),
  },
  { id: "x", label: "X", defaultVisible: false, thClass: "mk-num", tdClass: "mk-num", render: (m) => fmtPt(markupBounds(m).minX), sort: (m) => markupBounds(m).minX },
  { id: "y", label: "Y", defaultVisible: false, thClass: "mk-num", tdClass: "mk-num", render: (m) => fmtPt(markupBounds(m).minY), sort: (m) => markupBounds(m).minY },
  {
    id: "xCenter",
    label: "X Center",
    defaultVisible: false,
    thClass: "mk-num",
    tdClass: "mk-num",
    render: (m) => { const b = markupBounds(m); return fmtPt((b.minX + b.maxX) / 2); },
    sort: (m) => { const b = markupBounds(m); return (b.minX + b.maxX) / 2; },
  },
  {
    id: "yCenter",
    label: "Y Center",
    defaultVisible: false,
    thClass: "mk-num",
    tdClass: "mk-num",
    render: (m) => { const b = markupBounds(m); return fmtPt((b.minY + b.maxY) / 2); },
    sort: (m) => { const b = markupBounds(m); return (b.minY + b.maxY) / 2; },
  },
  { id: "width", label: "Width", defaultVisible: false, thClass: "mk-num", tdClass: "mk-num", render: (m) => { const b = markupBounds(m); return fmtPt(b.maxX - b.minX); }, sort: (m) => { const b = markupBounds(m); return b.maxX - b.minX; } },
  { id: "height", label: "Height", defaultVisible: false, thClass: "mk-num", tdClass: "mk-num", render: (m) => { const b = markupBounds(m); return fmtPt(b.maxY - b.minY); }, sort: (m) => { const b = markupBounds(m); return b.maxY - b.minY; } },
  // Calibrated (real-world) bounds — width uses scaleX, height scaleY.
  { id: "calWidth", label: "Cal Width", defaultVisible: false, thClass: "mk-num", tdClass: "mk-num", render: (m, c) => calDimText(m, c, "w"), sort: (m, c) => calDimValue(m, c, "w") ?? -1 },
  { id: "calHeight", label: "Cal Height", defaultVisible: false, thClass: "mk-num", tdClass: "mk-num", render: (m, c) => calDimText(m, c, "h"), sort: (m, c) => calDimValue(m, c, "h") ?? -1 },
  // Measurement (takeoff) columns — computed live from geometry + the markup's
  // resolved page/region scale (Phase 2.4). Default hidden.
  // "Measurement" is the primary quantity (length/area/count) in one column.
  {
    id: "measurement",
    label: "Measurement",
    defaultVisible: false,
    thClass: "mk-num",
    tdClass: "mk-num",
    render: (m, c) => measurementText(m, c),
    sort: (m, c) => {
      if (m.type === "count") return 1;
      const meas = computeMeasurement(m, c.calOf(m));
      return meas ? meas.value : -1;
    },
  },
  { id: "length", label: "Length", defaultVisible: false, thClass: "mk-num", tdClass: "mk-num", render: (m, c) => lengthText(m, c), sort: (m, c) => measureValue(m, c, "length") },
  { id: "area", label: "Area", defaultVisible: false, thClass: "mk-num", tdClass: "mk-num", render: (m, c) => areaText(m, c), sort: (m, c) => measureValue(m, c, "area") },
  { id: "count", label: "Count", defaultVisible: false, thClass: "mk-num", tdClass: "mk-num", render: (m) => (m.type === "count" ? 1 : "—"), sort: (m) => (m.type === "count" ? 1 : -1) },
  { id: "unit", label: "Unit", defaultVisible: false, render: (m, c) => unitText(m, c), sort: (m, c) => unitText(m, c) },
  // Depth is user-entered on area markups (in display length units); Volume =
  // area × depth. Rise/Drop + Slope are derived from a linear markup's endpoints.
  {
    id: "depth",
    label: "Depth",
    defaultVisible: false,
    thClass: "mk-num",
    tdClass: "mk-num",
    render: (m, c) =>
      supportsDepth(m) ? (
        <EditableCell
          value={m.depth != null && m.depth > 0 ? String(m.depth) : ""}
          onCommit={(v) => {
            const n = parseFloat(v);
            c.patch(m, { depth: Number.isFinite(n) && n > 0 ? n : 0 });
          }}
        />
      ) : (
        "—"
      ),
    sort: (m) => (supportsDepth(m) ? m.depth ?? -1 : -1),
  },
  {
    id: "volume",
    label: "Volume",
    defaultVisible: false,
    thClass: "mk-num",
    tdClass: "mk-num",
    render: (m, c) => volumeText(m, c),
    sort: (m, c) => {
      if (m.type !== "area" || !m.depth) return -1;
      const meas = computeMeasurement(m, c.calOf(m));
      return meas ? meas.value * m.depth : -1;
    },
  },
  {
    id: "wallArea",
    label: "Wall Area",
    defaultVisible: false,
    thClass: "mk-num",
    tdClass: "mk-num",
    render: (m, c) => wallAreaText(m, c),
    sort: (m, c) => {
      if (m.type === "area" || !m.depth) return -1;
      const meas = computeMeasurement(m, c.calOf(m));
      return meas && meas.kind === "length" ? meas.value * m.depth : -1;
    },
  },
  { id: "rise", label: "Rise/Drop", defaultVisible: false, thClass: "mk-num", tdClass: "mk-num", render: (m, c) => riseText(m, c), sort: (m, c) => riseOf(m, c.calOf(m)) ?? -Infinity },
  { id: "slope", label: "Slope", defaultVisible: false, thClass: "mk-num", tdClass: "mk-num", render: (m, c) => slopeText(m, c), sort: (m, c) => slopeOf(m, c.calOf(m)) ?? -Infinity },
  {
    id: "checkmark",
    label: "Check",
    defaultVisible: false,
    thClass: "mk-check",
    tdClass: "mk-check",
    sort: (m) => (m.checked ? 0 : 1),
    render: (m, c) => (
      <input
        type="checkbox"
        aria-label="Checkmark"
        checked={!!m.checked}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => c.patch(m, { checked: e.target.checked })}
      />
    ),
  },
  {
    id: "lock",
    label: "Lock",
    defaultVisible: false,
    thClass: "mk-check",
    tdClass: "mk-check",
    sort: (m) => (m.locked ? 0 : 1),
    render: (m, c) => (
      <input
        type="checkbox"
        aria-label="Locked"
        title={m.locked ? "Locked (can't be moved/resized/deleted)" : "Unlocked"}
        checked={!!m.locked}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => c.patch(m, { locked: e.target.checked })}
      />
    ),
  },
  {
    id: "comments",
    label: "Comments",
    defaultVisible: false,
    tdClass: "mk-comments",
    sort: (m) => m.comments ?? "",
    render: (m, c) => (
      <EditableCell value={m.comments ?? ""} onCommit={(v) => c.patch(m, { comments: v })} />
    ),
  },
];

/**
 * A trigger button and a menu portaled to <body>, placed edge-aware (it flips ABOVE the
 * trigger when there is no room below — the norm here, at the bottom of the screen) and
 * dismissed by an outside press, an outside scroll, a resize or Escape.
 *
 * ⚠ One copy, used by the column chooser and the Views menu. It was the column chooser's own
 * until the Views menu needed the same thing, and two copies is how the scroll defect below
 * would have been fixed in one of them.
 */
function useAnchoredMenu() {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  // Position the popup (edge-aware) once it can be measured, before paint.
  useLayoutEffect(() => {
    if (!open) return;
    const btn = btnRef.current;
    const pop = popRef.current;
    if (!btn || !pop) return;
    const r = btn.getBoundingClientRect();
    const ph = pop.offsetHeight;
    const below = window.innerHeight - r.bottom;
    const openUp = below < ph + 8 && r.top > below;
    setPos({
      left: Math.min(r.left, window.innerWidth - 160),
      ...(openUp ? { bottom: window.innerHeight - r.top + 2 } : { top: r.bottom + 2 }),
    });
  }, [open]);

  // Dismiss on outside pointer, scroll, resize, or Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!btnRef.current?.contains(t) && !popRef.current?.contains(t)) setOpen(false);
    };
    // ⚠⚠ A scroll INSIDE the menu is not a reason to close it. The listener is on the capture
    // phase, so it hears the menu's own scrolling too: with thirty-odd columns the list is
    // taller than its 60vh box, and turning the wheel over it — or focusing the "Add column…"
    // box at its foot, which scrolls it into view — closed the menu. Found by the probe for
    // Add column, whose name box vanished the moment it was focused.
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && popRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    // ⚠ Not while a NAME is being typed in the menu: that box takes Escape itself (cancel the
    // name, keep the menu). A ticked checkbox is an input too and is not "typing" — Escape
    // with one focused still closes the menu.
    const typing = (t: EventTarget | null) => t instanceof HTMLInputElement && t.type !== "checkbox";
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !typing(e.target) && setOpen(false);
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return { open, setOpen, pos, btnRef, popRef };
}

/**
 * Column chooser — a down-arrow trigger whose checkbox menu is portaled to
 * <body> (so the bottom sheet's overflow never clips it) and placed edge-aware:
 * it flips ABOVE the trigger when there isn't room below, which is the norm here
 * since the Markups List lives at the bottom of the screen.
 */
function ColumnsMenu({
  columns,
  isVisible,
  onToggle,
  onAdd,
}: {
  columns: ColumnDef[];
  isVisible: (c: ColumnDef) => boolean;
  onToggle: (c: ColumnDef) => void;
  /** Create a custom column with this name (owner, 2026-10-03: from the list, not only Settings). */
  onAdd: (name: string) => void;
}) {
  const [adding, setAdding] = useState<string | null>(null);
  const commitAdd = () => {
    const name = (adding ?? "").trim();
    if (name) onAdd(name);
    setAdding(null);
  };
  const { open, setOpen, pos, btnRef, popRef } = useAnchoredMenu();

  return (
    <div className="mk-cols">
      {/* ⚠ The app's own tooltip on all four header buttons, not `title`: the desktop
          webview does not show a native one, so these four had no hint at all (owner,
          2026-10-06). */}
      <Tooltip content="Choose columns" placement="bottom">
        <button
          ref={btnRef}
          className="mk-cols-btn"
          onClick={() => setOpen((o) => !o)}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label="Choose columns"
        >
          <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
            <path
              d="M4 6l4 4 4-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </Tooltip>
      {open &&
        createPortal(
          <div
            ref={popRef}
            className="mk-cols-menu"
            role="menu"
            style={{
              position: "fixed",
              left: pos?.left ?? -9999,
              top: pos?.top,
              bottom: pos?.bottom,
              visibility: pos ? "visible" : "hidden",
            }}
          >
            {columns.map((c) => (
              <label key={c.id} className="mk-cols-item">
                <input type="checkbox" checked={isVisible(c)} onChange={() => onToggle(c)} />
                <span>{c.label || "(unnamed)"}</span>
              </label>
            ))}
            <div className="mk-cols-add">
              {adding === null ? (
                <button type="button" className="mk-cols-addbtn" onClick={() => setAdding("")}>
                  Add column…
                </button>
              ) : (
                <input
                  className="mk-edit-input"
                  autoFocus
                  aria-label="New column name"
                  placeholder="Column name"
                  value={adding}
                  onChange={(e) => setAdding(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitAdd();
                    else if (e.key === "Escape") {
                      e.stopPropagation();
                      setAdding(null);
                    }
                  }}
                  onBlur={commitAdd}
                />
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

/**
 * Saved views (owner, 2026-10-03) — named arrangements of the list to switch between, and
 * the place to add or remove them. `markupViews.ts` holds the rules; this is the menu.
 *
 * ⚠ The mark beside a view is `viewState`'s: ✓ when the list IS that view, • when it is the
 * view last applied and the list has changed since — which is when "Update" is offered.
 */
function ViewsMenu({
  views,
  activeId,
  live,
  onApply,
  onSave,
  onUpdate,
  onDelete,
}: {
  views: MarkupListView[];
  activeId: string | null;
  live: ListArrangement;
  onApply: (v: MarkupListView) => void;
  onSave: (name: string) => void;
  onUpdate: (v: MarkupListView) => void;
  onDelete: (v: MarkupListView) => void;
}) {
  const { open, setOpen, pos, btnRef, popRef } = useAnchoredMenu();
  const [naming, setNaming] = useState<string | null>(null);
  const commitName = () => {
    const name = (naming ?? "").trim();
    if (name) onSave(name);
    setNaming(null);
  };
  const active = views.find((v) => v.id === activeId);
  const changed = !!active && viewState(active, activeId, live) === "changed";
  const title = active ? `View: ${active.name}${changed ? " (changed)" : ""}` : "Saved views";
  return (
    <div className="mk-cols">
      <Tooltip content={title} placement="bottom">
        <button
          ref={btnRef}
          className={`mk-search-btn${active && !changed ? " active" : ""}`}
          onClick={() => setOpen((o) => !o)}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label="Saved views"
          // ⚠ The button's STATE — which view, and whether the list has moved on from it —
          // used to be readable from `title`. The hint is the app's Tooltip now, so the state
          // is given to a screen reader (and to `probe-markupviews`) here instead.
          aria-description={title}
        >
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
            <rect x="2" y="2.5" width="12" height="11" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <path d="M2 6h12M6.5 6v7.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        </button>
      </Tooltip>
      {open &&
        createPortal(
          <div
            ref={popRef}
            className="mk-cols-menu mk-views-menu"
            role="menu"
            aria-label="Saved views"
            style={{
              position: "fixed",
              left: pos?.left ?? -9999,
              top: pos?.top,
              bottom: pos?.bottom,
              visibility: pos ? "visible" : "hidden",
            }}
          >
            {views.length === 0 && <p className="mk-views-none">No saved views yet.</p>}
            {views.map((v) => {
              const st = viewState(v, activeId, live);
              return (
                <div key={v.id} className="mk-views-item" data-view-state={st}>
                  <button
                    type="button"
                    className="mk-views-apply"
                    title={st === "changed" ? "The list has changed since this view was applied — click to go back to it" : "Show the list this way"}
                    onClick={() => onApply(v)}
                  >
                    <span className="mk-group-tick">{st === "active" ? "✓" : st === "changed" ? "•" : ""}</span>
                    {v.name || "(unnamed)"}
                  </button>
                  <button type="button" className="mk-views-del" aria-label={`Delete view ${v.name}`} title="Delete this view" onClick={() => onDelete(v)}>
                    ×
                  </button>
                </div>
              );
            })}
            <div className="mk-cols-add">
              {active && changed && (
                <button type="button" className="mk-cols-addbtn" onClick={() => onUpdate(active)}>
                  Update “{active.name}”
                </button>
              )}
              {naming === null ? (
                <button type="button" className="mk-cols-addbtn" onClick={() => setNaming("")}>
                  Save this view as…
                </button>
              ) : (
                <input
                  className="mk-edit-input"
                  autoFocus
                  aria-label="New view name"
                  placeholder="View name"
                  value={naming}
                  onChange={(e) => setNaming(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitName();
                    else if (e.key === "Escape") {
                      e.stopPropagation();
                      setNaming(null);
                    }
                  }}
                  onBlur={commitName}
                />
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

/**
 * Markups List — the "object database" (spec §2.0 bottom sheet, §1.0). A
 * spreadsheet-like log of every markup that stays in sync with canvas selection
 * both ways. Reads the scene store directly; edits route through the command bus.
 * Columns (built-in + user-defined custom ones) are toggleable and sortable; the
 * Bookmark column resolves each markup's page to its PDF outline title, and
 * custom-column values live on each markup (`markup.custom`).
 */
/**
 * A markup's thread flattened for display: **DEPTH-FIRST**, each row with its
 * indent depth.
 *
 * ⚠⚠ **A reply can answer another reply** — measured in Revu, whose `/IRT`
 * points at the reply rather than the markup. Rendering flat would say two
 * separate conversations were one.
 *
 * ⚠⚠ **AND THE ORDER IS PART OF THE NESTING, WHICH THIS MISSED.** The first
 * version returned FILE order with a depth attached, so the fixture's thread
 * rendered:
 *
 * ```
 *   ↳ Agreed, it is 2400 not 2450
 *   ↳ Fixed on rev C
 *     ↳ Nested: replying to the reply     ← indented under the WRONG parent
 * ```
 *
 * The nested reply answers *"Agreed…"*, but sat under *"Fixed on rev C"* and
 * read as an answer to it. Measured in Revu 20 on 2026-08-20 — both its Markups
 * List and its on-sheet hover tooltip put a reply's children immediately after
 * it, before the next sibling:
 *
 * ```
 *   ▾ ↳ Re: Rectangle        Agreed, it is 2400 not 2450
 *       ↳ Re: Re: Rectangle  Nested: replying to the reply
 *     ↳ Re: Rectangle        Fixed on rev C
 * ```
 *
 * ⚠ `docs/REPLIES.md` §3 recorded this as *"`Re: Rectangle`, then
 * `Re: Re: Rectangle`, nested"* — which is the ORDER as well as the indent, and
 * only the indent was built. **An indent without the ordering is worse than a
 * flat list: it makes a specific and wrong claim about who answered whom.**
 *
 * ⚠ Children keep their FILE order among themselves — that is chronological,
 * and it is how a conversation reads.
 *
 * ⚠ Orphans (an `inReplyTo` naming a reply that is not here) are emitted at
 * depth 0 in file order rather than dropped: losing a comment because its parent
 * is missing is worse than showing it at the wrong indent.
 *
 * ⚠⚠ **A cycle cannot hang this, and the reason is the SWEEP, not the walk.**
 * Every reply is pushed into exactly ONE `kids` list, so a cycle's members are
 * reachable only from each other and never from a root — `walk` simply never
 * enters one. The pass after it then gives each unvisited reply a row. ⚠ That is
 * why a cycle renders flat at depth 0 rather than not at all.
 */
export function replyRows(m: Markup): { reply: NonNullable<Markup["replies"]>[number]; depth: number }[] {
  type R = NonNullable<Markup["replies"]>[number];
  const replies = m.replies;
  if (!replies?.length) return [];
  const byId = new Map(replies.map((r) => [r.id, r]));

  /** Children of a given reply id, in file order; `undefined` = the markup's own. */
  const kids = new Map<string | undefined, R[]>();
  for (const r of replies) {
    // ⚠ An `inReplyTo` we cannot resolve is treated as markup-level, so the
    // reply still appears. Same rule the depth walk used.
    const key = r.inReplyTo && byId.has(r.inReplyTo) ? r.inReplyTo : undefined;
    const list = kids.get(key) ?? [];
    list.push(r);
    kids.set(key, list);
  }

  const out: { reply: R; depth: number }[] = [];
  const emitted = new Set<string>();
  const walk = (parent: string | undefined, depth: number): void => {
    for (const r of kids.get(parent) ?? []) {
      /**
       * ⚠⚠ **UNREACHABLE, and kept deliberately — proved by mutation.** Removing
       * this line fails NO test, because `kids` gives every reply exactly one
       * parent list, so `walk` cannot arrive at the same reply twice. It is
       * structural insurance for the day someone lets a reply hang off two
       * parents, at which point this is the difference between a duplicate row
       * and an infinite recursion.
       *
       * ⚠ It is NOT what makes a cycle safe — the sweep below is. Do not read
       * this line as the cycle guard and delete that one.
       */
      if (emitted.has(r.id)) continue;
      emitted.add(r.id);
      out.push({ reply: r, depth });
      walk(r.id, depth + 1);
    }
  };
  walk(undefined, 0);

  // ⚠ Anything a cycle kept out of the walk still gets a row. A comment that is
  // hard to place is not a comment to hide.
  for (const r of replies) if (!emitted.has(r.id)) out.push({ reply: r, depth: 0 });
  return out;
}

type Reply = NonNullable<Markup["replies"]>[number];

/**
 * Append a reply to a markup's thread.
 *
 * ⚠ `inReplyTo` absent = answering the MARKUP; present = answering a REPLY,
 * which Revu produces and nests. Both go through here so the two paths cannot
 * drift.
 *
 * ⚠ No `modifiedAt`: a reply nobody has edited must not carry an edit time, or
 * the panel puts "edited" beside a comment as it is written. `/M` is derived
 * from `createdAt` on export in that case — `pdfAnnots.ts`.
 */
export function addReply(
  m: Markup,
  fields: { id: string; author: string; text: string; at: number; inReplyTo?: string },
): Reply[] {
  return [
    ...(m.replies ?? []),
    {
      id: fields.id,
      author: fields.author,
      createdAt: fields.at,
      text: fields.text,
      ...(fields.inReplyTo ? { inReplyTo: fields.inReplyTo } : {}),
    },
  ];
}

/**
 * Rewrite one reply's text, stamping the modification time.
 *
 * ⚠⚠ **`createdAt` is left alone and `modifiedAt` moves.** That is the answer to
 * the standing question of whether editing a reply rewrites `/M` — it does, and
 * `/CreationDate` stays put, which is what ISO 32000-1 §12.5.2 says the two keys
 * mean and what Revu's own files do.
 *
 * ⚠ It does NOT follow that a differing `/M` means a human edited the comment.
 * Revu writes one on every reply, trailing creation by the seconds it took to
 * type — see the Date column, where an "edited" marker was built and withdrawn
 * for exactly this reason. We write `/M` for fidelity, not to make a claim.
 */
export function editReply(m: Markup, id: string, text: string, at: number): Reply[] {
  return (m.replies ?? []).map((r) => (r.id === id ? { ...r, text, modifiedAt: at } : r));
}

/**
 * Remove one reply, RE-PARENTING its answers rather than orphaning them.
 *
 * ⚠⚠ Deleting the middle of a thread must not take the replies below it. They
 * are re-pointed at what the deleted reply itself answered, so the conversation
 * survives one level shallower instead of losing comments nobody asked to
 * delete. ⚠ A reply that answered the MARKUP has no `inReplyTo`, so its children
 * correctly become markup-level replies — which is why this deletes the key
 * rather than writing `undefined` into it.
 */
export function deleteReply(m: Markup, id: string): Reply[] {
  const gone = (m.replies ?? []).find((r) => r.id === id);
  if (!gone) return m.replies ?? [];
  return (m.replies ?? [])
    .filter((r) => r.id !== id)
    .map((r) => {
      if (r.inReplyTo !== id) return r;
      const { inReplyTo: _drop, ...rest } = r;
      return gone.inReplyTo ? { ...rest, inReplyTo: gone.inReplyTo } : rest;
    });
}

/**
 * Whether this session may rewrite or remove a given reply.
 *
 * ⚠⚠ **Own replies only**, matched on the author name this app writes
 * (`currentAuthor()` — the same value every markup-creating
 * path here already uses, so a reply and the markup it answers agree about who
 * you are). Editing a consultant's comment in place, under their name, is
 * forgery; the round trip's whole value is that their words come back as they
 * wrote them. A reply carrying a review `status` is never editable text.
 *
 * ⚠ Case- and space-insensitive: "Lee Ross" and "lee ross" are one person,
 * and a trailing space in a settings field must not lock someone out of their
 * own comments.
 */
export function canEditReply(r: Reply, me: string): boolean {
  if (r.status) return false;
  const norm = (x: string) => x.trim().toLowerCase();
  return !!norm(me) && norm(r.author) === norm(me);
}

export function MarkupsListPanel() {
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  /**
   * ⚠⚠ Subscribed HERE, not only in the cell, and the reason is the SORT.
   * The Room column's comparator reads the store outside React (a comparator
   * cannot call a hook); without this subscription a change to `displaced` would
   * re-render the cells and leave the ROW ORDER stale — the rows would say the
   * right thing in the wrong places.
   */
  const displacedCount = useCollabStore((s) => s.displaced.length);
  const scene = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId] : undefined) ?? EMPTY_SCENE);
  const setSelection = useSceneStore((s) => s.setSelection);
  /** Row context menu: viewport position + the markup id it opened on. */
  const [rowMenu, setRowMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  /**
   * The open reply box, if any — one at a time.
   *
   * ⚠ `markupId` is the thread's OWNER, always, even when answering a reply:
   * a reply has no geometry and no row of its own to hang state on, and the
   * command that saves it patches the markup.
   *
   * ⚠ `inReplyTo` set = answering that reply (nested). `editing` set = rewriting
   * that reply instead of adding one. The two are mutually exclusive and the
   * openers below enforce it, rather than the render guessing from which
   * fields happen to be present.
   */
  const [composer, setComposer] = useState<
    { markupId: string; inReplyTo?: string; editing?: string; text: string } | null
  >(null);
  /** Reply-row context menu: position + which reply, on which markup. */
  const [replyMenu, setReplyMenu] = useState<
    { x: number; y: number; markupId: string; replyId: string } | null
  >(null);
  /** ⚠ The SAME author every markup-creating path here uses — `tools.ts` (`author: currentAuthor()`),
   *  `Viewport.tsx`, `App.tsx`. A reply that disagreed with the markup it
   *  answers about who you are would be a bug nobody could explain. */
  /* Subscribed, so the "mine" filter follows a changed signature or a Huddle bind. */
  useSettingsStore((s) => s.settings.signature.name);
  useAuthorStore((s) => s.byDoc);
  const me = currentAuthor();
  const { markups, selection } = scene;

  const colVis = useLayoutStore((s) => s.markupColVis);
  const setColVis = useLayoutStore((s) => s.setMarkupColVis);
  const colOrder = useLayoutStore((s) => s.markupColOrder);
  const setColOrder = useLayoutStore((s) => s.setMarkupColOrder);
  const sortCol = useLayoutStore((s) => s.markupsSortCol);
  const sortDir = useLayoutStore((s) => s.markupsSortDir);
  const cycleSort = useLayoutStore((s) => s.cycleMarkupSort);
  const setSort = useLayoutStore((s) => s.setMarkupSort);
  const groupBy = useLayoutStore((s) => s.markupsGroupBy);
  const setGroupBy = useLayoutStore((s) => s.setMarkupsGroupBy);
  /** Folded group keys. Transient, and emptied when the grouping column changes — a key
   *  folded under "Label" means nothing under "Page". */
  const [foldedGroups, setFoldedGroups] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => setFoldedGroups(new Set()), [groupBy]);
  const [groupMenu, setGroupMenu] = useState<{ x: number; y: number } | null>(null);
  // ⚠ A named handler rather than an inline one: `panelWiring.test.ts` reads the row menu's
  // handler as the text between the first context-menu attribute in this file and the next
  // closing double brace, and an inline arrow in the header (which is above the rows) ended
  // that slice before it reached the row.
  // ⚠ And this note does not SPELL either of those two tokens: its first version did, became
  // the first occurrence itself, and failed the same test from the other side.
  const openGroupMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setGroupMenu({ x: r.left, y: r.bottom + 2 });
  };

  // Built-in + user-defined custom columns (custom values live on markup.custom),
  // arranged by the user's display order (unordered columns keep their natural
  // order after the ordered ones; the always-on # column stays pinned first).
  const customCols = useSettingsStore((s) => s.settings.markupCustomColumns);
  const allColumns = useMemo<ColumnDef[]>(() => {
    const custom: ColumnDef[] = customCols.map((cc) => ({
      id: `custom:${cc.id}`,
      label: cc.name || "(unnamed)",
      tdClass: "mk-custom",
      render: (m, c) => (
        <EditableCell value={m.custom?.[cc.id] ?? ""} onCommit={(v) => c.setCustom(m, cc.id, v)} />
      ),
      sort: (m) => m.custom?.[cc.id] ?? "",
    }));
    const cols = [...BUILTIN_COLUMNS, ...custom];
    const pos = new Map(colOrder.map((id, i) => [id, i]));
    const rank = (c: ColumnDef, i: number) =>
      c.alwaysOn ? -1 : pos.has(c.id) ? pos.get(c.id)! : cols.length + i;
    return cols.map((c, i) => ({ c, r: rank(c, i) })).sort((a, b) => a.r - b.r).map((x) => x.c);
  }, [customCols, colOrder]);

  const isVisible = (c: ColumnDef) => colVis[c.id] ?? c.defaultVisible !== false;
  const visibleColumns = useMemo(
    () => allColumns.filter((c) => c.alwaysOn || isVisible(c)),
    // isVisible closes over colVis; recompute when either changes.
    [allColumns, colVis], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const toggleableColumns = useMemo(() => allColumns.filter((c) => !c.alwaysOn), [allColumns]);

  // Drag-to-reorder columns by their header. Dropping the dragged column onto a
  // target inserts it before that target.
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const dropColumn = (targetId: string) => {
    if (dragId && dragId !== targetId) {
      const ids = toggleableColumns.map((c) => c.id).filter((id) => id !== dragId);
      const ti = ids.indexOf(targetId);
      ids.splice(ti < 0 ? ids.length : ti, 0, dragId);
      setColOrder(ids);
    }
    setDragId(null);
    setDragOverId(null);
  };
  const shows = (id: string) => visibleColumns.some((c) => c.id === id);
  const bookmarkVisible = shows("bookmark");
  const pageLabelVisible = shows("pageLabel");

  // Text search over the markups (transient — resets when the sheet collapses).
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const bgMenu = usePanelMenu();
  const searchRef = useRef<HTMLInputElement>(null);
  const q = search.trim().toLowerCase();

  // Saved views (`markupViews.ts`). The LIVE arrangement is this panel's own state — the
  // layout store's columns, sort and grouping, plus the search text; a view is a named copy.
  const listViews = useSettingsStore((st) => st.settings.markupListViews);
  const activeViewId = useSettingsStore((st) => st.settings.markupListActiveView);
  const liveArrangement: ListArrangement = { colVis, colOrder, sortCol, sortDir, groupBy, search };
  const writeViews = (views: MarkupListView[], active: string | null) =>
    useSettingsStore.getState().update((st) => ({ ...st, markupListViews: views, markupListActiveView: active }));
  const applyView = (v: MarkupListView) => {
    const a = arrangementOf(v);
    useLayoutStore.getState().applyMarkupArrangement(a);
    setSearch(a.search);
    setSearchOpen(a.search !== "");
    if (activeViewId !== v.id) writeViews(listViews, v.id);
  };
  const saveViewAs = (name: string) => {
    const r = saveView(listViews, liveArrangement, name, crypto.randomUUID());
    if (r.id) writeViews(r.views, r.id);
  };
  const deleteView = (v: MarkupListView) => writeViews(removeView(listViews, v.id), activeViewId === v.id ? null : activeViewId);
  // ⚠ Nothing here applies a view at start. The list reopens AS IT WAS LEFT, saved view or
  // not — `markupListMemory.ts`, started by the app — and the menu's ✓ or • then says how
  // that compares with the view last chosen.

  const selected = useMemo(() => new Set(selection), [selection]);

  const rt = activeDocId ? docRegistry.get(activeDocId) : undefined;
  const [, bump] = useReducer((n: number) => n + 1, 0);

  /**
   * ⚠⚠ The Bookmark column reads `rt.outline`, which lives on the imperative
   * `docRegistry` — so it went stale exactly as the Bookmarks panel did.
   * Measured on `BB_test.pdf`: `bookmark.create` from the conductor added
   * "PROBE PAGE ONE" at page 0 and this column still showed "—" for all 74
   * markups on that page; clicking a sort header (any re-render at all) made it
   * appear. The data was there the whole time.
   * ⚠ `bookmarks:changed` already existed — `editOutline` emits it and the
   * Bookmarks panel subscribes. This panel was the second reader and was
   * missed, which is why the event is emitted at the mutation site rather than
   * per action.
   */
  useEffect(
    () => bus.on("bookmarks:changed", (e) => { if (e.docId === activeDocId) bump(); }),
    [activeDocId],
  );

  // Lazily fetch + cache the active doc's outline when the Bookmark column is
  // shown (the Bookmarks panel may never have been opened). Mirrors its caching.
  useEffect(() => {
    if (!bookmarkVisible || !rt || !activeDocId || rt.outline !== undefined) return;
    let cancelled = false;
    /**
     * ⚠⚠⚠ **THE FOURTH WRITER OF `rt.outline`, AND IT CACHED FAILURES AS
     * `null`.** Every reader of that cache — `currentOutline`, `editOutline`,
     * `bookmark.list`, the Bookmarks panel — takes null as *"this document has
     * no bookmarks"*, and `editOutline` editing from `[]` is how a save bakes an
     * `/Outlines` holding only what was added afterwards. Three writers were
     * known; **this one was not named anywhere**, and a sweep for the assignment
     * found it — the audit's grep keys on the `.catch` fallback value and both
     * of this file's have bodies.
     *
     * ▶ `currentOutline` caches a SUCCESS and propagates a failure.
     */
    void currentOutline(activeDocId)
      .then(() => {
        if (!cancelled) bump();
      })
      /**
       * ⚠ Swallowed HERE and nowhere else, deliberately. This is a display
       * COLUMN: on a failure it reads "—", which is what it already reads for a
       * page with no bookmark. Nothing WRITES from it, which is the line
       * `docs/CATCH_SITE_AUDIT.md` draws between class B and class C — and the
       * cache is no longer poisoned, so the panels and actions that DO write are
       * unaffected by a failure here.
       * ⚠ Class B: it needs a LOG and has none. This repo has no house logging
       * convention and choosing one per site is the owner's call, not a sweep's.
       */
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [bookmarkVisible, rt, activeDocId]);

  // Lazily fetch + cache page labels when the Page Label column is shown.
  useEffect(() => {
    if (!pageLabelVisible || !rt || !activeDocId || rt.pageLabels !== undefined) return;
    let cancelled = false;
      /**
       * ⚠⚠⚠ **A FAILED LABEL READ USED TO BE CACHED AS `rt.pageLabels = null`,
       * AND THAT STRIPS SHEET NUMBERS OUT OF THE USER'S FILE.**
       * `export/exportContext.ts` reads `rt.pageLabels === null` as *"this
       * document has no page labels"* — it does not re-read a cached null — and
       * maps every page to `null`, which `exportPdf`'s `bakePageLabels` WRITES.
       * On a drawing set the label IS the sheet number.
       *
       * ⚠ `documents/registry.ts` was fixed on 2026-09-07 for exactly this and
       * stopped caching failures. **This panel is a SECOND writer of the same
       * cache and was not covered**, so the defect stayed live through it. Found
       * by a sweep for the assignment, not by reading: the audit's grep keys on
       * the `.catch` FALLBACK VALUE and this one has a body.
       *
       * ▶ `ensurePageLabels` is that fixed writer. Going through it means there
       * is one place that decides what a failure means, instead of three.
       */
    void ensurePageLabels(activeDocId).then(() => {
      if (!cancelled) bump();
    });
    return () => {
      cancelled = true;
    };
  }, [pageLabelVisible, rt, activeDocId]);

  const bookmarkMap = useMemo(() => bookmarkTitlesByPage(rt?.outline), [rt?.outline, markups]);
  const bookmarkOf = (page: number) => bookmarkMap.get(page) ?? "—";
  const pageLabelOf = (page: number) => resolvePageLabel(activeDocId, page, rt?.pageLabels);
  const layerNames = useMemo(() => {
    const m = new Map<string, string>();
    for (const l of scene.layers) m.set(l.id, l.name);
    return m;
  }, [scene.layers]);
  const layerNameOf = (layerId: string | null) => (layerId && layerNames.get(layerId)) || "—";

  // Resolve a markup's effective scale at its measurement anchor (region-aware).
  const units = useSettingsStore((s) => s.settings.units);
  const calOf = (m: Markup): ScaleCalibration | undefined => {
    if (!activeDocId) return undefined;
    const anchor = measureAnchor(m);
    return useCalibrationStore.getState().resolve(activeDocId, m.page, anchor ?? undefined);
  };

  // Status dropdown values from settings: a leading "" (none) then the user's
  // customized statuses (blanks dropped, de-duplicated).
  const markupStatuses = useSettingsStore((s) => s.settings.markupStatuses);
  const statusValues = useMemo(() => {
    const out = [""];
    const seen = new Set<string>();
    for (const s of markupStatuses) {
      if (s !== "" && !seen.has(s)) {
        seen.add(s);
        out.push(s);
      }
    }
    return out;
  }, [markupStatuses]);

  /** One undo step however many rows it touches — and none at all when nothing would change. */
  const modifyMany = (before: Markup[], after: (m: Markup) => Markup) => {
    if (!activeDocId || before.length === 0) return;
    history.execute(new ModifyMarkupsCommand(activeDocId, before, before.map(after)));
  };
  const setStatusFor = (ts: Markup[], status: string) =>
    modifyMany(ts.filter((t) => (t.status ?? "") !== status), (t) => ({ ...t, status }));
  const setStatus = (m: Markup, status: string) => setStatusFor([m], status);
  /**
   * The cell the row menu opened for typing — Rename's Subject or Edit Label's Label — and,
   * for a label, every row what is typed there is for. Held until that cell reports it is done.
   */
  const [editing, setEditing] = useState<{ id: string; col: "subject" | "label"; ids: string[] } | null>(null);
  const setLabel = (m: Markup, text: string) => {
    // ⚠ "Edit Label" on several selected rows: one label typed, all of them labelled.
    const many = editing?.col === "label" && editing.id === m.id && editing.ids.length > 1 ? editing.ids : null;
    const ts = many ? markups.filter((x) => many.includes(x.id)) : [m];
    modifyMany(ts.filter((t) => markupLabel(t) !== text.trim()), (t) => ({ ...t, ...labelPatch(t, text) }) as Markup);
  };
  const setSubject = (m: Markup, text: string) =>
    modifyMany((m.subject ?? "") === text.trim() ? [] : [m], (t) => ({ ...t, subject: text.trim() }));
  /** Open a row's Subject or Label cell for typing, showing that column first if it is hidden. */
  const startEdit = (col: "subject" | "label", m: Markup, ids: string[]) => {
    if (!shows(col)) setColVis(col, true);
    setEditing({ id: m.id, col, ids });
  };
  /** A custom column made from the list's own column menu — created AND shown. */
  const addCustomColumn = (name: string) => {
    const id = crypto.randomUUID();
    useSettingsStore.getState().update((st) => ({ ...st, markupCustomColumns: [...st.markupCustomColumns, { id, name }] }));
    setColVis(`custom:${id}`, true);
  };
  const setCustom = (m: Markup, colId: string, value: string) => {
    if (!activeDocId || (m.custom?.[colId] ?? "") === value) return;
    const custom = { ...(m.custom ?? {}), [colId]: value };
    history.execute(new ModifyMarkupsCommand(activeDocId, [m], [{ ...m, custom }]));
  };
  const patch = (
    m: Markup,
    p: {
      checked?: boolean;
      locked?: boolean;
      hidden?: boolean;
      comments?: string;
      depth?: number;
      strokeColor?: string;
      fillColor?: string | null;
    },
  ) => {
    if (!activeDocId) return;
    // Skip a no-op (e.g. committing an unchanged Comments edit).
    const changed =
      (p.checked !== undefined && !!p.checked !== !!m.checked) ||
      (p.locked !== undefined && !!p.locked !== !!m.locked) ||
      (p.hidden !== undefined && !!p.hidden !== !!m.hidden) ||
      (p.comments !== undefined && (p.comments ?? "") !== (m.comments ?? "")) ||
      (p.depth !== undefined && (p.depth || 0) !== (m.depth || 0)) ||
      (p.strokeColor !== undefined && p.strokeColor !== m.strokeColor) ||
      (p.fillColor !== undefined && (p.fillColor ?? null) !== (m.fillColor ?? null));
    if (!changed) return;
    history.execute(new ModifyMarkupsCommand(activeDocId, [m], [{ ...m, ...p }]));
  };

  /**
   * Write a thread change through the SAME command every other panel edit uses,
   * so a reply is undoable beside the markup it hangs on.
   *
   * ⚠ `replies` is deleted rather than set to `[]` when the last one goes. The
   * model's rule is that absent means "no thread" and empty means "a thread with
   * nothing in it" — and the exporter branches on `m.replies?.length`, so an
   * empty array would be written on every save of a markup that never had one.
   */
  const setReplies = (m: Markup, replies: Reply[]) => {
    if (!activeDocId) return;
    const next: Markup = { ...m };
    if (replies.length) next.replies = replies;
    else delete next.replies;
    history.execute(new ModifyMarkupsCommand(activeDocId, [m], [next]));
  };

  /**
   * Save whatever the reply box is holding.
   *
   * ⚠ Blank is a CANCEL, not an empty reply — a stray Enter must not put a
   * nameless empty comment into a file that goes back to a consultant.
   * ⚠ Editing re-checks `canEditReply` at COMMIT time: the box could have been
   * opened before an undo or another session's change took the reply away.
   */
  const commitComposer = () => {
    if (!composer) return;
    const m = markups.find((x) => x.id === composer.markupId);
    const text = composer.text.trim();
    if (!m || !text) { setComposer(null); return; }
    if (composer.editing) {
      const r = (m.replies ?? []).find((x) => x.id === composer.editing);
      if (r && canEditReply(r, me) && r.text !== text) {
        setReplies(m, editReply(m, composer.editing, text, Date.now()));
      }
    } else {
      setReplies(m, addReply(m, {
        id: crypto.randomUUID(),
        author: me,
        text,
        at: Date.now(),
        ...(composer.inReplyTo ? { inReplyTo: composer.inReplyTo } : {}),
      }));
    }
    setComposer(null);
  };

  /**
   * What `markupRowMenu.ts` needs to offer the newer verbs. ⚠ Each line is the handler the
   * rest of the app already uses for that verb — the conductor's duplicate and group, the
   * Layers panel's assign command, the canvas menu's reorder — never a second copy of it.
   */
  const rowMenuDeps: RowMenuDeps = {
    markups,
    layers: scene.layers,
    statusValues,
    typeOf: typeLabel,
    rename: (m) => startEdit("subject", m, [m.id]),
    editLabel: (m, ids) => startEdit("label", m, ids),
    setStatus: setStatusFor,
    openProperties: (ids) => {
      if (activeDocId) setSelection(activeDocId, ids);
      bus.emit("panel:open", { id: "properties" });
    },
    copy: (ids) => {
      // The clipboard copies the SELECTION, so make it these rows first.
      if (activeDocId) setSelection(activeDocId, ids);
      copySelection();
    },
    duplicate: (ids) => void conductor.dispatch("markup.duplicate", { docId: activeDocId ?? undefined, ids }),
    moveToLayer: (ids, layerId) => {
      if (activeDocId) history.execute(new AssignMarkupsToLayerCommand(activeDocId, ids, layerId));
    },
    group: (ids) => void conductor.dispatch("markup.group", { docId: activeDocId ?? undefined, ids }),
    ungroup: (ids) => void conductor.dispatch("markup.ungroup", { docId: activeDocId ?? undefined, ids }),
    reorder: (next) => {
      if (activeDocId && next !== markups) history.execute(new ReorderMarkupsCommand(activeDocId, markups, next));
    },
    select: (ids) => {
      if (activeDocId) setSelection(activeDocId, ids);
    },
  };

  /**
   * Row menu — the ROADMAP's right-click convention, Bookmarks is the worked
   * example. This is a LIST panel showing markups, so it takes the standard
   * panel-row baseline (primary action · CRUD · panel-specific) rather than the
   * standard MARKUP baseline.
   *
   * ⚠ It is deliberately NOT the canvas menu. `Viewport.contextItemsFor` is a
   * closure over the viewport transform and the click POINT — "Edit text" opens
   * an editor at a canvas position, "Add vertex" needs the point clicked. None
   * of that has a meaning from a list row, and lifting it out to share would
   * mean passing a fake point. The verbs that do survive the move are here, and
   * each calls the same handler the row's own control calls.
   *
   * ⚠ Selection-count aware (convention rule 4): with several rows selected the
   * destructive and visibility verbs act on ALL of them, and say so, because
   * silently acting on one of five is the worse surprise.
   */
  const rowMenuItems = (m: Markup): ContextMenuItem[] => {
    const ids = selected.has(m.id) && selection.length > 1 ? selection : [m.id];
    const n = ids.length;
    const suffix = n > 1 ? ` (${n})` : "";
    const targets = () => sortedMarkups.filter((x) => ids.includes(x.id));
    const patchAll = (p: Parameters<typeof patch>[1]) => { for (const t of targets()) patch(t, p); };
    // ⚠ A locked markup is locked against edits — the same rule the canvas menu
    // applies by returning no items at all for one.
    const anyLocked = targets().some((x) => x.locked);
    const more = rowMenuExtras(m, targets(), rowMenuDeps);
    const sep = (items: ContextMenuItem[]) => items.map((it, i) => (i === 0 ? { ...it, separatorBefore: true } : it));
    return [
      {
        label: "Go to markup",
        onClick: () => {
          if (!activeDocId) return;
          setSelection(activeDocId, [m.id]);
          // The viewport queues this until that page's raster is up, so setting
          // the page and revealing in one tick is safe.
          revealOnPage({ docId: activeDocId, page: m.page, rect: markupBounds(m), mode: "center" });
        },
        disabled: !activeDocId,
      },
      more.properties,
      {
        /**
         * §543's other half — authoring, shipped in 1.0 (owner's call,
         * 2026-08-20, reversing the 1.1 deferral once the engine and the round
         * trip were proven against Revu).
         *
         * ⚠ Singular even with several rows selected. Every other verb in this
         * menu is selection-count aware, but one comment posted verbatim onto
         * five unrelated markups is not a thing a reviewer means, and the
         * `suffix` convention would promise exactly that.
         */
        label: "Reply…",
        separatorBefore: true,
        onClick: () => setComposer({ markupId: m.id, text: "" }),
        disabled: !activeDocId || !!m.locked,
      },
      ...sep(more.edit),
      {
        label: (m.checked ? "Uncheck" : "Check") + suffix,
        onClick: () => patchAll({ checked: !m.checked }),
        disabled: anyLocked,
      },
      ...sep(more.clipboard),
      {
        label: `Delete${suffix}`,
        onClick: () => {
          if (!activeDocId) return;
          // ⚠ Pass IDS and let the command decide. It skips markups locked
          // directly OR via their layer — a second filter here would disagree
          // with it about layer-locking and delete nothing while looking fine.
          history.execute(new DeleteMarkupsCommand(activeDocId, ids));
        },
        // ⚠ Direct locks only. Layer-locking is the command's call, and
        // duplicating that rule here is exactly how the two would drift.
        disabled: !activeDocId || targets().every((x) => x.locked),
      },
      ...sep(more.arrange),
      { ...more.select, separatorBefore: true },
      {
        label: (m.hidden ? "Show" : "Hide") + suffix,
        separatorBefore: true,
        onClick: () => patchAll({ hidden: !m.hidden }),
      },
      {
        label: (m.locked ? "Unlock" : "Lock") + suffix,
        onClick: () => patchAll({ locked: !m.locked }),
      },
    ];
  };

  /* ── the column header's own menu ────────────────────────────────────────── */

  const [headMenu, setHeadMenu] = useState<{ x: number; y: number; col: string } | null>(null);
  /** The custom column whose header is open for typing a new name. */
  const [renamingCol, setRenamingCol] = useState<string | null>(null);
  // ⚠ Named, not inline, for the reason `openGroupMenu` gives above: the header is drawn
  // before the rows, and an inline handler here ends the slice that guard reads.
  const openHeadMenu = (e: React.MouseEvent, col: string) => {
    e.preventDefault();
    setHeadMenu({ x: e.clientX, y: e.clientY, col });
  };
  const customIdOf = (c: ColumnDef) => (c.id.startsWith("custom:") ? c.id.slice("custom:".length) : null);
  const renameColumn = (c: ColumnDef, name: string) => {
    const id = customIdOf(c);
    const next = name.trim();
    // A blank name is a cancel — a column with no heading cannot be found again to rename it.
    if (!id || !next || next === c.label) return;
    useSettingsStore.getState().update((st) => ({
      ...st,
      markupCustomColumns: st.markupCustomColumns.map((cc) => (cc.id === id ? { ...cc, name: next } : cc)),
    }));
  };
  /**
   * ⚠ Asks first ONLY when this document has something in the column. The column is a
   * setting, so removing it is not an undo step; each markup keeps what was typed, but with
   * the column gone nothing shows it. An empty column goes without a question.
   */
  const deleteColumn = async (c: ColumnDef) => {
    const id = customIdOf(c);
    if (!id) return;
    const filled = markups.filter((m) => (m.custom?.[id] ?? "") !== "").length;
    if (
      filled > 0 &&
      !(await confirmAction({
        message: `Delete the column “${c.label}”? ${filled} markup${filled === 1 ? "" : "s"} in this document ${filled === 1 ? "has" : "have"} a value in it. The column will no longer be shown, and this cannot be undone.`,
        confirmLabel: "Delete Column",
      }))
    )
      return;
    if (useLayoutStore.getState().markupsSortCol === c.id) setSort(null, 1);
    if (useLayoutStore.getState().markupsGroupBy === c.id) setGroupBy(null);
    useSettingsStore.getState().update((st) => ({ ...st, markupCustomColumns: st.markupCustomColumns.filter((cc) => cc.id !== id) }));
  };
  const headMenuItems = (c: ColumnDef): ContextMenuItem[] => {
    const canGroup = !c.alwaysOn && !!(c.sort || c.group);
    const grouped = groupBy === c.id;
    const noSort = c.sort ? {} : { disabled: true, title: "This column has nothing to sort by" };
    return [
      { label: "Sort Ascending", checked: sortCol === c.id && sortDir === 1, onClick: () => setSort(c.id, 1), ...noSort },
      { label: "Sort Descending", checked: sortCol === c.id && sortDir === -1, onClick: () => setSort(c.id, -1), ...noSort },
      { label: "Clear Sort", onClick: () => setSort(null, 1), disabled: sortCol === null },
      {
        label: grouped ? "Stop Grouping" : "Group by This Column",
        separatorBefore: true,
        onClick: () => setGroupBy(grouped ? null : c.id),
        disabled: !canGroup,
      },
      {
        label: "Hide This Column",
        separatorBefore: true,
        onClick: () => setColVis(c.id, false),
        ...(c.alwaysOn ? { disabled: true, title: "This column is always shown" } : {}),
      },
      ...(customIdOf(c)
        ? [
            { label: "Rename Column", separatorBefore: true, onClick: () => setRenamingCol(c.id) },
            { label: "Delete Column", onClick: () => void deleteColumn(c) },
          ]
        : []),
    ];
  };

  const ctxFor = (index: number): CellCtx => ({
    index,
    bookmarkOf,
    pageLabelOf,
    layerNameOf,
    calOf,
    units,
    setStatus,
    statusValues,
    setCustom,
    setLabel,
    setSubject,
    editing,
    endEdit: () => setEditing(null),
    patch,
  });

  // Text search: case-insensitive substring over each markup's shown fields.
  const filteredMarkups = useMemo(() => {
    if (!q) return markups;
    const labelOf = (p: number) => resolvePageLabel(activeDocId, p, rt?.pageLabels);
    return markups.filter((m) =>
      [
        typeLabel(m),
        m.subject,
        m.author,
        formatDate(m.createdAt),
        String(m.page + 1),
        labelOf(m.page),
        bookmarkMap.get(m.page) ?? "",
        m.status ?? "",
        m.comments ?? "",
        markupLabel(m),
        ...Object.values(m.custom ?? {}),
      ]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markups, q, bookmarkMap, rt?.pageLabels]);

  // View-only sort (never mutates scene order). Stable: ties keep insertion
  // order. The row number (#) then reflects the sorted position.
  const sortedMarkups = useMemo(() => {
    const col = sortCol ? allColumns.find((c) => c.id === sortCol) : undefined;
    if (!col?.sort) return filteredMarkups;
    const ctx: ColCtx = { bookmarkOf: (p) => bookmarkMap.get(p) ?? "", pageLabelOf, layerNameOf, calOf, units };
    return filteredMarkups
      .map((m, i) => ({ m, i, k: col.sort!(m, ctx) }))
      .sort((a, b) => compareKeys(a.k, b.k) * sortDir || a.i - b.i)
      .map((x) => x.m);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredMarkups, sortCol, sortDir, bookmarkMap, allColumns, rt?.pageLabels]);

  // Group by (owner, 2026-10-03): any column that can be sorted can be grouped by. A view,
  // like the sort — it never changes the scene, and the rows inside a group keep the sort.
  const groupableColumns = useMemo(() => toggleableColumns.filter((c) => c.sort || c.group), [toggleableColumns]);
  const groupCol = groupBy ? groupableColumns.find((c) => c.id === groupBy) : undefined;
  const shownRows = useMemo(() => {
    if (!groupCol) return sortedMarkups.map((row, index) => ({ kind: "row" as const, row, index }));
    const ctx: ColCtx = { bookmarkOf: (p) => bookmarkMap.get(p) ?? "", pageLabelOf, layerNameOf, calOf, units };
    const keyOf = (m: Markup) => (groupCol.group ? groupCol.group(m, ctx) : String(groupCol.sort!(m, ctx)));
    return displayRows(groupRows(sortedMarkups, keyOf), foldedGroups);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortedMarkups, groupCol, foldedGroups, bookmarkMap, rt?.pageLabels]);
  const toggleGroup = (key: string) =>
    setFoldedGroups((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  /**
   * **The panel's BACKGROUND menu — what a right-click on empty space offers.**
   *
   * ⚠⚠ **This panel was EXEMPT from the background-menu sweep, and the exemption
   * was right about its own reasoning and wrong about its conclusion.** It said:
   * nothing here makes a markup, so there is no create verb; the two panel-scoped
   * verbs are exports needing a save dialog; *"the weakest exemption here: Select
   * All would be defensible."*
   *
   * ⚠ Select All alone would NOT have been defensible, and the criterion in
   * `panelMenu.test.ts` is why: *a menu of permanently-disabled rows is worse
   * than none.* A background menu exists for the state with no row to
   * right-click — and in that state there is nothing to select, so Select All is
   * the greyed row the rule warns about.
   *
   * ⚠⚠ **What earns it is the OTHER empty state, which this panel already
   * distinguishes in its own message:** `q && markups.length > 0` renders *"No
   * markups match …"*. A filter can hide every row, and then the panel shows no
   * rows, offers no row to right-click, and the one thing wanted — clear the
   * filter — is reachable only by finding a small icon in the header gutter.
   * That is a verb that acts without a row, enabled exactly when the surface is
   * otherwise a dead end.
   */
  const bgItems = [
    actionItem("selection.all", {}, {
      label: "Select All",
      disabled: sortedMarkups.length === 0,
      title: sortedMarkups.length === 0
        ? (q ? "No markups match the current search." : "There are no markups to select.")
        : undefined,
    }),
    uiItem(
      "Clear search",
      "panel-local filter state — `search` lives in this component and no conductor action owns it",
      () => { setSearch(""); setSearchOpen(false); },
      {
        disabled: !q,
        separatorBefore: true,
        ...(q ? {} : { title: "No search is active." }),
      },
    ),
    uiItem(
      searchOpen ? "Hide search" : "Search markups…",
      "toggles this panel's own search box — a UI affordance, not a scriptable capability",
      () => setSearchOpen((o) => !o),
    ),
  ];

  return (
    <div className="mk-list">
      {searchOpen && (
        <div className="mk-searchbar">
          <input
            ref={searchRef}
            className="mk-search-input"
            type="text"
            autoFocus
            placeholder="Search markups…"
            value={search}
            aria-label="Search markups"
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setSearch("");
                setSearchOpen(false);
              }
            }}
          />
          {search && (
            <button
              className="mk-search-clear"
              aria-label="Clear search"
              title="Clear"
              onClick={() => {
                setSearch("");
                searchRef.current?.focus();
              }}
            >
              ×
            </button>
          )}
          <span className="mk-search-count">
            {sortedMarkups.length}/{markups.length}
          </span>
        </div>
      )}
      {/* ⚠⚠⚠ THE COLUMN IS HIDDEN BY DEFAULT, SO WITHOUT THIS LINE NOBODY SEES
          THE BADGE. A column nobody has turned on is not a surface; this is what
          makes the displaced markups discoverable at the moment they exist, and
          it disappears when there are none. */}
      {displacedCount > 0 ? (
        <p className="pnl-note pnl-note--warn" data-testid="mk-displaced-note">
          {`${displacedCount} markup${displacedCount === 1 ? "" : "s"} here ${displacedCount === 1 ? "is" : "are"} not in the room. Turn on the Room column to send ${displacedCount === 1 ? "it" : "them"}.`}
        </p>
      ) : null}
      <div className="mk-scroll" onContextMenu={bgMenu.open}>
      <table className="mk-table">
        <thead>
          <tr>
            <th className="mk-gutter">
              <div className="mk-gutter-tools">
                <ColumnsMenu
                  columns={toggleableColumns}
                  isVisible={isVisible}
                  onToggle={(c) => setColVis(c.id, !isVisible(c))}
                  onAdd={addCustomColumn}
                />
                <ViewsMenu
                  views={listViews}
                  activeId={activeViewId}
                  live={liveArrangement}
                  onApply={applyView}
                  onSave={saveViewAs}
                  onUpdate={(v) => writeViews(updateView(listViews, v.id, liveArrangement), v.id)}
                  onDelete={deleteView}
                />
                <Tooltip content={groupCol ? `Grouped by ${groupCol.label} — click to change` : "Group by"} placement="bottom">
                  <button
                    className={`mk-search-btn${groupCol ? " active" : ""}`}
                    aria-label="Group by"
                    aria-haspopup="menu"
                    aria-expanded={!!groupMenu}
                    aria-description={groupCol ? `Grouped by ${groupCol.label}` : undefined}
                    onClick={openGroupMenu}
                  >
                    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                      <path d="M2 3.5h12M5 8h9M5 12.5h9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                    </svg>
                  </button>
                </Tooltip>
                <Tooltip content={searchOpen ? "Close search" : "Search markups"} placement="bottom">
                  <button
                    className={`mk-search-btn${searchOpen ? " active" : ""}`}
                    aria-label="Search markups"
                    aria-pressed={searchOpen}
                    onClick={() =>
                      setSearchOpen((o) => {
                        if (o) setSearch("");
                        return !o;
                      })
                    }
                  >
                    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                      <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
                      <path d="M10.5 10.5 14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                    </svg>
                  </button>
                </Tooltip>
              </div>
            </th>
            {visibleColumns.map((c) => {
              const active = sortCol === c.id;
              const ariaSort = active ? (sortDir === 1 ? "ascending" : "descending") : undefined;
              // The always-on # column stays pinned; every other header can be
              // dragged to reorder (drop = insert before the target).
              const renaming = renamingCol === c.id;
              const draggable = !c.alwaysOn && !renaming;
              const cls = [c.thClass, draggable ? "mk-draggable" : "", dragOverId === c.id ? "mk-drag-over" : ""]
                .filter(Boolean)
                .join(" ");
              return (
                <th
                  key={c.id}
                  className={cls || undefined}
                  aria-sort={ariaSort}
                  draggable={draggable}
                  onDragStart={draggable ? () => setDragId(c.id) : undefined}
                  onDragOver={
                    draggable
                      ? (e) => {
                          e.preventDefault();
                          if (dragId && dragId !== c.id) setDragOverId(c.id);
                        }
                      : undefined
                  }
                  onDragLeave={draggable ? () => setDragOverId((p) => (p === c.id ? null : p)) : undefined}
                  onDrop={draggable ? () => dropColumn(c.id) : undefined}
                  onDragEnd={draggable ? () => { setDragId(null); setDragOverId(null); } : undefined}
                  title={draggable ? "Drag to reorder" : undefined}
                  onContextMenu={(e) => openHeadMenu(e, c.id)}
                >
                  {renaming ? (
                    <EditableCell value={c.label} onCommit={(v) => renameColumn(c, v)} requested onDone={() => setRenamingCol(null)} />
                  ) : c.sort ? (
                    <button
                      className={`mk-sort${active ? " active" : ""}`}
                      onClick={() => cycleSort(c.id)}
                      title={`Sort by ${c.label}`}
                    >
                      <span>{c.label}</span>
                      <span className="mk-sort-caret" aria-hidden="true">
                        {active ? (sortDir === 1 ? "▲" : "▼") : ""}
                      </span>
                    </button>
                  ) : (
                    c.label
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sortedMarkups.length === 0 && (
            <tr className="mk-empty">
              <td colSpan={visibleColumns.length + 1}>
                {q && markups.length > 0
                  ? `No markups match “${search.trim()}”.`
                  : "No markups yet — draw on the canvas to populate this list."}
              </td>
            </tr>
          )}
          {shownRows.map((shown) => {
            if (shown.kind === "group") {
              return (
                <tr
                  key={`group:${shown.key}`}
                  className="mk-group"
                  data-group={shown.key}
                  aria-expanded={!shown.collapsed}
                  onClick={() => toggleGroup(shown.key)}
                >
                  <td colSpan={visibleColumns.length + 1}>
                    <span className="mk-group-chev" aria-hidden="true">{shown.collapsed ? "▸" : "▾"}</span>
                    <span className="mk-group-name">
                      {groupCol?.label}: {shown.key || "(none)"}
                    </span>
                    <span className="mk-group-count">{shown.count}</span>
                  </td>
                </tr>
              );
            }
            const { row: m, index: i } = shown;
            return (
            <Fragment key={m.id}>
            <tr
              className={`mk-row${selected.has(m.id) ? " mk-selected" : ""}${m.hidden ? " mk-hidden" : ""}`}
              onClick={() => activeDocId && setSelection(activeDocId, [m.id])}
              // ⚠ SELECT FIRST unless this row is already part of a multi-row
              // selection — right-clicking one of five selected rows must not
              // silently collapse the selection to that one and then act on it.
              onContextMenu={(ev) => {
                ev.preventDefault();
                if (activeDocId && !selected.has(m.id)) setSelection(activeDocId, [m.id]);
                setRowMenu({ x: ev.clientX, y: ev.clientY, id: m.id });
              }}
            >
              <td className="mk-gutter">
                <EyeToggle hidden={!!m.hidden} onToggle={() => patch(m, { hidden: !m.hidden })} />
              </td>
              {visibleColumns.map((c) => (
                <td key={c.id} className={c.tdClass}>
                  {c.render(m, ctxFor(i))}
                </td>
              ))}
            </tr>
            {replyRows(m).map((r) => (
              /**
               * ⚠⚠ **READ-ONLY, and that is the 1.0 scope** (`docs/REPLIES.md`,
               * owner's call): a consultant's reply was unreadable here, which
               * made a review round trip one-way. The reply box is 1.1.
               *
               * ⚠ Indented per DEPTH, because a reply can answer another reply —
               * measured in Revu, whose own Markups List nests them the same way.
               * A flat render would say two different conversations were one.
               *
               * ⚠ Clicking selects the PARENT markup. A reply has no geometry of
               * its own, so there is nothing else for a click to mean, and doing
               * nothing would read as a dead row.
               */
              <tr
                key={r.reply.id}
                className={`mk-row mk-reply${selected.has(m.id) ? " mk-selected" : ""}`}
                onClick={() => activeDocId && setSelection(activeDocId, [m.id])}
                /**
                 * ⚠ A reply's own menu, and it is NOT `rowMenuItems`: those
                 * verbs (Go to markup, Delete, the visibility toggles) act on a
                 * markup, and a reply has no geometry for them to act on. Reusing
                 * that menu here would offer "Delete" meaning the whole markup on
                 * a row showing one comment.
                 *
                 * ⚠ Selects the parent first, same as the row click, so the
                 * canvas and the list do not disagree about what is selected
                 * while a menu is open on it.
                 */
                onContextMenu={(ev) => {
                  ev.preventDefault();
                  if (activeDocId && !selected.has(m.id)) setSelection(activeDocId, [m.id]);
                  setReplyMenu({ x: ev.clientX, y: ev.clientY, markupId: m.id, replyId: r.reply.id });
                }}
              >
                <td className="mk-gutter" />
                {visibleColumns.map((c) => (
                  <td key={c.id} className={c.tdClass}>
                    {c.id === "subject" ? (
                      /**
                       * ⚠⚠ **The TEXT goes here unless the Comments column is
                       * showing.** `comments` is not on by default, and the first
                       * render of this put `Re: <subject>` in Subject and the text
                       * in Comments — so a three-reply thread came out as three
                       * IDENTICAL rows saying "Re: Rectangle". Driven in the real
                       * app, where it was obvious; invisible to every test, which
                       * only ever asked whether the rows existed.
                       */
                      <span style={{ paddingLeft: `${1 + r.depth * 1.1}em`, opacity: 0.85 }}>
                        ↳ {r.reply.status
                          ? `set status: ${r.reply.status}`
                          : visibleColumns.some((v) => v.id === "comments")
                            ? `Re: ${m.subject || typeLabel(m)}`
                            : r.reply.text}
                      </span>
                    ) : c.id === "comments" ? (
                      <span style={{ opacity: 0.85 }}>{r.reply.text}</span>
                    ) : c.id === "author" ? (
                      <span style={{ opacity: 0.85 }}>{r.reply.author}</span>
                    ) : c.id === "date" ? (
                      /**
                       * The CREATION date, and deliberately NOTHING about `/M`.
                       *
                       * ⚠⚠ **A "· edited" marker was built here and WITHDRAWN
                       * the moment it was looked at.** It marked all three of
                       * Revu's replies as edited, and that is not what a
                       * differing `/M` means on a Revu reply: the `/Square` in
                       * the same file has `/CreationDate` == `/M` exactly, while
                       * every reply trails its own creation by 6–26 seconds. If
                       * `/M` were bumped on SAVE the three would share one
                       * instant; they do not. It is the gap between creating the
                       * annotation and committing the text — TYPING time.
                       *
                       * ⚠ So `modifiedAt` is preserved through the round trip,
                       * because `/M` is the file's and dropping it is data loss,
                       * but no claim is made about it here. We cannot tell our
                       * own edit from Revu's typing gap after a reload, and
                       * "edited" beside a comment nobody edited is a false
                       * statement about what a person wrote.
                       *
                       * ⚠ Empty when the date is 0: a file that told us nothing
                       * about when a reply was written must not be shown a date
                       * we invented. (Until this session every reply we saved
                       * came back 0 — the export wrote no date at all.)
                       */
                      <span style={{ opacity: 0.85 }}>
                        {r.reply.createdAt ? formatDate(r.reply.createdAt) : ""}
                      </span>
                    ) : null}
                  </td>
                ))}
              </tr>
            ))}
            {composer?.markupId === m.id && (
              /**
               * The reply box. One row, spanning the table, under the thread it
               * joins.
               *
               * ⚠ Rendered INSIDE the markup's Fragment rather than floating,
               * so it moves with its row when the list is re-sorted and cannot
               * end up under a different markup than the one it will patch.
               *
               * ⚠ Escape cancels and Ctrl/Cmd+Enter commits — a bare Enter has
               * to stay a newline, because a reply on a drawing review is
               * routinely several lines and losing one to a submit is the kind
               * of thing people stop trusting a tool over.
               */
              <tr className="mk-row mk-reply">
                <td className="mk-gutter" />
                <td colSpan={visibleColumns.length}>
                  <div style={{ display: "flex", flexDirection: "column", gap: "0.35em", padding: "0.4em 0" }}>
                    <span style={{ opacity: 0.75, fontSize: "0.9em" }}>
                      {composer.editing
                        ? "Editing your reply"
                        : composer.inReplyTo
                          ? `Replying to ${(m.replies ?? []).find((x) => x.id === composer.inReplyTo)?.author ?? "a reply"}`
                          : `Replying to ${m.subject || typeLabel(m)}`}
                      {" · "}
                      <span>as {me}</span>
                    </span>
                    <textarea
                      autoFocus
                      aria-label="Reply"
                      value={composer.text}
                      rows={3}
                      onClick={(ev) => ev.stopPropagation()}
                      onChange={(ev) => setComposer({ ...composer, text: ev.target.value })}
                      onKeyDown={(ev) => {
                        if (ev.key === "Escape") { ev.preventDefault(); setComposer(null); }
                        else if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); commitComposer(); }
                      }}
                      style={{ width: "100%", resize: "vertical", font: "inherit" }}
                    />
                    <div style={{ display: "flex", gap: "0.4em" }}>
                      <button
                        type="button"
                        onClick={(ev) => { ev.stopPropagation(); commitComposer(); }}
                        disabled={!composer.text.trim()}
                      >
                        {composer.editing ? "Save" : "Reply"}
                      </button>
                      <button type="button" onClick={(ev) => { ev.stopPropagation(); setComposer(null); }}>
                        Cancel
                      </button>
                    </div>
                  </div>
                </td>
              </tr>
            )}
            </Fragment>
            );
          })}
        </tbody>
      </table>
      </div>
      {rowMenu && (() => {
        // ⚠ Resolve FROM the id at render time — a delete or a re-sort would
        // otherwise leave the menu holding a markup that has moved or gone.
        const m = sortedMarkups.find((x) => x.id === rowMenu.id);
        if (!m) return null;
        return (
          <ContextMenu
            x={rowMenu.x}
            y={rowMenu.y}
            items={rowMenuItems(m)}
            onClose={() => setRowMenu(null)}
          />
        );
      })()}
      {replyMenu && (() => {
        // ⚠ Resolved at render time for the same reason as the row menu — and
        // here an UNDO can take the reply out from under an open menu.
        const m = sortedMarkups.find((x) => x.id === replyMenu.markupId);
        const r = m && (m.replies ?? []).find((x) => x.id === replyMenu.replyId);
        if (!m || !r) return null;
        /**
         * ⚠⚠ **Edit and Delete are yours only** — `canEditReply`. Rewriting a
         * consultant's comment in place, under their name, is forgery, and the
         * whole value of this round trip is that their words come back as they
         * wrote them. A review STATE is not editable text at all.
         *
         * ⚠ Present-but-disabled rather than hidden, so it is visible that the
         * verb exists and why it does not apply — a menu that silently changes
         * shape per row reads as a bug.
         */
        const mine = canEditReply(r, me);
        return (
          <ContextMenu
            x={replyMenu.x}
            y={replyMenu.y}
            items={[
              {
                label: "Reply to this…",
                onClick: () => setComposer({ markupId: m.id, inReplyTo: r.id, text: "" }),
                disabled: !activeDocId || !!m.locked,
              },
              {
                label: "Edit…",
                separatorBefore: true,
                onClick: () => setComposer({ markupId: m.id, editing: r.id, text: r.text }),
                disabled: !activeDocId || !!m.locked || !mine,
              },
              {
                label: "Delete reply",
                onClick: () => setReplies(m, deleteReply(m, r.id)),
                disabled: !activeDocId || !!m.locked || !mine,
              },
            ]}
            onClose={() => setReplyMenu(null)}
          />
        );
      })()}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
      {/* ⚠ AFTER the row and reply menus, on purpose: `panelWiring.test.ts` reads the FIRST
          `<ContextMenu` in this file as the row menu and checks that it re-resolves its
          target. A second menu placed above it made that test look at this one instead. */}
      {groupMenu && (
        <ContextMenu
          x={groupMenu.x}
          y={groupMenu.y}
          items={[
            { label: <><span className="mk-group-tick">{groupCol ? "" : "✓"}</span>No grouping</>, onClick: () => setGroupBy(null) },
            ...groupableColumns.map((c, n) => ({
              label: <><span className="mk-group-tick">{groupCol?.id === c.id ? "✓" : ""}</span>{c.label || "(unnamed)"}</>,
              onClick: () => setGroupBy(c.id),
              separatorBefore: n === 0,
            })),
          ]}
          onClose={() => setGroupMenu(null)}
        />
      )}
      {headMenu && (() => {
        // Resolved from the id at render time, like the row menu: a column can be deleted
        // (in Settings, or by this very menu) while its menu is open.
        const c = allColumns.find((x) => x.id === headMenu.col);
        if (!c) return null;
        return <ContextMenu x={headMenu.x} y={headMenu.y} items={headMenuItems(c)} onClose={() => setHeadMenu(null)} />;
      })()}
    </div>
  );
}
