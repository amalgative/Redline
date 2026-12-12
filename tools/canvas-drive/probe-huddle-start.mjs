/**
 * PROBE — Huddles ▸ Start a Huddle (`spec.md` §63.2, `docs/COLLAB_PLAN.md` §3).
 *
 * What it must prove, not "it rendered":
 * - every field is reachable and typed into (the host code included — the probe server
 *   requires one, so a dialog that dropped it cannot start anything);
 * - the join code and the ⚠ HOST KEY are shown once, each with a Copy button, and the
 *   host key is REMEMBERED (it is in My Huddles after leaving);
 * - the open document is uploaded and the Huddle lists it — read back from the server's
 *   own control-room frame, not from the dialog's say-so;
 * - ⚠⚠ a failed upload NAMES the document and offers Retry, and Retry re-sends that ONE
 *   document without restarting the Huddle (counted off the network).
 */
import { open } from "./drive.mjs";
import { bootHuddleServer, openCollabPanel } from "./huddleServer.mjs";

const ok = [], bad = [];
const check = (c, msg, detail = "") => { (c ? ok : bad).push(msg); console.log(`${c ? "✔" : "✖"} ${msg}${detail ? `\n      ${detail}` : ""}`); };
const tid = (p, n) => p.locator(`[data-testid="${n}"]`).first();
const text = async (p, n) => ((await tid(p, n).count()) ? ((await tid(p, n).textContent())?.trim() ?? "") : "");

