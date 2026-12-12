import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PDFDict, PDFDocument, PDFName, PDFString, PDFHexString } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  allocateArtifactNames, artifactManifest, artifactStem, buildHuddleReport, huddleReportCsv,
  produceHuddleArchive, REPORT_CSV_HEADERS, REPORT_CSV_NAME, REPORT_PDF_NAME,
  type ArchiveDocument, type ArchiveOptions, type ArchiveProgress,
} from "./archive.ts";
import { exportAnnotatedPdf, readMarkupsPayload } from "../export/exportPdf.ts";
import { isHuddleArtifactName } from "../../ipc/huddleProtocol.ts";
import { UnitsSchema } from "../settings/schema.ts";
import type { Markup } from "../scene/markup.ts";
import type { Layer } from "../scene/layer.ts";
import type { DocCalibration } from "../measure/calibration.ts";

/**
 * The Huddle archive (§63.7 step 2, §63.8). Every PDF here is BUILT in the test, so
 * nothing skips for want of a fixture — a skipped archive test would read as a pass.
 *
 * ⚠ The oracles are readers the archive does not use to WRITE: pdf-lib walks `/Annots`
 * and reads each `/NM`; pdf.js counts the page's operators and extracts the report's text.
 */

const UNITS = UnitsSchema.parse(undefined);
const T0 = Date.UTC(2026, 8, 20, 9, 0, 0);

const base = {
  layerId: null, strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null, fillOpacity: 1, lineStyle: "solid" as const, subject: "Review",
};
const rect = (id: string, page: number, author: string, over: Record<string, unknown> = {}): Markup =>
  ({ ...base, id, type: "rectangle", page, author, createdAt: T0, x: 100, y: 200, width: 120, height: 60, ...over }) as Markup;
const length = (id: string, author: string): Markup =>
  ({ ...base, id, type: "length", page: 0, author, createdAt: T0, x1: 100, y1: 100, x2: 200, y2: 100, subject: "Takeoff" }) as Markup;

const CAL: DocCalibration = {
  regions: [], pages: {},
  default: { scaleX: 0.1, scaleY: 0.1, isAnisotropic: false, unit: "foot" },
};

async function blankPdf(pages = 2): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage([612, 792]);
  return d.save();
}

/** A PDF Redline saved earlier, carrying a CALIBRATED payload and no markups. */
async function calibratedSource(): Promise<Uint8Array> {
  const b = await blankPdf(1);
  return exportAnnotatedPdf(b.slice().buffer as ArrayBuffer, [], { calibration: CAL });
}

const LAYERS: Layer[] = [{ id: "L1", name: "Architectural", visible: true, locked: false, printable: true }];

async function threeDocs(): Promise<ArchiveDocument[]> {
  return [
    {
      docId: "d1", name: "A-101 plan.pdf", pdf: await blankPdf(),
      markups: [
        rect("a1", 0, "Ann", { layerId: "L1", status: "Open", comments: "Move the door" }),
        rect("a2", 1, "Bo", { replies: [{ id: "r1", author: "Ann", createdAt: T0 + 86_400_000, text: "Agreed" }] }),
        length("a3", "Cy"),
      ],
      layers: LAYERS,
    },
    { docId: "d2", name: "A-101 plan.pdf", pdf: await blankPdf(1), markups: [rect("b1", 0, "Dee")] },
    { docId: "d3", name: "S-201 framing.pdf", pdf: await calibratedSource(), markups: [length("c1", "Eve"), rect("c2", 0, "Fay")] },
  ];
}

const opts = (over: Partial<ArchiveOptions> = {}): ArchiveOptions =>
  ({ flattened: true, units: UNITS, title: "Level 3 review", generated: "2026-09-23 10:00", ...over });

interface Annot { subtype: string; nm: string | null; irt: boolean }

