/**
 * PROBE — Plan Room share links and Huddles started from it (`spec.md` §64.12, §64.4; servers
 * `docs/PLANROOM.md` §7, §9.1). One browser, the Plan Room's HOST, on a REAL server.
 *
 * What it must prove, not "it rendered":
 * - ⚠⚠ the share dialog says, BEFORE a link is made, that "no download" is a request, not a
 *   lock, and that a link reaches only people who can reach this server (§63.9);
 * - the link is shown ONCE; it SERVES the version it names (inline when no-download) — read
 *   with a plain fetch, as a recipient would; reopened, the dialog lists it with its open
 *   COUNT and never shows the link again; Revoke kills it;
 * - a link made from an OLD version's history row serves THAT version's bytes after a newer
 *   check-in (a link names bytes, never "whatever is current");
 * - ⚠⚠ Start a Huddle says why it wants a host code, and a WRONG code is refused in words;
 *   with the right one the Huddle is made over the version (no re-upload) and is remembered;
 * - ⚠⚠⚠ when that Huddle FINISHES, the file's history shows its markup set on the version it
 *   reviewed and the file did NOT gain a version; after a later check-in the set says
 *   "reviewed at v2; current is v3".
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { open } from "./drive.mjs";
import { bootHuddleServer, hasPlanrooms, openPlanroomPanel, post, seedPlanroom, sha256Hex } from "./huddleServer.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FIXTURES = process.env.AMED_FIXTURES || join(ROOT, "fixtures");
const ok = [], bad = [];
const check = (c, msg, detail = "") => { (c ? ok : bad).push(msg); console.log(`${c ? "✔" : "✖"} ${msg}${detail ? `\n      ${detail}` : ""}`); };
const tid = (p, n) => p.locator(`[data-testid="${n}"]`).first();
const text = async (p, n) => ((await tid(p, n).count()) ? ((await tid(p, n).textContent())?.trim() ?? "") : "");
const until = (p, fn, arg, ms = 15000) => p.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

const HOST_CODE = "PROBE-HOST-CODE";
const server = await bootHuddleServer({ hostCode: HOST_CODE });
let A;
try {
  check(hasPlanrooms(server.servers), "S0. the servers checkout the probe booted HAS the Plan Room", server.servers);
  const V1 = readFileSync(join(FIXTURES, "sample.pdf"));
  const V2 = readFileSync(join(FIXTURES, "multipage.pdf"));
  const pr = await seedPlanroom(server, { identity: "ann@firm.example", files: [{ name: "A-101.pdf", bytes: V1 }] });
  const fileId = pr.files[0].fileId;
  const fbase = `${server.http}/planrooms/${pr.planroomId}/files/${fileId}`;
  const hostAuth = { authorization: `Bearer ${pr.hostTicket}` };
  const checkIn = async (bytes, note) => {
    await post(`${fbase}/checkout`, {}, hostAuth);
    const r = await fetch(`${fbase}/checkin?sha256=${await sha256Hex(bytes)}&note=${encodeURIComponent(note)}`, { method: "PUT", headers: hostAuth, body: bytes });
    return r.status;
  };
  check((await checkIn(V2, "revised")) === 200, "S1. v2 checked in over HTTP (setup)");

  A = await open();
  await openPlanroomPanel(A.page);
  await tid(A.page, "planroom-open-join").click();
  await tid(A.page, "planroom-join-server").fill(server.http);
  await tid(A.page, "planroom-join-code").fill(pr.code);
  await tid(A.page, "planroom-join-identity").fill("ann@firm.example");
  await tid(A.page, "planroom-join-ashost").click();
  await tid(A.page, "planroom-join-hostkey").fill(pr.hostKey);
  await tid(A.page, "planroom-join-go").click();
  check(await until(A.page, () => /you: Host/.test(document.querySelector('[data-testid="planroom-role"]')?.textContent ?? "")), "S2. joined as Host with the host key", await text(A.page, "planroom-role"));
  await until(A.page, () => document.querySelectorAll('[data-testid="planroom-file"]').length === 1);

  /* ── share the current version ─────────────────────────────────────────── */
  const menu = async (label) => {
    await tid(A.page, "planroom-file-actions").click();
    await A.page.waitForTimeout(300);
    await A.page.locator(".context-menu [role=menuitem]").filter({ hasText: new RegExp(`^${label}`) }).first().click();
  };
  await menu("Share");
  await tid(A.page, "planroom-share").waitFor({ state: "visible", timeout: 5000 });
  check(/only for people who can reach this server/.test(await text(A.page, "planroom-share-reach")), "⚠⚠ S3. BEFORE a link exists, the dialog says a link reaches only people who can reach this server", await text(A.page, "planroom-share-reach"));
  check(/is a request, not a lock/.test(await text(A.page, "planroom-share-nodownload")), "⚠⚠ S4. …and that no-download is a request, not a lock", await text(A.page, "planroom-share-nodownload"));
  await A.page.locator('[data-testid="planroom-share"] [role="switch"]').filter({ hasText: /No download/ }).first().click().catch(async () => {
    await A.page.getByRole("switch", { name: /No download/ }).click();
  });
  await tid(A.page, "planroom-share-go").click();
  await tid(A.page, "planroom-share-result").waitFor({ state: "visible", timeout: 10000 });
  const url = await text(A.page, "planroom-share-url");
  check(/\/s\/[A-Za-z0-9_-]{20,}$/.test(url) && /only time the link is shown/.test(await text(A.page, "planroom-share-once")), "S5. the link is shown, with the warning that this is the only time", url);
  const got = await fetch(url);
  const gotBytes = new Uint8Array(await got.arrayBuffer());
  check(got.status === 200 && same([...gotBytes.slice(0, 64)], [...V2.subarray(0, 64)]) && gotBytes.length === V2.length, "⚠ S6. the link SERVES v2's bytes — fetched as a recipient would", `${got.status} ${gotBytes.length} bytes`);
  check(/^inline/.test(got.headers.get("content-disposition") ?? ""), "S7. …inline, because no-download was asked for", got.headers.get("content-disposition") ?? "");
  await tid(A.page, "planroom-share-done").click();

  await menu("Share");
  await tid(A.page, "planroom-share").waitFor({ state: "visible", timeout: 5000 });
  await until(A.page, () => document.querySelectorAll('[data-testid="planroom-share-link"]').length === 1);
  const row = (await tid(A.page, "planroom-share-link").textContent()) ?? "";
  check(/^v2 · opened 1 time/.test(row) && /no download/.test(row), "⚠ S8. reopened, the link is LISTED with its open count (1)", row);
  check((await tid(A.page, "planroom-share-url").count()) === 0 && !(await A.page.locator('[data-testid="planroom-share"]').textContent())?.includes(url), "⚠⚠ S9. …and the link itself is never shown again");
  check(/not who opened it/.test(await text(A.page, "planroom-share-count-note")), "S10. the count is said to be a count, not who", await text(A.page, "planroom-share-count-note"));
  await tid(A.page, "planroom-share-revoke").click();
  await until(A.page, () => document.querySelector('[data-testid="planroom-share-link"]')?.getAttribute("data-revoked") === "yes");
  check((await fetch(url)).status !== 200, "S11. Revoke kills the link");
  await A.page.getByRole("button", { name: "Close", exact: true }).click();

  /* ── share v1 from the history — it keeps serving v1 ──────────────────── */
  await tid(A.page, "planroom-file-history").click();
  await until(A.page, () => document.querySelectorAll('[data-testid="planroom-version"]').length === 2);
  await A.page.locator('[data-testid="planroom-version"][data-version="1"] [data-testid="planroom-version-share"]').click();
  await tid(A.page, "planroom-share").waitFor({ state: "visible", timeout: 5000 });
  check((await A.page.locator('[data-testid="planroom-share"] .modal-head').textContent())?.includes("Share v1 of A-101.pdf"), "S12. sharing from v1's history row shares v1");
  await tid(A.page, "planroom-share-go").click();
  await tid(A.page, "planroom-share-result").waitFor({ state: "visible", timeout: 10000 });
  const url1 = await text(A.page, "planroom-share-url");
  await tid(A.page, "planroom-share-done").click();
  const g1 = new Uint8Array(await (await fetch(url1)).arrayBuffer());
  check(g1.length === V1.length && same([...g1.slice(0, 64)], [...V1.subarray(0, 64)]), "⚠⚠ S13. the v1 link serves v1 — a link names bytes, not \"whatever is current\"", `${g1.length} bytes (v1 ${V1.length}, v2 ${V2.length})`);

  /* ── start a Huddle from the file ─────────────────────────────────────── */
  await tid(A.page, "planroom-huddle-open").click();
  await tid(A.page, "planroom-huddle").waitFor({ state: "visible", timeout: 5000 });
  check(/a Plan Room role alone is not the server's permission/.test(await text(A.page, "planroom-huddle-hostcode-note")), "S14. the dialog says WHY it wants the server's host code", await text(A.page, "planroom-huddle-hostcode-note"));
  await tid(A.page, "planroom-huddle-title").fill("Stair review");
  await A.page.locator('[data-testid="planroom-huddle-files"] [role="switch"]').first().click();
  await tid(A.page, "planroom-huddle-hostcode").fill("WRONG-CODE");
  await tid(A.page, "planroom-huddle-go").click();
  await tid(A.page, "planroom-huddle-message").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
  check((await text(A.page, "planroom-huddle-message")) === "That host code does not allow starting a Huddle on this server.", "⚠ S15. a WRONG host code is refused in words", await text(A.page, "planroom-huddle-message"));
  await tid(A.page, "planroom-huddle-hostcode").fill(HOST_CODE);
  await tid(A.page, "planroom-huddle-go").click();
  await tid(A.page, "planroom-huddle-result").waitFor({ state: "visible", timeout: 15000 });
  check((await text(A.page, "planroom-huddle-docs")) === "Reviewing: A-101 (v2).pdf", "⚠ S16. the Huddle reviews v2 — named with its version", await text(A.page, "planroom-huddle-docs"));
  const hcode = await text(A.page, "planroom-huddle-code");
  const hkey = await text(A.page, "planroom-huddle-hostkey");
  const mine = await A.page.evaluate(async () => (await import("/src/state/settingsStore.ts")).useSettingsStore.getState().settings.collab.huddles.map((h) => ({ title: h.title, hostKey: h.hostKey })));
  check(mine.some((h) => h.title === "Stair review" && h.hostKey === hkey && hkey.length >= 40), "⚠ S17. the Huddle and its HOST KEY are kept in My Huddles", JSON.stringify(mine.map((h) => h.title)));
  await tid(A.page, "planroom-huddle-done").click();

  /* Finish the round over HTTP, as the host (the Huddle's own finish is probed elsewhere). */
  const hj = await post(`${server.http}/huddles/join`, { code: hcode, identity: "ann@firm.example", hostKey: hkey });
  const hid = hj.body.huddleId;
  const hauth = { authorization: `Bearer ${hj.body.ticket}` };
  const fin = await post(`${server.http}/huddles/${hid}/finish`, {}, hauth);
  const done = await post(`${server.http}/huddles/${hid}/complete`, { artifacts: [] }, hauth);
  check(fin.status === 200 && done.status === 200, "S18. the Huddle finished (HTTP, host)", `${fin.status} ${done.status}`);

  await tid(A.page, "planroom-refresh").click();
  await tid(A.page, "planroom-file-history").click(); // hide
  await tid(A.page, "planroom-file-history").click(); // show, re-read
  const setShown = await until(A.page, () => !!document.querySelector('[data-testid="planroom-markupset-line"]'));
  const line = await text(A.page, "planroom-markupset-line");
  check(setShown && line === "Huddle: Stair review, Round 1 — 0 markups · reviewed at v2 (current)", "⚠⚠ S19. the finished round is a MARKUP SET on v2, beside the version it reviewed", line);
  check((await A.page.locator('[data-testid="planroom-file"]').getAttribute("data-version")) === "2" && (await A.page.locator('[data-testid="planroom-version"]').count()) === 2,
    "⚠⚠⚠ S20. …and the file did NOT gain a version — a review is not a new drawing");

  const v3 = Buffer.concat([V2, Buffer.from("\n% v3\n")]);
  check((await checkIn(v3, "stair moved again")) === 200, "S21. (setup) v3 checked in over HTTP");
  await tid(A.page, "planroom-refresh").click();
  await tid(A.page, "planroom-file-history").click();
  await tid(A.page, "planroom-file-history").click();
  const moved = await until(A.page, () => /current is v\d/.test(document.querySelector('[data-testid="planroom-markupset-line"]')?.textContent ?? ""));
  const line2 = await text(A.page, "planroom-markupset-line");
  check(moved && line2.endsWith("· reviewed at v2; current is v3"), "⚠⚠ S22. after later check-ins the set says \"reviewed at v2; current is v3\" — the question a reviewer asks", line2);
} catch (e) {
  check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await A?.browser?.close().catch(() => {});
  await server.stop();
}
console.log(`\n${ok.length}/${ok.length + bad.length} passed`);
process.exit(bad.length ? 1 : 0);
