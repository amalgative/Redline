import type { Markup } from "../scene/markup";
import {
  resolvedRunsOf, resolveSpanStyle, sliceRuns,
  type ResolvedTextStyle, type SpanBox, type StyledRun,
} from "../scene/textSpan";

/**
 * `/DS` and `/RC` for text-bearing annotations — `spec_interop.md` §5.2.
 *
 * ## ✅ §5.2's PREMISE IS TRUE AS OF 2026-09-19, AND THIS FILE IS WHY IT WASN'T
 *
 * §5.2 says *"Our `TextSpan` model already carries runs, so this is a
 * serialiser, not a new model."* **It did not when this module was written** —
 * the header recorded, correctly, that there was no `TextSpan` anywhere in
 * `src/` and that `TextMarkup` carried one `content` string and ONE style, so
 * the benefit §5.2 names (bold, colour changes and mixed sizes surviving inside
 * one text box) was not available to us. ⚠ That measurement is kept here rather
 * than deleted, because it is what made the gap findable: the serialiser was
 * built first and the model was named by its absence.
 *
 * `scene/textSpan.ts` is now that model, and this file is now the serialiser
 * §5.2 always described. **Per-run formatting reaches `/RC`.**
 *
 * ⚠ What `/DS` recovers is unchanged and was never about runs. `/DA` carries
 * only colour, font and size, so a Revu user who nudges a text box gets it
 * regenerated **without our alignment, line height, vertical alignment or
 * margin**. `/DS` carries exactly those four.
 * ⚠⚠ **`/DS` remains the BOX's style, deliberately** — ISO 32000-1 §12.7.3.4
 * makes it the DEFAULT style for the rich content, which is precisely what a
 * box style is. Runs say only how they differ from it, so a text box with no
 * per-run styling produces the same bytes it always did.
 *
 * ⚠ `/DS` pairs with `/RC` (ISO 32000-1 §12.7.3.4 — it is the default style for
 * the rich content), so they are written together or not at all.
 *
 * ⚠⚠ **WE DO NOT CLAIM TO BE REVU.** Revu's own envelope carries
 * `xfa:APIVersion="BluebeamPDFRevu:2018"`. Copying that would assert our output
 * was produced by Bluebeam — worse than the invented values §10 already forbids.
 * Ours declares itself. ⚠ Whether Revu keys any behaviour off that attribute is
 * **UNVERIFIED** and is a §8 Gate 4 question.
 */

/**
 * Revu's measured line-height ratio.
 *
 * ⚠ Measured, not assumed, and exact on every `/DS` in the fixture:
 * 18→20.7, 15→17.25, 12→13.8, 10.4→11.96, 9.15→10.5225. All 1.15.
 */
export const REVU_LINE_HEIGHT_RATIO = 1.15;

/** Trim a number the way Revu does — no trailing zeros, no exponent. */
const pt = (n: number): string => `${Number(n.toFixed(4))}pt`;

const ALIGN: Record<string, string> = { left: "left", center: "center", right: "right" };

/** XML text-node escaping. Attribute values here are all machine-generated. */
export function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

interface TextLike {
  content?: string;
  fontSize?: number;
  textColor?: string;
  align?: string;
  lineHeight?: number;
  bold?: boolean;
  italic?: boolean;
}

/**
 * The `/DS` style string.
 *
 * ⚠ Field order and spacing follow Revu's byte for byte — `font: X 12pt;` has a
 * space after the colon and the rest do not. That is how Revu writes it, and a
 * style string is parsed by a reader that may or may not be liberal.
 *
 * ⚠ `line-height` uses the markup's OWN `lineHeight` when it has one rather than
 * forcing Revu's 1.15 — the file should describe what we drew, not what Revu
 * would have drawn. §6's rule is that a convention applies to newly drawn
 * markups, and changing existing ones is not worth it.
 */
export function defaultStyle(m: Markup): string | undefined {
  const t = m as unknown as TextLike;
  if (t.fontSize == null || !t.textColor) return undefined;
  const family = (m as unknown as { fontFamily?: string }).fontFamily || "Helvetica";
  const lh = t.lineHeight != null && t.lineHeight > 0
    ? t.fontSize * t.lineHeight
    : t.fontSize * REVU_LINE_HEIGHT_RATIO;
  return [
    `font: ${family} ${pt(t.fontSize)}`,
    `text-align:${ALIGN[t.align ?? "left"] ?? "left"}`,
    "text-valign:middle",
    "margin:0pt",
    `line-height:${pt(lh)}`,
    `color:${t.textColor.toUpperCase()}`,
  ].join("; ");
}

