/**
 * PROBE — the **Huddles panel** (panel id `collaboration`, `spec.md` §63.5 / §63.9,
 * `docs/COLLAB_PLAN.md` H1.9), driven: it is WIRED, it says what it is doing, and it
 * says what it cannot promise.
 *
 * ⚠⚠ **PORTED ON 2026-09-23, WHEN H1.9 REMOVED THE SAVED-ROOMS LIST THIS PROBE WAS
 * WRITTEN FOR.** It proved the rooms panel was wired: opened from the menu and not a
 * greyed stub; an empty list said what to do; the join-code exposure said its
 * consequence; the switch gated; a DEAD address walked dialling → retrying on screen
 * with the wait and the attempt; Leave stopped the loop. Every one of those still has a
 * subject on the Huddles panel, so the INTENT is kept and the surface is new.
 *
 * ## ⚠⚠ RULE 81: THE MODELS PROVE THE RULES, NOT THE SCREEN
 *
 * `huddlesModel.test.ts` and `useCollabSession.test.ts` say what every sentence should
 * be (`describeState`, `NAME_NOT_PROOF`, `CLOUD_NOT_AVAILABLE`). **None of them renders
 * anything**, so they all pass over a panel that computes the right answer and never
 * shows it. This reads the sentences OFF THE SCREEN.
 *
 * ## ⚠⚠⚠ IT STILL KILLS A SERVER ON PURPOSE — TWO WAYS
 *
 * 1. **Joining a dead address** (a port this probe bound and released, so nothing is
 *    listening) must FAIL, with a sentence naming the address, within seconds — not a
 *    dialog stuck on "Joining…", which is indistinguishable from a hung app. A join is
 *    ONE HTTP request and a refusal is never retried (`JoinHuddleDialog.tsx`), so the
 *    request is counted too.
 * 2. **A Huddle whose server DIES mid-session** (`bootHuddleServer`'s `stop()`): the
 *    control connection's backoff is REAL (`collabClient.ts`), so the open Huddle must
 *    walk to "Lost the connection… Trying again in Ns (attempt n)" ON SCREEN
 *    (`huddle-connection`) — and Leave must STOP it. The old rooms panel's first run
 *    found there was NO way out of a reconnect loop (the button asked "are we joined?",
 *    a question with a true answer), which is the denial-of-service-at-your-own-server
 *    `collabClient.ts`'s header exists to prevent. ▶ Here the loop's end is measured
 *    off the NETWORK — WebSocket creations to the dead port after Leave — not off the
 *    absence of a sentence, because a panel that stopped SAYING it retries is not a
 *    client that stopped retrying.
 *
 * ## ⚠⚠ §63.9 — THE HONESTY TEXT, ON SCREEN
 *
 * On a self-hosted server a name is a string the CLIENT declares with only the code
 * behind it (workspace `CLAUDE.md`, coupling 5). The owner's call is "say so", so:
 * the cloud note in Start AND Join (a cloud Huddle needs an account that does not
 * exist); the code warning in Join, with what the code LETS somebody do; the server
 * named on the open Huddle and on My Huddles rows (it is where the drawings are);
 * `huddle-not-proof` beside an unverified attendee; and a WRONG host key, which the
 * server does not refuse, SAID rather than silently joining someone as Markup who
 * believes they are hosting.
 *
 * ## What was dropped, and why
 *
 * - **Validation of `http://` addresses and `doc:` room ids** — the rooms editor that
 *   took them is gone; a Huddle address is normalised by `serverBase` and a room id is
 *   never typed. Nothing on screen is left to validate.
 * - **"The switch gates the connection"** — it no longer does: a Huddle dials only when
 *   the person acts. The switch's ONE job is the background ask of §63.10's offer
 *   (`huddles/carryOfferWatch.ts`), which `probe-huddle-carryoffer.mjs` drives. Here it
 *   is proved to be a real switch that PERSISTS, and to say what it does.
 * - **Peer count / "nobody here"** — the rooms roster is gone; the Huddle's people list
 *   is `probe-huddle-join.mjs`'s J10 and this probe's not-proof clause.
 *
 * Boots its own Huddle server (`huddleServer.mjs`); run like any probe:
 *   URL=http://localhost:1456/ PW_MODULES=~/.cache/pw/node_modules node tools/canvas-drive/probe-collabpanel.mjs
 */
