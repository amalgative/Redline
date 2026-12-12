/**
 * PROBE — §63.10's OFFER on the document itself (`docs/COLLAB_PLAN.md` H1.8): *"The offer
 * appears where the copy is: on the open document, and again the next time it is opened.
 * The match is by content."* Three browsers: host A; attendee B, there when it finishes;
 * attendee C, who LEFT before it finished.
 *
 * What it must prove, not "it rendered":
 * - a copy opened AFTER the Huddle finished carries the offer, naming the Huddle and round —
 *   and the Huddle's own bound copy does not;
 * - the offer opens the carry-back into THAT copy, and bringing it in adds the markup;
 * - ⚠ it comes back the next time a copy is opened (a new copy, here);
 * - ⚠⚠ owner, 2026-09-23 — C, who left early, gets NO offer while "Enable collaboration"
 *   is off (nothing dials out), and DOES once it is on (the background ask finds it
 *   finished); "Not now" takes it away.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { open, PAGE } from "./drive.mjs";
import { bootHuddleServer, openCollabPanel, post } from "./huddleServer.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FIXTURES = process.env.AMED_FIXTURES || join(ROOT, "fixtures");
const ok = [], bad = [];
const check = (c, msg, detail = "") => { (c ? ok : bad).push(msg); console.log(`${c ? "✔" : "✖"} ${msg}${detail ? `\n      ${detail}` : ""}`); };
const tid = (p, n) => p.locator(`[data-testid="${n}"]`).first();
const until = (p, fn, arg, ms = 15000) => p.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const text = async (p, n) => ((await tid(p, n).count()) ? ((await tid(p, n).textContent())?.trim() ?? "") : "");
const offerShown = (p) => until(p, () => !!document.querySelector('[data-testid="carry-offer"]'), null, 12000);

/** File ▸ Open another copy of sample.pdf — the route a person uses. */
async function openCopy(page) {
  const chooser = page.waitForEvent("filechooser", { timeout: 60_000 });
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.locator("button").filter({ hasText: /^Open…/ }).first().click();
  await (await chooser).setFiles(`${FIXTURES}/sample.pdf`);
  await page.waitForTimeout(4000);
}

