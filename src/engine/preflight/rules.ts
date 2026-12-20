import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFPage, PDFRawStream, PDFRef, PDFString, decodePDFRawStream } from "pdf-lib";
import { operations, tokenize } from "../redaction/contentTokens";

/**
 * Preflight **verification** — `spec_hard.md` §H9.3 item 1, and the first thing
 * §H9 asks for by value.
 *
 * ⚠⚠ **A REPORT, NEVER A CONVERSION, and that is the spec's own order rather
 * than a shortcut.** §H9.3: *"PDF/X, PDF/A, PDF/E as a report, not a
 * conversion"*, and `ROADMAP.md:296` already flags that *"Archive as PDF/A
 * (§293) is a different job — conformance, not a rewrite."* Nothing here
 * rewrites a document; §H9.3 puts conversion last precisely because it is the
 * one that can damage a file.
 *
 * ⚠⚠ **`notChecked` IS PART OF THE REPORT, and leaving it out would make the
 * whole thing dishonest.** "No findings" means nothing unless you know what was
 * looked at. A preflight that prints PASS while silently skipping half its
 * checklist is the Flag mistake in report form — the user acts on a clean bill
 * that was never earned. Every rule this build cannot evaluate is named, with
 * the reason, in the same report as the ones it can.
 *
 * ⚠ Targets **PDF/A-1b** and **PDF/X-1a** specifically. "PDF/A" and "PDF/X" are
 * families whose members disagree — transparency is forbidden in PDF/A-1 and
 * allowed in PDF/A-2, so a report claiming plain "PDF/A" would be wrong for
 * half its readers.
 */

/** The conformance targets this build can check. */
export type PreflightStandard = "pdfa1b" | "pdfx1a" | "pdfx4" | "pdfe1" | "pdfua1";

export const STANDARD_LABEL: Record<PreflightStandard, string> = {
  pdfa1b: "PDF/A-1b (archiving)",
  pdfx1a: "PDF/X-1a (print exchange)",
  pdfx4: "PDF/X-4 (live transparency)",
  pdfe1: "PDF/E-1 (engineering)",
  pdfua1: "PDF/UA-1 (accessibility)",
};

/**
 * ⚠⚠ **PDF/UA IS A DIFFERENT KIND OF STANDARD FROM THE OTHER THREE, AND THE REPORT
 * HAS TO SAY SO.** A and X are about whether a file RENDERS the same everywhere —
 * machine-decidable, every rule. UA is about whether a document can be UNDERSTOOD by
 * someone who cannot see it, and half of that is a judgement no validator can make:
 * whether an alt text is TRUE, whether a reading order is the intended one, whether a
 * heading is a heading. **Those rules are named in `UA_NOT_CHECKED` rather than quietly
 * omitted**, which is why a UA report from this build never says `conformant`.
 * ⚠ Measured 2026-09-18 (`docs/SPIKE_A11Y.md` §2): erasing the content under a tagged
 * `/Figure` leaves its `/Alt` describing something that is gone, and veraPDF `ua1`
 * PASSES it — a screen reader then announces a thing that is not there. No checker can
 * catch that, including this one, and a report implying otherwise is worse than none.
 */

/**
 * How much a finding matters.
 *
 * ⚠ `fail` means the file does NOT conform. `warn` means it conforms but
 * something is worth knowing. Conflating them makes a report unusable: a user
 * who cannot tell "this will be rejected" from "this is unusual" ends up
 * treating both as neither.
 */
export type PreflightSeverity = "fail" | "warn";

export interface PreflightFinding {
  /** Stable id, so a caller can filter or suppress without matching prose. */
  rule: string;
  severity: PreflightSeverity;
  label: string;
  /** The specifics — which font, which page. Absent when the rule is global. */
  detail?: string;
}

/** A rule this build could not evaluate, and why. */
export interface PreflightSkip {
  rule: string;
  label: string;
  /** ⚠ Why, in terms a user can judge — not "not implemented". */
  reason: string;
}

export interface PreflightReport {
  standard: PreflightStandard;
  findings: PreflightFinding[];
  /** Rule ids actually evaluated. */
  checked: string[];
  /** ⚠ Rules NOT evaluated. See the module note — this is not optional. */
  notChecked: readonly PreflightSkip[];
  /** True only when every rule that ran passed AND nothing was skipped. */
  conformant: boolean;
}