import { createServer } from "node:net";
import { menuRowDisabled, open } from "./drive.mjs";
import { bootHuddleServer, post } from "./huddleServer.mjs";

/** A port nothing listens on: bind one, read it, release it. */
const deadPort = await new Promise((res, rej) => {
  const s = createServer();
  s.once("error", rej);
  s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); });
});

const server = await bootHuddleServer();
let stopped = false;
const port = new URL(server.http).port;
const hostPort = `127.0.0.1:${port}`;

const d = await open();
const page = d.page;
const tid = (name) => page.locator(`[data-testid="${name}"]`).first();
const textOf = async (name) => ((await tid(name).count()) ? ((await tid(name).textContent())?.trim() ?? "") : "");
const until = (fn, arg, ms = 10_000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);

/** ⚠ The menu row TOGGLES the panel, so open it only when it is not already open. */
const menuRow = async () => {
  await page.getByRole("button", { name: "Window", exact: true }).click();
  await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
  await page.locator(".menu-dropdown").getByRole("menuitem", { name: /^Panels\b/ }).first().hover();
  await page.waitForTimeout(350);
  return page.locator(".menu-submenu .menu-item").filter({ has: page.locator(".menu-label", { hasText: /^Collaboration$/ }) }).first();
};
const ensurePanel = async () => {
  if (await tid("huddles-panel").isVisible().catch(() => false)) return;
  await (await menuRow()).click();
  await tid("huddles-panel").waitFor({ state: "visible", timeout: 15_000 });
};

let joinPosts = 0;
page.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/huddles/join")) joinPosts++; });
let sockets = 0;
page.on("websocket", (ws) => { if (ws.url().includes(hostPort)) sockets++; });

