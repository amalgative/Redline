/**
 * PROBE — the Huddles panel and its document manager (`spec.md` §63.5, `docs/COLLAB_PLAN.md` §3),
 * with TWO browsers.
 *
 * What it must prove, not "it rendered":
 * - both people see the same document list, in the same order;
 * - an attendee can OPEN a Huddle document (fetched, opened locally, room bound);
 * - the host's reorder and status change REACH THE OTHER CLIENT, live;
 * - ⚠ Removed hides a document from a Markup attendee and is REVERSIBLE — set back to Open,
 *   it returns (§63.5: "nothing a person drew is thrown away by a list change");
 * - ⚠ the document manager is not offered to a Markup attendee at all.
 *
 * The Huddle is SET UP over HTTP (two documents, which the Start dialog cannot make from
 * one open sample), and the host's browser is handed its My Huddles entry — the host key
 * included — through the same settings the app persists. Everything under test is then
 * driven with the mouse.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { open } from "./drive.mjs";
import { bootHuddleServer, openCollabPanel, post } from "./huddleServer.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ok = [], bad = [];
const check = (c, msg, detail = "") => { (c ? ok : bad).push(msg); console.log(`${c ? "✔" : "✖"} ${msg}${detail ? `\n      ${detail}` : ""}`); };
const tid = (p, n) => p.locator(`[data-testid="${n}"]`).first();
const docOrder = (p) => p.evaluate(() => [...document.querySelectorAll('[data-testid="huddle-doc-row"]')].map((e) => e.getAttribute("data-doc")));
const statusOf = (p, doc) => p.evaluate((d) => document.querySelector(`[data-testid="huddle-doc-row"][data-doc="${d}"]`)?.getAttribute("data-status") ?? null, doc);
const until = (p, fn, arg, ms = 10000) => p.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);

const server = await bootHuddleServer();
let A, B;
try {
  const pdf = readFileSync(join(ROOT, "fixtures", "sample.pdf"));
  const h = await post(`${server.http}/huddles`, { title: "Coordination", identity: "ann@firm.example", mode: "open", openRole: "markup" }, { authorization: `Bearer ${server.admin}` });
  const host = await post(`${server.http}/huddles/join`, { code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey });
  for (const id of ["A-101", "A-102"]) {
    const r = await fetch(`${server.http}/huddles/${h.body.huddleId}/documents/${id}?name=${id}.pdf`, { method: "PUT", headers: { authorization: `Bearer ${host.body.ticket}` }, body: pdf });
    if (r.status !== 201) throw new Error(`setup upload ${id}: ${r.status}`);
  }

  /* The host's browser: its My Huddles entry, as the app itself would have saved it. */
  A = await open();
  await A.page.evaluate(({ entry }) => {
    const s = JSON.parse(localStorage.getItem("amalgative-settings") ?? "{}");
    s.collab = { ...(s.collab ?? {}), huddles: [entry, ...((s.collab ?? {}).huddles ?? [])] };
    localStorage.setItem("amalgative-settings", JSON.stringify(s));
  }, { entry: { huddleId: h.body.huddleId, server: server.http, title: "Coordination", code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey, deviceToken: "", role: "host", state: "open", lastJoinedAt: Date.now() } });
  await A.page.reload();
  await A.page.waitForTimeout(1500);
  await openCollabPanel(A.page);
  await A.page.locator('[data-testid="huddle-mine-row"] .pnl-linkbtn').first().click();
  await tid(A.page, "huddle-join-go").click();
  const aIn = await until(A.page, () => /\bHost\b/.test(document.querySelector('[data-testid="huddle-state"]')?.textContent ?? ""));
  check(aIn, "P0. the host rejoins from My Huddles, as host");

  B = await open();
  await openCollabPanel(B.page);
  await tid(B.page, "huddle-open-join").click();
  await tid(B.page, "huddle-join-server").fill(server.http);
  await tid(B.page, "huddle-join-code").fill(h.body.code);
  await tid(B.page, "huddle-join-identity").fill("bo@firm.example");
  await tid(B.page, "huddle-join-go").click();
  const bIn = await until(B.page, () => /\bMarkup\b/.test(document.querySelector('[data-testid="huddle-state"]')?.textContent ?? ""));
  check(bIn, "P0b. a second person joins by code, as Markup");

  await until(B.page, () => document.querySelectorAll('[data-testid="huddle-doc-row"]').length === 2);
  const aOrder = await docOrder(A.page), bOrder = await docOrder(B.page);
  check(aOrder.length === 2 && JSON.stringify(aOrder) === JSON.stringify(bOrder), "P1. both see the same two documents, in the same order", `A ${JSON.stringify(aOrder)} B ${JSON.stringify(bOrder)}`);
  check((await B.page.locator('[data-testid="huddle-doc-row"] [role="combobox"]').count()) === 0 && (await B.page.locator('[data-testid="huddle-doc-actions"]').count()) === 0,
    "⚠ P2. the document manager is NOT offered to a Markup attendee");

  /*
   * §63.5 — "a document the user already has … with the same content is used as-is rather
   * than re-downloaded." ⚠ B ALREADY HAS IT: the harness opens `sample.pdf` in every browser,
   * and both Huddle documents were uploaded from those same bytes. So B's open must be
   * answered 304 by the server and download nothing. Every answer to the PDF request is
   * recorded here, off the network, not read back from the app.
   */
  const pdfAnswers = [];
  B.page.on("response", (r) => { if (/\/documents\/A-101\/pdf/.test(r.url())) pdfAnswers.push(r.status()); });

  /* B opens a document: fetched, opened locally, its room bound. */
  const docsBefore = await B.page.evaluate(() => document.querySelectorAll('[data-testid="huddle-doc-row"]').length);
  await B.page.locator('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-open"]').click();
  const opened = await until(B.page, () => /^open/.test(document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-note"]')?.textContent ?? ""), null, 20000);
  check(opened && docsBefore === 2, "P3. an attendee OPENS a Huddle document — fetched, opened, its room joined",
    await B.page.locator('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-note"]').textContent().catch(() => ""));

  const openNote = (await B.page.locator('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-note"]').textContent().catch(() => "")) ?? "";
  check(pdfAnswers.length === 1 && pdfAnswers[0] === 304,
    "⛔⛔ P3a. …and it was NOT downloaded: the server answered 304 to the copy B already had open", JSON.stringify(pdfAnswers));
  check(/your open copy, not downloaded/.test(openNote), "P3b. …and the row SAYS so, with why", openNote);

  /* The host reorders: A-101 down. */
  await A.page.locator('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-actions"]').click();
  await A.page.locator('[role="menu"].context-menu [role="menuitem"]', { hasText: /^Move down$/ }).first().click();
  const reordered = await until(B.page, () => [...document.querySelectorAll('[data-testid="huddle-doc-row"]')].map((e) => e.getAttribute("data-doc")).join() === "A-102,A-101");
  check(reordered, "⚠⚠ P4. the host's REORDER reaches the other client, live", JSON.stringify(await docOrder(B.page)));

  const setStatus = async (doc, label) => {
    await A.page.locator(`[data-testid="huddle-doc-row"][data-doc="${doc}"] [role="combobox"]`).click();
    await A.page.locator('[role="option"]').filter({ hasText: label }).first().click();
  };
  await setStatus("A-102", "Locked");
  check(await until(B.page, () => document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-102"]')?.getAttribute("data-status") === "locked"),
    "⚠⚠ P5. a status change (Locked) reaches the other client", String(await statusOf(B.page, "A-102")));

  await setStatus("A-101", "Removed");
  const hidden = await until(B.page, () => !document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"]'));
  check(hidden, "P6. Removed takes the document out of a Markup attendee's list");
  const hostSees = await until(A.page, () => document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"]')?.getAttribute("data-status") === "removed");
  check(hostSees && (await tid(A.page, "huddle-removed-note").count()) === 1,
    "P7. …while the host still sees it, marked removed, with the note that it is reversible", String(await statusOf(A.page, "A-101")));

  await setStatus("A-101", "Open for markup");
  const back = await until(B.page, () => document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"]')?.getAttribute("data-status") === "open");
  check(back, "⚠⚠ P8. Removed is REVERSIBLE — set back to Open, it returns for the attendee");

  /* §63.5 "the host" in My Huddles. ⚠ My Huddles is shown only when NOT in a Huddle, so
     each person LEAVES first — which is also the state the row exists for.
     ⚠ B's entry was written by B's own JOIN — nothing here hands B an entry — so the name in
     it came over the wire (servers 1.2.0's `host`). */
  const mineWhere = (p) => p.evaluate(() => {
    const el = document.querySelector('[data-testid="huddle-mine-row"] [data-testid="huddle-mine-where"]');
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { text: el.textContent ?? "", shown: b.width > 0 && b.height > 0 && getComputedStyle(el).visibility === "visible" };
  });
  const leave = async (p) => {
    await tid(p, "huddle-leave").click();
    return until(p, () => !!document.querySelector('[data-testid="huddle-mine-row"]'));
  };
  check(await leave(B.page), "P9. the attendee leaves, and My Huddles is back on screen");
  const bMine = await mineWhere(B.page);
  check(!!bMine?.shown && /(^| · )host: ann@firm\.example( · |$)/.test(bMine.text),
    "⛔⛔ P9a. the attendee's My Huddles row names THE HOST — learned from the join, not handed to it", JSON.stringify(bMine));
  check(!!bMine && / · Markup · /.test(bMine.text) && / · on /.test(bMine.text),
    "P9b. …beside the state, the role and the server, which it already showed", bMine?.text ?? "");
  const stored = await B.page.evaluate(async (id) => {
    const { useSettingsStore } = await import("/src/state/settingsStore.ts");
    return useSettingsStore.getState().settings.collab.huddles.find((x) => x.huddleId === id)?.host ?? null;
  }, h.body.huddleId);
  check(stored === "ann@firm.example", "P9c. …and it is in the remembered entry, not only on screen", String(stored));
  check(await leave(A.page), "P10. the host leaves too");
  const aMine = await mineWhere(A.page);
  check(!!aMine?.shown && / · Host · on /.test(aMine.text) && !/host: /.test(aMine.text) && !/you host/.test(aMine.text),
    "⚠ P10a. the host's own row says Host ONCE — no name, and not the same fact twice", JSON.stringify(aMine));
} catch (e) {
  check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await A?.browser?.close().catch(() => {});
  await B?.browser?.close().catch(() => {});
  await server.stop();
}
console.log(`\n${ok.length}/${ok.length + bad.length} passed`);
process.exit(bad.length ? 1 : 0);
