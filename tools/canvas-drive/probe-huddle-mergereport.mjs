/**
 * PROBE — §63.15's honest report after a disconnection, and the correctness under it
 * (`spec.md` §63.15; `docs/COLLAB_PLAN.md` "Also in 0.7.3"). Two browsers: ann (A, online
 * throughout) and bo (B, behind a TCP proxy that can be HELD shut).
 *
 * The scene: A draws R; B goes offline; B draws N1 and moves R; A draws two more and moves R
 * AFTER — so A's move carries the later Lamport stamp. B comes back.
 *
 * What it must prove, not "it rendered":
 * - ⚠⚠ B is TOLD: "You were disconnected for … 1 of your changes were merged; 1 lost to a
 *   later change by ann@firm.example — listed below." — naming who;
 * - ⚠⚠⚠ afterwards the two screens AGREE on R (A's later move) and both have N1. Before
 *   2026-09-23 the queue flushed BEFORE the reconnect's frame was applied, so an older remote
 *   op could overwrite a newer offline edit on one screen only;
 * - "Restore mine" puts B's move back — on BOTH screens (a fresh edit, which wins);
 * - Dismiss takes the report away;
 * - ⚠⚠⚠ and the other order: when B's offline edit is the LATER one, both screens show B's.
 */
import net from "node:net";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { open, PAGE } from "./drive.mjs";
import { bootHuddleServer, openCollabPanel, post } from "./huddleServer.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DOC = "A-101";
const ok = [], bad = [];
const check = (c, msg, detail = "") => { (c ? ok : bad).push(msg); console.log(`${c ? "✔" : "✖"} ${msg}${detail ? `\n      ${detail}` : ""}`); };

const server = await bootHuddleServer();
const PORT = Number(new URL(server.http).port);
/* B dials the PROXY for HTTP and WebSocket alike; `hold` keeps it offline. */
const live = new Set();
let hold = false;
const proxy = net.createServer((c) => {
  if (hold) { c.destroy(); return; }
  const u = net.connect(PORT, "127.0.0.1");
  live.add(c); live.add(u);
  c.pipe(u); u.pipe(c);
  const bye = () => { live.delete(c); live.delete(u); c.destroy(); u.destroy(); };
  for (const sock of [c, u]) { sock.on("error", bye); sock.on("close", bye); }
});
await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
const PROXY_HTTP = `http://127.0.0.1:${proxy.address().port}`;
const dropAll = () => { const n = live.size; for (const s of live) s.destroy(); live.clear(); return n; };

/** The active document's markups, from the live store (the dev server serves one module instance). */
const markupsOf = (d) => d.page.evaluate(async () => {
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const id = useDocumentsStore.getState().activeDocId;
  return (useSceneStore.getState().scenes[id]?.markups ?? []).map((m) => ({ id: m.id, x: Math.round(m.x ?? -1) }));
});

