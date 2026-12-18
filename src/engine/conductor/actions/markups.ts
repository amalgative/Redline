import { REAL_UNITS, resolveDocId, currentPage, styleShape, styleFrom, meta } from "./shared";
import { z } from "zod";
import { conductor } from "../conductor";
import { sceneOf, useSceneStore } from "../../../state/sceneStore";
import { useSettingsStore } from "../../../state/settingsStore";
import { LineStyleSchema, resolveToolStyle } from "../../settings/schema";
import { docRegistry } from "../../documents/registry";
import { history } from "../../commands/history";
import { AddMarkupCommand, AddMarkupsCommand, DeleteMarkupsCommand, ModifyMarkupsCommand } from "../../commands/markupCommands";
import { AddLayerCommand, AssignMarkupsToLayerCommand, DeleteLayerCommand, UpdateLayerCommand } from "../../commands/layerCommands";
import { markupBounds, newId, type Markup } from "../../scene/markup";
import { alignMarkups, distributeMarkups, groupBounds } from "../../scene/align";
import { reflectMarkup, translateMarkup } from "../../scene/transform";
import { applyFormat, pickFormat } from "../../scene/format";
import { makeLayer } from "../../scene/layer";
import { useCalibrationStore } from "../../../state/calibrationStore";
import { calibrationFromReference, mergeAxisScale, type ScaleCalibration } from "../../measure/calibration";
import { computeMeasurement, measureAnchor, measurementLabel, riseOf, runOf, slopeOf } from "../../measure/measurement";
import { areaUnitLabel, formatVolume, formatWallArea, lengthUnitLabel } from "../../measure/format";
import { writeClipboardImage } from "../../../ipc/commands";
import { useLegendStore } from "../../../state/legendStore";
import { DEFAULT_LEGEND_CONFIG } from "../../measure/legendPlace";
import { normalizePattern } from "../../palettes/hatchSets";
import { normalizeStyle } from "../../palettes/lineStyleSets";

