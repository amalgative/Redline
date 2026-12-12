/**
 * PROBE — Huddles ▸ Join a Huddle (`spec.md` §63.3, `docs/COLLAB_PLAN.md` §3).
 *
 * What it must prove, not "it rendered":
 * - a wrong code, a missing password and a wrong password each produce THEIR OWN sentence;
 * - ⚠ a wrong code and a Huddle that never existed read IDENTICALLY;
 * - ⚠⚠ NO RETRY LOOP after a refusal — exactly one request per click, counted off the
 *   network, with time for a loop to show itself;
 * - a right join lands on the Huddle — its title, the person's role, and ⚠ §63.9's
 *   "unverified" beside a typed name.
 *
 * Boots its own Huddle server (`huddleServer.mjs`); run like any probe:
 *   URL=http://localhost:1456/ PW_MODULES=~/.cache/pw/node_modules node tools/canvas-drive/probe-huddle-join.mjs
 */
import { open } from "./drive.mjs";
import { bootHuddleServer, openCollabPanel, post } from "./huddleServer.mjs";

const ok = [], bad = [];
const check = (c, msg, detail = "") => { (c ? ok : bad).push(msg); console.log(`${c ? "✔" : "✖"} ${msg}${detail ? `\n      ${detail}` : ""}`); };
const tid = (p, n) => p.locator(`[data-testid="${n}"]`).first();

const server = await bootHuddleServer();
let d;
try {
  /* A password-protected, invite-mode Huddle, and bo invited — set up over HTTP. */
  const h = await post(`${server.http}/huddles`, { title: "Level 3 review", identity: "ann@firm.example", mode: "invite", password: "pw-right" }, { authorization: `Bearer ${server.admin}` });
  const host = await post(`${server.http}/huddles/join`, { code: h.body.code, identity: "ann@firm.example", password: "pw-right", hostKey: h.body.hostKey });
  await post(`${server.http}/huddles/${h.body.huddleId}/invites`, { email: "bo@firm.example", role: "markup" }, { authorization: `Bearer ${host.body.ticket}` });
  check(h.status === 201 && host.status === 200, "setup: a real server made a Huddle and invited bo");

  d = await open();
  const page = d.page;
  let joins = 0;
  page.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/huddles/join")) joins++; });
  await openCollabPanel(page);
  await tid(page, "huddle-open-join").click();
  await tid(page, "huddle-join").waitFor({ state: "visible", timeout: 5000 });

  const attempt = async (code, password) => {
    await tid(page, "huddle-join-server").fill(server.http);
    await tid(page, "huddle-join-code").fill(code);
    await tid(page, "huddle-join-password").fill(password);
    await tid(page, "huddle-join-identity").fill("bo@firm.example");
    const before = joins;
    await tid(page, "huddle-join-go").click();
    await tid(page, "huddle-join-message").waitFor({ state: "visible", timeout: 8000 });
    await page.waitForTimeout(2500); // long enough for a retry loop to show itself
    return { text: (await tid(page, "huddle-join-message").textContent())?.trim() ?? "", sent: joins - before };
  };

  const wrong = await attempt("WRNG-CODE-XXXX", "pw-right");
  check(/not a Huddle on this server/.test(wrong.text), "J1. a wrong code says the code is not a Huddle here", wrong.text);
  check(wrong.sent === 1, "⚠⚠ J2. ONE request for one click — no retry loop after a refusal", `requests: ${wrong.sent}`);

  /* A code no Huddle on this server ever had, in the right shape. */
  const absent = await attempt("ABCD-EFGH-JKMN", "");
  check(absent.text === wrong.text, "⚠ J3. a Huddle that never existed reads IDENTICALLY to a wrong code", `"${absent.text}" vs "${wrong.text}"`);

  const noPw = await attempt(h.body.code, "");
  check(/needs a password/.test(noPw.text), "J4. a missing password says a password is needed", noPw.text);
  const badPw = await attempt(h.body.code, "pw-wrong");
  check(/password is not right/.test(badPw.text), "J5. a wrong password says the password is not right", badPw.text);
  check(new Set([wrong.text, noPw.text, badPw.text]).size === 3, "J6. the three refusals are three different sentences");
  check(noPw.sent === 1 && badPw.sent === 1, "⚠⚠ J7. still no retry loop, for either password refusal", `requests: ${noPw.sent}, ${badPw.sent}`);

  /* The right answer. */
  await tid(page, "huddle-join-code").fill(h.body.code);
  await tid(page, "huddle-join-password").fill("pw-right");
  await tid(page, "huddle-join-go").click();
  await tid(page, "huddle-open").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
  await page.waitForFunction(() => document.querySelector('[data-testid="huddle-title"]')?.textContent?.includes("Level 3 review"), null, { timeout: 10000 }).catch(() => {});
  const title = (await tid(page, "huddle-title").textContent().catch(() => ""))?.trim();
  const state = (await tid(page, "huddle-state").textContent().catch(() => ""))?.trim();
  check(title === "Level 3 review", "J8. a right join lands on the Huddle — its title from the control room", `"${title}"`);
  check(/you: Markup/.test(state ?? ""), "J9. …with the person's role", `"${state}"`);
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="huddle-person"]')].some((e) => e.textContent?.includes("bo@firm.example")), null, { timeout: 8000 }).catch(() => {});
  const me = page.locator('[data-testid="huddle-person"]').filter({ hasText: "bo@firm.example" }).first();
  const badge = (await me.locator('[data-testid="huddle-person-verified"]').textContent().catch(() => ""))?.trim() ?? "";
  check(/unverified/.test(badge), "⚠⚠ J10. §63.9 — a typed name is shown as UNVERIFIED, on screen", `"${badge}"`);
  check(await tid(page, "huddle-join").count() === 0, "J11. the dialog closed on success");
} catch (e) {
  check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await d?.browser?.close().catch(() => {});
  await server.stop();
}
console.log(`\n${ok.length}/${ok.length + bad.length} passed`);
process.exit(bad.length ? 1 : 0);