/** Every annotation in the file, via pdf-lib: its subtype, its `/NM`, and whether it is a reply. */
async function annots(bytes: Uint8Array): Promise<Annot[]> {
  const doc = await PDFDocument.load(bytes.slice());
  const out: Annot[] = [];
  for (const page of doc.getPages()) {
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const d = doc.context.lookup(ref);
      if (!(d instanceof PDFDict)) continue;
      const nm = d.get(PDFName.of("NM"));
      out.push({
        subtype: String(d.get(PDFName.of("Subtype"))),
        nm: nm instanceof PDFString || nm instanceof PDFHexString ? nm.decodeText() : null,
        irt: d.has(PDFName.of("IRT")),
      });
    }
  }
  return out;
}
const annotNames = async (bytes: Uint8Array): Promise<string[]> =>
  (await annots(bytes)).map((a) => `${a.subtype}:${a.nm ?? "-"}${a.irt ? ":reply" : ""}`);

/** Operators on every page, via pdf.js — what a viewer would draw. */
async function opCount(bytes: Uint8Array): Promise<number> {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  let n = 0;
  for (let i = 1; i <= doc.numPages; i++) n += (await (await doc.getPage(i)).getOperatorList()).fnArray.length;
  await doc.loadingTask.destroy();
  return n;
}

async function textOf(bytes: Uint8Array): Promise<string> {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  let text = "";
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    text += tc.items.map((it) => ("str" in it ? it.str : "")).join(" ") + "\n";
  }
  await doc.loadingTask.destroy();
  return text;
}

const byName = (a: { artifacts: { name: string; bytes: Uint8Array }[] }, name: string): Uint8Array => {
  const found = a.artifacts.find((x) => x.name === name);
  assert.ok(found, `no artifact named ${name} — have ${a.artifacts.map((x) => x.name).join(", ")}`);
  return found.bytes;
};

/* ── the PDFs ─────────────────────────────────────────────────────────────── */

test("⚠⚠ the annotated PDF re-opens with one annotation PER MARKUP, named for it — and the payload", async () => {
  const docs = await threeDocs();
  const a = await produceHuddleArchive(docs, opts());
  assert.deepEqual(a.failures, []);
  for (const d of docs) {
    const out = a.documents.find((x) => x.docId === d.docId)!;
    const bytes = byName(a, out.names.annotated);
    const all = await annots(bytes);
    /* Replies are annotations too (`/IRT`): a comment reply, and a review STATUS, which the
       writer records as a state reply the way Revu does. Counted apart from the markups. */
    const own = all.filter((a) => !a.irt);
    // Size FIRST: an empty list would satisfy the membership check below by vacuity.
    assert.equal(own.length, d.markups.length,
      `${d.name}: ${own.length} annotations for ${d.markups.length} markups: ${await annotNames(bytes)}`);
    assert.deepEqual(own.map((a) => a.nm).sort(), d.markups.map((m) => m.id).sort());
    const replyIds = d.markups.flatMap((m) => (m.replies ?? []).map((r) => r.id));
    for (const id of replyIds) assert.ok(all.some((a) => a.irt && a.nm === id), `reply ${id} is not in the file`);
    const payload = await readMarkupsPayload(bytes);
    assert.equal(payload?.markups.length, d.markups.length, "the editable copy Redline re-opens");
    assert.deepEqual(payload?.layers.map((l) => l.id), (d.layers ?? []).map((l) => l.id));
  }
});

test("⚠⚠ the flattened PDF has NO annotations and NO editable copy, and its pages CHANGED", async () => {
  const docs = await threeDocs();
  const a = await produceHuddleArchive(docs, opts());
  for (const d of docs) {
    const names = a.documents.find((x) => x.docId === d.docId)!.names;
    const flat = byName(a, names.flattened!);
    assert.deepEqual(await annotNames(flat), [], `${d.name}: a flattened file carrying annotations`);
    // Drawn twice otherwise: Redline would re-read the JSON and put every markup back live.
    assert.equal(await readMarkupsPayload(flat), null, `${d.name}: the flattened copy still carries the editable markups`);
    const before = await opCount(d.pdf as Uint8Array);
    const after = await opCount(flat);
    assert.ok(after > before + d.markups.length, `${d.name}: ${before} → ${after} operators — the markups are not in the page`);
  }
});

