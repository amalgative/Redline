import { type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { Point } from "../../engine/geometry/hitTest";
import type { RenderedPage } from "../../engine/render/PdfRenderer";
import { lengthDimLabelAnchor, measureLabelAnchor, type Markup } from "../../engine/scene/markup";
import type { ViewportState } from "../../engine/viewport/ViewportTransform";
import { useSettingsStore } from "../../state/settingsStore";
import { calloutHugWidthPx } from "./viewportHelpers";

export interface EditorState {
  left: number; // screen (fixed) px
  top: number;
  widthPx: number;
  fontPx: number;
  fontFamily: string;
  color: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  align: "left" | "center" | "right";
  lineHeight: number;
  content: string;
  /** Text-box inner padding in screen px (2 canonical pt × zoom) so the editor's
   *  glyphs align with where the committed text renders. */
  pad: number;
  /** true = the box auto-sizes to content (grows as you type); false = keep the
   *  fixed dragged size (`boxHeight`). Text mode only. */
  autoSize: boolean;
  /** Fixed box height (canonical) for a click-dragged / kept-size text box. */
  boxHeight?: number;
  markupId: string | null; // set when editing an existing text markup
  anchor: Point; // canonical anchor of the box (top-left or callout center)
  mode: "text" | "dimnote" | "dimtext" | "callout" | "note";
  calloutLeader?: Point[];
  boxCenter?: boolean;
  maxWidthPx?: number;
}

interface ViewportEditorsDeps {
  pageRef: MutableRefObject<RenderedPage | null>;
  containerRef: MutableRefObject<HTMLDivElement | null>;
  vpRef: MutableRefObject<ViewportState>;
  editorActiveRef: MutableRefObject<boolean>;
  justOpenedRef: MutableRefObject<boolean>;
  canonToScreen: (x: number, y: number, page?: number) => { x: number; y: number };
  scene: () => { markups: Markup[] };
  setEditor: Dispatch<SetStateAction<EditorState | null>>;
}

/**
 * Factory for the Viewport's inline textarea overlay openers (text, note,
 * dimension label note/text, and callout) extracted from `Viewport.tsx`.
 */
export function createViewportEditors({
  pageRef,
  containerRef,
  vpRef,
  editorActiveRef,
  justOpenedRef,
  canonToScreen,
  scene,
  setEditor,
}: ViewportEditorsDeps) {
  function openTextEditor(opts: { x: number; y: number; markupId?: string; width?: number; height?: number }): void {
    const page = pageRef.current;
    const container = containerRef.current;
    if (!page || !container) return;
    const vp = vpRef.current;
    const rect = container.getBoundingClientRect();
    const screen = canonToScreen(opts.x, opts.y);

    const t = useSettingsStore.getState().settings.text;
    let s = {
      fontFamily: t.fontFamily,
      fontSizePt: t.fontSize,
      color: t.color,
      bold: t.bold,
      italic: t.italic,
      underline: t.underline,
      align: t.align,
      lineHeight: t.lineHeight,
    };
    let content = "";
    let widthPx = opts.width && opts.width > 4 ? opts.width * vp.scale : 240;
    let autoSize = !(opts.height && opts.height > 4);
    let boxHeight = opts.height && opts.height > 4 ? opts.height : undefined;
    let mode: "text" | "note" = "text";
    if (opts.markupId) {
      const m = scene().markups.find((x) => x.id === opts.markupId);
      if (m && m.type === "note") {
        mode = "note";
        content = m.content;
        widthPx = 220;
        autoSize = true;
        boxHeight = undefined;
      } else if (m && m.type === "text") {
        s = {
          fontFamily: m.fontFamily,
          fontSizePt: m.fontSize,
          color: m.textColor,
          bold: m.bold,
          italic: m.italic,
          underline: m.underline,
          align: m.align,
          lineHeight: m.lineHeight,
        };
        content = m.content;
        widthPx = Math.max(80, m.width * vp.scale);
        autoSize = m.autoSize ?? true;
        boxHeight = m.height;
      }
    }
    editorActiveRef.current = true;
    justOpenedRef.current = true;
    setEditor({
      left: rect.left + screen.x,
      top: rect.top + screen.y,
      widthPx,
      fontPx: s.fontSizePt * vp.scale,
      fontFamily: s.fontFamily,
      color: s.color,
      bold: s.bold,
      italic: s.italic,
      underline: s.underline,
      align: s.align,
      lineHeight: s.lineHeight,
      content,
      pad: 2 * vp.scale,
      autoSize,
      boxHeight,
      markupId: opts.markupId ?? null,
      anchor: { x: opts.x, y: opts.y },
      mode,
    });
  }

  /** Shared centered inline editor for measurement label notes & manual dim text. */
  function openCenteredDimEditor(
    markupId: string,
    mode: "dimnote" | "dimtext",
    anchor: Point,
    m: Markup,
    content: string,
  ): void {
    const container = containerRef.current;
    if (!container) return;
    const vp = vpRef.current;
    const rect = container.getBoundingClientRect();
    const screen = canonToScreen(anchor.x, anchor.y);
    const fontPx = (m.labelSize ?? 11) * Math.max(vp.scale, 0.6);
    const widthPx = 160;
    editorActiveRef.current = true;
    justOpenedRef.current = true;
    setEditor({
      left: rect.left + screen.x - widthPx / 2,
      top: rect.top + screen.y - fontPx,
      widthPx,
      fontPx,
      fontFamily: "sans-serif",
      color: m.labelColor ?? "#111111",
      bold: false,
      italic: false,
      underline: false,
      align: "center",
      lineHeight: 1.2,
      content,
      pad: 2 * Math.max(vp.scale, 0.6),
      autoSize: true,
      markupId,
      anchor,
      mode,
    });
  }

  function openDimNoteEditor(markupId: string): void {
    if (!pageRef.current || !containerRef.current) return;
    const m = scene().markups.find((x) => x.id === markupId);
    const anchor = m && measureLabelAnchor(m);
    if (!m || !anchor) return;
    openCenteredDimEditor(markupId, "dimnote", anchor, m, m.labelComment ?? "");
  }

  function openDimTextEditor(markupId: string): void {
    if (!pageRef.current || !containerRef.current) return;
    const m = scene().markups.find((x) => x.id === markupId);
    if (!m || m.type !== "lengthdim") return;
    openCenteredDimEditor(markupId, "dimtext", lengthDimLabelAnchor(m), m, m.manualText ?? "");
  }

  function openCalloutEditor(opts: { boxAnchor?: Point; leader?: Point[]; markupId?: string }): void {
    const page = pageRef.current;
    const container = containerRef.current;
    if (!page || !container) return;
    const vp = vpRef.current;
    const rect = container.getBoundingClientRect();
    const t = useSettingsStore.getState().settings.text;
    let s = {
      fontFamily: t.fontFamily,
      fontSizePt: t.fontSize,
      color: t.color,
      bold: t.bold,
      italic: t.italic,
      underline: t.underline,
      align: t.align,
      lineHeight: t.lineHeight,
    };
    let content = "";
    let capPx = 240;
    let anchor = opts.boxAnchor ?? { x: 0, y: 0 };
    let leader = opts.leader;
    if (opts.markupId) {
      const m = scene().markups.find((x) => x.id === opts.markupId);
      if (!m || m.type !== "callout") return;
      s = {
        fontFamily: m.fontFamily,
        fontSizePt: m.fontSize,
        color: m.textColor,
        bold: m.bold,
        italic: m.italic,
        underline: m.underline,
        align: m.align,
        lineHeight: m.lineHeight,
      };
      content = m.content;
      capPx = Math.max(80, m.width * vp.scale);
      anchor = { x: m.x + m.width / 2, y: m.y + m.height / 2 };
      leader = undefined;
    } else {
      s.align = "center";
    }
    const widthPx = calloutHugWidthPx(content, s.fontSizePt * vp.scale, s, capPx, vp.scale);
    const screen = canonToScreen(anchor.x, anchor.y);
    editorActiveRef.current = true;
    justOpenedRef.current = true;
    setEditor({
      left: rect.left + screen.x,
      top: rect.top + screen.y,
      widthPx,
      maxWidthPx: capPx,
      fontPx: s.fontSizePt * vp.scale,
      fontFamily: s.fontFamily,
      color: s.color,
      bold: s.bold,
      italic: s.italic,
      underline: s.underline,
      align: s.align,
      lineHeight: s.lineHeight,
      content,
      pad: 2 * vp.scale,
      autoSize: true,
      markupId: opts.markupId ?? null,
      anchor,
      mode: "callout",
      calloutLeader: leader,
      boxCenter: true,
    });
  }

  return {
    openTextEditor,
    openDimNoteEditor,
    openDimTextEditor,
    openCalloutEditor,
  };
}
