/**
 * PROBE — the Plan Room's two lock modes, live (`spec.md` §64.3; `docs/COLLAB_PLAN.md` §3
 * "Lock modes"), and ⚠⚠ the holder's markups reaching the room BEFORE a check-in under a
 * whole-document lock (servers `docs/PLANROOM.md` §10). Two browsers on a REAL server:
 * A (bo) and B (cy), both Markup, both with the file open; a third person, sam, takes and
 * drops locks over HTTP.
 *
 * What it must prove, not "it rendered":
 * - DRAWING lock (sam holds it): A still draws, and B RECEIVES the op off the wire;
 * - ⚠⚠ WHOLE-DOCUMENT lock (sam): A's canvas goes read-only LIVE — the banner NAMES sam and
 *   the date — the armed Rectangle falls back to Select, and the Tools menu row is disabled
 *   WITH that sentence; releasing it clears the banner live;
 * - ⚠⚠⚠ B checks out under a whole-document lock, loses its connection (a proxy drop — see
 *   `probe-collab-reconnect.mjs` for why not `setOffline`), draws while offline, and checks
 *   in the moment the network is back: A receives B's markup BEFORE B's check-in request
 *   leaves. The check-in carries only the PDF; the markups had to get there first.
 */
import net from "node:net";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { open, PAGE, menuRowDisabled } from "./drive.mjs";
import { bootHuddleServer, hasPlanrooms, openPlanroomPanel, post, seedPlanroom } from "./huddleServer.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FIXTURES = process.env.AMED_FIXTURES || join(ROOT, "fixtures");
const ok = [], bad = [];
const check = (c, msg, detail = "") => { (c ? ok : bad).push(msg); console.log(`${c ? "✔" : "✖"} ${msg}${detail ? `\n      ${detail}` : ""}`); };
const tid = (p, n) => p.locator(`[data-testid="${n}"]`).first();
const until = (p, fn, arg, ms = 15000) => p.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const banner = async (p) => ((await tid(p, "huddle-readonly").count()) ? { reason: await tid(p, "huddle-readonly").getAttribute("data-reason"), text: (await tid(p, "huddle-readonly").textContent())?.trim() } : null);

/** Every markup id a page RECEIVED in an op frame, with the time it arrived. */
function tapPuts(d) {
  const got = [];
  d.page.on("websocket", (ws) => ws.on("framereceived", (f) => {
    const s = String(f.payload);
    if (!s.includes('"t":"op"')) return;
    try { for (const o of JSON.parse(s).ops ?? []) if (o.kind === "put") got.push({ id: o.markup?.id, at: Date.now() }); } catch { /* not ours */ }
  }));
  return got;
}

async function joinAndOpen(d, serverUrl, code, who) {
  await openPlanroomPanel(d.page);
  await tid(d.page, "planroom-open-join").click();
  await tid(d.page, "planroom-join-server").fill(serverUrl);
  await tid(d.page, "planroom-join-code").fill(code);
  await tid(d.page, "planroom-join-identity").fill(who);
  await tid(d.page, "planroom-join-go").click();
  await until(d.page, () => document.querySelectorAll('[data-testid="planroom-file"]').length === 1);
  await tid(d.page, "planroom-file-open").click();
  await until(d.page, () => /^open/.test(document.querySelector('[data-testid="planroom-file-note"]')?.textContent ?? ""), null, 20000);
  await d.page.waitForTimeout(1000);
}

const server = await bootHuddleServer();
const PORT = Number(new URL(server.http).port);
/* A raw TCP pipe B dials instead of the server — HTTP and the socket both — so a drop cuts B alone. */
const live = new Set();
let hold = false;
const proxy = net.createServer((c) => {
  if (hold) { c.destroy(); return; }
  const u = net.connect(PORT, "127.0.0.1");
  live.add(c); live.add(u);
  c.pipe(u); u.pipe(c);
  const bye = () => { live.delete(c); live.delete(u); c.destroy(); u.destroy(); };
  for (const s of [c, u]) { s.on("error", bye); s.on("close", bye); }
});
await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
const PROXY_HTTP = `http://127.0.0.1:${proxy.address().port}`;

