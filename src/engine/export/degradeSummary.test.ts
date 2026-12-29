import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { countDegrades, summarizeDegrades } from "./degradeSummary.ts";

/**
 * The sentence the export's degrade sink turns into.
 *
 * ⚠ The property that matters is not the prose — it is that **the two reasons
 * stay distinguishable**. `unmeasurable` means the markup is not in the file;
 * `no-appearance` means it is, without an `/AP`. A user can act on the first
 * and mostly cannot on the second, so a summary that merges them is worse than
 * no summary at all.
 */

const un = { reason: "unmeasurable" } as const;
const na = { reason: "no-appearance" } as const;

test("⚠⚠ SILENT when nothing degraded — the ordinary save must say nothing", () => {
  // Measured baseline: BB_test.pdf's 72 real Revu markups and a 21-type fixture
  // both export with zero degrades. A channel that speaks on every save is a
  // channel nobody reads, and then the one that matters is invisible too.
  assert.equal(summarizeDegrades([]), null);
  assert.deepEqual(countDegrades([]), { unmeasurable: 0, noAppearance: 0 });
});

test("⚠⚠ the two reasons are NOT merged — 'not in the file' and 'no appearance' stay apart", () => {
  const both = summarizeDegrades([un, na, na]);
  assert.match(String(both), /not in the file/);
  assert.match(String(both), /without an appearance/);
  // and the counts are not pooled into one number
  assert.match(String(both), /\b1 markup\b/);
  assert.match(String(both), /\b2 markups\b/);
});

test("⚠ TOTAL LOSS leads — a missing markup must not sit behind the milder count", () => {
  const s = String(summarizeDegrades([na, na, un]));
  assert.ok(
    s.indexOf("not in the file") < s.indexOf("without an appearance"),
    `the unmeasurable clause must come first: ${s}`,
  );
  assert.match(s, /a further 2 markups/, "the second clause must read as additional, not as a restatement");
});

test("only unmeasurable — no dangling 'a further'", () => {
  const s = String(summarizeDegrades([un, un]));
  assert.match(s, /^2 markups could not be measured and are not in the file\.$/);
});

test("only no-appearance — the milder wording, and no talk of missing markups", () => {
  const s = String(summarizeDegrades([na]));
  assert.ok(!/not in the file/.test(s), `a fidelity loss must not read as a missing markup: ${s}`);
  assert.match(s, /^1 markup was written without an appearance/);
});

test("⚠ singular and plural agree — including one of each", () => {
  assert.match(String(summarizeDegrades([un])), /^1 markup could not be measured and is not in the file\.$/);
  assert.match(String(summarizeDegrades([un, na])), /a further 1 markup was written/);
  assert.match(String(summarizeDegrades([na, na])), /2 markups were written/);
});

test("counts are exact", () => {
  assert.deepEqual(countDegrades([un, na, na, un, un]), { unmeasurable: 3, noAppearance: 2 });
});

/* ── the wiring: one wording, two callers, and the success word is theirs ── */

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const APP = read("../../ui/App.tsx");
const ACTIONS_DIR = fileURLToPath(new URL("../conductor/actions", import.meta.url));
const ACTIONS = [
  read("../conductor/actions.ts"),
  ...readdirSync(ACTIONS_DIR)
    .filter((f) => f.endsWith(".ts"))
    .sort()
    .map((f) => readFileSync(`${ACTIONS_DIR}/${f}`, "utf8")),
].join("\n");
const MENU = read("../../ui/MenuBar.tsx");
const STORE = read("../../state/store.ts");

test("⚠ the scan is not vacuous — the files really were read", () => {
  assert.ok(APP.length > 10000 && ACTIONS.length > 10000 && MENU.length > 5000 && STORE.length > 400);
});