async function joinAndOpen(d, server, code, who) {
  await openCollabPanel(d.page);
  await tid(d.page, "huddle-open-join").click();
  await tid(d.page, "huddle-join-server").fill(server);
  await tid(d.page, "huddle-join-code").fill(code);
  await tid(d.page, "huddle-join-identity").fill(who);
  await tid(d.page, "huddle-join-go").click();
  await until(d.page, () => !!document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"]'));
  await d.page.locator('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-open"]').click();
  await until(d.page, () => /^open/.test(document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-note"]')?.textContent ?? ""), null, 20000);
  await d.page.waitForTimeout(800);
}

const server = await bootHuddleServer();
let A, B, C;
try {
  const pdf = readFileSync(join(FIXTURES, "sample.pdf"));
  const h = await post(`${server.http}/huddles`, { title: "Offer probe", identity: "ann@firm.example", mode: "open", openRole: "markup" }, { authorization: `Bearer ${server.admin}` });
  const hostT = (await post(`${server.http}/huddles/join`, { code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey })).body.ticket;
  await fetch(`${server.http}/huddles/${h.body.huddleId}/documents/A-101?name=A-101.pdf`, { method: "PUT", headers: { authorization: `Bearer ${hostT}` }, body: pdf });

  A = await open();
  await A.page.evaluate(({ entry }) => {
    const s = JSON.parse(localStorage.getItem("amalgative-settings") ?? "{}");
    s.collab = { ...(s.collab ?? {}), huddles: [entry] };
    localStorage.setItem("amalgative-settings", JSON.stringify(s));
  }, { entry: { huddleId: h.body.huddleId, server: server.http, title: "Offer probe", code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey, deviceToken: "", role: "host", state: "open", lastJoinedAt: Date.now() } });
  await A.page.reload();
  await A.page.waitForTimeout(1500);
  await openCollabPanel(A.page);
  await A.page.locator('[data-testid="huddle-mine-row"] .pnl-linkbtn').first().click();
  await tid(A.page, "huddle-join-go").click();
  await until(A.page, () => /you: Host/.test(document.querySelector('[data-testid="huddle-state"]')?.textContent ?? ""));

  /* B marks up and stays; C looks and LEAVES before the finish. */
  B = await open();
  await joinAndOpen(B, server.http, h.body.code, "bo@firm.example");
  await B.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ });
  await B.dragCanonical(100, 150, 220, 260, { size: PAGE });
  await B.page.waitForTimeout(1200);
  C = await open();
  await joinAndOpen(C, server.http, h.body.code, "cy@firm.example");
  await tid(C.page, "huddle-leave").click();
  await C.page.waitForTimeout(800);

  await tid(A.page, "huddle-finish-open").click();
  await tid(A.page, "huddle-finish-days").fill("7");
  await tid(A.page, "huddle-finish-go").click();
  await until(A.page, () => !!document.querySelector('[data-testid="huddle-finish-done"]'), null, 60000);
  await until(B.page, () => !!document.querySelector('[data-testid="huddle-doc-carry"]'));

  /* ── B: a copy opened after the finish ── */
  const hadBefore = await B.page.locator('[data-testid="carry-offer"]').count();
  await openCopy(B.page);
  const shown = await offerShown(B.page);
  const bar = await text(B.page, "carry-offer");
  check(hadBefore === 0 && shown && /Offer probe/.test(bar) && /round 1/.test(bar),
    "O1. a copy opened after the Huddle finished carries the offer — naming the Huddle and the round", bar);
  await B.page.locator(".dv-tab").filter({ hasText: "A-101" }).first().click();
  await B.page.waitForTimeout(800);
  check((await B.page.locator('[data-testid="carry-offer"]').count()) === 0, "O2. the Huddle's OWN bound copy is not offered its own markups");
  await B.page.locator(".dv-tab.dv-inactive-tab").filter({ hasText: "sample" }).last().click();
  await offerShown(B.page);

  const before = await B.countRows();
  await tid(B.page, "carry-offer-go").click();
  await until(B.page, () => !!document.querySelector('[data-testid="huddle-carry-plan"]'), null, 20000);
  const summary = await text(B.page, "huddle-carry-summary");
  await tid(B.page, "huddle-carry-go").click();
  await until(B.page, () => /Brought in 1 markup/.test(document.querySelector('[data-testid="huddle-carry-message"]')?.textContent ?? ""));
  await tid(B.page, "huddle-carry-close").click();
  await B.page.waitForTimeout(600);
  const after = await B.countRows();
  check(/1 to add/.test(summary) && after === before + 1 && (await B.page.locator('[data-testid="carry-offer"]').count()) === 0,
    "O3. the offer opens the carry-back into THAT copy; bringing it in adds the markup, and the offer goes", `${summary} · rows ${before} → ${after}`);

  await openCopy(B.page);
  check(await offerShown(B.page), "⚠ O4. …and it comes back the next time a copy is opened");

  /* ── C, who left before the finish ── */
  await openCopy(C.page);
  await C.page.waitForTimeout(3000);
  check((await C.page.locator('[data-testid="carry-offer"]').count()) === 0,
    "⚠⚠ O5. with \"Enable collaboration\" OFF, C — who left early — gets no offer: nothing dialled out");
  /* ⚠ The menu item TOGGLES the panel, and C's is still open from the join. */
  if (!(await C.page.locator('[data-testid="collab-enabled"]').first().isVisible().catch(() => false))) await openCollabPanel(C.page);
  /* H1.9: the switch is a Toggle, labelled for its one job. */
  await C.page.locator('[data-testid="collab-enabled"] [role="switch"]').click();
  check((await C.page.locator('[data-testid="collab-enabled"] [role="switch"]').getAttribute("aria-checked")) === "true" && /Check my Huddles in the background/.test(await text(C.page, "collab-enabled")),
    "O5b. the switch is labelled for what it does — checking your Huddles in the background — and is now on");
  await C.page.waitForTimeout(500);
  await openCopy(C.page);
  const cShown = await offerShown(C.page);
  check(cShown && /Offer probe/.test(await text(C.page, "carry-offer")), "⚠⚠ O6. switched ON, the background ask finds it FINISHED — and C's copy carries the offer", await text(C.page, "carry-offer"));
  await tid(C.page, "carry-offer-dismiss").click();
  await C.page.waitForTimeout(400);
  check((await C.page.locator('[data-testid="carry-offer"]').count()) === 0, "O7. \"Not now\" takes it away");

  /* ⚠ O2 above cannot fail on its own: B's Huddle copy was opened while the Huddle was OPEN,
     so no offer was ever computed for it. Opening the Huddle's copy AFTER the finish is the
     case the bound-copy filter exists for — measured: with the filter removed, O2 still
     passed. */
  await C.page.locator('[data-testid="huddle-mine-row"] .pnl-linkbtn').first().click();
  await tid(C.page, "huddle-join-go").click();
  await until(C.page, () => !!document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"]'));
  await C.page.locator('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-open"]').click();
  await until(C.page, () => /^open/.test(document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-note"]')?.textContent ?? ""), null, 20000);
  await C.page.waitForTimeout(3000);
  const activeTab = await C.page.locator(".dv-tab.dv-active-tab").filter({ hasText: /\.pdf/ }).first().textContent().catch(() => "");
  check(/A-101/.test(activeTab ?? "") && (await C.page.locator('[data-testid="carry-offer"]').count()) === 0,
    "⚠ O8. the Huddle's own copy, opened AFTER the finish, is not offered its own markups", `active: ${activeTab}`);
} catch (e) {
  check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  for (const d of [A, B, C]) await d?.browser?.close().catch(() => {});
  await server.stop();
}
console.log(`\n${ok.length}/${ok.length + bad.length} passed`);
process.exit(bad.length ? 1 : 0);
