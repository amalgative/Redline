/**
 * PROBE — §63.14 presenter mode, page-follow (0.7.3), two browsers: the host ann (A) chooses
 * the presenter and follows; bo (B, Markup) presents.
 *
 * What it must prove, not "it rendered":
 * - the presenter is CHOSEN (Manage/host) — a Markup attendee is not offered the choice;
 * - following OPENS the presenter's document if I do not have it, at their page;
 * - ⚠⚠ when the presenter turns the page, the follower's view turns with it — read off the
 *   follower's own document store, not the panel;
 * - the presenter sees how many follow;
 * - ⚠⚠ the follower's OWN page change stops following and SAYS so; "Follow again" resumes;
 * - clearing the presenter ends it for everyone, and says so to the follower.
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
const until = (p, fn, arg, ms = 15000) => p.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const text = async (p, n) => ((await tid(p, n).count()) ? ((await tid(p, n).textContent())?.trim() ?? "") : "");

/** Where this browser is looking: the active document's name and 0-based page, from the store. */
const whereIs = (d) => d.page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const s = useDocumentsStore.getState();
  const doc = s.documents.find((x) => x.id === s.activeDocId);
  return doc ? { name: doc.name, page: doc.currentPage } : null;
});
/** Type a page number into the status bar — the way a person jumps to a page. */
const goToPage = async (d, n) => {
  await d.page.locator('[aria-label="Page number (click to edit)"]').first().click();
  const box = d.page.locator('[aria-label="Page number or sheet label"]').first();
  await box.fill(String(n));
  await box.press("Enter");
  await d.page.waitForTimeout(600);
};

