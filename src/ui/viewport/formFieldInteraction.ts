import type { FieldUiPatch } from "../../engine/forms/acroJs";
import { orderByRow, type FormField } from "../../engine/forms/forms";
import { isFormFieldFilled } from "../../engine/forms/formValidation";
import type { Point } from "../../engine/geometry/hitTest";

export type FormHandle = "body" | "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export interface FormRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FormDragPreview {
  fieldId: string;
  rect: FormRect;
}

/** Hit-test non-hidden form fields on `page` in canonical coordinates. */
export function hitFormField(
  fields: readonly FormField[],
  page: number,
  p: Point,
  includeSignature: boolean,
  includeActionButtons = false,
): FormField | undefined {
  for (let i = fields.length - 1; i >= 0; i--) {
    const f = fields[i];
    if (f.page !== page || f.hidden) continue;
    if (!includeSignature) {
      if (f.type === "signature") continue;
      if (f.type === "button" && !(includeActionButtons && f.buttonJs)) continue;
    }
    if (p.x >= f.x && p.x <= f.x + f.width && p.y >= f.y && p.y <= f.y + f.height) return f;
  }
  return undefined;
}

/** Canonical coordinates (Y-up) of the 8 resize handles on `r`. */
export function formHandlePositions(r: FormRect): Record<Exclude<FormHandle, "body">, Point> {
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  const top = r.y + r.height;
  const right = r.x + r.width;
  return {
    nw: { x: r.x, y: top },
    n: { x: cx, y: top },
    ne: { x: right, y: top },
    e: { x: right, y: cy },
    se: { x: right, y: r.y },
    s: { x: cx, y: r.y },
    sw: { x: r.x, y: r.y },
    w: { x: r.x, y: cy },
  };
}

/** Hit-test the 8 handles first, then the field interior (`"body"`). */
export function hitFormHandle(r: FormRect, p: Point, tolPt: number): FormHandle | null {
  const pts = formHandlePositions(r);
  for (const [k, pt] of Object.entries(pts) as [Exclude<FormHandle, "body">, Point][]) {
    if (Math.hypot(p.x - pt.x, p.y - pt.y) <= tolPt) return k;
  }
  if (p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height) return "body";
  return null;
}

export function cursorForFormHandle(h: FormHandle): string {
  switch (h) {
    case "body":
      return "move";
    case "nw":
    case "se":
      return "nwse-resize";
    case "ne":
    case "sw":
      return "nesw-resize";
    case "n":
    case "s":
      return "ns-resize";
    case "e":
    case "w":
      return "ew-resize";
  }
}

/** Compute updated canonical rect (Y-up) for a drag gesture on `handle`, clamping `minSize`. */
export function applyFormDrag(
  orig: FormRect,
  handle: FormHandle,
  dx: number,
  dy: number,
  minSize = 6,
): FormRect {
  if (handle === "body") {
    return { x: orig.x + dx, y: orig.y + dy, width: orig.width, height: orig.height };
  }
  let left = orig.x;
  let bottom = orig.y;
  let right = orig.x + orig.width;
  let top = orig.y + orig.height;

  if (handle.includes("w")) left = Math.min(left + dx, right - minSize);
  if (handle.includes("e")) right = Math.max(right + dx, left + minSize);
  if (handle.includes("s")) bottom = Math.min(bottom + dy, top - minSize);
  if (handle.includes("n")) top = Math.max(top + dy, bottom + minSize);

  return { x: left, y: bottom, width: right - left, height: top - bottom };
}

/** Next or previous inline-editable field on the same page in row-tab order. */
export function nextFillableField(
  fields: readonly FormField[],
  current: FormField,
  shiftKey: boolean,
): FormField | null {
  const candidates = orderByRow(
    fields.filter(
      (f) =>
        f.page === current.page &&
        !f.hidden &&
        !f.readOnly &&
        (f.type === "text" || f.type === "dropdown" || f.type === "listbox"),
    ),
  );
  if (candidates.length <= 1) return null;
  const idx = candidates.findIndex((f) => f.id === current.id);
  if (idx === -1) return candidates[0];
  const step = shiftKey ? -1 : 1;
  return candidates[(idx + step + candidates.length) % candidates.length] ?? null;
}

