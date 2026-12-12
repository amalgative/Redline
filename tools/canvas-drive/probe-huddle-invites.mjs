/**
 * PROBE — who may join (`spec.md` §63.4, §63.8, §63.9; `docs/COLLAB_PLAN.md` H1.7), two
 * browsers: the host (A) and a walk-in (B).
 *
 * What it must prove, not "it rendered":
 * - the invite editor is offered to the host and NOT to a Markup attendee;
 * - an invite made in the panel reaches the SERVER's list (read over HTTP, not off the
 *   panel), and with no mail set up the host gets the invitation as TEXT to copy, carrying
 *   the join code — §63.8's "degrades, never pretends";
 * - a role change in a row reaches the server;
 * - ⚠⚠ Open → Invite NAMES who it would disconnect and changes NOTHING until confirmed;
 *   confirmed, the walk-in is dropped AND TOLD WHY — not left on a dead panel;
 * - ⚠ a MANAGE attendee's editor cannot grant Manage, and cannot touch a Manage invitee;
 * - ⚠ the verification switch is the host's alone, shows the server's real state, and a
 *   server without mail REFUSES it visibly rather than appearing to turn it on.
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
const until = (p, fn, arg, ms = 12000) => p.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const text = async (p, n) => ((await tid(p, n).count()) ? ((await tid(p, n).textContent())?.trim() ?? "") : "");
const pick = async (p, scope, label) => {
  await scope.locator('[role="combobox"]').first().click();
  await p.locator('[role="option"]').filter({ hasText: label }).first().click();
};

const server = await bootHuddleServer();
let A, B;
try {
  const pdf = readFileSync(join(ROOT, "fixtures", "sample.pdf"));
  const h = await post(`${server.http}/huddles`, { title: "Invites probe", identity: "ann@firm.example", mode: "open", openRole: "markup" }, { authorization: `Bearer ${server.admin}` });
  const hostT = (await post(`${server.http}/huddles/join`, { code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey })).body.ticket;
  const base = `${server.http}/huddles/${h.body.huddleId}`;
  await fetch(`${base}/documents/A-101?name=A-101.pdf`, { method: "PUT", headers: { authorization: `Bearer ${hostT}` }, body: pdf });
  const serverList = async () => (await fetch(`${base}/invites`, { headers: { authorization: `Bearer ${hostT}` } })).json();

  /* The host, from its My Huddles entry. */
  A = await open();
  await A.page.evaluate(({ entry }) => {
    const s = JSON.parse(localStorage.getItem("amalgative-settings") ?? "{}");
    s.collab = { ...(s.collab ?? {}), huddles: [entry] };
    localStorage.setItem("amalgative-settings", JSON.stringify(s));
  }, { entry: { huddleId: h.body.huddleId, server: server.http, title: "Invites probe", code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey, deviceToken: "", role: "host", state: "open", lastJoinedAt: Date.now() } });
  await A.page.reload();
  await A.page.waitForTimeout(1500);
  await openCollabPanel(A.page);
  await A.page.locator('[data-testid="huddle-mine-row"] .pnl-linkbtn').first().click();
  await tid(A.page, "huddle-join-go").click();
  await until(A.page, () => /you: Host/.test(document.querySelector('[data-testid="huddle-state"]')?.textContent ?? ""));

  /* B walks in with the code — Markup, not on any list. */
  const joinB = async () => {
    /* ⚠ The menu item TOGGLES the panel: on the second join it is already open. */
    if (!(await B.page.locator('[data-testid="huddles-panel"]').first().isVisible().catch(() => false))) await openCollabPanel(B.page);
    if (await tid(B.page, "huddle-open-join").count()) await tid(B.page, "huddle-open-join").click();
    await tid(B.page, "huddle-join-server").fill(server.http);
    await tid(B.page, "huddle-join-code").fill(h.body.code);
    await tid(B.page, "huddle-join-identity").fill("bo@firm.example");
    await tid(B.page, "huddle-join-go").click();
  };
  B = await open();
  await joinB();
  await until(B.page, () => !!document.querySelector('[data-testid="huddle-state"]'));
  await until(A.page, () => document.querySelectorAll('[data-testid="huddle-person"]').length >= 2);

  const hostHas = await until(A.page, () => !!document.querySelector('[data-testid="huddle-invites"]'));
  const markupHas = (await tid(B.page, "huddle-invites").count()) > 0;
  check(hostHas && !markupHas, "I1. the invite editor is offered to the host, and NOT to a Markup attendee", `host: ${hostHas}, markup: ${markupHas}`);
  const verifyNote = await A.page.locator('[data-testid="huddle-invites"]').textContent();
  check(!/does not say whether/.test(verifyNote ?? ""), "I2. the verification switch shows the SERVER's state (not 'unknown')", (verifyNote ?? "").slice(0, 160));

  /* Invite cy@ as Markup, in the panel. */
  await tid(A.page, "huddle-invite-email").fill("cy@firm.example");
  await tid(A.page, "huddle-invite-add").click();
  await until(A.page, () => !!document.querySelector('[data-testid="huddle-invite-row"][data-email="cy@firm.example"]'));
  const listed = await serverList();
  check(listed.invites?.some((i) => i.email === "cy@firm.example" && i.role === "markup"), "I3. an invite made in the panel is on the SERVER's list, with its role", JSON.stringify(listed.invites));
  const copy = await text(A.page, "huddle-invite-text");
  check((await tid(A.page, "huddle-invite-copyable").count()) === 1 && copy.includes(h.body.code),
    "⚠ I4. with no mail set up, the host gets the invitation as TEXT to copy — carrying the join code", `${await A.page.locator('[data-testid="huddle-invite-copyable"] .pnl-note').first().textContent({ timeout: 2000 }).catch(() => "(no copyable invitation)")} | ${copy.split("\n")[0]}`);

  /* Change cy@'s role in its row. */
  await pick(A.page, A.page.locator('[data-testid="huddle-invite-row"][data-email="cy@firm.example"]'), "View");
  await until(A.page, () => document.querySelector('[data-testid="huddle-invite-row"][data-email="cy@firm.example"]')?.getAttribute("data-role") === "view");
  check((await serverList()).invites?.some((i) => i.email === "cy@firm.example" && i.role === "view"), "I5. a role change in a row reaches the server");

  /* ⚠ Verification without mail: refused, visibly — and the switch does not claim it is on. */
  await A.page.locator('[data-testid="huddle-invites"] [role="switch"]').first().click();
  await until(A.page, () => /email set up/.test(document.querySelector('[data-testid="huddle-invite-message"]')?.textContent ?? ""));
  const sw = await A.page.locator('[data-testid="huddle-invites"] [role="switch"]').first().getAttribute("aria-checked");
  check(sw === "false" && (await serverList()).requireVerification === false,
    "⚠ I6. a server without mail REFUSES verification visibly — the switch stays off, and so does the server", `${await text(A.page, "huddle-invite-message")} · switch ${sw}`);

  /* ⚠⚠ Open → Invite: bo@ is connected and not on the list. */
  await pick(A.page, A.page.locator('[data-testid="huddle-invites"] label.frow').first(), "People I invite by email");
  await until(A.page, () => !!document.querySelector('[data-testid="huddle-mode-warning"]'));
  const warn = await text(A.page, "huddle-mode-warning");
  check(/bo@firm\.example/.test(warn) && (await serverList()).mode === "open",
    "⚠⚠ I7. switching to invitation-only NAMES who it would disconnect — and nothing has changed yet", warn);
  /* Guarded, so a missing warning fails I7 and the run still measures what follows. */
  if (await tid(A.page, "huddle-mode-confirm").count()) await tid(A.page, "huddle-mode-confirm").click();
  const gone = await until(B.page, () => !!document.querySelector('[data-testid="huddle-left-because"]'), null, 15000);
  const why = await text(B.page, "huddle-left-because");
  check(gone && /no longer in this Huddle/.test(why) && (await serverList()).mode === "invite",
    "⚠⚠ I8. confirmed: the mode is invite, and the walk-in is dropped AND TOLD WHY", why || "(B's panel still shows the Huddle)");

  /* Promote bo@ to Manage (host), and bring B back in. */
  await tid(A.page, "huddle-invite-email").fill("bo@firm.example");
  await pick(A.page, A.page.locator('[data-testid="huddle-invite-add"]').locator(".."), "Manage");
  await tid(A.page, "huddle-invite-add").click();
  await until(A.page, () => document.querySelector('[data-testid="huddle-invite-row"][data-email="bo@firm.example"]')?.getAttribute("data-role") === "manage");
  await joinB();
  const managerHas = await until(B.page, () => !!document.querySelector('[data-testid="huddle-invites"]'));
  const opts = managerHas ? await (async () => {
    await B.page.locator('[data-testid="huddle-invite-add"]').locator("..").locator('[role="combobox"]').click();
    const o = await B.page.locator('[role="option"]').allTextContents();
    await B.page.keyboard.press("Escape");
    return o;
  })() : [];
  check(managerHas && !opts.some((o) => /Manage/.test(o)), "⚠ I9. a MANAGE attendee's editor opens — and cannot grant Manage", JSON.stringify(opts));
  const boRow = B.page.locator('[data-testid="huddle-invite-row"][data-email="bo@firm.example"]');
  const locked = (await boRow.count()) === 1 && (await boRow.locator('[data-testid="huddle-invite-remove"]').count()) === 0 && (await boRow.locator('[role="combobox"]').count()) === 0;
  const cyRow = B.page.locator('[data-testid="huddle-invite-row"][data-email="cy@firm.example"]');
  check(locked && (await cyRow.locator('[data-testid="huddle-invite-remove"]').count()) === 1,
    "⚠ I10. …a Manage invitee's row is locked to them, while a View invitee's is theirs to change", `manage row locked: ${locked}`);
  check((await B.page.locator('[data-testid="huddle-invites"] [role="switch"]').count()) === 0, "I11. the verification switch is the host's alone");

  /* A Manage attendee removes cy@ — the server's list agrees. */
  await cyRow.locator('[data-testid="huddle-invite-remove"]').click();
  await until(B.page, () => !document.querySelector('[data-testid="huddle-invite-row"][data-email="cy@firm.example"]'));
  check(!(await serverList()).invites?.some((i) => i.email === "cy@firm.example"), "I12. a removal in the panel takes the address off the SERVER's list");
} catch (e) {
  check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await A?.browser?.close().catch(() => {});
  await B?.browser?.close().catch(() => {});
  await server.stop();
}
console.log(`\n${ok.length}/${ok.length + bad.length} passed`);
process.exit(bad.length ? 1 : 0);