export interface PreflightOptions {
  signal?: AbortSignal;
  onProgress?: (done: number, total: number, phase?: string) => void;
}

async function yieldToMain(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  await new Promise<void>((r) => setTimeout(r, 0));
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
}

/** The base-14 fonts a viewer supplies; legal in plain PDF, never in PDF/A or /X. */
const STANDARD_14 = new Set([
  "Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic",
  "Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique",
  "Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique",
  "Symbol", "ZapfDingbats",
]);

const FONT_FILE_KEYS = ["FontFile", "FontFile2", "FontFile3"];

/**
 * Check a document against one standard.
 *
 * ⚠ Loads with `ignoreEncryption` so an encrypted file can still be REPORTED
 * on — refusing to preflight it would hide the very finding that matters most
 * for PDF/A. Nothing is written from the loaded document.
 */
export async function preflight(
  bytes: ArrayBuffer,
  standard: PreflightStandard,
  options?: PreflightOptions,
): Promise<PreflightReport> {
  if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const doc = await PDFDocument.load(bytes, {
    ignoreEncryption: true,
    updateMetadata: false,
    throwOnInvalidObject: false,
  });
  if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const totalPages = doc.getPages().length;
  options?.onProgress?.(0, totalPages, "Checking fonts & metadata");

  const findings: PreflightFinding[] = [];
  const checked: string[] = [];
  const add = (f: PreflightFinding) => findings.push(f);

  /* ── Fonts ─────────────────────────────────────────────────────────────── */
  checked.push("fonts.embedded");
  const { missing, standard14 } = fontProblems(doc);
  for (const name of missing) {
    add({
      rule: "fonts.embedded",
      severity: "fail",
      label: "Font not embedded",
      detail: name,
    });
  }
  for (const name of standard14) {
    // ⚠ A separate finding from "not embedded", though both are non-embedded
    // fonts. A base-14 font is the ONE case a normal PDF is right to leave out,
    // so a reader who sees "Helvetica not embedded" needs to know it is the
    // standard font and not a missing dependency.
    add({
      rule: "fonts.standard14",
      severity: "fail",
      label: "Standard-14 font relies on the viewer",
      detail: `${name} — legal in an ordinary PDF, not in ${STANDARD_LABEL[standard]}`,
    });
  }
  checked.push("fonts.standard14");

  /* ── Output intent ─────────────────────────────────────────────────────── */
  /**
   * ⚠⚠ **NOT a UA rule, and running it there would fail every conforming file.** An
   * output intent is about colour appearance and PDF/UA-1 does not require one. The same
   * goes for device colour and document JavaScript below, and for transparency, which
   * was already gated — all of them are A/X concerns. This is that same
   * `standard !== …` idiom applied where it was missing.
   */
  const intents = doc.catalog.get(PDFName.of("OutputIntents"));
  const intentCount = intents instanceof PDFArray ? intents.size()
    : intents ? (doc.context.lookup(intents, PDFArray)?.size() ?? 0) : 0;
  if (standard !== "pdfua1") {
    checked.push("output.intent");
    if (!intentCount) {
      add({
        rule: "output.intent",
        severity: "fail",
        label: "No output intent",
        detail: "the file does not declare the colour space it was prepared for",
      });
    }
  }

  /* ── Encryption ────────────────────────────────────────────────────────── */
  checked.push("doc.encryption");
  if (doc.isEncrypted) {
    add({
      rule: "doc.encryption",
      severity: "fail",
      label: "Document is encrypted",
      // ⚠ The same fact matters for a different reason under UA: encryption is not
      // forbidden there, but a file whose permissions withhold extraction denies a
      // screen reader the text. Telling those apart needs the permission bits — named
      // in `UA_NOT_CHECKED`.
      detail:
        standard === "pdfua1"
          ? "encryption can withhold the text a screen reader needs; this build cannot read the permission bits to tell"
          : "an archival file must be readable without a key",
    });
  }

  /* ── JavaScript ────────────────────────────────────────────────────────── */
  // ⚠ A/X forbid scripts; UA does not. Gated for the reason at `output.intent`.
  if (standard !== "pdfua1") checked.push("doc.javascript");
  const names = doc.catalog.get(PDFName.of("Names"));
  const namesDict = names ? doc.context.lookup(names, PDFDict) : undefined;
  if (standard !== "pdfua1" && namesDict?.get(PDFName.of("JavaScript"))) {
    add({
      rule: "doc.javascript",
      severity: "fail",
      label: "Document-level JavaScript",
      detail: "scripts must not run in an archival or print-exchange file",
    });
  }

  /* ── Transparency ──────────────────────────────────────────────────────── */
  // ⚠ PDF/A-1 and PDF/X-1a forbid it; PDF/E-1 permits it. This is exactly why
  // the report names a VERSION rather than a family.
  // ⚠ PDF/E-1, PDF/X-4, and PDF/UA-1 permit live transparency; PDF/A-1b and PDF/X-1a forbid it.
  if (standard !== "pdfe1" && standard !== "pdfua1" && standard !== "pdfx4") {
    checked.push("page.transparency");
    const pages = await transparentPages(doc, options);
    if (pages.length) {
      add({
        rule: "page.transparency",
        severity: "fail",
        label: "Transparency present",
        detail: `page${pages.length === 1 ? "" : "s"} ${pages.map((p) => p + 1).join(", ")}`,
      });
    }
  }

  /* ── Device-dependent colour ───────────────────────────────────────────── */
  if (standard !== "pdfua1") {
    checked.push("color.deviceDependent");
    const deviceSpaces = await deviceColourSpaces(doc, options);
    if (deviceSpaces.size && !intentCount) {
      // ⚠ Only a problem WITHOUT an output intent. Device colour plus an intent
      // is exactly what PDF/X-1a is: the intent is what gives the numbers a
      // meaning. Reporting it unconditionally would fail every conforming file.
      add({
        rule: "color.deviceDependent",
        severity: "fail",
        label: "Device-dependent colour with no output intent",
        detail: `${[...deviceSpaces].sort().join(", ")} — these numbers have no defined appearance`,
      });
    }
  }

  if (standard === "pdfua1") await uaRules(doc, add, checked, options);

  const skipped = notCheckedFor(standard);
  return {
    standard,
    findings,
    checked,
    notChecked: skipped,
    conformant: findings.length === 0 && skipped.length === 0,
  };
}