let A, B;
try {
  check(hasPlanrooms(server.servers), "L0. the servers checkout the probe booted HAS the Plan Room", server.servers);
  const pr = await seedPlanroom(server, { files: [{ name: "A-101.pdf", bytes: readFileSync(join(FIXTURES, "sample.pdf")) }] });
  const fileId = pr.files[0].fileId;
  const base = `${server.http}/planrooms/${pr.planroomId}/files/${fileId}`;
  const sam = (await post(`${server.http}/planrooms/join`, { code: pr.code, identity: "sam@firm.example" })).body.ticket;
  const samAuth = { authorization: `Bearer ${sam}` };

  A = await open();
  const aPuts = tapPuts(A);
  B = await open();
  const bPuts = tapPuts(B);
  await joinAndOpen(A, server.http, pr.code, "bo@firm.example");
  await joinAndOpen(B, PROXY_HTTP, pr.code, "cy@firm.example");

  /* ── drawing lock: markups stay open ──────────────────────────────────── */
  const took = await post(`${base}/checkout`, { mode: "drawing" }, samAuth);
  check(took.status === 200, "L1. sam takes a DRAWING lock (HTTP)", `${took.status}`);
  await A.page.waitForTimeout(1200);
  check((await banner(A.page)) === null, "L2. under a drawing lock A has no read-only banner");
  const before = bPuts.length;
  await A.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ });
  await A.dragCanonical(100, 150, 220, 260, { size: PAGE });
  for (let i = 0; i < 40 && bPuts.length === before; i++) await B.page.waitForTimeout(250);
  check(bPuts.length > before, "⚠⚠ L3. DRAWING lock: A's rectangle REACHES B — markups stay writable", `puts received by B: ${bPuts.length - before}`);
  await post(`${base}/undo-checkout`, {}, samAuth);

  /* ── whole-document lock: read-only, naming the holder, live ──────────── */
  await A.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ });
  const armed = await A.armedTool();
  const doc = await post(`${base}/checkout`, { mode: "document" }, samAuth);
  check(doc.status === 200, "L4. sam takes a WHOLE-DOCUMENT lock (HTTP)", `${doc.status}`);
  /* ⚠ Wait for the HOLDER's name, not just the reason: the room's roomState can arrive a moment
     before the re-read tree that names who holds it, and the generic sentence is not the claim. */
  const locked = await until(A.page, () => document.querySelector('[data-testid="huddle-readonly"]')?.getAttribute("data-reason") === "locked"
    && /sam@firm\.example/.test(document.querySelector('[data-testid="huddle-readonly"]')?.textContent ?? ""));
  const ab = await banner(A.page);
  const iso = new Date(); const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(iso);
  check(locked && ab?.text === `Checked out by sam@firm.example since ${day} (whole-document lock) — you can look, not mark up.`,
    "⚠⚠⚠ L5. WHOLE-DOCUMENT lock reaches A LIVE — read-only, and the banner NAMES the holder and the date", JSON.stringify(ab));
  await A.page.waitForTimeout(400);
  check(/rectangle/i.test(armed) && !/rectangle/i.test(await A.armedTool()), "L6. …and A's armed Rectangle fell back to Select", `${armed} → ${await A.armedTool()}`);
  await A.page.getByRole("button", { name: "Tools", exact: true }).click();
  await A.page.waitForTimeout(300);
  const g = A.page.getByRole("menuitem", { name: /^Shapes|^Draw|^Markup/ }).first();
  if (await g.count()) { await g.hover(); await A.page.waitForTimeout(300); }
  const row = A.page.locator(".menu-submenu .menu-item").filter({ has: A.page.locator(".menu-label", { hasText: /^Rectangle$/ }) }).first();
  const rowDisabled = (await row.count()) ? await menuRowDisabled(row) : false;
  const rowTitle = (await row.count()) ? ((await row.getAttribute("title")) ?? "") : "";
  check(rowDisabled && rowTitle === ab?.text, "⚠⚠ L7. the Tools menu's Rectangle is DISABLED, carrying that sentence", `disabled=${rowDisabled} title="${rowTitle}"`);
  await A.page.keyboard.press("Escape");
  await A.page.keyboard.press("Escape");
  check((await tid(A.page, "planroom-file-checkout").textContent())?.startsWith("Checked out by sam@firm.example since"), "L8. the file row names the holder too", await tid(A.page, "planroom-file-checkout").textContent());
  await post(`${base}/undo-checkout`, {}, samAuth);
  check(await until(A.page, () => !document.querySelector('[data-testid="huddle-readonly"]')), "L9. releasing the lock clears A's banner, live");

  /* ── the holder's offline markups reach the room BEFORE the check-in ──── */
  await B.page.locator('[data-testid="planroom-file-actions"]').first().click();
  await B.page.locator(".context-menu [role=menuitem]").filter({ hasText: /^Check out/ }).first().click();
  await tid(B.page, "planroom-checkout").waitFor({ state: "visible", timeout: 5000 });
  await B.page.getByRole("combobox", { name: "Lock mode for this check-out" }).click();
  await B.page.getByRole("option", { name: "The whole document" }).click();
  await tid(B.page, "planroom-checkout-go").click();
  await tid(B.page, "planroom-checkout").waitFor({ state: "hidden", timeout: 10000 });
  check(await until(A.page, () => /cy@firm\.example.*whole-document lock/.test(document.querySelector('[data-testid="huddle-readonly"]')?.textContent ?? "")),
    "L10. B took a whole-document lock from the dialog — A is read-only, naming B", JSON.stringify(await banner(A.page)));
  check((await banner(B.page)) === null, "⚠ L11. …and the HOLDER is not read-only on their own file");

  hold = true;
  for (const s of live) s.destroy();
  live.clear();
  await B.page.waitForTimeout(800);
  const idsBefore = new Set(await B.page.evaluate(() => { const d = window.__amed.documents.getState().activeDocId; return (window.__amed.scene.getState().scenes[d]?.markups ?? []).map((m) => m.id); }));
  await B.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ });
  await B.dragCanonical(300, 400, 420, 500, { size: PAGE });
  await B.page.waitForTimeout(500);
  const drawnId = (await B.page.evaluate(() => { const d = window.__amed.documents.getState().activeDocId; return (window.__amed.scene.getState().scenes[d]?.markups ?? []).map((m) => m.id); })).find((id) => !idsBefore.has(id));
  check(!!drawnId && !aPuts.some((p) => p.id === drawnId), "L12. B drew while its connection was down — the markup exists, and A has NOT received it", `id ${drawnId}`);

  let checkinAt = 0;
  B.page.on("request", (r) => { if (r.method() === "PUT" && r.url().includes("/checkin")) checkinAt = checkinAt || Date.now(); });
  /* ⚠⚠ The network comes back AT the click, not before the dialog opens. Released earlier, the
     room's own reconnect flushed the markup while the dialog was being filled in, and L15
     passed with the pre-check-in flush REMOVED (mutant M4, 2026-09-24: Δ 75 ms, green). Released
     here, the socket is still in its backoff when Check in is pressed: only a check-in that
     WAITS for the room can be preceded by the markup. */
  await B.page.locator('[data-testid="planroom-file-actions"]').first().click();
  await B.page.locator(".context-menu [role=menuitem]").filter({ hasText: /^Check in/ }).first().click();
  await tid(B.page, "planroom-checkin").waitFor({ state: "visible", timeout: 5000 });
  check((await tid(B.page, "planroom-checkin-flush-note").count()) === 1, "L13. the check-in dialog says the markups go first, under a whole-document lock", await tid(B.page, "planroom-checkin-flush-note").textContent().catch(() => ""));
  await B.page.locator('[data-testid="planroom-checkin-docs"] [role="switch"]').first().click();
  hold = false;
  await tid(B.page, "planroom-checkin-go").click();
  await tid(B.page, "planroom-checkin-result").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
  const result = (await tid(B.page, "planroom-checkin-result").textContent().catch(() => "")) ?? "";
  const got = aPuts.find((p) => p.id === drawnId);
  check(/check-out is released/.test(result), "L14. the check-in went through", result);
  check(!!got && checkinAt > 0 && got.at < checkinAt,
    "⚠⚠⚠ L15. A received B's offline markup BEFORE B's check-in request left — the markups reached the room first",
    `A got it at ${got ? got.at : "never"}, check-in PUT at ${checkinAt || "never"} (Δ ${got && checkinAt ? checkinAt - got.at : "?"} ms)`);
} catch (e) {
  check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await A?.browser?.close().catch(() => {});
  await B?.browser?.close().catch(() => {});
  for (const s of live) s.destroy();
  proxy.close();
  await server.stop();
}
console.log(`\n${ok.length}/${ok.length + bad.length} passed`);
process.exit(bad.length ? 1 : 0);
