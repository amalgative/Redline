/**
 * PROBE — a finished Huddle's downloads, and reopening it (`spec.md` §63.8, §63.11;
 * `docs/COLLAB_PLAN.md` H1.5/H1.6 "attendee downloads", "reopen"), two browsers.
 *
 * What it must prove, not "it rendered":
 * - ⚠ an ATTENDEE downloads the FLATTENED form although the host made none — produced on
 *   the attendee's computer (§63.8) — and it really is flattened: a PDF with no editable
 *   markup payload left in it;
 * - the editable form carries the payload; the report lists the attendee's markup;
 * - the downloads dialog says the delete date (§63.8, "every download page");
 * - the host can EXTEND a finished Huddle's delete date (§63.8), and every panel shows it;
 * - Reopen says what it does first; asked to tell the invitees with no mail set up, it
 *   hands back the invitation text, carrying the join code — never "sent";
 * - ⚠⚠ reopened: round 2, the attendee's canvas writable again LIVE, and round 1's frozen
 *   markups still served exactly as they were.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { open, PAGE } from "./drive.mjs";
import { bootHuddleServer, openCollabPanel, post } from "./huddleServer.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ok = [], bad = [];
const check = (c, msg, detail = "") => { (c ? ok : bad).push(msg); console.log(`${c ? "✔" : "✖"} ${msg}${detail ? `\n      ${detail}` : ""}`); };
const tid = (p, n) => p.locator(`[data-testid="${n}"]`).first();
const until = (p, fn, arg, ms = 15000) => p.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const text = async (p, n) => ((await tid(p, n).count()) ? ((await tid(p, n).textContent())?.trim() ?? "") : "");
const PAYLOAD = "amalgative-markups.json";

/**
 * ⚠⚠ Whether a PDF carries the editable markup payload — PARSED, not grepped. pdf-lib
 * writes object streams, so the attachment's name is compressed and a byte search for it
 * finds nothing either way: "no payload" would pass vacuously on every PDF. Walks the
 * EmbeddedFiles name tree, Kids included.
 */
async function hasPayload(bytes) {
  const { PDFDocument, PDFName, PDFDict, PDFArray, PDFString, PDFHexString } = await import("pdf-lib");
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const names = doc.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  const root = names?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  const found = [];
  const walk = (node) => {
    if (!node) return;
    const list = node.lookupMaybe(PDFName.of("Names"), PDFArray);
    for (let i = 0; list && i < list.size(); i += 2) {
      const n = list.lookup(i);
      if (n instanceof PDFString || n instanceof PDFHexString) found.push(n.decodeText());
    }
    const kids = node.lookupMaybe(PDFName.of("Kids"), PDFArray);
    for (let i = 0; kids && i < kids.size(); i++) walk(kids.lookup(i, PDFDict));
  };
  walk(root);
  return found.includes(PAYLOAD);
}

/** Click a download button and return the file the BROWSER received. */
async function download(page, what) {
  const got = page.waitForEvent("download", { timeout: 60_000 });
  await page.locator(`[data-testid="huddle-dl"][data-what="${what}"]`).click();
  const d = await got;
  const path = await d.path();
  return { name: d.suggestedFilename(), bytes: readFileSync(path) };
}

