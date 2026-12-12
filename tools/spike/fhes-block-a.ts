/**
 * SPIKE — `docs/FHES_BLOCK_A.md`: find the 182 characters the walk drops inside runs it
 * CAN read, PER RUN.
 *
 *   node --import tsx tools/spike/fhes-block-a.ts <file.pdf> [--page 16] [--pages 10-21]
 *   node --import tsx tools/spike/fhes-block-a.ts --selftest
 *
 * ⚠ Reads only. Nothing is written except stdout.
 *
 * ## Why per RUN, and why this is not the census
 *
 * `edit-text-census.ts` answers per DOCUMENT and `textCensus.ts` per PAGE, and a page
 * total is what produced the question: "`/`, `%` and `#` on pages 10-21" came from a
 * character MULTISET diff, in which a substitution shows up as one character missing
 * and another extra, and pdf.js's synthesised whitespace rides along. So this walks the
 * same streams and reports each run that yields FEWER characters than its bytes should
 * — the Block A shape — with the evidence needed to tell the three known paths apart.
 *
 * ## ⚠⚠ THE INSTRUMENT HAS A CONTROL, AND IT IS NOT OPTIONAL
 *
 * A dump that selected nothing would print a clean sheet, and a clean sheet is
 * indistinguishable from a fixed defect (`CLAUDE.md`: "an assertion whose operands can
 * both be empty passes by vacuity"). Two things guard that here:
 *
 * - **`population` is printed FIRST** — runs walked, runs measurable, runs short. A
 *   verdict count means nothing until `runsMeasured` is large.
 * - **`--selftest` builds a document whose defects are KNOWN** — one run with an empty
 *   `/ToUnicode` destination, one with an odd-length string under a 2-byte CMap — and
 *   asserts that (A) and (B) both fire. ▶ Run it before trusting a quiet report.
 */
import { readFileSync } from "node:fs";
import { Encodings } from "@pdf-lib/standard-fonts";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { operations, tokenize } from "../../src/engine/redaction/contentTokens.ts";
import { codesOf, parseToUnicode, partialCodeBytes } from "../../src/engine/edit/toUnicode.ts";

/* ── the WinAnsi table the census uses, and its gaps ─────────────────────── */

const WIN_ANSI = new Map<number, string>();
for (const cp of Encodings.WinAnsi.supportedCodePoints) {
  WIN_ANSI.set(Encodings.WinAnsi.encodeUnicodeCodePoint(cp).code, String.fromCodePoint(cp));
}

/**
 * The RAW `/ToUnicode` destinations, as hex, keyed by code.
 *
 * ⚠⚠ Deliberately a SECOND reader beside `parseToUnicode`: that one returns decoded
 * text, so an entry that maps to nothing is indistinguishable from an entry that is
 * absent — and telling those apart is the whole (A)/(A-vs-absent) discriminator: an
 * ABSENT entry makes the run `null` (Block B), an EMPTY one drops a character quietly.
 * ⚠ It reads `beginbfchar` only, so a code mapped by a `bfrange` has `dst: null` while
 * `text` is non-null — that pair means "range-mapped", not "absent".
 */
function rawDestinations(text: string): Map<number, string> {
  const out = new Map<number, string>();
  const hex = (h: string) => h.replace(/\s+/g, "");
  const num = (h: string) => parseInt(hex(h) || "0", 16);
  for (let m; (m = /beginbfchar([\s\S]*?)endbfchar/g.exec(text)); ) {
    for (let p; (p = /<([0-9A-Fa-f\s]*)>\s*<([0-9A-Fa-f\s]*)>/g.exec(m[1])); ) {
      out.set(num(p[1]), hex(p[2]));
      m[1] = m[1].slice(p.index + p[0].length);
    }
    text = text.slice(m.index + m[0].length);
  }
  return out;
}

interface CodeDetail {
  code: string;
  /** The raw hex destination, "" for an EMPTY one, null when the map has no entry. */
  dst: string | null;
  /** What the product's reader makes of it: a string, "" for an empty map, null absent. */
  text: string | null;
}

interface ShortRun {
  page: number;
  stream: string;
  op: number;
  str: number;
  font: string;
  subtype: string;
  embedded: boolean;
  toUnicode: boolean;
  encoding: string;
  codeBytes: number;
  bytes: string;
  leftover: number;
  /** Characters this run should have yielded: ceil(bytes / codeBytes). */
  expected: number;
  decoded: string;
  codes: CodeDetail[];
  verdict: "(A) empty dst" | "(B) partial code" | "(C) WinAnsi gap" | "unexplained";
}

