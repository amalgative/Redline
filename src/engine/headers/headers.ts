/**
 * Headers & Footers (Feature_list.md §267-271, §736-740).
 *
 * ⚠ **The spec is thin here** — it says only Add and Edit, and that the batch
 * version can add or REMOVE them. Everything below (six slots, tokens, a page
 * range, the font controls) is a judgement call in the same class as
 * `New from Template` and the callout frame shapes, and is written down as one
 * rather than left to look like spec.
 *
 * **The load-bearing decision: a header is CONFIGURATION, not baked content.**
 * The obvious implementation draws the text into each page's content stream. It
 * is also a trap — "Edit" would then have to find and remove drawing operators
 * it can no longer tell from the sheet's own, which is the exact problem that
 * makes Unflatten impossible without keeping the original bytes. Storing the
 * config and drawing it at EXPORT time makes Add, Edit and Remove all the same
 * cheap operation, and matches how markups, flags and page labels already work.
 *
 * Tokens reuse the STAMP vocabulary (`engine/symbols/stampVars.ts`) so there is
 * one set of names to learn — but resolved here from an explicit context rather
 * than from stores, so the engine stays pure and testable.
 */

/** One of the six slots a header or footer can occupy. */
export type SlotName = "left" | "center" | "right";

export interface HeaderFooterRow {
  left: string;
  center: string;
  right: string;
}

export interface HeaderFooterConfig {
  header: HeaderFooterRow;
  footer: HeaderFooterRow;
  /** Distance from the page edge, in points. */
  margin: number;
  fontSize: number;
  /** `#rrggbb`. */
  color: string;
  /**
   * 0-based page indices this applies to. `undefined` means every page — the
   * common case, and the one a user who never opens the range control expects.
   */
  pages?: number[];
}

export const DEFAULT_HEADER_FOOTER: HeaderFooterConfig = {
  header: { left: "", center: "", right: "" },
  footer: { left: "", center: "", right: "" },
  margin: 24,
  fontSize: 9,
  color: "#000000",
};

/** True when nothing would be drawn — six empty slots. */
export function isEmptyHeaderFooter(c: HeaderFooterConfig | null | undefined): boolean {
  if (!c) return true;
  const rows = [c.header, c.footer];
  return rows.every((r) => !r.left.trim() && !r.center.trim() && !r.right.trim());
}

/**
 * The values a token can resolve to for one page.
 *
 * Supplied by the caller rather than read from stores, which is what lets the
 * whole module be tested without an app around it.
 */
export interface HeaderCtx {
  /** 0-based. */
  page: number;
  pageCount: number;
  /** The sheet label (`resolvePageLabel`), e.g. "A-101". */
  sheet: string;
  /** Document filename, with extension. */
  file: string;
  /** Pre-formatted, so the engine never touches the clock. */
  date: string;
  time: string;
  user: string;
  title: string;
}

const stem = (file: string) => file.replace(/\.[^.]+$/, "");

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");

/**
 * Substitute the tokens in one slot's template.
 *
 * ⚠ `{datetime}` is replaced BEFORE `{date}` and `{time}`, and `{filestem}`
 * before `{file}` — otherwise the shorter name matches inside the longer one and
 * `{datetime}` comes out as the date followed by a stray "time".
 */
export function resolveSlot(template: string, ctx: HeaderCtx): string {
  return template
    .replace(/\{datetime\}/g, `${ctx.date} ${ctx.time}`)
    .replace(/\{date\}/g, ctx.date)
    .replace(/\{time\}/g, ctx.time)
    .replace(/\{filestem\}/g, stem(ctx.file))
    .replace(/\{file\}/g, ctx.file)
    .replace(/\{pages\}/g, String(ctx.pageCount))
    .replace(/\{page\}/g, String(ctx.page + 1))
    .replace(/\{sheet\}/g, ctx.sheet)
    .replace(/\{initials\}/g, initials(ctx.user))
    .replace(/\{user\}/g, ctx.user)
    .replace(/\{title\}/g, ctx.title);
}

/** Does this config apply to `page`? */
export function appliesToPage(c: HeaderFooterConfig, page: number): boolean {
  return !c.pages || c.pages.includes(page);
}

export interface ResolvedSlot {
  band: "header" | "footer";
  slot: SlotName;
  text: string;
}

/**
 * Every non-empty slot for one page, resolved.
 *
 * A slot whose template resolves to nothing but whitespace is dropped: a header
 * of `{sheet}` on a document with no sheet labels should leave the page clean
 * rather than draw an empty box's worth of nothing.
 */
export function slotsForPage(c: HeaderFooterConfig, ctx: HeaderCtx): ResolvedSlot[] {
  if (!appliesToPage(c, ctx.page)) return [];
  const out: ResolvedSlot[] = [];
  for (const band of ["header", "footer"] as const) {
    for (const slot of ["left", "center", "right"] as const) {
      const text = resolveSlot(c[band][slot], ctx).trim();
      if (text) out.push({ band, slot, text });
    }
  }
  return out;
}

/**
 * Where a slot's text sits on a page, in PDF user space.
 *
 * ⚠ Measured from the CROPBOX, not the MediaBox. A drawing's CropBox is what the
 * viewer shows and what the user sees the margin against; using the media edge
 * puts a header off the visible sheet on any cropped page — and consultant-issued
 * drawings are routinely cropped.
 *
 * `width` is the text's measured width, which only the caller (holding the font)
 * can supply; the maths for right and centre alignment lives here so it is
 * testable without a font.
 */
export function slotPosition(
  c: HeaderFooterConfig,
  s: Pick<ResolvedSlot, "band" | "slot">,
  box: { x: number; y: number; width: number; height: number },
  textWidth: number,
): { x: number; y: number } {
  const x =
    s.slot === "left"
      ? box.x + c.margin
      : s.slot === "right"
        ? box.x + box.width - c.margin - textWidth
        : box.x + (box.width - textWidth) / 2;
  // The footer's baseline sits `margin` above the bottom edge; the header's
  // sits `margin` below the top, less the font size so the glyphs fall inside.
  const y =
    s.band === "footer"
      ? box.y + c.margin
      : box.y + box.height - c.margin - c.fontSize;
  return { x, y };
}
