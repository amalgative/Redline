/**
 * PROBE — carrying a finished Huddle's markups back into your own copy (`spec.md`
 * §63.10; `docs/COLLAB_PLAN.md` H1.8), two browsers: the host (A) finishes, the
 * attendee (B) carries back into the copy they already had open.
 *
 * What it must prove, not "it rendered":
 * - the copy is found by CONTENT — B's own `sample.pdf`, never the Huddle's bound copy;
 * - the plan is shown BEFORE anything changes, and says there is no record (a copy that
 *   was never uploaded: every difference listed, not decided);
 * - Bring in ADDS the Huddle's markups and KEEPS the copy's own;
 * - ⚠⚠⚠ ONE ⌘Z reverses the whole import — and the copy's own markup survives it;
 * - ⚠⚠ a markup changed LOCALLY is not overwritten: it is listed under "Not brought in",
 *   stays listed after another Bring in, and one click takes the Huddle's — which is
 *   itself undoable.
 * ⚠ What it CANNOT see: the base record in the sidecar. The harness opens documents
 * from bytes, with no sidecar (`engine/documents/forgetDocument.ts` has the
 * measurement); `ui/huddles/carryBackRun.test.ts` proves that half.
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

const server = await bootHuddleServer();
let A, B;
try {
  const pdf = readFileSync(join(ROOT, "fixtures", "sample.pdf"));
  const h = await post(`${server.http}/huddles`, { title: "Carry probe", identity: "ann@firm.example", mode: "open", openRole: "markup" }, { authorization: `Bearer ${server.admin}` });
  const hostT = (await post(`${server.http}/huddles/join`, { code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey })).body.ticket;
  await fetch(`${server.http}/huddles/${h.body.huddleId}/documents/A-101?name=A-101.pdf`, { method: "PUT", headers: { authorization: `Bearer ${hostT}` }, body: pdf });

  /* The host, from its My Huddles entry. */
  A = await open();
  await A.page.evaluate(({ entry }) => {
    const s = JSON.parse(localStorage.getItem("amalgative-settings") ?? "{}");
    s.collab = { ...(s.collab ?? {}), huddles: [entry] };
    localStorage.setItem("amalgative-settings", JSON.stringify(s));
  }, { entry: { huddleId: h.body.huddleId, server: server.http, title: "Carry probe", code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey, deviceToken: "", role: "host", state: "open", lastJoinedAt: Date.now() } });
  await A.page.reload();
  await A.page.waitForTimeout(1500);
  await openCollabPanel(A.page);
  await A.page.locator('[data-testid="huddle-mine-row"] .pnl-linkbtn').first().click();
  await tid(A.page, "huddle-join-go").click();
  await until(A.page, () => /you: Host/.test(document.querySelector('[data-testid="huddle-state"]')?.textContent ?? ""));

  /* B's OWN copy — the harness's sample.pdf — with one markup of B's own. */
  B = await open();
  /* ⚠ The Markups List counts the ACTIVE document, so every count first makes B's own copy
     active — and CHECKS it is (`dv-active-tab`, not /active/: `dv-inactive-tab` matches too). */
  const ownTab = async () => {
    await B.page.locator(".dv-tab").filter({ hasText: "sample.pdf" }).first().click();
    await B.page.waitForTimeout(800);
    return await B.page.locator(".dv-tab").filter({ hasText: "sample.pdf" }).first().evaluate((e) => e.classList.contains("dv-active-tab"));
  };
  await B.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ });
  await B.dragCanonical(300, 500, 380, 560, { size: PAGE });
  await B.page.waitForTimeout(600);
  const ownBefore = await B.countRows();

  /* B joins, opens the Huddle's A-101, draws two. */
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
  /* ⚠ Re-armed for each: a drawing tool may hand back to Select after one shape. */
  await B.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ });
  await B.dragCanonical(100, 150, 220, 260, { size: PAGE });
  await B.page.waitForTimeout(500);
  await B.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ });
  await B.dragCanonical(300, 150, 400, 260, { size: PAGE });
  await B.page.waitForTimeout(1200);

  /* The host finishes. */
  await tid(A.page, "huddle-finish-open").click();
  await tid(A.page, "huddle-finish-days").fill("7");
  await tid(A.page, "huddle-finish-go").click();
  await until(A.page, () => !!document.querySelector('[data-testid="huddle-finish-done"]'), null, 60000);
  await until(B.page, () => !!document.querySelector('[data-testid="huddle-doc-carry"]'), null, 15000);

  const openCarry = async () => {
    await B.page.locator('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-carry"]').click();
    if (!(await until(B.page, () => !!document.querySelector('[data-testid="huddle-carry-plan"]'), null, 20000))) {
      console.log(`      (the dialog says: ${(await text(B.page, "huddle-carry")).slice(0, 300)})`);
    }
  };
  const closeCarry = async () => { await tid(B.page, "huddle-carry-close").click(); await B.page.waitForTimeout(300); };

  await openCarry();
  const into = await text(B.page, "huddle-carry-into");
  check(/sample\.pdf/.test(into) && !/A-101/.test(into), "C1. the copy is found by CONTENT — B's own sample.pdf, not the Huddle's bound A-101", into);
  const planEl = B.page.locator('[data-testid="huddle-carry-plan"]');
  check((await planEl.getAttribute("data-baseline")) === "none" && /no record/.test(await text(B.page, "huddle-carry-baseline")) && /2 to add/.test(await text(B.page, "huddle-carry-summary")),
    "C2. the plan is shown first: 2 to add, and it says this copy has no record", `${await text(B.page, "huddle-carry-summary")} | ${await text(B.page, "huddle-carry-baseline")}`);

  /* ⚠⚠ The FROZEN Huddle copy is the focused tab here — the case the read-only guard once
     refused while the dialog reported success. Asserted, so the regression stays reachable. */
  const focused = await B.page.locator(".dv-tab.dv-active-tab").filter({ hasText: /\.pdf/ }).first().textContent().catch(() => "");
  check(/A-101/.test(focused ?? ""), "C2b. (precondition) the frozen Huddle copy is the focused tab when Bring in is pressed", focused ?? "");
  await tid(B.page, "huddle-carry-go").click();
  await until(B.page, () => /Brought in 2 markups from Huddle 'Carry probe'/.test(document.querySelector('[data-testid="huddle-carry-message"]')?.textContent ?? ""));
  const label = await text(B.page, "huddle-carry-message");
  await closeCarry();
  const active = await ownTab();
  let afterIn = await B.countRows();
  for (let i = 0; i < 10 && afterIn !== 3; i++) { await B.page.waitForTimeout(500); afterIn = await B.countRows(); }
  check(active && ownBefore === 1 && afterIn === 3 && /Brought in 2 markups/.test(label),
    "C3. Bring in ADDS the Huddle's two and KEEPS the copy's own — one History row, named for the Huddle", `own copy active: ${active} · before: ${ownBefore}, after: ${afterIn} · ${label}`);

  /* ⚠⚠⚠ One ⌘Z. */
  await B.arm("Select", { group: /^Tools|^Select|^Measure/ });
  await B.clickCanonical(560, 740, { size: PAGE });
  await B.page.keyboard.press(`${B.accel}+z`);
  await B.page.waitForTimeout(600);
  const afterUndo = await B.countRows();
  check(afterIn === 3 && afterUndo === 1, "⚠⚠⚠ C4. ONE ⌘Z reverses the whole import — and the copy's own markup survives it", `rows: ${afterIn} → ⌘Z → ${afterUndo}`);
  /* …and after the ⌘Z the Huddle's two are offered again — bring them back in. */
  await openCarry();
  const reoffered = await text(B.page, "huddle-carry-summary");
  await tid(B.page, "huddle-carry-go").click();
  await B.page.waitForTimeout(800);
  await closeCarry();
  await ownTab();
  check(/2 to add/.test(reoffered) && (await B.countRows()) === 3, "C4b. …and after it, the same two are offered again, and come back", reoffered);

  /* ⚠⚠ Change one brought-in markup LOCALLY (drag it by its left edge), then carry back again. */
  await B.arm("Select", { group: /^Tools|^Select|^Measure/ });
  await B.dragCanonical(100, 200, 130, 230, { size: PAGE });
  await B.page.waitForTimeout(600);
  await openCarry();
  const conflicts = await B.page.locator('[data-testid="huddle-carry-conflict"]').count();
  check(conflicts === 1, "⚠⚠ C5. a markup changed LOCALLY is listed under \"Not brought in\" — the copy's version is kept", `conflicts: ${conflicts} · ${await text(B.page, "huddle-carry-summary")}`);
  await tid(B.page, "huddle-carry-go").click();
  await B.page.waitForTimeout(800);
  check((await B.page.locator('[data-testid="huddle-carry-conflict"]').count()) === 1, "⚠⚠ C6. …and another Bring in does NOT overwrite it — still listed", await text(B.page, "huddle-carry-message"));

  await tid(B.page, "huddle-carry-take").click();
  await until(B.page, () => document.querySelectorAll('[data-testid="huddle-carry-conflict"]').length === 0);
  check((await B.page.locator('[data-testid="huddle-carry-conflict"]').count()) === 0 && /^Took 1 markup/.test(await text(B.page, "huddle-carry-message")),
    "C7. one click takes the Huddle's version", await text(B.page, "huddle-carry-message"));
  await closeCarry();
  await ownTab();
  await B.arm("Select", { group: /^Tools|^Select|^Measure/ });
  await B.clickCanonical(560, 740, { size: PAGE });
  await B.page.keyboard.press(`${B.accel}+z`);
  await B.page.waitForTimeout(600);
  await openCarry();
  check((await B.page.locator('[data-testid="huddle-carry-conflict"]').count()) === 1, "C8. …and taking it is undoable: after ⌘Z the local version is back, and listed again");
  await closeCarry();
} catch (e) {
  check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await A?.browser?.close().catch(() => {});
  await B?.browser?.close().catch(() => {});
  await server.stop();
}
console.log(`\n${ok.length}/${ok.length + bad.length} passed`);
process.exit(bad.length ? 1 : 0);