const server = await bootHuddleServer();
let A, B;
try {
  const pdf = readFileSync(join(ROOT, "fixtures", "multipage.pdf"));
  const h = await post(`${server.http}/huddles`, { title: "Presenter probe", identity: "ann@firm.example", mode: "open", openRole: "markup" }, { authorization: `Bearer ${server.admin}` });
  const hostT = (await post(`${server.http}/huddles/join`, { code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey })).body.ticket;
  await fetch(`${server.http}/huddles/${h.body.huddleId}/documents/A-101?name=A-101.pdf`, { method: "PUT", headers: { authorization: `Bearer ${hostT}` }, body: pdf });

  A = await open();
  await A.page.evaluate(({ entry }) => {
    const s = JSON.parse(localStorage.getItem("amalgative-settings") ?? "{}");
    s.collab = { ...(s.collab ?? {}), huddles: [entry] };
    localStorage.setItem("amalgative-settings", JSON.stringify(s));
  }, { entry: { huddleId: h.body.huddleId, server: server.http, title: "Presenter probe", code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey, deviceToken: "", role: "host", state: "open", lastJoinedAt: Date.now() } });
  await A.page.reload();
  await A.page.waitForTimeout(1500);
  await openCollabPanel(A.page);
  await A.page.locator('[data-testid="huddle-mine-row"] .pnl-linkbtn').first().click();
  await tid(A.page, "huddle-join-go").click();
  await until(A.page, () => /\bHost\b/.test(document.querySelector('[data-testid="huddle-state"]')?.textContent ?? ""));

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
  await until(A.page, () => document.querySelectorAll('[data-testid="huddle-person"]').length >= 2);

  const bChooses = await B.page.locator('[data-testid="huddle-presenter"] [role="combobox"]').count();
  const aChooses = await A.page.locator('[data-testid="huddle-presenter"] [role="combobox"]').count();
  check(aChooses === 1 && bChooses === 0, "P1. the presenter is CHOSEN — the host has the choice, a Markup attendee does not", `host ${aChooses}, markup ${bChooses}`);

  /* The host makes bo the presenter; bo is on page 3. */
  await A.page.locator('[data-testid="huddle-presenter"] [role="combobox"]').first().click();
  await A.page.locator('[role="option"]').filter({ hasText: "bo@firm.example" }).first().click();
  await goToPage(B, 3);
  const presenting = await until(B.page, () => /You are presenting — 0 people are following you/.test(document.querySelector('[data-testid="huddle-presenting"]')?.textContent ?? ""));
  const aSees = await until(A.page, () => /bo@firm\.example is presenting — page 3/.test(document.querySelector('[data-testid="huddle-presenter-name"]')?.textContent ?? ""));
  check(presenting && aSees, "P2. everyone is told who presents — and where", `${await text(B.page, "huddle-presenting")} | ${await text(A.page, "huddle-presenter-name")}`);

  /* ⚠ A has NOT opened A-101: following opens it, at bo's page. */
  const aBefore = await whereIs(A);
  await A.page.locator('[data-testid="huddle-follow"] [role="switch"]').click();
  await A.page.waitForTimeout(4000);
  const aAt = await whereIs(A);
  check(aAt?.name === "A-101.pdf" && aAt.page === 2 && aBefore?.name !== "A-101.pdf",
    "⚠⚠ P3. following OPENS the presenter's document, at the presenter's page", `before ${JSON.stringify(aBefore)}, after ${JSON.stringify(aAt)}`);
  check(await until(B.page, () => /1 person is following you/.test(document.querySelector('[data-testid="huddle-presenting"]')?.textContent ?? "")),
    "P4. the presenter sees who follows — \"1 person is following you\"", await text(B.page, "huddle-presenting"));

  /* ⚠⚠ bo turns the page; ann's view follows. */
  await goToPage(B, 5);
  const moved = await A.page.waitForFunction(async () => {
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    const s = useDocumentsStore.getState();
    return s.documents.find((x) => x.id === s.activeDocId)?.currentPage === 4;
  }, null, { timeout: 15000 }).then(() => true, () => false);
  check(moved, "⚠⚠ P5. the presenter turns the page — the follower's view turns with it", JSON.stringify(await whereIs(A)));
  /* ⚠ And it STAYS there, still following: a document that has just opened re-settles its
     scroll late, and that once read as the person moving and stopped following silently. */
  await A.page.waitForTimeout(2500);
  const settled = await whereIs(A);
  const stillCounted = /1 person is following you/.test(await text(B.page, "huddle-presenting"));
  check(settled?.page === 4 && stillCounted && (await A.page.locator('[data-testid="huddle-follow-note"]').count()) === 0,
    "⚠⚠ P5b. …and STAYS there, still following — the canvas settling is not the person moving", `${JSON.stringify(settled)} · ${await text(B.page, "huddle-presenting")}`);

  /* ⚠⚠ ann moves herself (after the settle window) — following stops, and says so. */
  await A.page.waitForTimeout(1500);
  await goToPage(A, 2);
  const stopped = await until(A.page, () => /You stopped following bo@firm\.example — you moved/.test(document.querySelector('[data-testid="huddle-follow-note"]')?.textContent ?? ""));
  const sw = await A.page.locator('[data-testid="huddle-follow"] [role="switch"]').getAttribute("aria-checked");
  const bCount = await until(B.page, () => /0 people are following you/.test(document.querySelector('[data-testid="huddle-presenting"]')?.textContent ?? ""));
  check(stopped && sw === "false" && bCount, "⚠⚠ P6. the follower's OWN page change stops following — it SAYS so, and the presenter's count drops", await text(A.page, "huddle-follow-note"));
  await goToPage(B, 6);
  await A.page.waitForTimeout(1500);
  check((await whereIs(A))?.page === 1, "P7. …and a stopped follower is NOT moved any more", JSON.stringify(await whereIs(A)));

  await tid(A.page, "huddle-follow-again").click();
  const back = await A.page.waitForFunction(async () => {
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    const s = useDocumentsStore.getState();
    return s.documents.find((x) => x.id === s.activeDocId)?.currentPage === 5;
  }, null, { timeout: 15000 }).then(() => true, () => false);
  check(back, "P8. \"Follow again\" catches up with the presenter", JSON.stringify(await whereIs(A)));

  /* Clearing ends it for everyone. */
  await A.page.locator('[data-testid="huddle-presenter"] [role="combobox"]').first().click();
  await A.page.locator('[role="option"]').filter({ hasText: "Nobody" }).first().click();
  const ended = await until(B.page, () => !document.querySelector('[data-testid="huddle-presenting"]'));
  const told = await until(A.page, () => /bo@firm\.example stopped presenting/.test(document.querySelector('[data-testid="huddle-follow-note"]')?.textContent ?? ""));
  check(ended && told, "P9. clearing the presenter ends it for everyone — and tells the follower", await text(A.page, "huddle-follow-note"));
} catch (e) {
  check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await A?.browser?.close().catch(() => {});
  await B?.browser?.close().catch(() => {});
  await server.stop();
}
console.log(`\n${ok.length}/${ok.length + bad.length} passed`);
process.exit(bad.length ? 1 : 0);