try {
  /* A Huddle to join — set up over HTTP, outside the UI under test. */
  const h = await post(`${server.http}/huddles`, { title: "Level 4 review", identity: "ann@firm.example", mode: "open", openRole: "markup" }, { authorization: `Bearer ${server.admin}` });
  d.check(h.status === 201 && typeof h.body?.code === "string" && typeof h.body?.hostKey === "string",
    `setup: a real server made a Huddle, with a code and a host key — HTTP ${h.status}`);

  /* ── the door ───────────────────────────────────────────────────────────── */

  /**
   * ⚠⚠ **THE ROW MUST NOT BE DISABLED.** `menuRowDisabled` reads the class the menu
   * renders — `isDisabled()` is false for EVERY menu row (`drive.mjs`), which is how
   * this probe once asserted something that could not fail.
   * ⚠ And the panel must be CLOSED before the click, or "it opens" is a panel that
   * was already open and a menu row that did nothing.
   */
  d.check(!(await tid("huddles-panel").isVisible().catch(() => false)), "before the click, the Huddles panel is not open (so the click is what opens it)");
  const row = await menuRow();
  d.check((await row.count()) === 1, "Window ▸ Panels lists Collaboration");
  d.check(!(await menuRowDisabled(row)), "…and it is not a greyed-out stub");
  await row.click();
  const opened = await tid("huddles-panel").waitFor({ state: "visible", timeout: 15_000 }).then(() => true, () => false);
  d.check(opened && (await tid("collab-panel").isVisible()), "the Collaboration panel (Huddles tab) OPENS from the menu row");

  /* ── the empty state says what to do ────────────────────────────────────── */

  const empty = await textOf("huddles-empty");
  d.check(empty.length > 0, `an empty My Huddles says so — "${empty}"`);
  d.check(/Start one/.test(empty) && /join/.test(empty) && /server and code/.test(empty), "…and says what to DO, including what joining needs");
  d.check((await tid("huddle-open-start").isVisible()) && (await tid("huddle-open-join").isVisible()), "…with Start and Join beside it");

  /* ── the switch is a real switch, and it persists ───────────────────────── */

  const sw = page.locator('[data-testid="collab-enabled"] [role="switch"]');
  d.check((await sw.count()) === 1, "the background-check control is ONE role=switch (a Toggle, not a checkbox)");
  const swText = ((await sw.textContent()) ?? "").trim();
  d.check(/Check my Huddles in the background/.test(swText), `…labelled for its one job — "${swText.slice(0, 40)}…"`);
  /* ⚠ The explanation is a HINT LINE under the switch, not the toggle's own note (a note
     never shrinks, and ran out of the panel — found by the support site's screenshots). */
  const hintText = ((await page.locator('[data-testid="collab-enabled"] .hint').first().textContent().catch(() => "")) ?? "").trim();
  d.check(/finished/.test(hintText) && /nothing is asked/.test(hintText),
    "…and the line under it says what it asks, and what Off means");
  d.check((await sw.getAttribute("aria-checked")) === "false", "⚠⚠ it is OFF by default — a feature that dials out on its own is opt-in");
  await sw.click();
  await page.waitForTimeout(300);
  d.check((await sw.getAttribute("aria-checked")) === "true", "clicking it turns it on");

  /**
   * ⚠ Settings autosave is DEBOUNCED 800 ms (`App.tsx`), so a reload straight after the
   * click measures the debounce, not persistence — this probe's first run did exactly
   * that and read `false`. Wait for the ARTEFACT (the browser build's settings store,
   * `ipc/commands.ts` `amalgative-settings`), then reload and read the SCREEN.
   */
  const saved = await until(() => {
    try { return JSON.parse(localStorage.getItem("amalgative-settings") ?? "{}")?.collab?.backgroundCheck === true; } catch { return false; }
  }, null, 5000);
  d.check(saved, "…and the setting is WRITTEN (collab.backgroundCheck true in the saved settings)");

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2500);
  await ensurePanel();
  const swAfter = page.locator('[data-testid="collab-enabled"] [role="switch"]');
  d.check((await swAfter.count()) === 1 && (await swAfter.getAttribute("aria-checked")) === "true",
    `⚠⚠ …and a RELOAD keeps it on — the setting persisted, not just the React state (aria-checked ${await swAfter.getAttribute("aria-checked")})`);

  /* ── §63.9: the cloud note in Start AND Join ────────────────────────────── */

  const CLOUD = /Cloud Huddles need an Amalgative account, which is not available yet/;
  await tid("huddle-open-start").click();
  await tid("huddle-start").waitFor({ state: "visible", timeout: 5000 });
  const startNote = (await page.locator('[data-testid="huddle-start"] [data-testid="huddle-cloud-note"]').textContent().catch(() => ""))?.trim() ?? "";
  d.check(CLOUD.test(startNote) && /server your firm runs/.test(startNote), `⚠⚠ Start says a cloud Huddle needs an account that does not exist yet — "${startNote.slice(0, 50)}…"`);
  await page.locator('[data-testid="huddle-start"] button').filter({ hasText: /^Cancel$/ }).click();
  d.check(await until(() => !document.querySelector('[data-testid="huddle-start"]')), "…and Cancel closes it");

  await tid("huddle-open-join").click();
  await tid("huddle-join").waitFor({ state: "visible", timeout: 5000 });
  const joinNote = (await page.locator('[data-testid="huddle-join"] [data-testid="huddle-cloud-note"]').textContent().catch(() => ""))?.trim() ?? "";
  d.check(CLOUD.test(joinNote), `⚠⚠ …and so does Join — "${joinNote.slice(0, 50)}…"`);

  /**
   * ⚠⚠⚠ **THE CODE WARNING, AND WHAT IT LETS SOMEBODY DO.** On a self-hosted server the
   * code (and the password) is the whole access control. A warning that only says
   * "keep it safe" is not one a person can act on.
   */
  const warn = page.locator('[data-testid="huddle-join"] p').filter({ hasText: /Anyone with this code/ });
  d.check((await warn.count()) === 1, "Join states the join-code exposure");
  const warnText = ((await warn.first().textContent()) ?? "").trim();
  d.check(/can join/.test(warnText), `⚠⚠⚠ …and what the code lets somebody DO — "${warnText}"`);
  d.check(/Send it only to the people you mean to review with/.test(warnText), "…and what to do about it");

  /* ── ⚠⚠⚠ a dead address fails, and says WHERE ──────────────────────────── */

  const deadBase = `http://127.0.0.1:${deadPort}`;
  await tid("huddle-join-server").fill(deadBase);
  await tid("huddle-join-code").fill(h.body.code);
  await tid("huddle-join-identity").fill("bo@firm.example");
  const before = joinPosts;
  const t0 = Date.now();
  await tid("huddle-join-go").click();
  const said = await tid("huddle-join-message").waitFor({ state: "visible", timeout: 8000 }).then(() => true, () => false);
  const took = Date.now() - t0;
  const deadMsg = await textOf("huddle-join-message");
  d.check(said, `⚠⚠⚠ joining a dead address FAILS on screen rather than hanging — in ${took} ms`);
  d.check(deadMsg.includes(`127.0.0.1:${deadPort}`) && /Could not reach/.test(deadMsg), `⚠⚠ …with a sentence naming the address — "${deadMsg}"`);
  await page.waitForTimeout(2500); // long enough for a retry loop to show itself
  d.check(joinPosts - before === 1, `…ONE request for one click, no retry loop — ${joinPosts - before}`);
  d.check((await tid("huddle-join-go").textContent())?.trim() === "Join" && !(await tid("huddle-join-go").isDisabled()),
    "…and the dialog is usable again (not stuck on \"Joining…\")");

  /* ── a WRONG host key: joined, and TOLD ─────────────────────────────────── */

  d.check((await tid("huddle-join-hostkey").count()) === 0, "the host-key field is hidden until asked for");
  await tid("huddle-join-ashost").click();
  d.check(await tid("huddle-join-hostkey").isVisible(), "\"I am the host — I have the host key\" reveals it");
  await tid("huddle-join-server").fill(server.http);
  await tid("huddle-join-hostkey").fill("not-the-host-key-0000");
  await tid("huddle-join-go").click();
  const inAsMarkup = await until(() => /\bMarkup\b/.test(document.querySelector('[data-testid="huddle-state"]')?.textContent ?? ""));
  d.check(inAsMarkup, `a wrong host key JOINS (the server does not refuse it) — as ${await textOf("huddle-state")}`);
  const wrongKey = await textOf("huddle-problem");
  d.check(/host key was not accepted/.test(wrongKey) && /joined as markup/.test(wrongKey),
    `⚠⚠⚠ …and the panel SAYS the key was not accepted, rather than letting them believe they host — "${wrongKey}"`);

  /* ── §63.9 in the open Huddle: where it is, and what a name is worth ────── */

  const stateTitle = (await tid("huddle-state").getAttribute("title").catch(() => "")) ?? "";
  d.check(stateTitle === `Stored on ${hostPort}` || (await textOf("huddle-state")).includes(hostPort), `⚠⚠ the open Huddle names its server — "${stateTitle || await textOf("huddle-state")}"`);
  await until(() => document.querySelectorAll('[data-testid="huddle-person"]').length > 0);
  const people = await page.locator('[data-testid="huddle-person"]').count();
  const unverified = await page.locator('[data-testid="huddle-person-verified"]').filter({ hasText: /unverified/i }).count();
  /* Size first: the not-proof line is conditional on an unverified attendee existing. */
  d.check(people > 0 && unverified > 0, `the people list has an UNVERIFIED attendee to be honest about — ${unverified} of ${people}`);
  const notProofText = await textOf("huddle-not-proof");
  const notProofTitle = (await tid("huddle-not-proof").getAttribute("title").catch(() => "")) ?? "";
  const notProof = `${notProofText} ${notProofTitle}`;
  d.check(/a name is not proof/i.test(notProof) && (/under any name/i.test(notProof) || /Names are unverified/i.test(notProofText)), `⚠⚠⚠ …and says a name is not proof, beside the list — "${notProofText.slice(0, 60)}…"`);

  await tid("huddle-leave").click();
  d.check(await until(() => !document.querySelector('[data-testid="huddle-open"]')), "Leave closes the open Huddle");

  /* ── My Huddles: the row names its server, and its right-click menu works ─ */

  const rows = page.locator('[data-testid="huddle-mine-row"]');
  d.check((await rows.count()) === 1, `My Huddles now holds the Huddle — ${await rows.count()} row(s)`);
  const mineWhere = await textOf("huddle-mine-where");
  d.check(mineWhere.includes(`on ${hostPort}`), `⚠⚠ …and the row names its server — "${mineWhere}"`);

  await rows.first().click({ button: "right" });
  const menu = page.locator('[role="menu"].context-menu');
  await menu.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  const items = (await menu.locator('[role="menuitem"]').allTextContents()).map((s) => s.trim());
  d.check(items.length >= 3, `right-clicking a My Huddles row opens a menu — ${items.length} item(s)`);
  for (const want of ["Open…", "Copy join code", "Forget on this computer"]) {
    d.check(items.includes(want), `…offering "${want}" — got ${JSON.stringify(items)}`);
  }
  await menu.locator('[role="menuitem"]').filter({ hasText: /^Open…$/ }).click();
  const reopened = await tid("huddle-join").waitFor({ state: "visible", timeout: 5000 }).then(() => true, () => false);
  d.check(reopened && (await tid("huddle-join-server").inputValue()) === server.http && (await tid("huddle-join-code").inputValue()) === h.body.code,
    "…and Open… is WIRED — Join opens with this Huddle's server and code");
  /**
   * ⚠⚠ **THE WRONG KEY WAS NOT SAVED.** A remembered host key PREFILLS and HIDES the
   * host-key field; had the refused key been kept, this row would offer it on every
   * later join (`JoinHuddleDialog.tsx`: kept only once the server has ACCEPTED it).
   */
  d.check((await tid("huddle-join-ashost").count()) === 1, "⚠⚠ …and the refused host key was NOT remembered (the host-key offer is still there)");

  /* ── the RIGHT host key joins as Host ───────────────────────────────────── */

  await tid("huddle-join-identity").fill("ann@firm.example");
  await tid("huddle-join-ashost").click();
  await tid("huddle-join-hostkey").fill(h.body.hostKey);
  await tid("huddle-join-go").click();
  const inAsHost = await until(() => /\bHost\b/.test(document.querySelector('[data-testid="huddle-state"]')?.textContent ?? ""));
  d.check(inAsHost, `⚠⚠ the host key from the create response joins as HOST — ${await textOf("huddle-state")}`);
  d.check((await tid("huddle-problem").count()) === 0, "…with no not-accepted problem shown");
  d.check(await tid("huddle-host-controls").isVisible(), "…and the host's controls are offered");
  await until(() => !!document.querySelector('[data-testid="huddle-invite-not-proof"]'), null, 5000);
  const inviteNotProof = await textOf("huddle-invite-not-proof");
  d.check(/a name is not proof/.test(inviteNotProof), `⚠⚠ the invite editor says a name is not proof, while confirmation is not required — "${inviteNotProof.slice(0, 50)}…"`);
  await until(() => !document.querySelector('[data-testid="huddle-connection"]'));
  d.check((await tid("huddle-connection").count()) === 0, "while the control connection is joined, no connection warning is shown");

  /* ── ⚠⚠⚠ the server DIES mid-session ────────────────────────────────────── */

  const socketsBefore = sockets;
  /* Record EVERY sentence the connection line shows — on each DOM change, not by sampling —
     so the first retry, which lasts one second, is read rather than raced. */
  await page.evaluate(() => {
    const seen = [];
    window.__huddleConnSeen = seen;
    const note = () => {
      const t = document.querySelector('[data-testid="huddle-connection"]')?.textContent?.trim();
      if (t && seen[seen.length - 1] !== t) seen.push(t);
    };
    window.__huddleConnObs = new MutationObserver(note);
    window.__huddleConnObs.observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await server.stop();
  stopped = true;
  const lost = await until(() => /Lost the connection|Connecting/.test(document.querySelector('[data-testid="huddle-connection"]')?.textContent ?? ""), null, 15_000);
  d.check(lost, `⚠⚠⚠ a dead server is SAID on the open Huddle — "${await textOf("huddle-connection")}"`);
  /* ⚠ Attempt 2 or later: the backoff has actually cycled, not merely been scheduled once. */
  const retrying = await until(() => /Trying again in \d+s \(attempt ([2-9]|\d\d+)\)/.test(document.querySelector('[data-testid="huddle-connection"]')?.textContent ?? ""), null, 20_000);
  const retryText = await textOf("huddle-connection");
  d.check(retrying && /Trying again in \d+s/.test(retryText), `⚠⚠ retrying carries the WAIT — "${retryText}"`);
  d.check(/attempt \d+/.test(retryText), "…and which attempt it is on");
  /**
   * ⚠⚠ **"attempt 0" — FOUND BY THIS PROBE'S FIRST RUN (2026-09-23), fixed in
   * `useCollabSession.ts` the same day.** `collabClient` resets `attempt` to 0 on a join,
   * so after an ESTABLISHED connection dropped the first retry read "Trying again in 1s
   * (attempt 0)" — a number meaning nothing to a person. The old rooms probe could not
   * see it: it dialled a port that never answered, so `attempt` was already 1. The
   * sentence now names the NEXT attempt, and none on the first retry.
   */
  const seen = await page.evaluate(() => { window.__huddleConnObs?.disconnect(); return window.__huddleConnSeen ?? []; });
  const retries = seen.filter((s) => /Trying again in|Reconnecting in/.test(s));
  const numbers = retries.map((s) => /\(attempt (\d+)\)/.exec(s)?.[1]).filter(Boolean).map(Number);
  d.check(retries.length >= 2, `the connection line was read through the outage — ${retries.length} retry sentence(s): ${JSON.stringify(seen)}`);
  d.check(!/\(attempt/.test(retries[0] ?? "(attempt") && numbers.length > 0 && numbers.every((n) => n >= 2),
    `⚠⚠ …and it never says "attempt 0": the FIRST retry names no attempt, later ones the NEXT (${numbers.join(", ")}) — first: "${retries[0]}"`);
  d.check(await tid("huddle-leave").isVisible(), "…and Leave is on screen while it retries");
  const redials = sockets - socketsBefore;
  /* Size first — without a counted redial, "none after Leave" below would pass over nothing. */
  d.check(redials >= 1, `the client really is redialling the dead server — ${redials} WebSocket attempt(s) since it died`);

  await tid("huddle-leave").click();
  const afterLeave = sockets;
  await page.waitForTimeout(7000); // the next scheduled redial is ≤ 4 s away; a loop that survived would show
  d.check(sockets - afterLeave === 0, `⚠⚠⚠ LEAVE STOPS THE LOOP — ${sockets - afterLeave} WebSocket attempt(s) in 7 s after it (${redials} before)`);
  d.check((await tid("huddle-connection").count()) === 0 && (await tid("huddle-open").count()) === 0, "…and the panel is back to My Huddles, not a stale retry line");

  /* ── Forget, and the empty message comes back ───────────────────────────── */

  await rows.first().click({ button: "right" });
  await menu.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  await menu.locator('[role="menuitem"]').filter({ hasText: /^Forget on this computer$/ }).click();
  d.check(await until(() => document.querySelectorAll('[data-testid="huddle-mine-row"]').length === 0), "Forget (from the menu) takes the row off this computer");
  d.check((await textOf("huddles-empty")).length > 0, "…and the empty message comes back");
} catch (e) {
  d.check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  if (!stopped) await server.stop().catch(() => {});
}

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
process.exit(await d.report("§63.5/§63.9 — the Huddles panel: wired, honest about names and servers, and a way out of a dead server"));