interface Report {
  file: string;
  population: { pages: number[]; runsWalked: number; runsMeasured: number; runsNull: number; runsShort: number; runsLong: number };
  verdicts: Record<string, number>;
  /** Per page: characters pdf.js reads MORE of than we do, which is the old question. */
  pdfjsSurplus: Record<number, Record<string, number>>;
  shortRuns: ShortRun[];
}

function fontModel(doc: PDFDocument, font: PDFDict, key: string) {
  const subtype = font.get(PDFName.of("Subtype"))?.toString().slice(1) ?? "?";
  const base = font.get(PDFName.of("BaseFont"))?.toString().slice(1) ?? key;
  const descendant = subtype === "Type0" ? font.lookupMaybe(PDFName.of("DescendantFonts"), PDFArray)?.lookupMaybe(0, PDFDict) : undefined;
  const descriptor = (descendant ?? font).lookupMaybe(PDFName.of("FontDescriptor"), PDFDict);
  const embedded = !!descriptor && ["FontFile", "FontFile2", "FontFile3"].some((k) => descriptor.has(PDFName.of(k)));
  const tu = font.get(PDFName.of("ToUnicode"));
  let tuText: string | null = null;
  const s = tu ? doc.context.lookup(tu as PDFRef) : null;
  if (s instanceof PDFRawStream) {
    try {
      tuText = new TextDecoder("latin1").decode(decodePDFRawStream(s).decode());
    } catch {
      tuText = null;
    }
  }
  const map = tuText ? parseToUnicode(tuText) : null;
  const raw = tuText ? rawDestinations(tuText) : new Map<number, string>();
  const enc = font.lookup(PDFName.of("Encoding"));
  const encoding = enc ? (enc instanceof PDFDict ? "<<dict>>" : enc.toString()) : "(none)";
  const simpleWinAnsi = subtype !== "Type0" && (!enc || enc.toString() === "/WinAnsiEncoding" || enc.toString() === "/StandardEncoding");
  return { base, subtype, embedded, encoding, simpleWinAnsi, map, raw, toUnicode: !!map };
}

type Model = ReturnType<typeof fontModel>;

/**
 * ⚠⚠⚠ `expected` is the number of characters the run SHOULD yield, and it is
 * `ceil(bytes / codeBytes)` — **NOT** `codes.length`. Found by `--selftest` on the first
 * run, and it is the reason path (B) could sit unnoticed: `codesOf` DISCARDS a trailing
 * partial code, so the dropped byte never becomes a code, and a codes-vs-decoded
 * comparison reports the run as perfectly consistent. A reader that measures itself
 * against its own output cannot see what it dropped before measuring.
 */
function measure(model: Model, bytes: Uint8Array): { codes: CodeDetail[]; decoded: string | null; leftover: number; expected: number } {
  if (model.map) {
    const width = model.map.codeBytes;
    const codes = codesOf([...bytes], width).map((c) => {
      const t = model.map!.toText.get(c);
      const dst = model.raw.has(c) ? model.raw.get(c)! : null;
      return { code: c.toString(16).padStart(width * 2, "0"), dst, text: t ?? null };
    });
    const decoded = codes.some((c) => c.text === null) ? null : codes.map((c) => c.text).join("");
    return { codes, decoded, leftover: partialCodeBytes(bytes, width), expected: Math.ceil(bytes.length / width) };
  }
  if (model.simpleWinAnsi) {
    const codes = [...bytes].map((b) => ({ code: b.toString(16).padStart(2, "0"), dst: null, text: WIN_ANSI.get(b) ?? "" }));
    return { codes, decoded: codes.map((c) => c.text).join(""), leftover: 0, expected: bytes.length };
  }
  return { codes: [], decoded: null, leftover: 0, expected: 0 };
}

function verdictFor(model: Model, m: ReturnType<typeof measure>): ShortRun["verdict"] {
  if (m.leftover !== 0) return "(B) partial code";
  if (m.codes.some((c) => c.dst !== null && c.text === "")) return "(A) empty dst";
  if (!model.map && model.simpleWinAnsi && m.codes.some((c) => c.text === "")) return "(C) WinAnsi gap";
  return "unexplained";
}