/**
 * What this build does not evaluate.
 *
 * ⚠⚠ **Named, with reasons, and carried in every report.** §H9.3 lists image
 * effective resolution among the checks; computing it honestly needs each
 * image's placement matrix from the content stream, because effective DPI is
 * pixels divided by the size it is DRAWN at — not by its own dimensions. An
 * approximation would produce confident, wrong DPI numbers on exactly the
 * large-format sheets this tool exists for, and a wrong number in a
 * conformance report is worse than an absent one.
 *
 * ⚠ `conformant` is false whenever this list is non-empty. A file cannot be
 * declared conformant against a checklist that was not finished — that is the
 * whole reason this constant is not quietly omitted.
 */
/**
 * PDF/UA-1's machine-decidable rules, measured against a document built to conform
 * (`docs/SPIKE_A11Y.md` §4: each of these was established by removing one thing at a
 * time from a file veraPDF `ua1` passed).
 *
 * ⚠ Font embedding is NOT repeated here — `fonts.embedded` and `fonts.standard14` above
 * already cover it, and UA 7.21.4.1-1 wants exactly that. It was the ONLY rule still
 * failing once the spike's fixture was correct, which is why the accessibility work sits
 * on top of §62's font embedding rather than beside it.
 */
async function uaRules(
  doc: PDFDocument,
  add: (f: PreflightFinding) => void,
  checked: string[],
  options?: PreflightOptions,
): Promise<void> {
  const cat = doc.catalog;

  checked.push("ua.tagged");
  const markInfo = lookupDict(doc, cat.get(PDFName.of("MarkInfo")));
  const marked = markInfo?.get(PDFName.of("Marked"))?.toString() === "true";
  const tree = lookupDict(doc, cat.get(PDFName.of("StructTreeRoot")));
  if (!marked) {
    add({
      rule: "ua.tagged",
      severity: "fail",
      label: "Not a tagged PDF",
      detail: "/MarkInfo does not say Marked true, so nothing in the file claims to be readable in order",
    });
  }

  checked.push("ua.structTree");
  if (!tree) {
    add({
      rule: "ua.structTree",
      severity: "fail",
      label: "No structure tree",
      detail: "there is no /StructTreeRoot, so the document has no logical structure at all",
    });
  }

  /**
   * ⚠⚠ **THE JOIN, AND IT IS THE ONE RULE HERE THAT NEEDS THE CONTENT STREAMS.** A
   * `/StructElem` leaf is an MCID that must match a `/P <</MCID n>> BDC` on its page. A
   * tree naming MCIDs the streams do not carry describes nothing — and it is exactly
   * what a content-rewriting feature would leave behind, which is why the spike measured
   * redaction, erase and Edit Text against it (all three keep the join; §2 of the doc).
   */
  if (tree) {
    checked.push("ua.mcidJoin");
    const { named, present } = await mcidJoin(doc, tree, options);
    const orphans = [...named].filter((n) => !present.has(n));
    if (orphans.length) {
      add({
        rule: "ua.mcidJoin",
        severity: "fail",
        label: "Structure points at content that is not there",
        detail: `MCID ${orphans.slice(0, 8).join(", ")}${orphans.length > 8 ? `, … (${orphans.length} in all)` : ""} named by the tree, absent from the page streams`,
      });
    }
  }

  /**
   * ⚠⚠ `/Lang` must be a STRING. Written as a NAME it reads plausibly in every dump
   * and satisfies no reader — pdf-lib's `context.obj("en-US")` produces `/en-US`, which
   * cost the spike three false UA failures before it was spotted. So absent and
   * malformed are separate findings: they have different fixes.
   */
  checked.push("ua.lang");
  const lang = cat.get(PDFName.of("Lang"));
  if (lang === undefined) {
    add({ rule: "ua.lang", severity: "fail", label: "No document language", detail: "/Lang is absent, so a reader cannot choose a voice" });
  } else if (!(lang instanceof PDFString || lang instanceof PDFHexString)) {
    add({
      rule: "ua.lang",
      severity: "fail",
      label: "Document language is not a string",
      detail: `/Lang is ${String(lang)} — a name, not a text string; it reads correctly in a dump and means nothing to a reader`,
    });
  }

  checked.push("ua.displayDocTitle");
  const prefs = lookupDict(doc, cat.get(PDFName.of("ViewerPreferences")));
  if (prefs?.get(PDFName.of("DisplayDocTitle"))?.toString() !== "true") {
    add({
      rule: "ua.displayDocTitle",
      severity: "fail",
      label: "Window title comes from the filename",
      detail: "/ViewerPreferences /DisplayDocTitle is not true, so the title bar shows a filename instead of the document's title",
    });
  }

  /* The XMP packet: a UA claim (`pdfuaid:part`) and a real title to display. */
  checked.push("ua.xmpUaid");
  checked.push("ua.docTitle");
  const xmp = xmpText(doc);
  if (xmp === null || !/<pdfuaid:part>\s*\d/.test(xmp)) {
    add({
      rule: "ua.xmpUaid",
      severity: "fail",
      label: "The file does not claim PDF/UA",
      detail: xmp === null ? "there is no XMP metadata stream" : "the XMP metadata carries no pdfuaid:part",
    });
  }
  if (xmp === null || !/<dc:title>[\s\S]*?<rdf:li[^>]*>\s*\S/.test(xmp)) {
    add({
      rule: "ua.docTitle",
      severity: "fail",
      label: "No document title",
      detail: "the XMP metadata has no dc:title, so there is nothing for DisplayDocTitle to show",
    });
  }

  /* Figures need an alternative; form fields need a label. */
  if (tree) {
    checked.push("ua.figureAlt");
    const bare = figuresWithoutAlt(doc, tree);
    if (bare) {
      add({
        rule: "ua.figureAlt",
        severity: "fail",
        label: "Figure with no alternative text",
        detail: `${bare} /Figure element${bare === 1 ? "" : "s"} carry no /Alt, so a reader announces nothing for them`,
      });
    }
  }

  checked.push("ua.widgetTU");
  const { widgets, withoutTU } = widgetLabels(doc);
  if (withoutTU) {
    add({
      rule: "ua.widgetTU",
      severity: "fail",
      label: "Form field with no label",
      detail: `${withoutTU} of ${widgets} widget${widgets === 1 ? "" : "s"} have no /TU tooltip — a reader announces the field as nothing`,
    });
  }
}