const good = await bootHuddleServer({ hostCode: "PROBE-HOST-CODE" });
/* ⚠ A cap far below any PDF, so the upload is REFUSED by the real server (413). */
const tiny = await bootHuddleServer({ hostCode: "PROBE-HOST-CODE", maxPdfMb: 0.0001 });
let d;
try {
  d = await open();
  const page = d.page;
  const puts = [];
  const creates = [];
  page.on("request", (r) => {
    if (r.method() === "PUT" && r.url().includes("/documents/")) puts.push(r.url());
    if (r.method() === "POST" && /\/huddles$/.test(r.url())) creates.push(r.url());
  });
  await openCollabPanel(page);

  const startWith = async (server, title) => {
    await tid(page, "huddle-open-start").click();
    await tid(page, "huddle-start").waitFor({ state: "visible", timeout: 5000 });
    await tid(page, "huddle-start-server").fill(server);
    await tid(page, "huddle-start-hostcode").fill("PROBE-HOST-CODE");
    await tid(page, "huddle-start-title").fill(title);
    await tid(page, "huddle-start-identity").fill("ann@firm.example");
    await tid(page, "huddle-start-password").fill("");
    await tid(page, "huddle-start-days").fill("14");
    const docs = page.locator('[data-testid="huddle-start-docs"] [role="switch"]');
    const n = await docs.count();
    if (n) await docs.first().click();
    return n;
  };

  /* ── the good server ─────────────────────────────────────────────────── */
  const offered = await startWith(good.http, "Level 2 coordination");
  check(offered >= 1, "S1. the open document is offered as a Huddle document", `${offered} offered`);
  check((await text(page, "huddle-start-problem")) === "", "S2. with every field filled, nothing blocks Start", await text(page, "huddle-start-problem"));
  await tid(page, "huddle-start-go").click();
  await tid(page, "huddle-start-result").waitFor({ state: "visible", timeout: 15000 });
  const code = await text(page, "huddle-start-code");
  const hostKey = await text(page, "huddle-start-hostkey");
  check(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code), "S3. the join code is shown", code);
  check(hostKey.length >= 40, "⚠ S4. the host key is shown", `${hostKey.length} chars`);
  check((await tid(page, "huddle-start-copycode").count()) === 1 && (await tid(page, "huddle-start-copykey").count()) === 1, "S5. each has a Copy button");
  await page.waitForFunction(() => document.querySelector('[data-testid="huddle-start-summary"]')?.textContent?.startsWith("All "), null, { timeout: 15000 }).catch(() => {});
  check((await text(page, "huddle-start-summary")) === "All 1 uploaded.", "S6. the upload finished", await text(page, "huddle-start-summary"));
  await tid(page, "huddle-start-done").click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="huddle-doc-row"]').length > 0, null, { timeout: 10000 }).catch(() => {});
  const listed = await page.locator('[data-testid="huddle-doc-row"]').count();
  check(listed === 1, "⚠⚠ S7. the Huddle LISTS the document — the server's control-room frame, not the dialog", `${listed} row(s)`);
  check(/you: Host/.test(await text(page, "huddle-state")), "S8. the starter is the host", await text(page, "huddle-state"));

  await tid(page, "huddle-leave").click();
  await tid(page, "huddles-mine").waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  const mine = page.locator('[data-testid="huddle-mine-row"]').filter({ hasText: "Level 2 coordination" });
  check((await mine.count()) === 1, "⚠ S9. after leaving, it is in My Huddles — as HOST, so the key was kept", await mine.first().textContent().catch(() => ""));
  check(/Host/.test((await mine.first().textContent()) ?? ""), "S10. …remembered with the host role");
  /* ⚠⚠ The KEY, not the label: rejoining from My Huddles lands as host only if the stored
     entry carries the host key — the server never makes anyone host by name. */
  await mine.first().locator(".pnl-linkbtn").click();
  await tid(page, "huddle-join").waitFor({ state: "visible", timeout: 5000 });
  await tid(page, "huddle-join-go").click();
  await page.waitForFunction(() => /you: Host/.test(document.querySelector('[data-testid="huddle-state"]')?.textContent ?? ""), null, { timeout: 10000 }).catch(() => {});
  check(/you: Host/.test(await text(page, "huddle-state")), "⚠⚠⚠ S17. rejoining from My Huddles makes this computer the HOST again — the key was kept", await text(page, "huddle-state"));
  await tid(page, "huddle-leave").click();
  await tid(page, "huddles-mine").waitFor({ state: "visible", timeout: 5000 }).catch(() => {});

  /* ── the server that refuses the upload ──────────────────────────────── */
  const createsBefore = creates.length;
  await startWith(tiny.http, "Refused upload");
  await tid(page, "huddle-start-go").click();
  await tid(page, "huddle-start-result").waitFor({ state: "visible", timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('[data-testid="huddle-start-upload"]')?.getAttribute("data-phase") === "failed", null, { timeout: 15000 }).catch(() => {});
  const row = tid(page, "huddle-start-upload");
  const rowText = (await row.textContent())?.trim() ?? "";
  const docName = (await row.locator("span").first().textContent())?.trim() ?? "";
  check((await row.getAttribute("data-phase")) === "failed", "S11. the real server refused the upload", rowText);
  check(docName !== "" && rowText.split(docName).length > 2, "⚠⚠ S12. the failure NAMES the document", rowText);
  check((await tid(page, "huddle-start-retry").count()) === 1, "S13. …and offers Retry");
  check(/failed\. Retry the ones that failed/.test(await text(page, "huddle-start-summary")), "S14. the summary says what to do", await text(page, "huddle-start-summary"));
  const putsBefore = puts.length;
  await tid(page, "huddle-start-retry").click();
  await page.waitForTimeout(2500);
  check(puts.length === putsBefore + 1, "⚠⚠ S15. Retry re-sent that ONE document", `PUTs: ${putsBefore} → ${puts.length}`);
  check(creates.length === createsBefore + 1, "⚠ S16. …without starting a second Huddle", `creates this pass: ${creates.length - createsBefore}`);
  await tid(page, "huddle-start-done").click();
} catch (e) {
  check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await d?.browser?.close().catch(() => {});
  await good.stop();
  await tiny.stop();
}
console.log(`\n${ok.length}/${ok.length + bad.length} passed`);
process.exit(bad.length ? 1 : 0);