export function registerMarkupActions(): void {
  conductor.register({
    name: "selection.set",
    title: "Set selection",
    description: "Replace the current markup selection with the given markup ids. Call this to put the user's cursor on specific markups before an operation, or to show them what you found.",
    kind: "effect",
    params: z.object({ docId: z.string().optional(), ids: z.array(z.string()) }),
    handler: ({ docId, ids }) => {
      useSceneStore.getState().setSelection(resolveDocId(docId), ids);
      return { selection: ids };
    },
  });

  conductor.register({
    name: "selection.all",
    title: "Select all markups",
    description:
      "SELECT_ALL: select every markup on the current page (or, with allPages, in the whole document). Skips hidden/locked-out nothing — selection is view state. Call this before an operation that should apply to everything on the page, such as aligning or formatting.",
    kind: "effect",
    params: z.object({ docId: z.string().optional(), allPages: z.boolean().optional() }),
    handler: ({ docId, allPages }) => {
      const id = resolveDocId(docId);
      const scene = sceneOf(useSceneStore.getState(), id);
      const page = currentPage(id);
      const ids = scene.markups.filter((m) => allPages || m.page === page).map((m) => m.id);
      useSceneStore.getState().setSelection(id, ids);
      return { selection: ids };
    },
  });

  conductor.register({
    name: "markup.align",
    title: "Align markups",
    description:
      "MARKUP_ALIGN: align the selected markups to the first-selected anchor — left/right/top/bottom (edges), centerX/centerY (centers) — or center the whole group on the page (centerDoc), or resize each non-anchor to the anchor's width/height/both (sizeW/sizeH/sizeWH). Needs ≥2 selected (≥1 for centerDoc). Undoable. Call this when the user wants markups lined up — a column of notes, a row of stamps.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      mode: z.enum([
        "left",
        "right",
        "top",
        "bottom",
        "centerX",
        "centerY",
        "centerDoc",
        "sizeW",
        "sizeH",
        "sizeWH",
      ]),
      ids: z.array(z.string()).optional(),
    }),
    handler: ({ docId, mode, ids }) => {
      const id = resolveDocId(docId);
      const scene = sceneOf(useSceneStore.getState(), id);
      const selIds = ids && ids.length ? ids : scene.selection;
      const before = selIds
        .map((mid) => scene.markups.find((m) => m.id === mid))
        .filter((m): m is Markup => !!m);
      if (before.length < (mode === "centerDoc" ? 1 : 2)) throw new Error("markup.align: need 2+ markups");
      let pageW = 0;
      let pageH = 0;
      if (mode === "centerDoc") {
        const p = docRegistry.get(id)?.pages.get(before[0].page);
        if (p) {
          pageW = p.width;
          pageH = p.height;
        }
      }
      const after = alignMarkups(before, mode, pageW, pageH);
      history.execute(new ModifyMarkupsCommand(id, before, after));
      return { ok: true, aligned: after.length };
    },
  });

  conductor.register({
    name: "markup.distribute",
    title: "Distribute markups",
    description:
      "MARKUP_DISTRIBUTE: evenly space the selected markups by their centers along an axis (horizontal | vertical), extremes fixed. Needs ≥3 selected. Undoable. Call this when the user wants even spacing between markups rather than alignment.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      axis: z.enum(["horizontal", "vertical"]),
      ids: z.array(z.string()).optional(),
    }),
    handler: ({ docId, axis, ids }) => {
      const id = resolveDocId(docId);
      const scene = sceneOf(useSceneStore.getState(), id);
      const selIds = ids && ids.length ? ids : scene.selection;
      const before = selIds
        .map((mid) => scene.markups.find((m) => m.id === mid))
        .filter((m): m is Markup => !!m);
      if (before.length < 3) throw new Error("markup.distribute: need 3+ markups");
      const after = distributeMarkups(before, axis);
      history.execute(new ModifyMarkupsCommand(id, before, after));
      return { ok: true, distributed: after.length };
    },
  });

  conductor.register({
    name: "markup.flip",
    title: "Flip markups",
    description:
      "MARKUP_FLIP: mirror the selected markups across the selection's center — horizontal (left↔right) or vertical (top↔bottom). Undoable. Call this when the user wants markups mirrored in place.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      axis: z.enum(["horizontal", "vertical"]),
      ids: z.array(z.string()).optional(),
    }),
    handler: ({ docId, axis, ids }) => {
      const id = resolveDocId(docId);
      const scene = sceneOf(useSceneStore.getState(), id);
      const selIds = ids && ids.length ? ids : scene.selection;
      const before = selIds
        .map((mid) => scene.markups.find((m) => m.id === mid))
        .filter((m): m is Markup => !!m);
      if (!before.length) throw new Error("markup.flip: nothing selected");
      const g = groupBounds(before);
      const reflAxis = axis === "horizontal" ? "h" : "v";
      const at = axis === "horizontal" ? (g.minX + g.maxX) / 2 : (g.minY + g.maxY) / 2;
      const after = before.map((m) => reflectMarkup(m, reflAxis, at));
      history.execute(new ModifyMarkupsCommand(id, before, after));
      return { ok: true, flipped: after.length };
    },
  });

  conductor.register({
    name: "markup.mirror",
    title: "Mirror markups",
    description:
      "MARKUP_MIRROR: like Flip, but KEEPS the originals — add a reflected copy of the selection across the selection's center (horizontal = left↔right, vertical = top↔bottom). The new copies become the selection. Undoable. Call this when the user wants a mirrored COPY — the other half of a symmetrical layout — rather than to flip the original.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      axis: z.enum(["horizontal", "vertical"]),
      ids: z.array(z.string()).optional(),
    }),
    handler: ({ docId, axis, ids }) => {
      const id = resolveDocId(docId);
      const scene = sceneOf(useSceneStore.getState(), id);
      const selIds = ids && ids.length ? ids : scene.selection;
      const src = selIds
        .map((mid) => scene.markups.find((m) => m.id === mid))
        .filter((m): m is Markup => !!m);
      if (!src.length) throw new Error("markup.mirror: nothing selected");
      const g = groupBounds(src);
      const reflAxis = axis === "horizontal" ? "h" : "v";
      const at = axis === "horizontal" ? (g.minX + g.maxX) / 2 : (g.minY + g.maxY) / 2;
      // Reflect COPIES (fresh ids) so the originals stay put.
      const copies = src.map((m) => ({ ...reflectMarkup(m, reflAxis, at), id: newId() }) as Markup);
      history.execute(new AddMarkupsCommand(id, copies));
      useSceneStore.getState().setSelection(id, copies.map((c) => c.id));
      return { ok: true, mirrored: copies.length };
    },
  });

  conductor.register({
    name: "markup.hide",
    title: "Hide / show markups",
    description:
      "MARKUP_HIDE: set hidden=true (or false with `show`) on markups by id (default: the current selection). Hidden markups aren't drawn or selectable on the canvas but stay in the Markups List. Undoable. Call this to take markups out of view without deleting them, when the user wants to see the drawing underneath.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      ids: z.array(z.string()).optional(),
      show: z.boolean().optional(),
    }),
    handler: ({ docId, ids, show }) => {
      const id = resolveDocId(docId);
      const scene = sceneOf(useSceneStore.getState(), id);
      const selIds = ids && ids.length ? ids : scene.selection;
      const before = selIds
        .map((mid) => scene.markups.find((m) => m.id === mid))
        .filter((m): m is Markup => !!m);
      if (!before.length) throw new Error("markup.hide: nothing selected");
      const hidden = !show;
      const after = before.map((m) => ({ ...m, hidden }) as Markup);
      history.execute(new ModifyMarkupsCommand(id, before, after));
      // A hidden markup can't be seen — drop it from the selection so the canvas
      // doesn't hold an invisible selection.
      if (hidden) useSceneStore.getState().setSelection(id, []);
      return { ok: true, hidden: after.length };
    },
  });

  conductor.register({
    name: "markup.lock",
    title: "Lock / unlock markups",
    description:
      "MARKUP_LOCK: set locked=true (or false with `unlock`) on markups by id (default: the current selection). A locked markup stays visible and selectable but refuses moves, resizes, edits and deletion. Undoable. Call this to protect markups that are finished — a title block, an approved takeoff — from being nudged while working around them.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      ids: z.array(z.string()).optional(),
      unlock: z.boolean().optional(),
    }),
    handler: ({ docId, ids, unlock }) => {
      const id = resolveDocId(docId);
      const scene = sceneOf(useSceneStore.getState(), id);
      const selIds = ids && ids.length ? ids : scene.selection;
      const before = selIds
        .map((mid) => scene.markups.find((m) => m.id === mid))
        .filter((m): m is Markup => !!m);
      if (!before.length) throw new Error("markup.lock: nothing selected");
      const locked = !unlock;
      const after = before.map((m) => ({ ...m, locked }) as Markup);
      history.execute(new ModifyMarkupsCommand(id, before, after));
      // ⚠ Unlike `markup.hide`, the selection is KEPT. A locked markup is still
      // visible and still the thing the user is pointing at — dropping it would
      // make the very next verb they reach for (Properties, Unlock) miss.
      return { ok: true, locked: after.length };
    },
  });

  conductor.register({
    name: "markup.copyImage",
    title: "Copy image to clipboard",
    description:
      "MARKUP_COPY_IMAGE: copy an image/snapshot markup's bitmap to the system clipboard as PNG, so a Capture can be pasted into another app. Targets the given id, else the single selected image markup. Not undoable (it touches the clipboard, not the document). Call this when the user wants a snapshot or image markup on the clipboard to paste elsewhere.",
    kind: "effect",
    params: z.object({ docId: z.string().optional(), id: z.string().optional() }),
    handler: async ({ docId, id: markupId }) => {
      const id = resolveDocId(docId);
      const scene = sceneOf(useSceneStore.getState(), id);
      const candidates = markupId ? [markupId] : scene.selection;
      const target = candidates
        .map((mid) => scene.markups.find((m) => m.id === mid))
        .find((m): m is Extract<Markup, { type: "image" }> => m?.type === "image");
      if (!target) throw new Error("markup.copyImage: select an image or snapshot markup");
      const ok = await writeClipboardImage(target.src);
      if (!ok) throw new Error("markup.copyImage: the clipboard refused the image (permission or unsupported)");
      return { ok: true, id: target.id };
    },
  });

  conductor.register({
    name: "markup.group",
    title: "Group markups",
    description:
      "MARKUP_GROUP: bind the selected markups (≥2) into a group — they then select and move as one unit and their sizes are fixed (no resize handles), but each stays editable (e.g. double-click a text child). Undoable. Call this when several markups should move and select as one — a detail bubble and its leader, a stamp and its text.",
    kind: "mutate",
    params: z.object({ docId: z.string().optional(), ids: z.array(z.string()).optional() }),
    handler: ({ docId, ids }) => {
      const id = resolveDocId(docId);
      const scene = sceneOf(useSceneStore.getState(), id);
      const selIds = ids && ids.length ? ids : scene.selection;
      const before = selIds
        .map((mid) => scene.markups.find((m) => m.id === mid))
        .filter((m): m is Markup => !!m);
      if (before.length < 2) throw new Error("markup.group: need 2+ markups");
      const groupId = newId();
      const after = before.map((m) => ({ ...m, groupId }) as Markup);
      history.execute(new ModifyMarkupsCommand(id, before, after));
      return { ok: true, groupId, grouped: after.length };
    },
  });

  conductor.register({
    name: "markup.ungroup",
    title: "Ungroup markups",
    description:
      "MARKUP_UNGROUP: dissolve the group(s) the selected markups belong to — clears their groupId so each is independent again. Undoable. Call this when the user needs to edit one part of a grouped markup.",
    kind: "mutate",
    params: z.object({ docId: z.string().optional(), ids: z.array(z.string()).optional() }),
    handler: ({ docId, ids }) => {
      const id = resolveDocId(docId);
      const scene = sceneOf(useSceneStore.getState(), id);
      const selIds = ids && ids.length ? ids : scene.selection;
      // Expand to every member of each touched group, then clear groupId.
      const groups = new Set(
        selIds
          .map((mid) => scene.markups.find((m) => m.id === mid)?.groupId)
          .filter((g): g is string => !!g),
      );
      const before = scene.markups.filter((m) => m.groupId && groups.has(m.groupId));
      if (!before.length) throw new Error("markup.ungroup: nothing grouped in the selection");
      const after = before.map((m) => {
        const { groupId: _drop, ...rest } = m as Markup & { groupId?: string };
        return rest as Markup;
      });
      history.execute(new ModifyMarkupsCommand(id, before, after));
      return { ok: true, ungrouped: after.length };
    },
  });

  conductor.register({
    name: "markup.duplicate",
    title: "Duplicate markups (Offset)",
    description:
      "MARKUP_DUPLICATE: copy the selected markups, offset by (dx, dy) canonical pts (default +12, -12 = down-right on screen). Repeats cascade further. The copies become the new selection. Undoable. Call this to repeat a markup nearby — a second note, another tag.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      ids: z.array(z.string()).optional(),
      dx: z.number().optional(),
      dy: z.number().optional(),
    }),
    handler: ({ docId, ids, dx, dy }) => {
      const id = resolveDocId(docId);
      const scene = sceneOf(useSceneStore.getState(), id);
      const selIds = ids && ids.length ? ids : scene.selection;
      const src = selIds
        .map((mid) => scene.markups.find((m) => m.id === mid))
        .filter((m): m is Markup => !!m);
      if (!src.length) throw new Error("markup.duplicate: nothing selected");
      const ox = dx ?? 12;
      const oy = dy ?? -12; // canonical Y-up → screen down-right
      const copies = src.map((m) => ({ ...translateMarkup(m, ox, oy), id: newId() }) as Markup);
      history.execute(new AddMarkupsCommand(id, copies));
      useSceneStore.getState().setSelection(id, copies.map((c) => c.id));
      return { ok: true, created: copies.length };
    },
  });

  conductor.register({
    name: "markup.multiply",
    title: "Multiply markups (grid)",
    description:
      "MARKUP_MULTIPLY: make a `columns` × `rows` grid of copies of the selected markups, with `spacingX`/`spacingY` canonical pts between adjacent cells (spacing = offset from one copy's origin to the next, NOT a gap). The originals stay in cell (0,0); copies fill to the right and screen-down. Undoable. Call this when the user wants a regular array of one markup, such as a grid of count symbols.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      ids: z.array(z.string()).optional(),
      columns: z.number().int().min(1),
      rows: z.number().int().min(1),
      spacingX: z.number(),
      spacingY: z.number(),
    }),
    handler: ({ docId, ids, columns, rows, spacingX, spacingY }) => {
      const id = resolveDocId(docId);
      const scene = sceneOf(useSceneStore.getState(), id);
      const selIds = ids && ids.length ? ids : scene.selection;
      const src = selIds
        .map((mid) => scene.markups.find((m) => m.id === mid))
        .filter((m): m is Markup => !!m);
      if (!src.length) throw new Error("markup.multiply: nothing selected");
      const copies: Markup[] = [];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < columns; c++) {
          if (r === 0 && c === 0) continue; // originals stay in place
          const dx = c * spacingX;
          const dy = -r * spacingY; // screen-down = canonical -Y
          for (const m of src) copies.push({ ...translateMarkup(m, dx, dy), id: newId() } as Markup);
        }
      }
      if (!copies.length) throw new Error("markup.multiply: a 1×1 grid adds nothing");
      history.execute(new AddMarkupsCommand(id, copies));
      return { ok: true, created: copies.length };
    },
  });

  conductor.register({
    name: "markup.copyFormat",
    title: "Copy format (Format Painter)",
    description:
      "MARKUP_COPY_FORMAT: pick up the appearance (stroke/fill/line-style/opacity + text formatting for text markups) of a single markup — `id`, or the sole selected markup — into the Format Painter brush. Then markup.applyFormat (or clicking a markup on the canvas) paints it onto others. Call this as the first half of matching appearance: pick up a format here, then apply it with markup.applyFormat.",
    kind: "effect",
    params: z.object({ docId: z.string().optional(), id: z.string().optional() }),
    handler: ({ docId, id }) => {
      const dId = resolveDocId(docId);
      const scene = sceneOf(useSceneStore.getState(), dId);
      const mid = id ?? (scene.selection.length === 1 ? scene.selection[0] : undefined);
      if (!mid) throw new Error("markup.copyFormat: select exactly one markup");
      const m = scene.markups.find((x) => x.id === mid);
      if (!m) throw new Error(`No markup ${mid}`);
      const fmt = pickFormat(m);
      useSceneStore.getState().setFormatBrush(fmt);
      return { ok: true, keys: Object.keys(fmt) };
    },
  });

  conductor.register({
    name: "markup.applyFormat",
    title: "Apply format (Format Painter)",
    description:
      "MARKUP_APPLY_FORMAT: paint the previously copied format (markup.copyFormat) onto markups by id (default: the current selection). Text-only properties are skipped on non-text targets. Locked markups are skipped. Undoable. Call this after markup.copyFormat when the user wants other markups to look like one they already have.",
    kind: "mutate",
    params: z.object({ docId: z.string().optional(), ids: z.array(z.string()).optional() }),
    handler: ({ docId, ids }) => {
      const dId = resolveDocId(docId);
      const fmt = useSceneStore.getState().formatBrush;
      if (!fmt) throw new Error("markup.applyFormat: no format copied (call markup.copyFormat first)");
      const scene = sceneOf(useSceneStore.getState(), dId);
      const targetIds = ids && ids.length ? ids : scene.selection;
      const before = targetIds
        .map((mid) => scene.markups.find((m) => m.id === mid))
        .filter((m): m is Markup => !!m && !m.locked);
      if (!before.length) throw new Error("markup.applyFormat: no target markups");
      const after = before.map((m) => applyFormat(m, fmt));
      history.execute(new ModifyMarkupsCommand(dId, before, after));
      return { ok: true, painted: after.length };
    },
  });

  conductor.register({
    name: "markup.draw",
    title: "Draw a shape",
    description:
      "DRAW_VECTOR_SHAPE: add a markup. Coordinates are canonical PDF points (Y-up, origin bottom-left)." +
      "rectangle needs x,y,width,height; ellipse needs cx,cy,rx,ry; line/arrow need x1,y1,x2,y2; " +
      "callout needs x,y,width,height (text box) + tipX,tipY (leader target) + content. Undoable. Call this to add anything the user asks to be drawn — a cloud around a change, a note, a box on a detail. Use measure.draw instead when the result should carry a measured quantity.",
    kind: "mutate",
    // A FLAT object schema (not a discriminated union) so the emitted JSON Schema
    // is `{type:"object"}` — MCP requires that of every tool's inputSchema.
    // Per-type required fields are enforced in superRefine.
    params: z
      .object({
        type: z.enum(["rectangle", "ellipse", "line", "arrow", "callout"]),
        x: z.number().optional(),
        y: z.number().optional(),
        width: z.number().optional(),
        height: z.number().optional(),
        cx: z.number().optional(),
        cy: z.number().optional(),
        rx: z.number().optional(),
        ry: z.number().optional(),
        x1: z.number().optional(),
        y1: z.number().optional(),
        x2: z.number().optional(),
        y2: z.number().optional(),
        tipX: z.number().optional(),
        tipY: z.number().optional(),
        content: z.string().optional(),
        docId: z.string().optional(),
        page: z.number().int().nonnegative().optional(),
        ...styleShape,
      })
      .superRefine((v, ctx) => {
        const has = (keys: string[]) =>
          keys.every((k) => typeof (v as Record<string, unknown>)[k] === "number");
        const need = (keys: string[]) => {
          if (!has(keys)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${v.type} needs ${keys.join(",")}` });
        };
        if (v.type === "rectangle") need(["x", "y", "width", "height"]);
        else if (v.type === "ellipse") need(["cx", "cy", "rx", "ry"]);
        else if (v.type === "callout") need(["x", "y", "width", "height", "tipX", "tipY"]);
        else need(["x1", "y1", "x2", "y2"]);
      }),
    handler: (p) => {
      const id = resolveDocId(p.docId);
      const scene = sceneOf(useSceneStore.getState(), id);
      const base = {
        page: p.page ?? currentPage(id),
        layerId: scene.activeLayerId,
        ...styleFrom(p as Record<string, unknown>),
        ...meta(p.type[0].toUpperCase() + p.type.slice(1)),
      };
      let markup: Markup;
      if (p.type === "rectangle") {
        markup = { ...base, type: "rectangle", x: p.x!, y: p.y!, width: p.width!, height: p.height! };
      } else if (p.type === "ellipse") {
        markup = { ...base, type: "ellipse", cx: p.cx!, cy: p.cy!, rx: p.rx!, ry: p.ry!, angle: 0 };
      } else if (p.type === "callout") {
        const t = useSettingsStore.getState().settings.text;
        markup = {
          ...base,
          type: "callout",
          x: p.x!,
          y: p.y!,
          width: p.width!,
          height: p.height!,
          content: p.content ?? "",
          fontFamily: t.fontFamily,
          fontSize: t.fontSize,
          textColor: t.color,
          bold: t.bold,
          italic: t.italic,
          underline: t.underline,
          align: t.align,
          lineHeight: t.lineHeight,
          leaders: [[{ x: p.tipX!, y: p.tipY! }]],
        };
      } else {
        markup = { ...base, type: p.type, x1: p.x1!, y1: p.y1!, x2: p.x2!, y2: p.y2! };
      }
      history.execute(new AddMarkupCommand(id, markup));
      return { id: markup.id };
    },
  });

  const markupPatch = z.object({
    /**
     * §"Hatch / fill patterns". ⚠⚠ Here because `markupText.test.ts` demands
     * PARITY: anything the properties bar can write, MCP can write, or the
     * reason it cannot is written down. A field the user can set and the
     * assistant cannot is a silent whitelist, and this repo has audited twelve
     * of those and found eight wrong.
     * ⚠ `enum`, not `string` — an unknown pattern name would store a value the
     * renderers have no geometry for and paint nothing.
     */
    hatch: z.enum(["diagonal", "backDiagonal", "cross", "horizontal", "vertical", "dots"]).optional(),
    hatchScale: z.number().positive().optional(),
    /**
     * §796 — a custom pattern's SNAPSHOT, the same field the Hatch list writes. ⚠ Through
     * `normalizePattern` or REFUSED: an assistant-built pattern is a pattern from a file as far
     * as validation goes, and one that fails would be ignored at draw time — a patch that
     * "succeeds" and changes nothing. `null` clears it.
     */
    customHatch: z
      .unknown()
      .superRefine((v, c) => {
        if (v !== null && v !== undefined && !normalizePattern(v)) c.addIssue({ code: "custom", message: "not a valid hatch pattern: it needs an id, a name and 1–32 families, each with a non-zero line spacing" });
      })
      .transform((v) => (v === null || v === undefined ? v : normalizePattern(v)!))
      .optional(),
    /** §725 — a custom line style's SNAPSHOT, on `customHatch`'s terms: validated or refused. */
    customLine: z
      .unknown()
      .superRefine((v, c) => {
        if (v !== null && v !== undefined && !normalizeStyle(v)) c.addIssue({ code: "custom", message: "not a valid line style: it needs an id, a name and 1–8 elements (line, text or vector)" });
      })
      .transform((v) => (v === null || v === undefined ? v : normalizeStyle(v)!))
      .optional(),
    subject: z.string().optional(),
    status: z.string().optional(),
    comments: z.string().optional(),
    hidden: z.boolean().optional(),
    locked: z.boolean().optional(),
    checked: z.boolean().optional(),
    layerId: z.string().nullable().optional(),
    // Takeoff depth (display length units): area thickness → Volume, or linear
    // wall height → Wall Area.
    depth: z.number().nonnegative().optional(),
    /**
     * §1061 Rise/Drop, added to a linear takeoff's length total.
     *
     * ⚠ SIGNED — a drop is negative. `depth` is `nonnegative()` because there
     * is no negative thickness; copying that here would refuse half the
     * feature.
     *
     * ⚠⚠ Mutually exclusive with `depth`, and this schema cannot enforce that:
     * a client may send both. The exclusion lives in `measure/riseDrop.ts` so
     * the handler and the properties bar apply one rule rather than two.
     */
    riseDrop: z.number().optional(),
    // ⚠ Declared slope (§966). This schema is a WHITELIST and zod strips keys
    // that are not in it — a field added to the markup model but not added here
    // is dropped silently, with the UI appearing to work and the value never
    // changing. That is exactly how this one was found.
    slope: z
      .object({ unit: z.enum(["pitch", "degree", "grade"]), value: z.number() })
      .optional(),
    // §645/§647 voids. Same warning as `slope` above — this whitelist is the
    // gate, and a field missing from it is dropped silently.
    cutouts: z.array(z.array(z.object({ x: z.number(), y: z.number() }))).optional(),
    // Length Dimension label: note text, parallel-to-line rotation, and manual
    // drag offset from the dim-line midpoint (canonical pts, Y-up).
    labelComment: z.string().optional(),
    labelRotate: z.boolean().optional(),
    labelGap: z.boolean().optional(),
    labelDx: z.number().optional(),
    labelDy: z.number().optional(),
    showSegmentLabels: z.boolean().optional(),
    showTotalLabel: z.boolean().optional(),
    showCentroid: z.boolean().optional(),
    manualText: z.string().optional(),
    // ⚠⚠ Redaction overlay caption ("CONFIDENTIAL"). Same warning again, and
    // this one had NO writer at all: `overlayText` is drawn on the canvas
    // (`MarkupRenderer`), baked into the export (`drawMarkup`) and used as the
    // Redaction panel's row label — while nothing anywhere could set it. Not a
    // field that stopped working; a field that never started.
    //
    // ⚠ `coveredText` is deliberately NOT here. It records what a mark covered
    // when it was made, which is the panel's audit trail; a patch that could
    // rewrite it would let the record disagree with the sheet. It needs a
    // WRITER (§350 Mark Text for Redaction), not a patch key.
    overlayText: z.string().optional(),
    /**
     * The BODY of a text-bearing markup (`content`: text / callout / note) and
     * the caption of a labelled marker (`label`: symbol / flag).
     *
     * ⚠⚠ **Both were missing, and it failed in the quiet direction.** zod strips
     * unknown keys, so `markup.modify` accepted `{ content: "…" }`, reported
     * success and ran an undoable command that changed nothing — the
     * `slope` / `cutouts` / `overlayText` family again, on the two fields an MCP
     * client is most likely to reach for first. The spell walker in `App.tsx`
     * routes around it through `ModifyMarkupsCommand` for exactly this reason.
     *
     * ⚠ **The text BOX is not re-fitted, deliberately.** `Viewport`'s commit
     * path measures the new text and re-places the box (`measureTextBox` +
     * `placeEditedTextBox`); neither can run here, because `measureTextBox`
     * needs a DOM the conductor does not have. `MarkupRenderer` wraps to the
     * STORED width, so longer text overflows the box and shorter text leaves
     * whitespace. ⚠ That is already true of the shipped spell-correction path,
     * which writes `content` this same way — a documented limit of a headless
     * write, not a new one. Re-sizing is geometry, and geometry is outside
     * `markup.modify` by design ("without redrawing it").
     *
     * ⚠ `label` is the SYMBOL/FLAG caption. A measurement's note is
     * `labelComment` above — different field, similar name.
     */
    content: z.string().optional(),
    label: z.string().optional(),
    lineStyle: LineStyleSchema.optional(),
    /**
     * Dimension-label, leader and terminator STYLING — the properties bar can
     * write every one of these and `markup.modify` could write none of them.
     *
     * ⚠⚠ **Found by the sweep in `markupText.test.ts`, not by a report.** That
     * test asks "is every string field on the model settable?", and it surfaced
     * `labelColor` and `leaderColor`. Checking their neighbours turned two into
     * ten: the same silent-whitelist family as `slope` / `cutouts` /
     * `overlayText` / `content`, on styling instead of text. ⚠ The other eight
     * were invisible to that sweep because they are numbers and unions — which
     * is why the sweep now runs over `MarkupStyle` and `MarkupMeta` whole,
     * rather than over `string` fields.
     *
     * ⚠ These are STYLE, so they sit inside `markup.modify`'s documented
     * boundary ("without redrawing it"). None of them moves a point.
     */
    labelColor: z.string().optional(),
    /** ⚠ NULLABLE on purpose: `null` means "no chip", which is a value a caller
     *  must be able to set. `.optional()` alone would make it unreachable —
     *  absent already means "the markup's stroke colour", a different thing. */
    labelBg: z.string().nullable().optional(),
    labelBgOpacity: z.number().min(0).max(1).optional(),
    /** Chip font size in px (measurements only; absent = 11). */
    labelSize: z.number().positive().optional(),
    labelPos: z.enum(["above", "on", "below"]).optional(),
    labelCommentPos: z.enum(["before", "after", "above", "below"]).optional(),
    /** Callout leader colour, independent of the box outline. */
    leaderColor: z.string().optional(),
    arrowHead: z.enum(["arrow", "open", "dot", "bar", "none"]).optional(),
    tickStyle: z.enum(["tick", "dot", "none"]).optional(),
    dimEnd: z.enum(["arrow", "tick", "dot", "tickarrow", "tickdash", "none"]).optional(),
    /**
     * ⚠⚠ `dashArray` is deliberately NOT here, and the reason is a live hazard
     * rather than a preference. It is a foreign file's verbatim ink and it
     * **WINS over `lineStyle`** — `render/dash.ts` owns that precedence and
     * "nothing else may re-derive it". `lineStyle` IS patchable, so on a markup
     * carrying a `dashArray` a `lineStyle` patch already succeeds and changes
     * nothing visible. Adding `dashArray` without settling whether a `lineStyle`
     * patch should clear it would put that precedence in a second place.
     * ⚠ The `lineStyle` no-op above is a REAL pre-existing gap, recorded here
     * because this is where a reader will be standing when they hit it.
     */
    dashScale: z.number().positive().optional(),
    /** ⚠ Revu's Highlight tool is `/Ink` + `/BM /Multiply`; this is that blend. */
    blend: z.enum(["multiply"]).optional(),
    /**
     * The comment thread. ⚠ **Authoring shipped in 1.0** (owner's call,
     * 2026-08-20, reversing the 1.1 deferral once the engine and the Revu round
     * trip were done) — the Markups List has a reply box, so this is no longer
     * the only way in. It stays on the surface because an importer or a macro
     * carries threads too, and `xfdfSweep` demands every `MarkupStyle`/meta
     * field be reachable.
     *
     * ⚠ `modifiedAt` is an EDIT time, not a second creation date: Revu writes
     * `/CreationDate` and `/M` separately and moves only `/M` when a reply is
     * edited. Absent means nobody has edited it.
     */
    replies: z.array(z.object({
      id: z.string(),
      author: z.string(),
      createdAt: z.number(),
      modifiedAt: z.number().optional(),
      text: z.string(),
      inReplyTo: z.string().optional(),
      status: z.string().optional(),
    })).optional(),
    noStroke: z.boolean().optional(),
    // §1426-1432 — which of the four text markups a `highlight` is. ⚠ Absent
    // leaves it alone; the model's own absent value means "highlight".
    textStyle: z.enum(["highlight", "underline", "strikeout", "squiggly"]).optional(),
    rotation: z.number().optional(),
    angle: z.number().optional(),
    assemblyId: z.string().nullable().optional(),
    bimElementId: z.string().nullable().optional(),
    bimPinId: z.string().nullable().optional(),
    bimViewpointId: z.string().nullable().optional(),
    ...styleShape,
  });

  conductor.register({
    name: "markup.modify",
    title: "Modify a markup",
    description: "Patch a markup's text, metadata, style, layer or depth (content for a text/callout/note body, label for a symbol/flag caption, subject, status, color, hidden, layer, depth for area takeoff, dimension label note/rotation/offset, …). Undoable. Call this to correct a markup's wording or to change its colour, subject, review status, layer or stacking order without redrawing it. Geometry is not patchable, and a text box is not re-sized to fit new content.",
    kind: "mutate",
    params: z.object({ docId: z.string().optional(), id: z.string(), patch: markupPatch }),
    handler: ({ docId, id, patch }) => {
      const dId = resolveDocId(docId);
      const before = sceneOf(useSceneStore.getState(), dId).markups.find((m) => m.id === id);
      if (!before) throw new Error(`No markup ${id}`);
      const after = { ...before, ...patch } as Markup;
      if (patch.assemblyId === null) delete (after as { assemblyId?: string }).assemblyId;
      if (patch.bimElementId === null) delete (after as { bimElementId?: string }).bimElementId;
      if (patch.bimPinId === null) delete (after as { bimPinId?: string }).bimPinId;
      if (patch.bimViewpointId === null) delete (after as { bimViewpointId?: string }).bimViewpointId;
      history.execute(new ModifyMarkupsCommand(dId, [before], [after]));
      return { id };
    },
  });

  conductor.register({
    name: "markup.delete",
    title: "Delete markups",
    description: "Delete markups by id (locked ones are skipped). Undoable. Call this when the user wants markups removed.",
    kind: "mutate",
    params: z.object({ docId: z.string().optional(), ids: z.array(z.string()).min(1) }),
    handler: ({ docId, ids }) => {
      history.execute(new DeleteMarkupsCommand(resolveDocId(docId), ids));
      return { requested: ids.length };
    },
  });

  // ── Layers ────────────────────────────────────────────────────────────────
  conductor.register({
    name: "layer.create",
    title: "Create layer",
    description: "Add a markup layer and make it active. Undoable. Call this when markups should be separated into their own toggleable layer — one reviewer's comments, or a discipline.",
    kind: "mutate",
    params: z.object({ docId: z.string().optional(), name: z.string(), colorHint: z.string().optional() }),
    handler: ({ docId, name, colorHint }) => {
      const id = resolveDocId(docId);
      const layer = makeLayer(name);
      if (colorHint) layer.colorHint = colorHint;
      history.execute(new AddLayerCommand(id, layer));
      return { id: layer.id };
    },
  });

  conductor.register({
    name: "layer.update",
    title: "Update layer",
    description: "Patch a layer (name, visible, locked, printable, colorHint). Undoable. Call this to rename a layer or change whether it is visible, locked or printable.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      id: z.string(),
      patch: z.object({
        name: z.string().optional(),
        visible: z.boolean().optional(),
        locked: z.boolean().optional(),
        printable: z.boolean().optional(),
        colorHint: z.string().optional(),
      }),
    }),
    handler: ({ docId, id, patch }) => {
      history.execute(new UpdateLayerCommand(resolveDocId(docId), id, patch));
      return { id };
    },
  });

  conductor.register({
    name: "layer.delete",
    title: "Delete layer",
    description: "Delete a layer; its markups move to `reassignTo` (or the base layer). Undoable. Call this when a layer is no longer wanted; its markups survive on `reassignTo`.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      id: z.string(),
      reassignTo: z.string().nullable().optional(),
    }),
    handler: ({ docId, id, reassignTo }) => {
      history.execute(new DeleteLayerCommand(resolveDocId(docId), id, reassignTo ?? null));
      return { id };
    },
  });

  // ── Measurement / takeoffs (Phase 2.3–2.4) ───────────────────────────────
  conductor.register({
    name: "measure.setScale",
    title: "Set drawing scale",
    description:
      "Calibrate a document's scale from a known reference: a distance in canonical PDF points equals a real-world length. " +
      "scope 'page' sets one page's override; 'set' sets the document default. " +
      "axis 'both' (default) = uniform; 'x'/'y' set ONE axis and preserve the other (call twice for a civil-profile anisotropic scale). Call this BEFORE any measurement on an uncalibrated drawing — a takeoff on the wrong scale is wrong everywhere and looks right. Use it whenever the user gives a known dimension.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      scope: z.enum(["page", "set"]).default("page"),
      page: z.number().int().nonnegative().optional(),
      pointsDistance: z.number().positive(),
      realDistance: z.number().positive(),
      unit: z.enum(REAL_UNITS),
      axis: z.enum(["both", "x", "y"]).default("both"),
      name: z.string().optional(),
    }),
    handler: ({ docId, scope, page, pointsDistance, realDistance, unit, axis, name }) => {
      const id = resolveDocId(docId);
      const store = useCalibrationStore.getState();
      const pg = page ?? currentPage(id);
      let cal: ScaleCalibration;
      if (axis === "both") {
        cal = calibrationFromReference(pointsDistance, realDistance, unit, name);
      } else {
        const dc = store.ofDoc(id);
        const cur = scope === "set" ? dc.default : dc.pages[pg] ?? dc.default;
        cal = mergeAxisScale(cur ?? undefined, axis, realDistance / pointsDistance, unit, name);
      }
      if (scope === "set") store.setDefault(id, cal);
      else store.setPage(id, pg, cal);
      return { scope, scaleX: cal.scaleX, scaleY: cal.scaleY, anisotropic: cal.isAnisotropic, unit };
    },
  });

  conductor.register({
    name: "measure.getScale",
    title: "Get drawing scale (cascade)",
    description:
      "The document's calibration cascade: the set default, per-page overrides, and regions (with ids + rects)." +
      "Use region ids with measure.setRegionScale to add a second (anisotropic) axis. Call this before reporting any measured quantity, so you can say what scale it was measured at — and to check a drawing is calibrated at all.",
    kind: "read",
    params: z.object({ docId: z.string().optional() }),
    handler: ({ docId }) => useCalibrationStore.getState().ofDoc(resolveDocId(docId)),
  });

  conductor.register({
    name: "measure.setRegionScale",
    title: "Set a region (Viewport) scale",
    description:
      "Calibrate a rectangular region with its own local scale (spec §9). Pass `rect` (canonical PDF points) to CREATE a " +
      "region, or `regionId` (from measure.getScale) to update one. axis 'both' = uniform; 'x'/'y' set one axis and " +
      "preserve the other — create with axis 'x', then update the same regionId with axis 'y' for an anisotropic region. Call this when one part of a sheet is drawn at a different scale from the rest, such as an enlarged detail.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      page: z.number().int().nonnegative().optional(),
      regionId: z.string().optional(),
      rect: z
        .object({ minX: z.number(), minY: z.number(), maxX: z.number(), maxY: z.number() })
        .optional(),
      pointsDistance: z.number().positive(),
      realDistance: z.number().positive(),
      unit: z.enum(REAL_UNITS),
      axis: z.enum(["both", "x", "y"]).default("both"),
      name: z.string().optional(),
    }),
    handler: ({ docId, page, regionId, rect, pointsDistance, realDistance, unit, axis, name }) => {
      const id = resolveDocId(docId);
      const store = useCalibrationStore.getState();
      const scale = realDistance / pointsDistance;
      const build = (cur: ScaleCalibration | undefined) =>
        axis === "both" ? calibrationFromReference(pointsDistance, realDistance, unit, name) : mergeAxisScale(cur, axis, scale, unit, name);
      if (regionId) {
        const existing = store.ofDoc(id).regions.find((r) => r.id === regionId);
        if (!existing) throw new Error(`No region ${regionId}`);
        const cal = build(existing.calibration);
        store.updateRegion(id, regionId, cal);
        return { regionId, scaleX: cal.scaleX, scaleY: cal.scaleY, anisotropic: cal.isAnisotropic };
      }
      if (!rect) throw new Error("Pass rect (to create) or regionId (to update).");
      const cal = build(undefined);
      const rid = newId();
      store.addRegion(id, { id: rid, page: page ?? currentPage(id), rect, calibration: cal });
      return { regionId: rid, scaleX: cal.scaleX, scaleY: cal.scaleY, anisotropic: cal.isAnisotropic };
    },
  });

  conductor.register({
    name: "measure.draw",
    title: "Draw a measurement",
    description:
      "Add a measurement markup (takeoff). Coordinates are canonical PDF points (Y-up, origin bottom-left)." +
      "length / lengthdim need x1,y1,x2,y2 (lengthdim takes an optional perpendicular `offset`); " +
      "multilength/perimeter/area need points[] ({x,y}); count needs x,y. Undoable. Call this when the user wants a quantity — a length, an area, a count — rather than a plain annotation. Check measure.getScale first.",
    kind: "mutate",
    params: z
      .object({
        type: z.enum(["length", "lengthdim", "multilength", "perimeter", "area", "count"]),
        x1: z.number().optional(),
        y1: z.number().optional(),
        x2: z.number().optional(),
        y2: z.number().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        offset: z.number().optional(),
        depth: z.number().nonnegative().optional(),
        points: z.array(z.object({ x: z.number(), y: z.number() })).optional(),
        docId: z.string().optional(),
        page: z.number().int().nonnegative().optional(),
        ...styleShape,
      })
      .superRefine((v, ctx) => {
        const fail = (m: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message: m });
        if (v.type === "length" || v.type === "lengthdim") {
          if (![v.x1, v.y1, v.x2, v.y2].every((n) => typeof n === "number")) fail(`${v.type} needs x1,y1,x2,y2`);
        } else if (v.type === "count") {
          if (typeof v.x !== "number" || typeof v.y !== "number") fail("count needs x,y");
        } else {
          const min = v.type === "multilength" ? 2 : 3;
          if (!v.points || v.points.length < min) fail(`${v.type} needs points[] (>= ${min})`);
        }
      }),
    handler: (p) => {
      const id = resolveDocId(p.docId);
      const scene = sceneOf(useSceneStore.getState(), id);
      const subject =
        p.type === "multilength" ? "Multi-Length" : p.type[0].toUpperCase() + p.type.slice(1);
      // Measurement markups default to the shared `measure` style (like the GUI
      // tools), then any explicit style params override.
      const measureStyle = resolveToolStyle(useSettingsStore.getState().settings, p.type);
      const base = {
        page: p.page ?? currentPage(id),
        layerId: scene.activeLayerId,
        ...styleFrom(p as Record<string, unknown>, measureStyle),
        ...meta(subject),
      };
      const withDepth = p.depth ? { depth: p.depth } : {};
      let markup: Markup;
      if (p.type === "length") {
        markup = { ...base, ...withDepth, type: "length", x1: p.x1!, y1: p.y1!, x2: p.x2!, y2: p.y2! };
      } else if (p.type === "lengthdim") {
        markup = { ...base, ...withDepth, type: "lengthdim", x1: p.x1!, y1: p.y1!, x2: p.x2!, y2: p.y2!, offset: p.offset ?? 24 };
      } else if (p.type === "count") {
        markup = { ...base, type: "count", x: p.x!, y: p.y! };
      } else if (p.type === "area") {
        markup = { ...base, ...withDepth, type: "area", points: p.points! };
      } else {
        markup = { ...base, ...withDepth, type: "polylength", points: p.points!, closed: p.type === "perimeter" };
      }
      history.execute(new AddMarkupCommand(id, markup));
      return { id: markup.id };
    },
  });

  conductor.register({
    name: "measure.list",
    title: "List measurements / takeoff totals",
    description:
      "Every measurement markup (length / multilength / perimeter / area / count) with its real-world value resolved " +
      "from the page/region scale, plus totals grouped by subject + unit. Values are null when the page is uncalibrated. " +
      "Area items include depth/volume (when a depth is set); linear items include rise, run, slopePercent, and wallArea (length × depth). " +
      "Calibrated items also carry calWidth/calHeight (real bounds, in the item's unit).",
    kind: "read",
    params: z.object({ docId: z.string().optional(), page: z.number().int().nonnegative().optional() }),
    handler: (p) => {
      const id = resolveDocId(p.docId);
      const units = useSettingsStore.getState().settings.units;
      const cal = useCalibrationStore.getState();
      const markups = sceneOf(useSceneStore.getState(), id).markups.filter(
        (m) =>
          (p.page == null || m.page === p.page) &&
          (m.type === "length" ||
            m.type === "lengthdim" ||
            m.type === "polylength" ||
            m.type === "area" ||
            m.type === "count"),
      );
      const items = markups.map((m) => {
        const anchor = measureAnchor(m);
        const c = cal.resolve(id, m.page, anchor ?? undefined);
        const meas = m.type === "count" ? null : computeMeasurement(m, c);
        const kind = m.type === "count" ? "count" : meas?.kind ?? "length";
        const unit =
          m.type === "count"
            ? "EA"
            : meas?.kind === "area"
              ? c
                ? areaUnitLabel(units)
                : "pt²"
              : c
                ? lengthUnitLabel(units)
                : "pt";
        // Derived takeoff extras: area → depth/volume; linear → rise/run/slope +
        // wall area (length × depth). `depth` is shared (thickness or wall height).
        const rise = riseOf(m, c);
        const run = runOf(m, c);
        const slope = slopeOf(m, c);
        const hasDepth =
          m.type === "area" || m.type === "length" || m.type === "lengthdim" || m.type === "polylength";
        const depth = hasDepth ? m.depth ?? null : null;
        const volume =
          m.type === "area" && c && meas && depth ? formatVolume(meas.value, depth, c, units) : null;
        const wallArea =
          m.type !== "area" && meas?.kind === "length" && c && depth
            ? formatWallArea(meas.value, depth, c, units)
            : null;
        // Calibrated (real-world) bounds — width uses scaleX, height scaleY.
        const b = markupBounds(m);
        const calWidth = c && m.type !== "count" ? (b.maxX - b.minX) * c.scaleX : null;
        const calHeight = c && m.type !== "count" ? (b.maxY - b.minY) * c.scaleY : null;
        return {
          id: m.id,
          type: m.type,
          subject: m.subject,
          page: m.page,
          kind,
          value: m.type === "count" ? 1 : meas?.value ?? null,
          unit,
          calibrated: m.type === "count" ? true : !!c,
          label: m.type === "count" ? null : measurementLabel(m, c, units),
          ...(depth != null ? { depth } : {}),
          ...(volume != null ? { volume } : {}),
          ...(wallArea != null ? { wallArea } : {}),
          ...(calWidth != null ? { calWidth, calHeight } : {}),
          ...(rise != null ? { rise, run, slopePercent: slope != null ? slope * 100 : null } : {}),
        };
      });
      // Totals grouped by subject + unit (a takeoff table).
      const totals: Record<string, { subject: string; kind: string; unit: string; total: number; markups: number }> = {};
      for (const it of items) {
        const key = JSON.stringify([it.subject, it.unit]);
        const t = (totals[key] ??= { subject: it.subject, kind: it.kind, unit: it.unit, total: 0, markups: 0 });
        if (typeof it.value === "number") t.total += it.value;
        t.markups += 1;
      }
      return { items, totals: Object.values(totals) };
    },
  });

  conductor.register({
    name: "layer.assign",
    title: "Assign markups to layer",
    description: "Move the given markups onto a layer (or null = base layer). Undoable. Call this to move existing markups onto a layer, after layer.create.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      markupIds: z.array(z.string()).min(1),
      layerId: z.string().nullable(),
    }),
    handler: ({ docId, markupIds, layerId }) => {
      history.execute(new AssignMarkupsToLayerCommand(resolveDocId(docId), markupIds, layerId));
      return { count: markupIds.length };
    },
  });

  // ── Dynamic Legend (§141) ─────────────────────────────────────────────────
  //
  // ⚠ Registered AT THE SAME TIME as the feature, not afterwards. The gap this
  // whole surface exists to close was four features shipped without it.
  conductor.register({
    name: "legend.get",
    title: "Get the placed legend",
    description:
      "The document's placed Dynamic Legend configuration (§141), or null when none is set. The ROWS are not stored — they are computed live from the scene whenever it is drawn.",
    kind: "read",
    params: z.object({ docId: z.string().optional() }),
    handler: ({ docId }) => useLegendStore.getState().ofDoc(resolveDocId(docId)),
  });

  conductor.register({
    name: "legend.set",
    title: "Place a legend on the page",
    description:
      "Configure the Dynamic Legend drawn on export (§141): where it sits, what it totals, and whether it covers this page or the whole document. Set `enabled: false` to remove it. Call this when the user wants a totals table printed on the sheet — a takeoff summary that appears when the document is exported.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      enabled: z.boolean(),
      anchor: z
        .enum([
          "topLeft", "topCenter", "topRight",
          "midLeft", "center", "midRight",
          "bottomLeft", "bottomCenter", "bottomRight",
        ])
        .optional(),
      margin: z.number().min(0).optional(),
      /** ⚠ "page" totals only that sheet; "document" prints set totals on every
       *  page. Getting it backwards gives a number right for a different sheet. */
      scope: z.enum(["page", "document"]).optional(),
      title: z.string().optional(),
      measurementsOnly: z.boolean().optional(),
      maxRows: z.number().int().min(1).optional(),
      fontSize: z.number().min(4).optional(),
    }),
    handler: ({ docId, ...rest }) => {
      const id = resolveDocId(docId);
      const current = useLegendStore.getState().ofDoc(id) ?? DEFAULT_LEGEND_CONFIG;
      // Undefined fields keep what was there, so a caller can toggle `enabled`
      // without restating the whole configuration.
      const next = { ...current, ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)) };
      useLegendStore.getState().setDoc(id, next as typeof current);
      return next;
    },
  });
}