/** Every MCID the tree names, and every MCID the page streams carry. */
async function mcidJoin(
  doc: PDFDocument,
  tree: PDFDict,
  options?: PreflightOptions,
): Promise<{ named: Set<number>; present: Set<number> }> {
  const named = new Set<number>();
  const seen = new Set<PDFDict>();
  const visit = (node: unknown) => {
    const v = doc.context.lookup(node as PDFRef);
    /**
     * ⚠⚠ **AN ARRAY IS THE COMMON SHAPE OF `/K`, AND LEAVING IT OUT MADE THIS WALK
     * FIND NOTHING.** A `/StructTreeRoot` whose `/K` is an inline array of elements —
     * which is most of them — fell through to the `instanceof PDFDict` branch and
     * returned silently: no orphans, no figures, a clean report on a document the walk
     * had never entered. Caught by the MCID test, not by reading.
     */
    if (v instanceof PDFArray) {
      for (let i = 0; i < v.size(); i++) visit(v.get(i));
      return;
    }
    if (v instanceof PDFNumber) {
      named.add(v.asNumber());
      return;
    }
    if (v instanceof PDFDict) {
      if (seen.has(v)) return;
      seen.add(v);
      if (v.get(PDFName.of("Type"))?.toString() === "/MCR") {
        const id = doc.context.lookup(v.get(PDFName.of("MCID")));
        if (id instanceof PDFNumber) named.add(id.asNumber());
        return;
      }
      const kids = v.get(PDFName.of("K"));
      const k = doc.context.lookup(kids);
      if (k instanceof PDFArray) for (let i = 0; i < k.size(); i++) visit(k.get(i));
      else if (kids !== undefined) visit(kids);
    }
  };
  visit(tree.get(PDFName.of("K")));

  const present = new Set<number>();
  const pages = doc.getPages();
  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const page = pages[pIdx]!;
    for (const bytes of contentStreams(doc, page)) {
      /* ⚠ Through the TOKENISER, not a regex over the bytes: `/MCID` inside a string
         literal would fool a text search, and this build already has a reader that
         cannot be fooled that way (`redaction/contentTokens.ts`). */
      for (const op of operations(tokenize(bytes))) {
        if (op.op !== "BDC") continue;
        for (let i = 0; i < op.operands.length; i++) {
          const t = op.operands[i];
          if (t.kind === "name" && String(t.value) === "MCID") {
            const n = op.operands[i + 1];
            if (n?.kind === "number") present.add(n.value as number);
          }
        }
      }
    }
    options?.onProgress?.(pIdx + 1, pages.length, "Scanning content streams");
    if ((pIdx & 15) === 15) await yieldToMain(options?.signal);
  }
  return { named, present };
}