test("⚠⚠ SAVE listens to the sink — it existed for a day with no production caller", () => {
  // `onAnnotationDegrade` shipped 2026-07-31 and nothing read it, so a markup
  // that never reached the file left no trace anywhere a user could see.
  /**
   * ⚠⚠ **The sink is a PARAMETER now, not a key in an inline literal.** The two
   * identical options blocks in `saveDocument` and `saveDocumentAs` were merged
   * into `exportOptionsFor` on 2026-09-08 when a third caller arrived, and
   * `onAnnotationDegrade` is what each caller hands it — which is the right
   * shape, because the sink is the only part that genuinely belongs to the
   * caller: it is what turns a dropped markup into a sentence somebody reads.
   */
  assert.match(APP, /exportOptionsFor\([^)]*\(_m, reason\) => degrades\.push\(\{ reason \}\)/);
  // ⚠ Counts the CALL SITE, not the identifier — a prose mention of
  // `onAnnotationDegrade` in a comment is not a caller, and matching the bare
  // name made this pass at 3 for two real sites.
  assert.equal(
    APP.match(/\(_m, reason\) => degrades\.push/g)?.length,
    2,
    "both Save and Save As must listen — a Save As that drops a markup is the same defect",
  );
  // ⚠ And the builder must actually forward it: a parameter accepted and not
  // passed on is a sink with no source, which compiles and reports nothing.
  assert.match(APP, /^\s+onAnnotationDegrade,$/m, "exportOptionsFor does not forward the sink");
  assert.match(ACTIONS, /onAnnotationDegrade: \(_m, reason\) => degrades\.push\(\{ reason \}\)/);
});

test("⚠⚠ the notice is set AFTER the write, never before", () => {
  // A notice about a file that was not written is worse than silence.
  for (const [i, seg] of APP.split("const degraded = summarizeDegrades(degrades);").slice(0, -1).entries()) {
    const write = seg.lastIndexOf("await writeFileBytes(target, out);");
    const pick = seg.lastIndexOf("if (!target) return;");
    assert.ok(write > 0 && write > pick, `call site ${i}: the write must precede the notice`);
  }
});

test("⚠⚠ a degraded save is a NOTICE, not an error — the colour is the message", () => {
  // The app's one channel renders in --danger, so "saved, but 3 markups …"
  // through `setError` would read as a failed save.
  assert.match(APP, /if \(degraded\) setNotice\(`Saved — but \$\{degraded\}`\)/);
  assert.ok(
    !/setError\([^)]*degraded/.test(APP),
    "a successful-but-degraded save must never go through the error channel",
  );
  assert.match(STORE, /notice: string \| null/);
  assert.match(MENU, /setNotice\(null\)/, "the notice must be dismissible");
  /**
   * ⚠⚠ **THIS PINNED THE IMPLEMENTATION WHILE CLAIMING TO PIN THE RULE, and it
   * failed an improvement on 2026-08-29.** It asserted the literal inline
   * `style={{ color: "var(--text-dim)" }}`. When that inline style was replaced
   * by a `.menubar-notice` CLASS — a strictly better answer, because an inline
   * style silently defeats the class it sits beside and no stylesheet guard can
   * see it — this test went red on code that had got *more* correct.
   *
   * ⚠ This repo has recorded the same shape before: a guard pinning `} catch {`
   * inside `flushSavable` while claiming to pin a rule, which then failed a
   * legitimate move of the catch. **A guard a wrong implementation still
   * satisfies is not a guard — and one a RIGHT implementation fails is worse.**
   *
   * The rule is: *the notice must not render in `--danger`*. It is now asserted
   * as that, against whichever mechanism carries it.
   */
  /**
   * ⚠ Selected by WHAT IT IS, not by position. The first draft anchored on the
   * first `setNotice(null)` in the file — which is the 12-second auto-dismiss
   * timer near the top, not the button — and then read an unrelated element.
   * The wrong-occurrence anchor is a bug this repo keeps meeting; here it was
   * caught by the assertion below failing on correct code.
   */
  const noticeTag = MENU.split("<button").find((seg) => seg.includes("menubar-error") && seg.includes("setNotice(null)"));
  assert.ok(noticeTag, "no <button> in MenuBar.tsx both dismisses the notice and reuses the error slot's LAYOUT");

  const inlineColour = /style=\{\{[^}]*color:\s*"([^"]+)"/.exec(noticeTag)?.[1];
  const extraClass = /className="menubar-error ([A-Za-z0-9_-]+)"/.exec(noticeTag)?.[1];
  assert.ok(
    inlineColour || extraClass,
    "the notice renders as a plain .menubar-error, which is color: var(--danger) — so a successful " +
      "save reads as a failed one. Give it a colour, by class (preferred) or inline.",
  );

  if (inlineColour) {
    assert.ok(!/--danger/.test(inlineColour), `the notice renders in ${inlineColour}`);
  } else {
    const css = readFileSync(fileURLToPath(new URL("../../theme/tokens.css", import.meta.url)), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = new RegExp(`\\.menubar-error\\.${extraClass}\\s*\\{([^}]*)\\}`).exec(css)?.[1];
    assert.ok(
      rule,
      `.menubar-error.${extraClass} is not in tokens.css — the class is applied and nothing defines ` +
        "it, so the notice falls back to --danger. ⚠ Two-class specificity is required: a bare " +
        `.${extraClass} rule loses to .menubar-error unless it happens to come later.`,
    );
    assert.match(rule!, /color:/, `.menubar-error.${extraClass} sets no colour`);
    assert.ok(!/--danger/.test(rule!), `.menubar-error.${extraClass} renders the notice in --danger`);
  }
});