let A, B;
try {
  const pdf = readFileSync(join(ROOT, "fixtures", "sample.pdf"));
  const h = await post(`${server.http}/huddles`, { title: "Merge probe", identity: "ann@firm.example", mode: "open", openRole: "markup" }, { authorization: `Bearer ${server.admin}` });
  const hostT = (await post(`${server.http}/huddles/join`, { code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey })).body.ticket;
  await fetch(`${server.http}/huddles/${h.body.huddleId}/documents/${DOC}?name=${DOC}.pdf`, { method: "PUT", headers: { authorization: `Bearer ${hostT}` }, body: pdf });

  const joinAndOpen = async (d, srv, who) => {
    const tid = (n) => d.page.locator(`[data-testid="${n}"]`).first();
    await openCollabPanel(d.page);
    await tid("huddle-open-join").click();
    await tid("huddle-join-server").fill(srv);
    await tid("huddle-join-code").fill(h.body.code);
    await tid("huddle-join-identity").fill(who);
    await tid("huddle-join-go").click();
    await d.page.waitForFunction(() => !!document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"]'), null, { timeout: 20000 });
    await d.page.locator('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-open"]').click();
    await d.page.waitForFunction(() => /^open/.test(document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-note"]')?.textContent ?? ""), null, { timeout: 20000 });
    await d.page.waitForTimeout(800);
  };
  const draw = async (d, x0, y0, x1, y1) => { await d.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ }); await d.dragCanonical(x0, y0, x1, y1, { size: PAGE }); await d.page.waitForTimeout(500); };
  /* Grab R by its LEFT EDGE where it is NOW (it moves between rounds), and drag it. */
  let rId = null;
  const moveR = async (d, by) => {
    const x = (await markupsOf(d)).find((m) => m.id === rId)?.x ?? 100;
    await d.arm("Select", { group: /^Tools|^Select|^Measure/ });
    await d.dragCanonical(x, 210, x + by, 210 + by, { size: PAGE });
    await d.page.waitForTimeout(500);
  };

  A = await open();
  await joinAndOpen(A, server.http, "ann@firm.example");
  B = await open();
  await joinAndOpen(B, PROXY_HTTP, "bo@firm.example");

  await draw(A, 100, 150, 220, 260);
  await B.page.waitForFunction(() => document.querySelectorAll("tbody tr").length >= 1, null, { timeout: 15000 }).catch(() => {});
  const [r0] = await markupsOf(A);
  rId = r0?.id ?? null;
  const bSees = (await markupsOf(B)).some((m) => m.id === r0?.id);
  check(!!r0 && bSees, "setup: A's R is on both screens before the split", JSON.stringify(await markupsOf(B)));

  /* ── B offline: draws N1, moves R by +30 ── */
  hold = true;
  dropAll();
  await B.page.waitForTimeout(1500);
  await draw(B, 300, 400, 380, 470);
  await moveR(B, 30);
  const bOffline = await markupsOf(B);
  const bRx = bOffline.find((m) => m.id === r0.id)?.x;
  const n1 = bOffline.find((m) => m.id !== r0.id)?.id;

  /* ── A online, LATER: two more markups (its clock runs ahead), then moves R by +60 ── */
  await draw(A, 300, 150, 360, 200);
  await draw(A, 400, 150, 460, 200);
  await moveR(A, 60);
  const aRx = (await markupsOf(A)).find((m) => m.id === r0.id)?.x;

  /* ── B comes back ── */
  hold = false;
  const told = await B.page.waitForFunction(() => !!document.querySelector('[data-testid="huddle-merge-report"]'), null, { timeout: 30000 }).then(() => true, () => false);
  const said = (await B.page.locator('[data-testid="huddle-merge-report"] p').first().textContent().catch(() => "")) ?? "";
  check(told && /You were disconnected for \d+ (second|minute)s?\./.test(said) && /1 of your changes were merged; 1 lost to a later change by ann@firm\.example/.test(said),
    "⚠⚠ M1. B is TOLD what happened — how long, what merged, and WHO its lost edit lost to", said);

  await B.page.waitForTimeout(2500);
  const aAfter = await markupsOf(A);
  const bAfter = await markupsOf(B);
  const aR = aAfter.find((m) => m.id === r0.id)?.x;
  const bR = bAfter.find((m) => m.id === r0.id)?.x;
  check(bRx !== aRx && aR === aRx && bR === aRx,
    "⚠⚠⚠ M2. afterwards the two screens AGREE on R — A's later move — not one version each", `B offline x ${bRx}, A x ${aRx}; after: A ${aR}, B ${bR}`);
  check(!!n1 && aAfter.some((m) => m.id === n1) && bAfter.some((m) => m.id === n1), "⚠⚠ M3. …and B's offline N1 reached A, and stayed on B");

  /* ── Restore mine ── */
  /* Guarded, so a missing list fails M4 and the run still reaches M6. */
  if (await B.page.locator('[data-testid="huddle-merge-restore"]').count()) await B.page.locator('[data-testid="huddle-merge-restore"]').first().click();
  await B.page.waitForTimeout(2500);
  const aR2 = (await markupsOf(A)).find((m) => m.id === r0.id)?.x;
  const bR2 = (await markupsOf(B)).find((m) => m.id === r0.id)?.x;
  check(bR2 === bRx && aR2 === bRx, "M4. Restore mine puts B's move back — on BOTH screens", `A ${aR2}, B ${bR2}, B's offline x ${bRx}`);

  if (await B.page.locator('[data-testid="huddle-merge-dismiss"]').count()) await B.page.locator('[data-testid="huddle-merge-dismiss"]').first().click();
  await B.page.waitForTimeout(300);
  check((await B.page.locator('[data-testid="huddle-merge-report"]').count()) === 0, "M5. Dismiss takes the report away");

  /* ── ⚠⚠⚠ The OTHER order: B's offline move is the LATER one. B draws two more while down
     (its clock runs ahead) and then moves R; A moves R once. The room keeps B's. Before the
     fix, B flushed on `joined` BEFORE the reconnect's delta was applied, so A's OLDER move then
     overwrote B's on B's screen alone — the room and A showed B's, B showed A's, for ever. */
  const baseX = (await markupsOf(A)).find((m) => m.id === r0.id)?.x;
  hold = true;
  dropAll();
  await B.page.waitForTimeout(1500);
  await draw(B, 100, 500, 140, 540);
  await draw(B, 200, 500, 240, 540);
  await moveR(B, 10);
  const bLater = (await markupsOf(B)).find((m) => m.id === r0.id)?.x;
  await moveR(A, 5);
  const aOlder = (await markupsOf(A)).find((m) => m.id === r0.id)?.x;
  hold = false;
  await B.page.waitForFunction(() => !!document.querySelector('[data-testid="huddle-merge-report"]'), null, { timeout: 30000 }).catch(() => {});
  await B.page.waitForTimeout(3000);
  const aR3 = (await markupsOf(A)).find((m) => m.id === r0.id)?.x;
  const bR3 = (await markupsOf(B)).find((m) => m.id === r0.id)?.x;
  const said3 = (await B.page.locator('[data-testid="huddle-merge-report"] p').first().textContent().catch(() => "")) ?? "";
  check(bLater !== aOlder && aR3 === bLater && bR3 === bLater && /All 3 of your changes were merged/.test(said3),
    "⚠⚠⚠ M6. when B's offline edit is the LATER one, BOTH screens show it — B does not keep A's older move", `base ${baseX}; B's later x ${bLater}, A's older x ${aOlder}; after: A ${aR3}, B ${bR3} · ${said3}`);
} catch (e) {
  check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await A?.browser?.close().catch(() => {});
  await B?.browser?.close().catch(() => {});
  proxy.close();
  await server.stop();
}
console.log(`\n${ok.length}/${ok.length + bad.length} passed`);
process.exit(bad.length ? 1 : 0);
