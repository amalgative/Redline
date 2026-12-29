import { useEffect, useState } from "react";
import { markupBounds, type Markup } from "../../../engine/scene/markup";
import { markupLabel } from "../../../engine/scene/markupLabel";
import type { OutlineNode } from "../../../engine/render/PdfRenderer";
import { ColorField } from "../../common/ColorField";
import { useColorFieldText } from "../../colorFieldText";
import { Select } from "../../common/Select";
import type { ScaleCalibration } from "../../../engine/measure/calibration";
import { formatSlope, hasSlope } from "../../../engine/measure/slope";
import { computeMeasurement, measurementLabel, riseOf, slopeOf } from "../../../engine/measure/measurement";
import {
  areaUnitLabel,
  formatArea,
  formatLength,
  formatVolume,
  formatWallArea,
  lengthUnitLabel,
} from "../../../engine/measure/format";
import type { Units } from "../../../engine/settings/schema";
import { forgetDisplaced, pushToRoom, useCollabStore } from "../../useCollabSession";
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
export function typeLabel(m: Markup): string {
  if (m.type === "polylength") return m.closed ? "Perimeter" : "Multi-Length";
  return TYPE_LABEL[m.type];
}

export function formatDate(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  // Local, compact: YYYY-MM-DD HH:MM
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Format a canonical point coordinate/size compactly (1 decimal, no trailing .0). */
const fmtPt = (v: number) => (Math.round(v * 10) / 10).toString();

/** A small stroke/fill colour chip for a markup row. Read-only unless `onColor`
 *  is given, in which case clicking it opens a themed ColorField popup that edits
 *  the markup's stroke color. */
function ColorSwatch({ m, onColor }: { m: Markup; onColor?: (color: string) => void }) {
  const colorFieldText = useColorFieldText();
  const fill = m.fillColor ?? "transparent";
  const style = { background: fill, borderColor: m.strokeColor } as const;
  if (!onColor) {
    return <span className="mk-swatch" title={m.strokeColor} style={style} />;
  }
  return (
    <span onClick={(e) => e.stopPropagation()} style={{ display: "inline-flex" }}>
      <ColorField
        text={colorFieldText}
        allowNone={false}
        ariaLabel="Stroke color"
        value={m.strokeColor}
        onChange={(v) => v && onColor(v)}
      />
    </span>
  );
}

function FillColorSwatch({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  const colorFieldText = useColorFieldText();
  return (
    <span onClick={(e) => e.stopPropagation()}>
      <ColorField text={colorFieldText} value={value} ariaLabel="Fill color" onChange={onChange} />
    </span>
  );
}

/** A text cell that becomes an input on double-click; commits on Enter/blur,
 *  cancels on Escape. Used for user-editable columns (custom columns). */
export function EditableCell({
  value,
  editValue,
  onCommit,
  requested,
  onDone,
}: {
  value: string;
  /** Optional raw value shown while editing (e.g. unformatted number for Number columns). */
  editValue?: string;
  onCommit: (v: string) => void;
  /** Open for typing without the double-click — a menu's Rename or Edit Label asked for it. */
  requested?: boolean;
  /** The edit ended, saved or not. Called AFTER `onCommit`, which may still need the request. */
  onDone?: () => void;
}) {
  const initialDraft = editValue ?? value;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(initialDraft);
  useEffect(() => {
    if (!editing) setDraft(editValue ?? value);
  }, [value, editValue, editing]);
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
          setDraft(editValue ?? value);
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
          setDraft(editValue ?? value);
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
export function EyeToggle({ hidden, onToggle }: { hidden: boolean; onToggle: () => void }) {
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
export function bookmarkTitlesByPage(outline: OutlineNode[] | null | undefined): Map<number, string> {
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

const KEY_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Compare two sort keys: numeric when both are numbers, else case-insensitive
 *  natural string order. */
export function compareKeys(a: string | number, b: string | number): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return KEY_COLLATOR.compare(String(a), String(b));
}

/** Helpers a column may consult for its value/sort key. */
export interface ColCtx {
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

/** Declared pitch/slope when set, else drawn slope (rise/run) as a percentage. */
function slopeText(m: Markup, c: ColCtx): string {
  if (hasSlope(m.slope)) return formatSlope(m.slope);
  const s = slopeOf(m, c.calOf(m));
  if (s == null) return "—";
  return `${(s * 100).toFixed(c.units.decimalPlaces)}%`;
}

/** Context passed to each column's cell renderer. */
export interface CellCtx extends ColCtx {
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
      costCode?: string;
      author?: string;
      depth?: number;
      strokeColor?: string;
      fillColor?: string | null;
    },
  ) => void;
}

export interface ColumnDef {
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

let cachedDisplacedRef: readonly { id: string }[] | null = null;
let cachedDisplacedIds = new Set<string>();

/**
 * ⚠ Read outside React so the SORT key can use it — a sort comparator cannot
 * call a hook. The store is a module singleton, so this is the same value the
 * cell renders, cached as a Set keyed by array identity for O(1) sort probes.
 */
const isDisplaced = (id: string): boolean => {
  const displaced = useCollabStore.getState().displaced;
  if (displaced !== cachedDisplacedRef) {
    cachedDisplacedRef = displaced;
    cachedDisplacedIds = new Set(displaced.map((d) => d.id));
  }
  return cachedDisplacedIds.has(id);
};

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
export const BUILTIN_COLUMNS: ColumnDef[] = [
  { id: "num", label: "#", alwaysOn: true, thClass: "mk-num", tdClass: "mk-num", render: (_m, c) => c.index + 1 },
  { id: "type", label: "Type", render: (m) => typeLabel(m), sort: (m) => typeLabel(m) },
  {
    id: "subject",
    label: "Subject",
    tdClass: "mk-subject",
    // Typed in place, like Label: double-click, or Rename in the row's menu.
    render: (m, c) => (
      <span className="mk-subj-wrap">
        <EditableCell
          value={m.subject ?? ""}
          onCommit={(v) => c.setSubject(m, v)}
          requested={c.editing?.id === m.id && c.editing.col === "subject"}
          onDone={c.endEdit}
        />
        {(m.photos?.length ?? 0) > 0 && (
          <span
            className="pnl-photo-badge"
            title={`${m.photos!.length} attached site photo${m.photos!.length === 1 ? "" : "s"}`}
          >
            📷 {m.photos!.length}
          </span>
        )}
        {(m.audioNotes?.length ?? 0) > 0 && (
          <span
            className="pnl-photo-badge"
            title={`${m.audioNotes!.length} attached voice note${m.audioNotes!.length === 1 ? "" : "s"}`}
          >
            🎙 {m.audioNotes!.length}
          </span>
        )}
        {(m.videos?.length ?? 0) > 0 && (
          <span
            className="pnl-photo-badge"
            title={`${m.videos!.length} attached video clip${m.videos!.length === 1 ? "" : "s"}`}
          >
            🎥 {m.videos!.length}
          </span>
        )}
      </span>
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
  {
    id: "author",
    label: "Author",
    tdClass: "mk-custom",
    render: (m, c) => <EditableCell value={m.author ?? ""} onCommit={(v) => c.patch(m, { author: v.trim() })} />,
    sort: (m) => m.author ?? "",
  },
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
      <FillColorSwatch value={m.fillColor} onChange={(v) => c.patch(m, { fillColor: v })} />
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
    id: "costCode",
    label: "Cost Code",
    defaultVisible: false,
    render: (m, c) => (
      <EditableCell
        value={m.costCode ?? ""}
        onCommit={(v) => c.patch(m, { costCode: v.trim() || undefined })}
      />
    ),
    sort: (m) => m.costCode ?? "",
  },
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