/** `/Figure` structure elements with no usable `/Alt`. */
function figuresWithoutAlt(doc: PDFDocument, tree: PDFDict): number {
  let bare = 0;
  const seen = new Set<PDFDict>();
  const visit = (node: unknown) => {
    const v = doc.context.lookup(node as PDFRef);
    /* ⚠ The same array shape as in `mcidJoin` — see the note there. */
    if (v instanceof PDFArray) {
      for (let i = 0; i < v.size(); i++) visit(v.get(i));
      return;
    }
    if (!(v instanceof PDFDict) || seen.has(v)) return;
    seen.add(v);
    if (v.get(PDFName.of("S"))?.toString() === "/Figure") {
      const alt = v.get(PDFName.of("Alt"));
      /* ⚠ A NAME is not an alternative text, for the reason at `ua.lang`; and an empty
         string is worse than none, because it satisfies a careless checker. */
      const ok = (alt instanceof PDFString || alt instanceof PDFHexString) && alt.decodeText().trim().length > 0;
      if (!ok) bare++;
    }
    const kids = v.get(PDFName.of("K"));
    const k = doc.context.lookup(kids);
    if (k instanceof PDFArray) for (let i = 0; i < k.size(); i++) visit(k.get(i));
    else if (kids !== undefined) visit(kids);
  };
  visit(tree.get(PDFName.of("K")));
  return bare;
}