async function report(file: string, bytes: Uint8Array, wanted: (p: number) => boolean): Promise<Report> {
  const doc = await PDFDocument.load(bytes.slice(), { updateMetadata: false, ignoreEncryption: true });
  const out: Report = {
    file: file.split("/").pop() ?? file,
    population: { pages: [], runsWalked: 0, runsMeasured: 0, runsNull: 0, runsShort: 0, runsLong: 0 },
    verdicts: {},
    pdfjsSurplus: {},
    shortRuns: [],
  };
  const models = new Map<PDFDict, Model>();
  const ourText = new Map<number, string>();

  const walk = (data: Uint8Array, resources: PDFDict | undefined, page: number, stream: string, seen: Set<PDFRawStream>) => {
    const fonts = resources?.lookupMaybe(PDFName.of("Font"), PDFDict);
    const xobjects = resources?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    let model: Model | null = null;
    const ops = [...operations(tokenize(data))];
    ops.forEach((op, index) => {
      if (op.op === "Tf") {
        const name = op.operands.find((t) => t.kind === "name");
        const dict = name ? fonts?.lookupMaybe(PDFName.of(String(name.value)), PDFDict) : undefined;
        if (dict) {
          if (!models.has(dict)) models.set(dict, fontModel(doc, dict, String(name!.value)));
          model = models.get(dict)!;
        } else model = null;
      } else if (["Tj", "TJ", "'", '"'].includes(op.op)) {
        const strings = op.operands.filter((t) => t.value instanceof Uint8Array);
        strings.forEach((t, str) => {
          out.population.runsWalked++;
          if (!model) return;
          const m = measure(model, t.value as Uint8Array);
          if (m.decoded === null) {
            out.population.runsNull++;
            return;
          }
          out.population.runsMeasured++;
          ourText.set(page, (ourText.get(page) ?? "") + m.decoded);
          if (m.decoded.length === m.expected) return;
          if (m.decoded.length > m.expected) {
            out.population.runsLong++;
            return;
          }
          out.population.runsShort++;
          const verdict = verdictFor(model, m);
          out.verdicts[verdict] = (out.verdicts[verdict] ?? 0) + 1;
          out.shortRuns.push({
            page,
            stream,
            op: index,
            str,
            font: model.base,
            subtype: model.subtype,
            embedded: model.embedded,
            toUnicode: model.toUnicode,
            encoding: model.encoding,
            codeBytes: model.map?.codeBytes ?? 1,
            bytes: [...(t.value as Uint8Array)].map((b) => b.toString(16).padStart(2, "0")).join(" "),
            leftover: m.leftover,
            expected: m.expected,
            decoded: m.decoded,
            codes: m.codes,
            verdict,
          });
        });
      } else if (op.op === "Do") {
        const name = op.operands.find((t) => t.kind === "name");
        const form = name ? doc.context.lookup(xobjects?.get(PDFName.of(String(name.value)))) : undefined;
        if (form instanceof PDFRawStream && form.dict.get(PDFName.of("Subtype"))?.toString() === "/Form" && !seen.has(form)) {
          seen.add(form);
          const own = form.dict.lookupMaybe(PDFName.of("Resources"), PDFDict) ?? resources;
          try {
            walk(decodePDFRawStream(form).decode(), own, page, `form ${String(name!.value)}`, seen);
          } catch {
            /* an undecodable form draws nothing this scan can see */
          }
          seen.delete(form);
        }
      }
    });
  };

  const contentOf = (node: PDFDict): Uint8Array => {
    const parts: Uint8Array[] = [];
    const add = (o: unknown) => {
      const v = doc.context.lookup(o as PDFRef);
      if (v instanceof PDFRawStream) parts.push(decodePDFRawStream(v).decode());
      else if (v instanceof PDFArray) for (let i = 0; i < v.size(); i++) add(v.get(i));
    };
    add(node.get(PDFName.of("Contents")));
    // A newline between parts, as both readers do: two tokens must not fuse at a seam.
    const total = parts.reduce((a, p) => a + p.length + 1, 0);
    const buf = new Uint8Array(total);
    let at = 0;
    for (const p of parts) {
      buf.set(p, at);
      at += p.length;
      buf[at++] = 0x0a;
    }
    return buf;
  };

  const pages = doc.getPages();
  pages.forEach((p, i) => {
    if (!wanted(i + 1)) return;
    out.population.pages.push(i + 1);
    try {
      walk(contentOf(p.node), p.node.Resources(), i + 1, "page", new Set());
    } catch (e) {
      out.shortRuns.push({
        page: i + 1,
        stream: "page",
        op: -1,
        str: -1,
        font: `(the page's content could not be walked: ${String(e)})`,
        subtype: "?",
        embedded: false,
        toUnicode: false,
        encoding: "?",
        codeBytes: 0,
        bytes: "",
        leftover: 0,
        expected: 0,
        decoded: "",
        codes: [],
        verdict: "unexplained",
      });
    }
  });

  /* pdf.js beside us, per page — the old question, kept so a substitution can be told
     from a drop: a character here that we never produced is what the page-level diff
     was reporting. */
  const js = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  for (const n of out.population.pages) {
    const items = (await (await js.getPage(n)).getTextContent()).items as { str: string }[];
    const theirs = items.map((i) => i.str).join("").replace(/\s/g, "");
    const ours = (ourText.get(n) ?? "").replace(/\s/g, "");
    const count = (s: string) => {
      const m: Record<string, number> = {};
      for (const ch of s) m[ch] = (m[ch] ?? 0) + 1;
      return m;
    };
    const a = count(theirs);
    const b = count(ours);
    const surplus: Record<string, number> = {};
    for (const [ch, n2] of Object.entries(a)) if (n2 > (b[ch] ?? 0)) surplus[ch] = n2 - (b[ch] ?? 0);
    if (Object.keys(surplus).length) out.pdfjsSurplus[n] = surplus;
  }
  await js.loadingTask.destroy();
  return out;
}