test("without flattened copies, none are produced and none are named", async () => {
  const a = await produceHuddleArchive(await threeDocs(), opts({ flattened: false }));
  assert.equal(a.artifacts.filter((x) => x.kind === "flattened").length, 0);
  assert.equal(a.artifacts.filter((x) => x.kind === "annotated").length, 3);
  assert.ok(a.documents.every((d) => d.names.flattened === null));
});

/* ── the report ───────────────────────────────────────────────────────────── */

test("⚠⚠ the report lists EVERY markup across documents, with its author and document — CSV and PDF", async () => {
  const docs = await threeDocs();
  const a = await produceHuddleArchive(docs, opts());
  const raw = byName(a, REPORT_CSV_NAME);
  // ⚠ Read the BYTES: a default TextDecoder silently strips the mark this is checking for.
  assert.deepEqual([...raw.slice(0, 3)], [0xef, 0xbb, 0xbf], "the byte-order mark Excel needs to read UTF-8");
  const csv = new TextDecoder().decode(raw);
  const lines = csv.trimEnd().split("\r\n");
  const all = docs.flatMap((d) => d.markups.map((m) => ({ d, m })));
  assert.ok(all.length >= 6);
  assert.equal(lines.length, 1 + all.length, "a header and one line per markup");
  assert.equal(lines[0], REPORT_CSV_HEADERS.join(","));
  for (const { d, m } of all) {
    const line = lines.find((l) => l.endsWith(`,${m.id}`));
    assert.ok(line, `markup ${m.id} is missing from the CSV`);
    assert.ok(line.includes(`,${d.name},`), `${m.id}'s document`);
    assert.ok(line.includes(`,${m.author},`), `${m.id}'s author`);
  }
  // The numbers run across the whole report, 1..N, in the document order given.
  assert.deepEqual(lines.slice(1).map((l) => Number(l.split(",")[0])), all.map((_, i) => i + 1));

  const text = await textOf(byName(a, REPORT_PDF_NAME));
  assert.match(text, /Level 3 review/);
  assert.match(text, new RegExp(`${all.length} markups`));
  for (const { d, m } of all) {
    assert.ok(text.includes(m.author), `the PDF report has no ${m.author}`);
    assert.ok(text.includes(d.name), `the PDF report has no ${d.name}`);
  }
  assert.match(text, /Layer: Architectural/);
  assert.match(text, /Status: Open/);
});

test("report columns: layer by name, status, reply count, last activity from the reply, comment", async () => {
  const docs = await threeDocs();
  const r = buildHuddleReport(docs, UNITS);
  const a1 = r.rows.find((x) => x.markupId === "a1")!;
  assert.equal(a1.layer, "Architectural");
  assert.equal(a1.status, "Open");
  assert.equal(a1.comment, "Move the door");
  assert.equal(a1.page, "1");
  assert.equal(a1.lastActivity, a1.created, "no replies: last activity is the creation");
  const a2 = r.rows.find((x) => x.markupId === "a2")!;
  assert.equal(a2.replies, 1);
  assert.notEqual(a2.lastActivity, a2.created, "a reply a day later moves last activity");
  assert.equal(a2.page, "2");
  assert.equal(a2.color, "#e53935");
});