/** Widget annotations, and how many carry no `/TU`. */
function widgetLabels(doc: PDFDocument): { widgets: number; withoutTU: number } {
  let widgets = 0;
  let withoutTU = 0;
  for (const page of doc.getPages()) {
    const annots = doc.context.lookup(page.node.get(PDFName.of("Annots")));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = lookupDict(doc, annots.get(i));
      if (a?.get(PDFName.of("Subtype"))?.toString() !== "/Widget") continue;
      widgets++;
      const tu = a.get(PDFName.of("TU"));
      const ok = (tu instanceof PDFString || tu instanceof PDFHexString) && tu.decodeText().trim().length > 0;
      if (!ok) withoutTU++;
    }
  }
  return { widgets, withoutTU };
}

/** A page's content streams, with an array of parts joined the way the page draws them. */
function contentStreams(doc: PDFDocument, page: PDFPage): Uint8Array[] {
  const out: Uint8Array[] = [];
  const add = (o: unknown) => {
    const v = doc.context.lookup(o as PDFRef);
    if (v instanceof PDFRawStream) {
      try {
        out.push(decodePDFRawStream(v).decode());
      } catch {
        /* an undecodable stream marks nothing this scan can see — it cannot create a
           false ORPHAN either, because a named MCID missing from an unreadable stream is
           reported, and that is the safe direction for a conformance report */
      }
    } else if (v instanceof PDFArray) for (let i = 0; i < v.size(); i++) add(v.get(i));
  };
  add(page.node.get(PDFName.of("Contents")));
  return out;
}

/** The document's XMP packet as text, or null when there is none. */
function xmpText(doc: PDFDocument): string | null {
  const meta = doc.context.lookup(doc.catalog.get(PDFName.of("Metadata")));
  if (!(meta instanceof PDFRawStream)) return null;
  try {
    return new TextDecoder("utf-8").decode(decodePDFRawStream(meta).decode());
  } catch {
    return null;
  }
}

/**
 * The skip list for a standard.
 *
 * ⚠⚠ **Standard-aware since §34, and it had to become so.** The A/X skips below are
 * about print — image DPI, subset completeness — and reporting them in a UA report would
 * pad it with rules PDF/UA never asked for. `conformant` is false whenever the list is
 * non-empty, so the wrong list is not cosmetic: it changes the verdict.
 */
export function notCheckedFor(standard: PreflightStandard): readonly PreflightSkip[] {
  return standard === "pdfua1" ? UA_NOT_CHECKED : NOT_CHECKED;
}

/**
 * ⚠⚠⚠ **WHAT NO CHECKER CAN DECIDE, AND THE REASON A UA REPORT HERE NEVER SAYS
 * "CONFORMANT".** Every entry is a rule PDF/UA-1 states and a machine cannot judge. They
 * are not "not implemented" — three of them are not implementable, and saying so is the
 * honest half of this feature.
 */
export const UA_NOT_CHECKED: readonly PreflightSkip[] = [
  {
    rule: "ua.altTruthful",
    label: "Alternative text describes what is actually there",
    reason:
      "a validator can only see that /Alt is present and well formed, never that it is TRUE — measured 2026-09-18: erasing the content under a tagged figure leaves its /Alt describing something that is gone, and veraPDF passes the file (docs/SPIKE_A11Y.md §2)",
  },
  {
    rule: "ua.readingOrder",
    label: "The structure order is the intended reading order",
    reason:
      "the tree gives AN order; whether it is the one a human would read is a judgement about the document's meaning, and a wrong order read aloud confidently is worse than no order at all",
  },
  {
    rule: "ua.headings",
    label: "Heading levels reflect the document's structure",
    reason:
      "a heading is a role, not a size — promoting text to /H1 because it is large invents an outline the drawing does not have, which is why §34's spike recommended against generating one",
  },
  {
    rule: "ua.artifactOrContent",
    label: "Every mark is tagged as content or declared an artifact (7.1-3)",
    reason:
      "deciding which a given mark is requires knowing what it MEANS on the page; this build can only see that a stream draws something. ⚠ veraPDF's ua1 profile does check it, and it is how §179's redaction bar was caught — so run that alongside this report rather than instead of it",
  },
  {
    rule: "ua.accessibilityExtraction",
    label: "Permissions allow extraction for accessibility (bit 10)",
    reason:
      "the permission bits live in the encryption dictionary, which this build does not decode; an encrypted file is reported as a finding instead, without claiming to know whether it withholds the text",
  },
];

