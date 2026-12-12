/**
 * PROBE — the Plan Room's People, Settings and Delete (`spec.md` §64.2, §63.9; servers
 * `docs/PLANROOM.md` §3, §6). Two browsers on a REAL server: host A (ann), B (bo). The
 * release blocker this closes: a Plan Room is created INVITATION-ONLY by default, and before
 * this nothing in the panel could put anyone on the list — so nobody but its host could join.
 *
 * What it must prove, not "it rendered":
 * - ⚠⚠⚠ a DEFAULT Plan Room refuses B at the door ("not on the list"); A invites B from the
 *   People section; B then joins — at the role A gave;
 * - the invitation comes back as TEXT to copy (nothing is mailed in P1), carrying the server
 *   and the code; each person carries the "unverified — name as typed" badge (§63.9), and
 *   B's join shows in the list, from the server's record;
 * - ⚠⚠ removing B DISCONNECTS B (the server names B), and B's panel says B is out;
 * - ⚠⚠ Open → Invite: the panel WARNS FIRST, naming the walk-in the server's record shows —
 *   the server itself switches at once — and after the confirm the walk-in is refused;
 * - settings reach the SERVER (title, lock mode, retention, stale days — read back over HTTP);
 *   a password set here is then REQUIRED to join;
 * - ⚠⚠ Delete says what is deleted for everyone before it happens, and after it the SERVER
 *   answers the code with "deleted"; the Plan Room leaves My Plan Rooms.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { open } from "./drive.mjs";
import { bootHuddleServer, hasPlanrooms, openPlanroomPanel, post } from "./huddleServer.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FIXTURES = process.env.AMED_FIXTURES || join(ROOT, "fixtures");
const ok = [], bad = [];
const check = (c, msg, detail = "") => { (c ? ok : bad).push(msg); console.log(`${c ? "✔" : "✖"} ${msg}${detail ? `\n      ${detail}` : ""}`); };
const tid = (p, n) => p.locator(`[data-testid="${n}"]`).first();
const text = async (p, n) => ((await tid(p, n).count()) ? ((await tid(p, n).textContent())?.trim() ?? "") : "");
const until = (p, fn, arg, ms = 15000) => p.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const person = (p, name) => p.locator(`[data-testid="planroom-person"][data-name="${name}"]`).first();

async function joinUi(d, server, code, who) {
  await tid(d.page, "planroom-open-join").click();
  await tid(d.page, "planroom-join-server").fill(server);
  await tid(d.page, "planroom-join-code").fill(code);
  await tid(d.page, "planroom-join-identity").fill(who);
  await tid(d.page, "planroom-join-go").click();
}

const server = await bootHuddleServer({ hostCode: "PROBE-HOST-CODE" });
let A, B;
try {
  check(hasPlanrooms(server.servers), "U0. the servers checkout the probe booted HAS the Plan Room", server.servers);

  /* ── A creates with the DEFAULTS — invitation-only ─────────────────────── */
  A = await open();
  await openPlanroomPanel(A.page);
  await tid(A.page, "planroom-open-create").click();
  await tid(A.page, "planroom-create").waitFor({ state: "visible", timeout: 5000 });
  await tid(A.page, "planroom-create-server").fill(server.http);
  await tid(A.page, "planroom-create-hostcode").fill("PROBE-HOST-CODE");
  await tid(A.page, "planroom-create-title").fill("Tower C");
  await tid(A.page, "planroom-create-identity").fill("ann@firm.example");
  check((await text(A.page, "planroom-create-invite-note")).startsWith("Nobody can join until you add them"), "U1. the Create dialog says an invitation-only Plan Room admits nobody until people are added", await text(A.page, "planroom-create-invite-note"));
  await tid(A.page, "planroom-create-go").click();
  await tid(A.page, "planroom-create-result").waitFor({ state: "visible", timeout: 15000 });
  const code = await text(A.page, "planroom-create-code");
  const hostKey = await text(A.page, "planroom-create-hostkey");
  check(/only you can join/.test(await text(A.page, "planroom-create-invite-only")), "U2. …and says it again beside the code", await text(A.page, "planroom-create-invite-only"));
  await tid(A.page, "planroom-create-done").click();
  await tid(A.page, "planroom-people").waitFor({ state: "visible", timeout: 10000 });
  check((await text(A.page, "planroom-invite-empty")).includes("only you can join"), "U3. the People section says the list is empty and what that means", await text(A.page, "planroom-invite-empty"));

  /* ── B is refused at the door ─────────────────────────────────────────── */
  B = await open();
  await openPlanroomPanel(B.page);
  await joinUi(B, server.http, code, "bo@firm.example");
  await tid(B.page, "planroom-join-message").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
  check((await text(B.page, "planroom-join-message")) === "This Plan Room is invitation-only, and bo@firm.example is not on the list.", "⚠⚠ U4. a DEFAULT Plan Room refuses B at the door — not on the list", await text(B.page, "planroom-join-message"));
  await B.page.getByRole("button", { name: "Cancel", exact: true }).click();

  /* ── A invites B ─────────────────────────────────────────────────────── */
  await tid(A.page, "planroom-invite-email").fill("bo@firm.example");
  await tid(A.page, "planroom-invite-add").click();
  await tid(A.page, "planroom-invite-copyable").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
  const inv = await text(A.page, "planroom-invite-text");
  check(inv.includes(`Server: ${server.http}`) && inv.includes(`Code:   ${code}`) && /as Markup/.test(inv), "⚠ U5. the invitation comes back as TEXT to copy — server, code, role (nothing is mailed)", inv.split("\n").slice(0, 5).join(" | "));
  await until(A.page, () => !!document.querySelector('[data-testid="planroom-person"][data-name="bo@firm.example"]'));
  check((await person(A.page, "bo@firm.example").getAttribute("data-invited")) === "yes" && (await person(A.page, "bo@firm.example").locator('[data-testid="planroom-person-proof"]').textContent()) === "unverified — name as typed",
    "⚠ U6. B is on the list, marked unverified — name as typed (§63.9)");

  await joinUi(B, server.http, code, "bo@firm.example");
  check(await until(B.page, () => /you: Markup/.test(document.querySelector('[data-testid="planroom-role"]')?.textContent ?? "")), "⚠⚠⚠ U7. once invited, B JOINS — as Markup, the role A gave", await text(B.page, "planroom-role"));
  await tid(B.page, "planroom-leave").waitFor({ state: "visible" });

  /* A needs a file for B to be CONNECTED to (a room), so removal has someone to drop. */
  const hj = (await post(`${server.http}/planrooms/join`, { code, identity: "ann@firm.example", hostKey })).body;
  const hostT = hj.ticket;
  const pid = hj.planroomId;
  const pdf = readFileSync(join(FIXTURES, "sample.pdf"));
  const { createHash } = await import("node:crypto");
  const sha = createHash("sha256").update(pdf).digest("hex");
  const up = await fetch(`${server.http}/planrooms/${pid}/files?folder=%2F&name=A-101.pdf&sha256=${sha}`, { method: "PUT", headers: { authorization: `Bearer ${hostT}` }, body: pdf });
  check(up.status === 201, "U8. (setup) a file is added over HTTP", `${up.status}`);
  await tid(B.page, "planroom-refresh").click();
  await until(B.page, () => document.querySelectorAll('[data-testid="planroom-file"]').length === 1);
  await tid(B.page, "planroom-file-open").click();
  const bOpen = await until(B.page, () => /^open/.test(document.querySelector('[data-testid="planroom-file-note"]')?.textContent ?? ""), null, 20000);
  check(bOpen, "U9. B opens the file — B is CONNECTED to its room");

  await tid(A.page, "planroom-refresh").click();
  check(await until(A.page, () => /last joined/.test(document.querySelector('[data-testid="planroom-person"][data-name="bo@firm.example"] [data-testid="planroom-person-seen"]')?.textContent ?? "")),
    "U10. A's list shows B's join, from the server's record", await person(A.page, "bo@firm.example").textContent().catch(() => ""));

  /* ── remove B: disconnected, and told ─────────────────────────────────── */
  await person(A.page, "bo@firm.example").locator('[data-testid="planroom-person-remove"]').click();
  await until(A.page, () => /^Removed bo@firm\.example/.test(document.querySelector('[data-testid="planroom-people-message"]')?.textContent ?? ""));
  const removed = await text(A.page, "planroom-people-message");
  check(removed === "Removed bo@firm.example — disconnected now: bo@firm.example.", "⚠⚠ U11. removing B DISCONNECTS B — the server names who it dropped", removed);
  /* ⚠ No click here: the server's refusal of B's room must be enough for B's panel to find out. */
  check(await until(B.page, () => !/^open/.test(document.querySelector('[data-testid="planroom-file-note"]')?.textContent ?? "")), "U12. …B's file room is no longer open", await text(B.page, "planroom-file-note"));
  check(await until(B.page, () => /no longer in this Plan Room/.test(document.querySelector('[data-testid="planroom-left-because"]')?.textContent ?? "")),
    "⚠ U13. …and B's panel SAYS B is out, on its own, rather than going quiet", await text(B.page, "planroom-left-because"));

  /* ── Open → Invite warns first, naming the walk-in ─────────────────────── */
  await A.page.getByRole("combobox", { name: "Who may join the Plan Room" }).click();
  await A.page.getByRole("option", { name: "Anyone with the code" }).click();
  check(await until(A.page, () => !!document.querySelector('[aria-label="Role for people who join the Plan Room with the code"]')), "U14. A opens the Plan Room to anyone with the code");
  const cy = await post(`${server.http}/planrooms/join`, { code, identity: "cy@firm.example" });
  check(cy.status === 200, "U15. a walk-in (cy) joins with the code alone", `${cy.status}`);
  await tid(A.page, "planroom-refresh").click();
  await until(A.page, () => !!document.querySelector('[data-testid="planroom-person"][data-name="cy@firm.example"]'));
  await A.page.getByRole("combobox", { name: "Who may join the Plan Room" }).click();
  await A.page.getByRole("option", { name: "People I invite by email" }).click();
  await tid(A.page, "planroom-mode-warning").waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  const warn = await text(A.page, "planroom-mode-warning");
  /* ⚠ bo — invited once, removed since — is named too: in open mode the code alone let bo back in. */
  check(/^Invitation-only takes effect at once: cy@firm\.example, bo@firm\.example have joined before and are not on the list, so they lose access/.test(warn),
    "⚠⚠ U16. switching back to invitation-only WARNS FIRST, naming who loses access (the walk-in, and the person removed earlier)", warn);
  const stillOpen = await post(`${server.http}/planrooms/join`, { code, identity: "dee@firm.example" });
  check(stillOpen.status === 200, "⚠ U17. …and nothing has changed on the server while the warning is up", `${stillOpen.status}`);
  /* ⚠ Guarded: a panel that switched WITHOUT asking has no confirm button, and a throw here would
     hide every check after it (the mutation runs need the rest to report). */
  if (await tid(A.page, "planroom-mode-confirm").count()) await tid(A.page, "planroom-mode-confirm").click();
  await A.page.waitForTimeout(1200);
  const cyAgain = await post(`${server.http}/planrooms/join`, { code, identity: "cy@firm.example" });
  check(cyAgain.status === 401 && cyAgain.body?.reason === "not-invited", "U18. after the confirm the walk-in is refused", JSON.stringify(cyAgain));

  /* ── settings reach the server ────────────────────────────────────────── */
  await tid(A.page, "planroom-settings-title").fill("Tower C — drawings");
  /* ⚠ The settings sit low in the panel, and a Select closes when the page scrolls under its
     popup: Playwright scrolling an option into view (first run: a 30 s timeout on a detached
     option) — and the keyboard route too (second run: still "The drawing only"). So: bring the
     trigger into view, open it, and press the option where it is, with no scroll. */
  const lockSel = A.page.getByRole("combobox", { name: "Default lock mode for check-outs" });
  await lockSel.scrollIntoViewIfNeeded();
  await A.page.waitForTimeout(300);
  await lockSel.click();
  await A.page.waitForTimeout(300);
  const pressed = await A.page.evaluate(() => {
    const o = [...document.querySelectorAll('[role="option"]')].find((e) => e.textContent === "The whole document");
    if (!o) return "no option on screen";
    o.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    return "pressed";
  });
  await A.page.waitForTimeout(300);
  check(((await lockSel.textContent()) ?? "").includes("The whole document"), "U18b. the lock-mode select now reads The whole document", `${pressed} · ${await lockSel.textContent()}`);
  await A.page.locator('[data-testid="planroom-settings"] [role="switch"]').filter({ hasText: /Keep every version/ }).first().click();
  await tid(A.page, "planroom-settings-days").fill("30");
  await tid(A.page, "planroom-settings-stale").fill("3");
  await tid(A.page, "planroom-settings-save").click();
  await until(A.page, () => document.querySelector('[data-testid="planroom-settings-message"]')?.textContent === "Saved.");
  const t2 = (await post(`${server.http}/planrooms/join`, { code, identity: "ann@firm.example", hostKey })).body.ticket;
  const s = await (await fetch(`${server.http}/planrooms/${pid}`, { headers: { authorization: `Bearer ${t2}` } })).json();
  check(s.title === "Tower C — drawings" && s.lockMode === "document" && s.retentionDays === 30 && s.staleDays === 3, "⚠⚠ U19. the settings REACHED THE SERVER (read back over HTTP)", JSON.stringify({ title: s.title, lockMode: s.lockMode, retentionDays: s.retentionDays, staleDays: s.staleDays }));
  await tid(A.page, "planroom-settings-password").fill("s3cret-probe");
  await tid(A.page, "planroom-settings-setpassword").click();
  await until(A.page, () => /A password is set/.test(document.querySelector('[data-testid="planroom-settings-password-state"]')?.textContent ?? ""));
  const noPw = await post(`${server.http}/planrooms/join`, { code, identity: "ann@firm.example", hostKey });
  check(noPw.status === 401 && noPw.body?.reason === "password-required", "⚠ U20. a password set here is REQUIRED to join from then on", JSON.stringify(noPw));

  /* ── delete ───────────────────────────────────────────────────────────── */
  await tid(A.page, "planroom-delete").click();
  const dlg = A.page.locator(".modal").filter({ hasText: "Delete the Plan Room" }).last();
  const asked = await dlg.waitFor({ state: "visible", timeout: 5000 }).then(() => true, () => false);
  const said = asked ? ((await dlg.textContent()) ?? "") : "";
  check(/every version, every markup, every share link/.test(said) && /deleted for everyone, and cannot be brought back/.test(said), "⚠⚠ U21. Delete says what is deleted for everyone BEFORE it happens", said.slice(0, 160));
  const beforeConfirm = await post(`${server.http}/planrooms/join`, { code, identity: "ann@firm.example", hostKey, password: "s3cret-probe" });
  check(beforeConfirm.status === 200, "U22. …and nothing is deleted while it asks", `${beforeConfirm.status}`);
  if (asked) await dlg.locator("button.btn").click();
  await until(A.page, () => /was deleted, for everyone/.test(document.querySelector('[data-testid="planroom-left-because"]')?.textContent ?? ""));
  const gone = await post(`${server.http}/planrooms/join`, { code, identity: "ann@firm.example", hostKey, password: "s3cret-probe" });
  check(gone.status === 410 && gone.body?.reason === "deleted", "⚠⚠ U23. the SERVER answers the code with \"deleted\"", JSON.stringify(gone));
  check((await A.page.locator('[data-testid="planroom-mine-row"]').filter({ hasText: "Tower C" }).count()) === 0 && /deleted, for everyone/.test(await text(A.page, "planroom-left-because")),
    "U24. A is told, and it is gone from My Plan Rooms", await text(A.page, "planroom-left-because"));
} catch (e) {
  check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await A?.browser?.close().catch(() => {});
  await B?.browser?.close().catch(() => {});
  await server.stop();
}
console.log(`\n${ok.length}/${ok.length + bad.length} passed`);
process.exit(bad.length ? 1 : 0);