test("⚠ a measurement reads at the document's scale when there is one, and SAYS pt when there is not", async () => {
  const docs = await threeDocs();
  const a = await produceHuddleArchive(docs, opts({ flattened: false }));
  assert.equal(a.documents.find((d) => d.docId === "d3")!.calibration, "source", "read from the source's own payload");
  assert.equal(a.documents.find((d) => d.docId === "d1")!.calibration, "none");
  const r = buildHuddleReport(docs.map((d) => (d.docId === "d3" ? { ...d, calibration: CAL } : d)), UNITS);
  const scaled = r.rows.find((x) => x.markupId === "c1")!.measurement;
  const bare = r.rows.find((x) => x.markupId === "a3")!.measurement;
  assert.match(bare, / pt$/, `uncalibrated: ${bare}`);
  assert.ok(scaled && !/pt/.test(scaled), `calibrated: ${scaled}`);
  // 100 pt at 0.1 ft/pt is ten feet.
  assert.match(scaled, /10'/);
  assert.equal(r.rows.find((x) => x.markupId === "a1")!.measurement, "", "a rectangle has no measurement");
  // And the archive's own report used the source calibration without being told.
  const csv = new TextDecoder().decode(byName(a, REPORT_CSV_NAME));
  assert.ok(csv.split("\r\n").find((l) => l.endsWith(",c1"))!.includes("10'"));
});

test("⚠⚠ a cell somebody typed cannot become an Excel formula", () => {
  const evil = '=HYPERLINK("http://x","click")';
  const r = buildHuddleReport([{ docId: "d", name: "Plan.pdf", markups: [rect("m", 0, evil, { subject: "+1", comments: "@here" })] }], UNITS);
  const line = huddleReportCsv(r).split("\r\n")[1]!;
  assert.ok(line.includes(`"'=HYPERLINK(""http://x"",""click"")"`), line);
  assert.ok(line.includes(",'+1,"), line);
  assert.ok(line.includes(",'@here,"), line);
  assert.ok(!/,[=+@]/.test(line), `a formula-leading cell survived: ${line}`);
});

/* ── names ────────────────────────────────────────────────────────────────── */

const HOSTILE = [
  "A-101 plan.pdf", "A-101 plan.pdf", "a-101 PLAN.pdf", "../../etc/passwd", "Élévation: niveau 1/2.pdf",
  ".hidden.pdf", "plan..pdf", "plan. .pdf", "a..b.pdf", "Markup report.pdf", "Markup report", "図面.pdf", "", "   ",
  "x".repeat(300) + ".pdf", "A-101 plan (2).pdf", "A-101 plan (flattened).pdf", "Sheet\n\t\u0000.pdf",
];

test("⚠⚠ every name satisfies the SERVER's rule and is unique — case-insensitively, reports included", () => {
  const docs = HOSTILE.map((name, i) => ({ docId: `d${i}`, name }));
  for (const flattened of [true, false]) {
    const names = allocateArtifactNames(docs, flattened);
    assert.equal(names.size, docs.length);
    const all = [REPORT_CSV_NAME, REPORT_PDF_NAME, ...[...names.values()].flatMap((n) => [n.annotated, ...(n.flattened ? [n.flattened] : [])])];
    assert.equal(all.length, 2 + docs.length * (flattened ? 2 : 1));
    for (const n of all) {
      assert.ok(isHuddleArtifactName(n), `the server would refuse "${n}"`);
      assert.ok(n.length <= 128, `${n.length} chars`);
    }
    assert.equal(new Set(all.map((n) => n.toLowerCase())).size, all.length, `a collision in:\n${all.join("\n")}`);
  }
});

test("two documents with one name: the second is numbered, and its flattened copy shares the number", () => {
  const n = allocateArtifactNames([{ docId: "a", name: "A-101 plan.pdf" }, { docId: "b", name: "A-101 plan.pdf" }], true);
  assert.deepEqual(n.get("a"), { annotated: "A-101 plan.pdf", flattened: "A-101 plan (flattened).pdf" });
  assert.deepEqual(n.get("b"), { annotated: "A-101 plan (2).pdf", flattened: "A-101 plan (2) (flattened).pdf" });
  assert.equal(artifactStem("Élévation: niveau 1/2.pdf"), "Elevation- niveau 1-2");
  assert.equal(artifactStem("../../etc/passwd"), "etc-passwd");
  assert.equal(artifactStem("図面.pdf"), "Document");
  assert.throws(() => allocateArtifactNames([{ docId: "a", name: "x" }, { docId: "a", name: "y" }], false), /listed twice/);
});

test("the manifest is the server's shape, with each artifact's real sha256 and size", async () => {
  const a = await produceHuddleArchive(await threeDocs(), opts());
  const m = await artifactManifest(a.artifacts);
  assert.equal(m.artifacts.length, a.artifacts.length);
  assert.equal(m.artifacts.length, 3 * 2 + 2);
  for (const [i, e] of m.artifacts.entries()) {
    const art = a.artifacts[i]!;
    assert.equal(e.name, art.name);
    assert.equal(e.kind, art.kind);
    assert.equal(e.bytes, art.bytes.byteLength);
    assert.equal(e.sha256, createHash("sha256").update(art.bytes).digest("hex"));
  }
  await assert.rejects(artifactManifest([a.artifacts[0]!, { ...a.artifacts[1]!, name: a.artifacts[0]!.name.toUpperCase() }]), /share a name/);
});

/* ── failure, progress, retry ─────────────────────────────────────────────── */

test("⚠⚠ one document failing leaves the others produced — and says which, why, and keeps the report", async () => {
  const docs = await threeDocs();
  docs[1] = { ...docs[1]!, pdf: new TextEncoder().encode("this is not a PDF") };
  const events: ArchiveProgress[] = [];
  const a = await produceHuddleArchive(docs, opts({ onProgress: (e) => events.push(e) }));

  assert.deepEqual(a.failures.map((f) => [f.docId, f.step]), [["d2", "annotated"], ["d2", "flattened"]]);
  assert.ok(a.failures.every((f) => f.error.length > 0 && f.artifactName.endsWith(".pdf")));
  assert.equal(a.failures[0]!.artifactName, "A-101 plan (2).pdf");
  const made = a.artifacts.map((x) => x.docId);
  assert.equal(made.filter((d) => d === "d1").length, 2);
  assert.equal(made.filter((d) => d === "d3").length, 2);
  assert.equal(made.filter((d) => d === "d2").length, 0);
  // The report needs only the markups, which the snapshot holds regardless.
  const csv = new TextDecoder().decode(byName(a, REPORT_CSV_NAME));
  assert.ok(csv.includes(",b1"), "the failed document's markups are still reported");

  // Progress: every document, every step, started then settled, then the report.
  const key = (e: ArchiveProgress) => `${e.docId ?? "report"}:${e.step}:${e.status}`;
  assert.deepEqual(events.map(key), [
    "d1:annotated:started", "d1:annotated:done", "d1:flattened:started", "d1:flattened:done",
    "d2:annotated:started", "d2:annotated:failed", "d2:flattened:started", "d2:flattened:failed",
    "d3:annotated:started", "d3:annotated:done", "d3:flattened:started", "d3:flattened:done",
    "report:report:started", "report:report:done",
  ]);
  assert.deepEqual(events.filter((e) => e.docId).map((e) => `${e.index}/${e.total}`).filter((v, i, s) => s.indexOf(v) === i), ["0/3", "1/3", "2/3"]);
  assert.ok(events.find((e) => e.status === "failed")!.error);

  // RETRY just that one, with good bytes: same names as the first run, no second report.
  const fixed = [...docs];
  fixed[1] = { ...docs[1]!, pdf: await blankPdf(1) };
  const retry = await produceHuddleArchive(fixed, opts({ only: ["d2"], report: false }));
  assert.deepEqual(retry.failures, []);
  assert.deepEqual(retry.artifacts.map((x) => x.name), ["A-101 plan (2).pdf", "A-101 plan (2) (flattened).pdf"]);
  assert.deepEqual(await annotNames(retry.artifacts[0]!.bytes), ["/Square:b1"]);
});

test("cancelling stops between steps and keeps what finished", async () => {
  const ctl = new AbortController();
  const a = await produceHuddleArchive(await threeDocs(), opts({
    onProgress: (e) => { if (e.docId === "d1" && e.step === "flattened" && e.status === "done") ctl.abort(); },
    signal: ctl.signal,
  }));
  assert.equal(a.cancelled, true);
  assert.deepEqual(a.artifacts.map((x) => x.name), ["A-101 plan.pdf", "A-101 plan (flattened).pdf"]);
});

test("the source bytes are not touched — a render works on a copy", async () => {
  const docs = await threeDocs();
  const before = createHash("md5").update(docs[0]!.pdf as Uint8Array).digest("hex");
  await produceHuddleArchive(docs, opts());
  assert.equal(createHash("md5").update(docs[0]!.pdf as Uint8Array).digest("hex"), before);
});