export const NOT_CHECKED: readonly PreflightSkip[] = [
  {
    rule: "image.resolution",
    label: "Image effective resolution (≥300 DPI)",
    reason:
      "effective DPI is pixels ÷ the size the image is DRAWN at, which needs each image's PLACEMENT MATRIX, and this module does not track the graphics state; an estimate from pixel dimensions alone would be confidently wrong on scaled drawings",
    // ⚠ REWORDED for §34, 2026-09-18: this said "this build does not parse content
    // streams", which stopped being true when `ua.mcidJoin` started tokenising them. The
    // rule is still unchecked and the real reason is narrower — a matrix, not a parser.
    // Leaving the old sentence would have been a right value with a false reason.
  },
  {
    rule: "font.subsetComplete",
    label: "Subset fonts contain every glyph used",
    reason:
      "verifying a subset needs the glyph ids referenced by each text-showing operator, which again needs content-stream parsing",
  },
];

/**
 * A page's `/Resources`, read the way §7.7.3.4 defines them.
 *
 * ⚠⚠⚠ **THIS IS A FALSE-PASS FIX, WHICH IS THE DANGEROUS DIRECTION FOR A
 * PREFLIGHT.** `/Resources` is INHERITABLE: a `/Pages` node may hold one
 * dictionary for every leaf under it, and such a page has no `/Resources` key of
 * its own. Three rules here read the page dictionary DIRECTLY, so on that
 * perfectly ordinary file they found nothing and said nothing — measured
 * 2026-09-02, one document reported `fonts.embedded`, `page.transparency` and
 * `color.deviceDependent` when its resources sat on the page and **only
 * `output.intent`** when the identical resources sat one node up. The report did
 * not say it had skipped anything; it printed a shorter list of failures, which
 * a user reads as a better file.
 *
 * ⚠ `node.Resources()` is pdf-lib's own inheriting accessor and already
 * resolves the reference — the same one `applyRedactions` was moved to on
 * 2026-09-02 for the same clause. Do not "simplify" it back to a `get`.
 */
function pageResources(page: PDFPage): PDFDict | undefined {
  return page.node.Resources();
}