test("⚠ an ERROR outranks a notice — they share one slot", () => {
  /*
   * ⚠⚠ **THIS ASSERTION USED TO PIN THE LITERAL JSX `{error ? (`, AND A CORRECT
   * CHANGE BROKE IT.** On 2026-08-30 the banner moved out of the menu bar into
   * its own row and the selection became `const banner = error ? … : notice ? …
   * : null`. The RULE it exists for — an error outranks a notice — was never
   * violated; only the spelling moved, and this test went red on an
   * improvement.
   *
   * ⚠⚠ **THAT IS THE THIRD TIME IN THIS REPO AND THE SECOND IN THIS FILE.**
   * The file already carries the lesson: a `degradeSummary` assertion pinned a
   * literal inline-style string while claiming to pin a rule, and
   * `probe-export.mjs` held an identical pin that quietly died. Each was fixed
   * where it was found; nobody asked which OTHER assertion in the same file
   * spelled a rule as a string. This one did.
   *
   * So it now asserts the ORDER OF THE TEST, not its punctuation: whatever the
   * expression looks like, `error` must be examined before `notice`.
   *
   * ⚠ A source scan is still a proxy for behaviour. `probe-savebanner.mjs`
   * drives the real app with BOTH set and asserts the error is what renders —
   * that is the guard this one approximates, and it cannot be satisfied by
   * source that merely reads in the right order.
   */
  const decl = /const banner\s*=([\s\S]*?)\n  \) : null;/.exec(MENU)?.[1];
  assert.ok(
    decl,
    "MenuBar.tsx no longer declares a single `banner` expression choosing between the error and the " +
      "notice. If the shape changed again, re-point this assertion at the RULE — an error outranks " +
      "a notice — and do not pin whatever the new spelling happens to be.",
  );
  const firstError = decl!.indexOf("error");
  const firstNotice = decl!.indexOf("notice");
  assert.ok(firstError >= 0 && firstNotice >= 0, `the banner expression tests only one of the two: ${decl}`);
  assert.ok(
    firstError < firstNotice,
    "the slot must prefer the ERROR. A notice is about a file already written; an error means the " +
      "work exists nowhere but RAM, and they share one element, so whichever is tested first is the " +
      `one the user gets. Got an expression that reaches \`notice\` first: ${decl}`,
  );
});

