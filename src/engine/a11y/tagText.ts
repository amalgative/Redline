import type { TaggedCopy } from "./tagDocument";

/**
 * What **Save a Tagged Copy** says it did — `spec.md` §34.6, the sentences.
 *
 * ⚠⚠ **THE HONEST HALF IS NOT OPTIONAL, AND IT IS HERE SO IT CAN BE TESTED.** A dialog
 * called "tagged for accessibility" that listed only what it wrote would leave a user
 * believing a drawing can now be READ by a screen reader. In Phase 1 it cannot: each
 * sheet is announced by its description and the text on it is inside the figure. That
 * sentence is in every report, whatever else is.
 *
 * ⚠ Never "accessible", never "conforms". The strongest thing said is that the copy is
 * MARKED as PDF/UA-1 and why this app allowed itself to mark it.
 */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** At most `max` names, then how many more — a 200-field form must not become the dialog. */
export function someOf(names: readonly string[], max = 6): string {
  if (names.length <= max) return names.join(", ");
  return `${names.slice(0, max).join(", ")} and ${names.length - max} more`;
}

/** The sentence every Phase 1 report carries, and the form shows before anything is written. */
export const FIGURE_COST =
  "Text on a sheet is inside its figure, so a screen reader reads the sheet's description — not the notes, dimensions or labels drawn on it.";

/** The sentence every Phase 2/3 report carries when sheet text objects are exposed as /P. */
export const STREAM_ORDER_NOTE =
  "Sheet text was tagged as paragraphs in content-stream order — a fact about the file, not a claim of visual reading order. Headings, tables and lists are not generated.";

/** Honest summary when heuristic document auto-tagging inferred structure roles. */
export const HEURISTIC_TAG_NOTE =
  "Structure roles (headings, tables, lists, reading order and header/footer artifacts) were inferred heuristically from layout and typography — review reading order with Read Out Loud before sharing.";

/** What a description is, said where the user types one. */
export const DESCRIPTION_IS_YOURS =
  "Describe what each sheet shows in your own words. Nothing here looks at the drawing: a sheet you leave empty says only “Drawing sheet” and its number.";

export function describeTaggedCopy(copy: TaggedCopy, labels: readonly string[]): string[] {
  const { report } = copy;
  const lines: string[] = [];

  if (report.heuristicTagged) {
    const runs = report.textRuns ?? 0;
    const parts = [
      report.headingsTagged ? plural(report.headingsTagged, "heading") : "",
      report.tablesTagged ? plural(report.tablesTagged, "table") : "",
      report.listsTagged ? plural(report.listsTagged, "list") : "",
      report.artifactsTagged ? plural(report.artifactsTagged, "header/footer artifact") : "",
    ].filter(Boolean);
    lines.push(
      `${plural(report.pages, "sheet")} auto-tagged with ${plural(runs, "text element")}${parts.length ? ` (${parts.join(", ")})` : ""} and drawing graphics described as figures.`,
    );
  } else if (report.textExposed) {
    const runs = report.textRuns ?? 0;
    lines.push(
      `${plural(report.pages, "sheet")} tagged with ${plural(runs, "text object")} exposed as paragraphs in content-stream order and drawing graphics described as figures.`,
    );
    if ((report.titleBlockPages ?? 0) > 0) {
      lines.push(
        `${plural(report.titleBlockPages ?? 0, "sheet")} used the user-marked title block for its section title and leading paragraphs.`,
      );
    }
  } else {
    lines.push(`${plural(report.pages, "sheet")} tagged, each as one figure with a description.`);
  }

  const defaults = report.defaultDescriptions.length;
  if (defaults === report.pages) {
    lines.push(`None has a description of what it shows — each says only “Drawing sheet” and its number.`);
  } else if (defaults > 0) {
    const which = someOf(report.defaultDescriptions.map((i) => labels[i] ?? `page ${i + 1}`));
    lines.push(`${plural(defaults, "sheet says", "sheets say")} only “Drawing sheet” and its number: ${which}.`);
  }

  const inTree = [
    report.annotations ? plural(report.annotations, "markup") : "",
    report.links ? plural(report.links, "link") : "",
    report.widgets ? plural(report.widgets, "form field") : "",
  ].filter(Boolean);
  if (inTree.length) {
    const list = inTree.length > 1 ? `${inTree.slice(0, -1).join(", ")} and ${inTree[inTree.length - 1]}` : inTree[0];
    const total = report.annotations + report.links + report.widgets;
    lines.push(`${list} ${total === 1 ? "is" : "are"} in the reading structure. A markup is announced by its comment, or its subject if it has none.`);
  }

  if (report.unlabelledWidgets.length) {
    lines.push(
      `${plural(report.unlabelledWidgets.length, "form field has", "form fields have")} no label, so a screen reader announces ${
        report.unlabelledWidgets.length === 1 ? "it" : "them"
      } as nothing: ${someOf(report.unlabelledWidgets)}. Label them in Document ▸ Accessibility…, then tag again — a label is never made up from a field's name.`,
    );
  }

  for (const note of report.notes) lines.push(`Note: ${note}.`);

  lines.push(
    report.heuristicTagged ? HEURISTIC_TAG_NOTE : report.textExposed ? STREAM_ORDER_NOTE : FIGURE_COST,
  );

  if (copy.claimsPdfUa) {
    lines.push(
      "The copy is marked as PDF/UA-1: every rule this app can check passes. It cannot check that a description is true or complete — that part is yours.",
    );
  } else {
    lines.push(`The copy is NOT marked as PDF/UA-1, because: ${copy.withheld.join("; ")}.`);
  }
  return lines;
}