/** Non-embedded fonts, split into base-14 and everything else. */
function fontProblems(doc: PDFDocument): { missing: string[]; standard14: string[] } {
  const missing = new Set<string>();
  const standard14 = new Set<string>();
  const seen = new Set<string>();

  for (const page of doc.getPages()) {
    const res = pageResources(page);
    const fonts = lookupDict(doc, res?.get(PDFName.of("Font")));
    if (!fonts) continue;
    for (const [, ref] of fonts.entries()) {
      const font = lookupDict(doc, ref);
      if (!font) continue;
      const key = ref instanceof PDFRef ? `${ref.objectNumber}` : String(ref);
      if (seen.has(key)) continue;
      seen.add(key);

      const base = String(font.get(PDFName.of("BaseFont")) ?? "").replace(/^\//, "");
      // ⚠ A subset prefix ("ABCDEF+Helvetica") is SIX letters and a plus, and
      // stripping it is what makes the base-14 comparison work at all.
      const bare = base.replace(/^[A-Z]{6}\+/, "");
      if (isEmbedded(doc, font)) continue;
      if (STANDARD_14.has(bare)) standard14.add(bare);
      else if (bare) missing.add(bare);
    }
  }
  return { missing: [...missing].sort(), standard14: [...standard14].sort() };
}

/**
 * True when a font carries its own program.
 *
 * ⚠ A Type 0 (composite) font holds the program on its DESCENDANT, not on
 * itself — checking only the top-level dictionary reports every CID font as
 * unembedded, which is most of a real drawing set.
 */
function isEmbedded(doc: PDFDocument, font: PDFDict): boolean {
  const direct = lookupDict(doc, font.get(PDFName.of("FontDescriptor")));
  if (direct && FONT_FILE_KEYS.some((k) => direct.get(PDFName.of(k)))) return true;
  const descendants = font.get(PDFName.of("DescendantFonts"));
  const arr = descendants ? doc.context.lookup(descendants, PDFArray) : undefined;
  if (!arr) return false;
  for (let i = 0; i < arr.size(); i++) {
    const d = lookupDict(doc, arr.get(i));
    const fd = lookupDict(doc, d?.get(PDFName.of("FontDescriptor")));
    if (fd && FONT_FILE_KEYS.some((k) => fd.get(PDFName.of(k)))) return true;
  }
  return false;
}

/** Pages declaring a transparency group or using a soft mask. */
async function transparentPages(doc: PDFDocument, options?: PreflightOptions): Promise<number[]> {
  const out: number[] = [];
  const pages = doc.getPages();
  for (let i = 0; i < pages.length; i++) {
    if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const page = pages[i]!;
    const group = lookupDict(doc, page.node.get(PDFName.of("Group")));
    if (String(group?.get(PDFName.of("S")) ?? "") === "/Transparency") {
      out.push(i);
    } else {
      const res = pageResources(page);
      const gs = lookupDict(doc, res?.get(PDFName.of("ExtGState")));
      if (gs) {
        for (const [, ref] of gs.entries()) {
          const g = lookupDict(doc, ref);
          if (!g) continue;
          const smask = g.get(PDFName.of("SMask"));
          // `/SMask /None` is the explicit "no mask" and must not count.
          if (smask && String(smask) !== "/None") {
            out.push(i);
            break;
          }
          const ca = g.get(PDFName.of("ca"));
          const CA = g.get(PDFName.of("CA"));
          if ((ca && Number(String(ca)) < 1) || (CA && Number(String(CA)) < 1)) {
            out.push(i);
            break;
          }
        }
      }
    }
    options?.onProgress?.(i + 1, pages.length, "Checking transparency");
    if ((i & 31) === 31) await yieldToMain(options?.signal);
  }
  return out;
}

/** Device colour spaces named anywhere in page resources or image XObjects. */
async function deviceColourSpaces(doc: PDFDocument, options?: PreflightOptions): Promise<Set<string>> {
  const found = new Set<string>();
  const note = (v: unknown) => {
    const s = String(v ?? "").replace(/^\//, "");
    if (s === "DeviceRGB" || s === "DeviceCMYK" || s === "DeviceGray") found.add(s);
  };
  const pages = doc.getPages();
  for (let i = 0; i < pages.length; i++) {
    if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const page = pages[i]!;
    const res = pageResources(page);
    const cs = lookupDict(doc, res?.get(PDFName.of("ColorSpace")));
    if (cs) for (const [, v] of cs.entries()) note(doc.context.lookup(v));
    const xo = lookupDict(doc, res?.get(PDFName.of("XObject")));
    if (xo) {
      for (const [, v] of xo.entries()) {
        const obj = doc.context.lookup(v);
        const dict = obj instanceof PDFRawStream ? obj.dict : obj instanceof PDFDict ? obj : undefined;
        if (dict) note(dict.get(PDFName.of("ColorSpace")));
      }
    }
    options?.onProgress?.(i + 1, pages.length, "Checking colour spaces");
    if ((i & 31) === 31) await yieldToMain(options?.signal);
  }
  return found;
}

function lookupDict(doc: PDFDocument, v: unknown): PDFDict | undefined {
  if (!v) return undefined;
  if (v instanceof PDFDict) return v;
  try {
    return doc.context.lookup(v as Parameters<typeof doc.context.lookup>[0], PDFDict);
  } catch {
    return undefined;
  }
}

/** A one-line summary for a status bar or a batch report. */
export function describePreflight(r: PreflightReport): string {
  const fails = r.findings.filter((f) => f.severity === "fail").length;
  const warns = r.findings.length - fails;
  const bits = [`${STANDARD_LABEL[r.standard]}:`];
  bits.push(fails ? `${fails} failure${fails === 1 ? "" : "s"}` : "no failures");
  if (warns) bits.push(`${warns} warning${warns === 1 ? "" : "s"}`);
  // ⚠ The skipped count rides in the summary, not just the detail. A one-line
  // "no failures" that hides two unevaluated rules is the dishonest half of
  // this feature.
  if (r.notChecked.length) bits.push(`${r.notChecked.length} check${r.notChecked.length === 1 ? "" : "s"} not run`);
  return bits.join(" ");
}