/** Paint interactive form-field highlights, hover/selection outlines, and resize handles. */
export function paintFormFields(
  ctx: CanvasRenderingContext2D,
  fields: readonly FormField[],
  shownPages: Set<number>,
  opts: {
    highlight: boolean;
    editMode: boolean;
    showTabOrder?: boolean;
    hoveredId: string | null;
    selectedId: string | null;
    selectedIds?: readonly string[];
    guides?: readonly { orientation: "h" | "v"; pos: number }[];
    drag?: FormDragPreview | null;
    warnings?: Readonly<Record<string, { message: string }>>;
    uiPatches?: Readonly<Record<string, FieldUiPatch>>;
    pulseRequired?: boolean;
    canonToScreen: (x: number, y: number, page?: number) => Point;
  },
): void {
  if (!fields.length) return;
  ctx.save();
  const tabIndexById = new Map<string, number>();
  if (opts.showTabOrder) {
    for (const pg of shownPages) {
      // Respect actual PDF /Annots tab order (`fields` array order) rather than re-sorting visually.
      const ordered = fields.filter((x) => x.page === pg && !x.hidden && x.type !== "signature");
      ordered.forEach((x, idx) => tabIndexById.set(x.id, idx + 1));
    }
  }
  for (const f of fields) {
    if (!shownPages.has(f.page)) continue;
    const uiPatch = opts.uiPatches?.[f.name];
    if (uiPatch?.hidden === true || (uiPatch?.hidden !== false && f.hidden)) continue;
    if (!opts.editMode && f.type === "signature") continue;
    const effReadOnly = uiPatch?.readonly ?? f.readOnly;
    const effRequired = uiPatch?.required ?? f.required;
    const isSel = opts.selectedId === f.id || (opts.selectedIds?.includes(f.id) ?? false);
    const isHover = opts.hoveredId === f.id;
    const hasWarn = Boolean(opts.warnings?.[f.name]);
    const missingReq = Boolean(effRequired && !effReadOnly && f.type !== "button" && f.type !== "signature" && !isFormFieldFilled(f, fields));
    if (!opts.highlight && !opts.editMode && !opts.showTabOrder && !isHover && !isSel && !hasWarn && !(missingReq && opts.pulseRequired)) continue;

    const r = opts.drag?.fieldId === f.id ? opts.drag.rect : { x: f.x, y: f.y, width: f.width, height: f.height };
    const a = opts.canonToScreen(r.x, r.y, f.page);
    const b = opts.canonToScreen(r.x + r.width, r.y + r.height, f.page);
    const sx = Math.min(a.x, b.x);
    const sy = Math.min(a.y, b.y);
    const sw = Math.abs(b.x - a.x);
    const sh = Math.abs(b.y - a.y);
    if (sw < 2 || sh < 2) continue;

    const patchFill =
      typeof uiPatch?.fillColor === "string" && uiPatch.fillColor.trim() && uiPatch.fillColor !== "transparent"
        ? uiPatch.fillColor.trim()
        : null;
    ctx.fillStyle = hasWarn
      ? "rgba(220, 38, 38, 0.12)"
      : missingReq && opts.pulseRequired
        ? "rgba(217, 119, 6, 0.14)"
        : patchFill
          ? patchFill
          : effReadOnly
            ? "rgba(148, 163, 184, 0.08)"
            : isSel || isHover
              ? "rgba(59, 130, 246, 0.14)"
              : "rgba(59, 130, 246, 0.08)";
    ctx.strokeStyle = hasWarn
      ? "#dc2626"
      : missingReq
        ? "#d97706"
        : isSel || isHover
          ? "#2563eb"
          : "rgba(37, 99, 235, 0.45)";
    ctx.lineWidth = hasWarn || isSel || isHover || (missingReq && opts.pulseRequired) ? 2 : 1;
    ctx.setLineDash(opts.editMode && !isSel ? [4, 3] : missingReq && !hasWarn ? [4, 2] : []);
    if (patchFill && !hasWarn && !(missingReq && opts.pulseRequired)) {
      ctx.save();
      ctx.globalAlpha = 0.28;
      ctx.fillRect(sx, sy, sw, sh);
      ctx.restore();
    } else {
      ctx.fillRect(sx, sy, sw, sh);
    }
    ctx.strokeRect(sx, sy, sw, sh);
    if (hasWarn) {
      ctx.setLineDash([]);
      ctx.fillStyle = "#dc2626";
      ctx.beginPath();
      ctx.arc(sx + sw - 5, sy + 5, 3.5, 0, Math.PI * 2);
      ctx.fill();
    } else if (missingReq) {
      ctx.setLineDash([]);
      ctx.fillStyle = "#d97706";
      ctx.font = "700 11px system-ui, sans-serif";
      ctx.textBaseline = "top";
      ctx.fillText("*", sx + sw - 9, sy + 1);
    }
    if (opts.showTabOrder) {
      const num = tabIndexById.get(f.id);
      if (num !== undefined) {
        const label = String(num);
        ctx.setLineDash([]);
        ctx.font = "700 10px system-ui, sans-serif";
        ctx.textBaseline = "middle";
        const bw = Math.max(16, ctx.measureText(label).width + 8);
        ctx.fillStyle = "#1d4ed8";
        ctx.fillRect(sx, sy, bw, 14);
        ctx.fillStyle = "#ffffff";
        ctx.fillText(label, sx + 4, sy + 7);
      }
    }

    if (opts.editMode && isSel) {
      ctx.setLineDash([]);
      if (sw >= 28) {
        const badge = f.name || f.type;
        ctx.font = "600 10px system-ui, sans-serif";
        ctx.textBaseline = "middle";
        const tw = Math.min(sw + 40, ctx.measureText(badge).width + 8);
        const by = sy >= 18 ? sy - 16 : sy + 2;
        ctx.fillStyle = "#2563eb";
        ctx.fillRect(sx, by, tw, 14);
        ctx.fillStyle = "#ffffff";
        ctx.fillText(badge, sx + 4, by + 7, tw - 8);
      }
      const handles = Object.values(formHandlePositions(r));
      for (const h of handles) {
        const sp = opts.canonToScreen(h.x, h.y, f.page);
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#2563eb";
        ctx.lineWidth = 1.5;
        ctx.fillRect(sp.x - 3.5, sp.y - 3.5, 7, 7);
        ctx.strokeRect(sp.x - 3.5, sp.y - 3.5, 7, 7);
      }
    }
  }
  if (opts.guides?.length) {
    ctx.save();
    ctx.strokeStyle = "#10b981";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    const refPage = shownPages.values().next().value ?? 0;
    for (const g of opts.guides) {
      if (g.orientation === "v") {
        const a = opts.canonToScreen(g.pos, 0, refPage);
        const b = opts.canonToScreen(g.pos, 1000, refPage);
        ctx.beginPath();
        ctx.moveTo(a.x, 0);
        ctx.lineTo(b.x, ctx.canvas.height);
        ctx.stroke();
      } else {
        const a = opts.canonToScreen(0, g.pos, refPage);
        const b = opts.canonToScreen(1000, g.pos, refPage);
        ctx.beginPath();
        ctx.moveTo(0, a.y);
        ctx.lineTo(ctx.canvas.width, b.y);
        ctx.stroke();
      }
    }
    ctx.restore();
  }
  ctx.restore();
}