const server = await bootHuddleServer();
let A, B;
try {
  const pdf = readFileSync(join(ROOT, "fixtures", "sample.pdf"));
  const h = await post(`${server.http}/huddles`, { title: "Reopen probe", identity: "ann@firm.example", mode: "open", openRole: "markup" }, { authorization: `Bearer ${server.admin}` });
  const hostT = (await post(`${server.http}/huddles/join`, { code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey })).body.ticket;
  const base = `${server.http}/huddles/${h.body.huddleId}`;
  await fetch(`${base}/documents/A-101?name=A-101.pdf`, { method: "PUT", headers: { authorization: `Bearer ${hostT}` }, body: pdf });
  await post(`${base}/invites`, { email: "cy@firm.example", role: "view" }, { authorization: `Bearer ${hostT}` });

  A = await open();
  await A.page.evaluate(({ entry }) => {
    const s = JSON.parse(localStorage.getItem("amalgative-settings") ?? "{}");
    s.collab = { ...(s.collab ?? {}), huddles: [entry] };
    localStorage.setItem("amalgative-settings", JSON.stringify(s));
  }, { entry: { huddleId: h.body.huddleId, server: server.http, title: "Reopen probe", code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey, deviceToken: "", role: "host", state: "open", lastJoinedAt: Date.now() } });
  await A.page.reload();
  await A.page.waitForTimeout(1500);
  await openCollabPanel(A.page);
  await A.page.locator('[data-testid="huddle-mine-row"] .pnl-linkbtn').first().click();
  await tid(A.page, "huddle-join-go").click();
  await until(A.page, () => /you: Host/.test(document.querySelector('[data-testid="huddle-state"]')?.textContent ?? ""));

  B = await open();
  await openCollabPanel(B.page);
  await tid(B.page, "huddle-open-join").click();
  await tid(B.page, "huddle-join-server").fill(server.http);
  await tid(B.page, "huddle-join-code").fill(h.body.code);
  await tid(B.page, "huddle-join-identity").fill("bo@firm.example");
  await tid(B.page, "huddle-join-go").click();
  await until(B.page, () => !!document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"]'));
  await B.page.locator('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-open"]').click();
  await until(B.page, () => /^open/.test(document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-note"]')?.textContent ?? ""), null, 20000);
  await B.page.waitForTimeout(800);
  await B.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ });
  await B.dragCanonical(100, 150, 220, 260, { size: PAGE });
  await B.page.waitForTimeout(1200);

  /* The host finishes WITHOUT flattened copies. */
  await tid(A.page, "huddle-finish-open").click();
  await tid(A.page, "huddle-finish-days").fill("7");
  await tid(A.page, "huddle-finish-go").click();
  await until(A.page, () => !!document.querySelector('[data-testid="huddle-finish-done"]'), null, 60000);
  await tid(A.page, "huddle-finish-close").click().catch(() => {});
  await until(B.page, () => !!document.querySelector('[data-testid="huddle-downloads-open"]'));

  /* ── the attendee's downloads ── */
  await tid(B.page, "huddle-downloads-open").click();
  await tid(B.page, "huddle-downloads").waitFor({ state: "visible", timeout: 5000 });
  const date = await text(B.page, "huddle-dl-date");
  check(/Downloads stop working on \d{1,2} [A-Z][a-z]+/.test(date), "D1. the downloads dialog says the delete date", date);

  const flat = await download(B.page, "A-101:flattened");
  const flatHas = await hasPayload(flat.bytes);
  const ann = await download(B.page, "A-101:annotated");
  const annHas = await hasPayload(ann.bytes);
  /* ⚠ D3 first in meaning: it is the control that proves `hasPayload` can SEE a payload,
     without which D2's "none left" would be vacuous. */
  check(ann.name === "A-101.pdf" && annHas, "D3. the editable form carries the markup payload (and so the check can see one)", `${ann.name}, ${ann.bytes.length} bytes`);
  check(flat.name === "A-101 (flattened).pdf" && flat.bytes.toString("latin1").startsWith("%PDF") && annHas && !flatHas,
    "⚠ D2. an ATTENDEE gets the FLATTENED form the host never made — a PDF with no editable payload left", `${flat.name}, ${flat.bytes.length} bytes, payload present: ${flatHas}`);
  const csv = (await download(B.page, "report:csv")).bytes.toString("utf8");
  check(/bo@firm\.example/.test(csv) && /A-101/.test(csv), "D4. the report lists the attendee's markup, with its author and document", csv.split("\n").slice(0, 2).join(" | "));
  await tid(B.page, "huddle-dl-close").click();

  /* ── §63.8: "the host can extend it while it is finished" ── */
  const stateBefore = (await A.page.locator('[data-testid="huddle-state"]').first().textContent())?.trim() ?? "";
  await tid(A.page, "huddle-retention-open").click();
  await tid(A.page, "huddle-retention-days").fill("60");
  await tid(A.page, "huddle-retention-save").click();
  const moved = await until(A.page, (was) => {
    const now = document.querySelector('[data-testid="huddle-state"]')?.textContent ?? "";
    return /downloads until/.test(now) && now !== was;
  }, stateBefore);
  const stateAfter = await text(A.page, "huddle-state");
  const B0 = await until(B.page, (was) => (document.querySelector('[data-testid="huddle-state"]')?.textContent ?? "") !== was && /downloads until/.test(document.querySelector('[data-testid="huddle-state"]')?.textContent ?? ""), stateBefore.replace(/you: Host/, "you: Markup"));
  check(moved && B0, "R0. the host EXTENDS a finished Huddle's delete date — and the new date is what everyone's panel says", `${stateBefore} → ${stateAfter}`);

  /* ── the host reopens, asking to tell the invitees — no mail on this server ── */
  await tid(A.page, "huddle-reopen").click();
  await tid(A.page, "huddle-reopen-dialog").waitFor({ state: "visible", timeout: 5000 });
  const explain = await text(A.page, "huddle-reopen-explain");
  check(/Round 1's archive and downloads stay/.test(explain) && /delete date is cleared/.test(explain), "R1. Reopen says what it does before it does it", explain);
  await A.page.locator('[data-testid="huddle-reopen-dialog"] [role="switch"]').first().click();
  await tid(A.page, "huddle-reopen-go").click();
  await until(A.page, () => !!document.querySelector('[data-testid="huddle-reopen-unsent"]'));
  const unsent = await text(A.page, "huddle-reopen-unsent");
  check(/cy@firm\.example/.test(unsent) && unsent.includes(h.body.code), "⚠ R2. with no mail, the invitee's reopen notice comes back as TEXT to send — carrying the join code", unsent.slice(0, 160));
  await tid(A.page, "huddle-reopen-done").click();

  const round2 = await until(A.page, () => /round 2/.test(document.querySelector('[data-testid="huddle-state"]')?.textContent ?? ""));
  check(round2 && !/downloads until/.test(await text(A.page, "huddle-state")), "R3. the Huddle is open again, in round 2, with no delete date", await text(A.page, "huddle-state"));
  const writable = await until(B.page, () => !document.querySelector('[data-testid="huddle-readonly"]'));
  check(writable, "⚠⚠ R4. the attendee's canvas is writable again, LIVE — the read-only banner is gone");

  const r1 = await fetch(`${base}/documents/A-101/final?round=1`, { headers: { authorization: `Bearer ${hostT}` } }).then((r) => r.json()).catch(() => null);
  const rects = (r1?.markups?.["A-101"] ?? []).filter((m) => m.type === "rectangle").length;
  check(rects === 1, "⚠⚠ R5. round 1's frozen markups are still served, exactly as they were", `rectangles in round 1: ${rects}`);
} catch (e) {
  check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await A?.browser?.close().catch(() => {});
  await B?.browser?.close().catch(() => {});
  await server.stop();
}
console.log(`\n${ok.length}/${ok.length + bad.length} passed`);
process.exit(bad.length ? 1 : 0);
