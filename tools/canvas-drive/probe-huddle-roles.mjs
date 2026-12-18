/**
 * PROBE — roles and read-only, live (`spec.md` §63.4, §63.6; `docs/COLLAB_PLAN.md` §3 "Roles").
 *
 * What it must prove, not "it rendered":
 * - ⚠⚠ a View attendee's drawing tools are DISABLED WITH THE REASON (the menu row is
 *   disabled and carries the banner's sentence) — not silently inert;
 * - the banner says WHICH read-only state it is (View · locked), and it is on screen;
 * - a Markup attendee draws, and the other client RECEIVES the op off the wire;
 * - a LOCK reaches a live client: the banner appears, an armed drawing tool falls back to
 *   Select, and unlocking clears it;
 * - ⚠⚠ a ROLE CHANGE reaches a live client: promoted View → Markup, the banner goes and the
 *   person can draw — and the other client receives it (the reconnect after a rise).
 * The host acts over HTTP; both attendees are driven with the mouse.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { open, PAGE, menuRowDisabled } from "./drive.mjs";
import { bootHuddleServer, openCollabPanel, post } from "./huddleServer.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ok = [], bad = [];
const check = (c, msg, detail = "") => { (c ? ok : bad).push(msg); console.log(`${c ? "✔" : "✖"} ${msg}${detail ? `\n      ${detail}` : ""}`); };
const tid = (p, n) => p.locator(`[data-testid="${n}"]`).first();
const until = (p, fn, arg, ms = 12000) => p.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const banner = async (p) => ((await tid(p, "huddle-readonly").count()) ? { reason: await tid(p, "huddle-readonly").getAttribute("data-reason"), text: (await tid(p, "huddle-readonly").textContent())?.trim() } : null);

/** Every op frame a page RECEIVED, off the wire. */
function tapOps(d) {
  const got = [];
  d.page.on("websocket", (ws) => ws.on("framereceived", (f) => { const s = String(f.payload); if (s.includes('"t":"op"')) got.push(s); }));
  return got;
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

/** Open Tools ▸ the shapes group, and return the Rectangle row (without clicking it). */
async function rectangleRow(d) {
  const page = d.page;
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page.waitForTimeout(300);
  const g = page.getByRole("menuitem", { name: /^Shapes|^Draw|^Markup/ }).first();
  if (await g.count()) { await g.hover(); await page.waitForTimeout(300); }
  return page.locator(".menu-dropdown, .menu-submenu").getByRole("menuitem", { name: "Rectangle", exact: true }).first();
}

const server = await bootHuddleServer();
let B, C;
try {
  const pdf = readFileSync(join(ROOT, "fixtures", "sample.pdf"));
  const h = await post(`${server.http}/huddles`, { title: "Roles", identity: "ann@firm.example", mode: "invite" }, { authorization: `Bearer ${server.admin}` });
  const hostT = (await post(`${server.http}/huddles/join`, { code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey })).body.ticket;
  const auth = { authorization: `Bearer ${hostT}` };
  const base = `${server.http}/huddles/${h.body.huddleId}`;
  await fetch(`${base}/documents/A-101?name=A-101.pdf`, { method: "PUT", headers: auth, body: pdf });
  await post(`${base}/invites`, { email: "bo@firm.example", role: "markup" }, auth);
  await post(`${base}/invites`, { email: "cy@firm.example", role: "view" }, auth);

  B = await open();
  const bOps = tapOps(B);
  C = await open();
  const cOps = tapOps(C);
  await joinAndOpen(B, server.http, h.body.code, "bo@firm.example");
  await joinAndOpen(C, server.http, h.body.code, "cy@firm.example");

  /* ── View ─────────────────────────────────────────────────────────────── */
  const cb = await banner(C.page);
  check(cb?.reason === "view" && /as View/.test(cb.text ?? ""), "R1. the View attendee's canvas says it is read-only, and why", JSON.stringify(cb));
  /* The Tools MENU row. ⚠ Its accessible name carries the shortcut, so it is found inside
     the open submenu by its label rather than by an exact button name. */
  await rectangleRow(C);
  const row = C.page.locator(".menu-submenu .menu-item").filter({ has: C.page.locator(".menu-label", { hasText: /^Rectangle$/ }) }).first();
  const rowDisabled = (await row.count()) ? await menuRowDisabled(row) : false;
  const rowTitle = (await row.count()) ? ((await row.getAttribute("title")) ?? "") : "";
  check(rowDisabled, "⚠⚠ R2. the Tools menu's Rectangle is DISABLED for View");
  check(rowTitle === cb?.text, "⚠⚠ R3. …WITH THE REASON — the same sentence as the banner", `"${rowTitle}"`);
  await C.page.keyboard.press("Escape");
  await C.page.keyboard.press("Escape");
  /* The tool PANEL's button — what a person hovers. Read the tooltip a person sees. */
  const btn = C.page.locator('.tools-panel button[aria-label="Rectangle"]').first();
  const btnDisabled = (await btn.getAttribute("aria-disabled")) === "true";
  await btn.hover();
  await C.page.waitForTimeout(900);
  const tip = (await C.page.locator('[role="tooltip"]').first().textContent().catch(() => "")) ?? "";
  check(btnDisabled && tip.includes(cb?.text ?? "\u0000"), "⚠⚠ R3b. the tool panel's Rectangle is disabled too, and its TOOLTIP says why", `aria-disabled=${btnDisabled} tooltip="${tip}"`);
  await btn.click({ force: true }).catch(() => {});
  check(!/rectangle/i.test(await C.armedTool()), "R4. clicking it anyway arms nothing", await C.armedTool());

  /* ── Markup draws; the other client receives it ────────────────────────── */
  check((await banner(B.page)) === null, "R5. the Markup attendee has no read-only banner");
  const before = cOps.length;
  await B.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ });
  await B.dragCanonical(100, 150, 220, 260, { size: PAGE });
  for (let i = 0; i < 40 && cOps.length === before; i++) await C.page.waitForTimeout(250);
  const got = cOps.length > before;
  check(got, "R6. a Markup attendee's rectangle REACHES the other client", `ops received by C: ${cOps.length - before}`);

  /* ── a lock reaches a live client ──────────────────────────────────────── */
  await B.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ });
  const armed = await B.armedTool();
  await post(`${base}/documents/A-101/update`, { status: "locked" }, auth);
  const locked = await until(B.page, () => document.querySelector('[data-testid="huddle-readonly"]')?.getAttribute("data-reason") === "locked");
  check(locked, "⚠⚠ R7. a LOCK reaches the live client — the banner says locked", JSON.stringify(await banner(B.page)));
  await B.page.waitForTimeout(400);
  check(/rectangle/i.test(armed) && !/rectangle/i.test(await B.armedTool()), "R8. …and the armed Rectangle fell back to Select", `${armed} → ${await B.armedTool()}`);
  await post(`${base}/documents/A-101/update`, { status: "open" }, auth);
  check(await until(B.page, () => !document.querySelector('[data-testid="huddle-readonly"]')), "R9. unlocking clears the banner, live");

  /* ── a role change reaches a live client ───────────────────────────────── */
  await post(`${base}/invites`, { email: "cy@firm.example", role: "markup" }, auth);
  const lifted = await until(C.page, () => !document.querySelector('[data-testid="huddle-readonly"]'), null, 15000);
  check(lifted, "⚠⚠ R10. PROMOTED View → Markup, live: the banner goes");
  await C.page.waitForTimeout(1500); // the document room's reconnect after the rise
  const bBefore = bOps.length;
  await C.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ });
  await C.dragCanonical(300, 400, 420, 500, { size: PAGE });
  for (let i = 0; i < 40 && bOps.length === bBefore; i++) await B.page.waitForTimeout(250);
  check(bOps.length > bBefore, "⚠⚠⚠ R11. …and the promoted person's markup REACHES the other client — the write flag moved", `ops received by B: ${bOps.length - bBefore}`);
} catch (e) {
  check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await B?.browser?.close().catch(() => {});
  await C?.browser?.close().catch(() => {});
  await server.stop();
}
console.log(`\n${ok.length}/${ok.length + bad.length} passed`);
process.exit(bad.length ? 1 : 0);