test("⚠⚠ ONE wording — neither caller writes the sentence itself", () => {
  // The same discipline as `signedRefusal`: two hand-written wordings for one
  // condition drift, and then the app and the assistant describe one file two
  // different ways.
  assert.match(APP, /import\(["']\.\.\/engine\/export\/degradeSummary["']\)|import \{ summarizeDegrades \}/);
  assert.match(APP, /summarizeDegrades\(degrades\)/);
  assert.match(ACTIONS, /import \{ countDegrades, summarizeDegrades \}/);
  for (const [name, src] of [["App.tsx", APP], ["actions.ts", ACTIONS]] as const) {
    assert.ok(!/could not be measured and/.test(src), `${name} hand-writes the degrade wording`);
  }
});

test("⚠ the ACTION reports it too, and its description says to read it", () => {
  // §H1.8 rule 4: the description is the model's only documentation. A model
  // that skipped it still cannot call the export clean — the counts are in the
  // result.
  assert.match(ACTIONS, /degraded: countDegrades\(degrades\)/);
  assert.match(ACTIONS, /READ `degraded` in the result/);
});

/* ── end to end: a REAL degraded export, through the real summariser ─────── */

test("⚠⚠ a real export of a real degrade produces the real sentence", async () => {
  // Not a source scan: this runs `exportAnnotatedPdf`, collects what its sink
  // actually reports, and summarises that. A wording test over hand-made
  // records cannot notice the sink changing shape underneath it.
  const { exportAnnotatedPdf } = await import("./exportPdf.ts");
  const { PDFDocument } = await import("pdf-lib");
  const d = await PDFDocument.create();
  d.addPage([612, 792]);
  const b = await d.save();
  const blank = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

  const base = {
    page: 0, layerId: null, x: 10, y: 10, width: 40, height: 30,
    strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1, fillColor: null,
    fillOpacity: 0, lineStyle: "solid", author: "t", createdAt: 0,
  };
  const markups = [
    { ...base, id: "ok-1", type: "rectangle", subject: "R" },
    // `markupBounds` knows no such type, so it is never written at all.
    { ...base, id: "x1", type: "typeAddedLaterAndNotDrawn", subject: "X" },
    // A corrupt image: written, but `buildAppearance` returns null.
    {
      ...base, id: "img-1", type: "image", subject: "Image",
      src: "data:image/png;base64,Tk9UQVBORw==", x: 50, y: 50, width: 100, height: 80,
    },
  ] as never;

  const degrades: { reason: import("./pdfAnnots.ts").AnnotDegrade }[] = [];
  await exportAnnotatedPdf(blank, markups, {
    onAnnotationDegrade: (_m, reason) => degrades.push({ reason }),
  });

  assert.deepEqual(countDegrades(degrades), { unmeasurable: 1, noAppearance: 1 });
  assert.equal(
    summarizeDegrades(degrades),
    "1 markup could not be measured and is not in the file; a further 1 markup was written without an " +
      "appearance, so some readers will draw nothing for it.",
  );
});

test("⚠ and a HEALTHY export of the same shapes stays silent end to end", async () => {
  const { exportAnnotatedPdf } = await import("./exportPdf.ts");
  const { PDFDocument } = await import("pdf-lib");
  const d = await PDFDocument.create();
  d.addPage([612, 792]);
  const b = await d.save();
  const blank = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  const markups = [
    {
      id: "ok-1", type: "rectangle", subject: "R", page: 0, layerId: null,
      x: 10, y: 10, width: 40, height: 30, strokeColor: "#e53935", strokeWidth: 2,
      strokeOpacity: 1, fillColor: null, fillOpacity: 0, lineStyle: "solid", author: "t", createdAt: 0,
    },
  ] as never;
  const degrades: { reason: import("./pdfAnnots.ts").AnnotDegrade }[] = [];
  await exportAnnotatedPdf(blank, markups, {
    onAnnotationDegrade: (_m, reason) => degrades.push({ reason }),
  });
  assert.equal(summarizeDegrades(degrades), null);
});