/* ── the control ─────────────────────────────────────────────────────────── */

/**
 * A document with KNOWN defects, so a quiet report can be told from a broken reader:
 * one run whose `/ToUnicode` maps a drawn code to `<>` (A), and one odd-length string
 * under a 2-byte CMap (B).
 */
async function selftest(): Promise<number> {
  const doc = await PDFDocument.create();
  const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
1 begincodespacerange <0000> <FFFF> endcodespacerange
3 beginbfchar <0041> <0041> <0042> <> <0043> <0043> endbfchar
endcmap end end`;
  const tu = doc.context.register(doc.context.stream(cmap));
  const font = doc.context.register(
    doc.context.obj({
      Type: "Font",
      Subtype: "Type0",
      BaseFont: "Test",
      Encoding: "Identity-H",
      ToUnicode: tu,
      DescendantFonts: [doc.context.obj({ Type: "Font", Subtype: "CIDFontType2", BaseFont: "Test", CIDSystemInfo: doc.context.obj({ Registry: "Adobe", Ordering: "Identity", Supplement: 0 }), DW: 1000 })],
    }),
  );
  const page = doc.addPage([612, 792]);
  page.node.set(PDFName.of("Resources"), doc.context.obj({ Font: { F1: font } }));
  // ⚠ <004100420043> draws A, B, C — and B's destination is EMPTY, so (A) must fire.
  // ⚠⚠ The (B) case must be a LITERAL string: a HEX string cannot have an odd byte count
  // (it pads its last nibble), which `--selftest` demonstrated by classifying the
  // attempt as an unmapped code instead. `(\000A\000)` is 3 bytes under a 2-byte CMap,
  // so `codesOf` discards the last one and one character vanishes before any count.
  page.node.set(
    PDFName.of("Contents"),
    doc.context.register(doc.context.stream("BT /F1 12 Tf 72 700 Td <004100420043> Tj 0 -20 Td (\\000A\\000) Tj ET")),
  );
  const r = await report("selftest", await doc.save(), () => true);
  const seen = Object.keys(r.verdicts).sort();
  const want = ["(A) empty dst", "(B) partial code"];
  const ok = want.every((v) => r.verdicts[v] >= 1) && r.population.runsMeasured >= 2;
  console.log(JSON.stringify({ selftest: ok ? "PASS" : "FAIL", population: r.population, verdicts: r.verdicts, seen, shortRuns: r.shortRuns }, null, 1));
  if (!ok) {
    console.error(
      "\n⛔ THE INSTRUMENT IS BLIND — it did not name the defects it was handed.\n" +
        `   expected both of ${JSON.stringify(want)} over >= 2 measured runs.\n` +
        "   A report from this build saying 'no short runs' would mean nothing.",
    );
  }
  return ok ? 0 : 1;
}

/* ── arguments ───────────────────────────────────────────────────────────── */

const argv = process.argv.slice(2);
if (argv.includes("--selftest")) process.exit(await selftest());

const files = argv.filter((a) => !a.startsWith("--") && !/^\d+(-\d+)?$/.test(a));
const one = argv.includes("--page") ? Number(argv[argv.indexOf("--page") + 1]) : null;
const range = argv.includes("--pages") ? String(argv[argv.indexOf("--pages") + 1]).split("-").map(Number) : null;
if (!files.length) {
  console.error("usage: node --import tsx tools/spike/fhes-block-a.ts <file.pdf> [--page 16] [--pages 10-21]\n       …or --selftest");
  process.exit(2);
}
const wanted = (p: number) => (one !== null ? p === one : range ? p >= range[0] && p <= range[1] : true);
for (const file of files) {
  console.log(JSON.stringify(await report(file, new Uint8Array(readFileSync(file)), wanted), null, 1));
}
