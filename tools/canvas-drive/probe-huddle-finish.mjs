/**
 * PROBE — Finish the Huddle (`spec.md` §63.7–§63.8; `docs/COLLAB_PLAN.md` §3 "Finish" and
 * "Archive + downloads + report"), two browsers.
 *
 * What it must prove, not "it rendered":
 * - ⚠⚠⚠ an attendee MID-DRAG when the host finishes: their canvas goes read-only at the
 *   freeze, the banner NAMES THE HOST, and no op from after the freeze is accepted — read
 *   off the SERVER's own frozen snapshot, not the client's say-so;
 * - the archive is produced and the Huddle becomes FINISHED; the delete date is on the
 *   dialog AND on the panel (§63.8: "every surface");
 * - the archive's report downloads through a real link, and lists the attendee's markup
 *   with its author.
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
  const h = await post(`${server.http}/huddles`, { title: "Finish probe", identity: "ann@firm.example", mode: "open", openRole: "markup" }, { authorization: `Bearer ${server.admin}` });
  const hostT = (await post(`${server.http}/huddles/join`, { code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey })).body.ticket;
  const base = `${server.http}/huddles/${h.body.huddleId}`;
  await fetch(`${base}/documents/A-101?name=A-101.pdf`, { method: "PUT", headers: { authorization: `Bearer ${hostT}` }, body: pdf });

  /* The host — its My Huddles entry, as the app saves it. */
  A = await open();
  await A.page.evaluate(({ entry }) => {
    const s = JSON.parse(localStorage.getItem("amalgative-settings") ?? "{}");
    s.collab = { ...(s.collab ?? {}), huddles: [entry] };
    localStorage.setItem("amalgative-settings", JSON.stringify(s));
  }, { entry: { huddleId: h.body.huddleId, server: server.http, title: "Finish probe", code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey, deviceToken: "", role: "host", state: "open", lastJoinedAt: Date.now() } });
  await A.page.reload();
  await A.page.waitForTimeout(1500);
  await openCollabPanel(A.page);
  await A.page.locator('[data-testid="huddle-mine-row"] .pnl-linkbtn').first().click();
  await tid(A.page, "huddle-join-go").click();
  await until(A.page, () => /you: Host/.test(document.querySelector('[data-testid="huddle-state"]')?.textContent ?? ""));

  /* The attendee opens the document and draws one rectangle. */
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
  await B.page.waitForTimeout(800);
  await B.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ });
  await B.dragCanonical(100, 150, 220, 260, { size: PAGE });
  await B.page.waitForTimeout(1200);

  /* ⚠⚠⚠ B starts a SECOND rectangle and is mid-drag when the host finishes. */
  await B.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ });
  const p1 = await B.toClient(300, 400, PAGE);
  const p2 = await B.toClient(420, 520, PAGE);
  await B.page.mouse.move(p1.x, p1.y);
  await B.page.mouse.down();
  await B.page.mouse.move((p1.x + p2.x) / 2, (p1.y + p2.y) / 2, { steps: 5 });

  await tid(A.page, "huddle-finish-open").click();
  await tid(A.page, "huddle-finish").waitFor({ state: "visible", timeout: 5000 });
  await tid(A.page, "huddle-finish-days").fill("7");
  await tid(A.page, "huddle-finish-go").click();

  const frozen = await until(B.page, () => /^(finishing|finished)$/.test(document.querySelector('[data-testid="huddle-readonly"]')?.getAttribute("data-reason") ?? ""));
  const bb = await text(B.page, "huddle-readonly");
  check(frozen, "⚠⚠ F1. the attendee's canvas goes read-only at the freeze, while they are mid-drag", bb);
  check(/ann@firm\.example/.test(bb), "⚠ F2. …and the banner NAMES THE HOST", bb);
  await B.page.mouse.move(p2.x, p2.y, { steps: 5 });
  await B.page.mouse.up();
  await B.page.waitForTimeout(1500);

  const done = await until(A.page, () => !!document.querySelector('[data-testid="huddle-finish-done"]'), null, 60000);
  const doneText = await text(A.page, "huddle-finish-done");
  check(done, "F3. the archive was produced and the Huddle finished", doneText || await text(A.page, "huddle-finish-stopped"));
  check(/Downloads stop working on \d{1,2} [A-Z][a-z]+/.test(doneText), "F4. the dialog says the delete date", doneText);
  await tid(A.page, "huddle-finish-close").click().catch(() => {});
  await until(A.page, () => /Finished — downloads until/.test(document.querySelector('[data-testid="huddle-state"]')?.textContent ?? ""));
  check(/Finished — downloads until \d{1,2} [A-Z][a-z]+/.test(await text(A.page, "huddle-state")), "F5. …and so does the PANEL", await text(A.page, "huddle-state"));

  /* ⚠⚠⚠ The server's own frozen snapshot: exactly ONE rectangle — the one before the freeze. */
  const fin = await fetch(`${base}/documents/A-101/final?round=1`, { headers: { authorization: `Bearer ${hostT}` } }).then((r) => r.json());
  const kept = (fin?.markups?.["A-101"] ?? []).filter((m) => m.type === "rectangle");
  check(kept.length === 1, "⚠⚠⚠ F6. no op from after the freeze was accepted — the frozen round holds exactly the rectangle drawn before it", `rectangles in the frozen round: ${kept.length}`);

  /* The report, through a real download link. */
  const links = await post(`${base}/links`, { recipients: ["probe@firm.example"] }, { authorization: `Bearer ${hostT}` });
  const report = (links.body?.links ?? []).find((l) => l.artifact === "Markup report.csv");
  check(links.status === 201 && !!report, "F7. the archive's artifacts are linkable — the report among them", JSON.stringify((links.body?.links ?? []).map((l) => l.artifact)));
  const csv = report ? await fetch(`${server.http}${report.path}`).then((r) => r.text()) : "";
  check(/bo@firm\.example/.test(csv) && /A-101/.test(csv), "F8. the downloaded report lists the attendee's markup, with its author and document", csv.split("\n").slice(0, 2).join(" | "));
} catch (e) {
  check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await A?.browser?.close().catch(() => {});
  await B?.browser?.close().catch(() => {});
  await server.stop();
}
console.log(`\n${ok.length}/${ok.length + bad.length} passed`);
process.exit(bad.length ? 1 : 0);