/** A run's CSS, as the DIFFERENCES from the box default. Empty = no `<span>`. */
function runCss(st: ResolvedTextStyle, base: ResolvedTextStyle): string[] {
  const css: string[] = [];
  if (st.fontFamily !== base.fontFamily) css.push(`font-family:${st.fontFamily}`);
  if (st.fontSize !== base.fontSize) css.push(`font-size:${pt(st.fontSize)}`);
  if (st.textColor !== base.textColor) css.push(`color:${st.textColor.toUpperCase()}`);
  if (st.bold !== base.bold) css.push(`font-weight:${st.bold ? "bold" : "normal"}`);
  if (st.italic !== base.italic) css.push(`font-style:${st.italic ? "italic" : "normal"}`);
  if (st.underline !== base.underline || st.strike !== base.strike) {
    const d = [st.underline ? "underline" : null, st.strike ? "line-through" : null].filter(Boolean);
    css.push(`text-decoration:${d.length ? d.join(" ") : "none"}`);
  }
  return css;
}

/** One run as XHTML: a bare escaped string when it matches the box default. */
function runXml(r: StyledRun, base: ResolvedTextStyle): string {
  const css = runCss(r.style, base);
  const text = escapeXml(r.text);
  return css.length ? `<span style="${escapeXml(css.join("; "))}">${text}</span>` : text;
}

/**
 * The `/RC` rich-content XHTML.
 *
 * ⚠ One `<p>` per line of `content`. An empty line becomes an empty `<p>`,
 * because dropping it would silently close up a deliberate blank.
 *
 * ⚠⚠ **THE BOX'S OWN bold / italic / underline STAY ON THE `<p>`, and runs carry
 * only DEVIATIONS from them.** That is what keeps this byte-identical for every
 * text box written before `scene/textSpan.ts` existed: such a box has one run,
 * it matches the default by construction, `runCss` returns nothing and no
 * `<span>` is emitted at all.
 *
 * ⚠ **ONE deliberate byte change for existing documents: a box-level UNDERLINE
 * now reaches `/RC`.** It never did — `/DS` has no `text-decoration` field (its
 * five are Revu's, measured, in Revu's order) and nothing else expressed it — so
 * an underlined text box regenerated by a foreign reader came back not
 * underlined. That is the same class of loss §5.2 was written to close, found
 * only because runs made the question "what is the default we deviate from?"
 * have to be answered.
 */
export function richContent(m: Markup): string | undefined {
  const t = m as unknown as TextLike & SpanBox;
  const ds = defaultStyle(m);
  if (ds === undefined) return undefined;
  const style = ds.replace(/^font: /, "font:");
  // The box style, with nothing overriding it — what `/DS` describes, and the
  // baseline every run is compared against.
  const base = resolveSpanStyle(t);
  const runs = resolvedRunsOf(t);
  const bits: string[] = [];
  if (base.bold) bits.push("font-weight:bold");
  if (base.italic) bits.push("font-style:italic");
  if (base.underline) bits.push("text-decoration:underline");
  const attr = bits.length ? ` style="${bits.join("; ")}"` : "";

  let at = 0;
  const inner = (t.content ?? "")
    .split("\n")
    .map((line) => {
      const start = at;
      at += line.length + 1; // past the "\n"
      const body = sliceRuns(runs, start, start + line.length)
        .map((r) => runXml(r, base))
        .join("");
      return `<p${attr}>${body}</p>`;
    })
    .join("");
  return (
    `<?xml version="1.0"?>` +
    `<body xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/" xfa:contentType="text/html"` +
    ` xfa:APIVersion="Amalgative:1" xfa:spec="2.2.0"` +
    ` style="${escapeXml(style)}" xmlns="http://www.w3.org/1999/xhtml">${inner}</body>`
  );
}

/** Markup types that carry text a reader would regenerate. */
export const TEXT_BEARING: ReadonlySet<string> = new Set(["text", "callout"]);
