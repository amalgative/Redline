/**
 * PROBE — the Plan Room panel: create, add, join, open, check-out, check-in, history, break
 * (`spec.md` §64.1–§64.5; `docs/COLLAB_PLAN.md` §3 "Plan Room browse / check-out"). Two
 * browsers on a REAL self-hosted server: host A (ann), Markup member B (bo).
 *
 * What it must prove, not "it rendered":
 * - A CREATES a Plan Room from the dialog — the host code typed — and the code and ⚠ host key
 *   are shown once; the drawing A has open is ADDED as v1 (read back from B's tree, not A's);
 * - B JOINS with the code and sees the file; the §63.9 honesty is on screen for B (a name is
 *   not proof; stored on <server>, in <folder>);
 * - ⚠⚠⚠ the second client's check-out REFUSAL NAMES THE HOLDER AND THE DATE — B opened the
 *   dialog before A took the lock, so B's click reaches the server and is refused there;
 * - B's tree says "Checked out by ann@… since <date>" (the holder everywhere the file appears);
 * - A CHECKS IN a different PDF → v2; B's history is newest first with v1 marked SUPERSEDED,
 *   and v1 opened from the history carries the SUPERSEDED banner on its canvas;
 * - ⚠⚠ breaking a lock shows the server's WARNING before anything is broken (the lock is
 *   still held while the dialog is up), and only the confirm releases it.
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
const fileRow = (p) => p.locator('[data-testid="planroom-file"]').first();
const today = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(Date.now());

/** Open a file row's ⋯ menu and click an item by its label. */
async function fileMenu(p, label) {
  await fileRow(p).locator('[data-testid="planroom-file-actions"]').click();
  await p.waitForTimeout(300);
  const item = p.locator(".context-menu button, .context-menu [role=menuitem]").filter({ hasText: new RegExp(`^${label}`) }).first();
  if (!(await item.count())) { await p.keyboard.press("Escape"); return false; }
  await item.click();
  return true;
}

const server = await bootHuddleServer({ hostCode: "PROBE-HOST-CODE" });
let A, B;
try {
  check(hasPlanrooms(server.servers), "P0. the servers checkout the probe booted HAS the Plan Room", server.servers);

  /* ── A creates ─────────────────────────────────────────────────────────── */
  A = await open();
  await openPlanroomPanel(A.page);
  await tid(A.page, "planroom-open-create").click();
  await tid(A.page, "planroom-create").waitFor({ state: "visible", timeout: 5000 });
  check((await text(A.page, "planroom-cloud-note")).includes("not available yet"), "P1. the Create dialog says cloud is not available — no field pretends it is", await text(A.page, "planroom-cloud-note"));
  await tid(A.page, "planroom-create-server").fill(server.http);
  await tid(A.page, "planroom-create-hostcode").fill("PROBE-HOST-CODE");
  await tid(A.page, "planroom-create-title").fill("Tower B drawings");
  await tid(A.page, "planroom-create-identity").fill("ann@firm.example");
  await A.page.getByRole("combobox", { name: "Who may join" }).click();
  await A.page.getByRole("option", { name: "Anyone with the code" }).click();
  await tid(A.page, "planroom-create-go").click();
  await tid(A.page, "planroom-create-result").waitFor({ state: "visible", timeout: 15000 });
  const code = await text(A.page, "planroom-create-code");
  const hostKey = await text(A.page, "planroom-create-hostkey");
  check(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code) && hostKey.length >= 40, "P2. the join code and the host key are shown once", `${code} · key ${hostKey.length} chars`);
  await tid(A.page, "planroom-create-done").click();
  check(await until(A.page, () => /\bHost\b/.test(document.querySelector('[data-testid="planroom-role"]')?.textContent ?? "")), "P3. the creator is in it, as Host", await text(A.page, "planroom-role"));

  /* ── A adds the drawing it has open ────────────────────────────────────── */
  await tid(A.page, "planroom-add-open").click();
  await tid(A.page, "planroom-add").waitFor({ state: "visible", timeout: 5000 });
  await A.page.locator('[data-testid="planroom-add-docs"] [role="switch"]').first().click();
  await tid(A.page, "planroom-add-go").click();
  const added = await until(A.page, () => document.querySelector('[data-testid="planroom-add-upload"]')?.getAttribute("data-phase") === "done", null, 30000);
  check(added, "P4. the open drawing uploads as v1", await text(A.page, "planroom-add-summary"));
  await tid(A.page, "planroom-add-done").click();

  /* ── B joins ───────────────────────────────────────────────────────────── */
  B = await open();
  await openPlanroomPanel(B.page);
  await tid(B.page, "planroom-open-join").click();
  await tid(B.page, "planroom-join-server").fill(server.http);
  await tid(B.page, "planroom-join-code").fill(code);
  await tid(B.page, "planroom-join-identity").fill("bo@firm.example");
  await tid(B.page, "planroom-join-go").click();
  const listed = await until(B.page, () => document.querySelectorAll('[data-testid="planroom-file"]').length === 1);
  check(listed && (await fileRow(B.page).getAttribute("data-version")) === "1", "⚠⚠ P5. B, who joined with the code, SEES the file A added — at v1 (the server's tree, not A's dialog)",
    await fileRow(B.page).textContent().catch(() => ""));
  check(/\bMarkup\b/.test(await text(B.page, "planroom-role")), "P6. B is Markup (open mode)", await text(B.page, "planroom-role"));
  const stored = await text(B.page, "planroom-stored");
  const storedTitle = (await tid(B.page, "planroom-stored").getAttribute("title")) ?? "";
  check(
    stored.startsWith(`Stored on ${server.http.replace(/^https?:\/\//, "")}`) && /on that computer/.test(storedTitle),
    "⚠ P7. §64.14 — B is told WHERE the drawings are: the server and its folder",
    `${stored} (${storedTitle})`,
  );
  check(/names unverified/.test(stored) && /a name is not proof/.test(storedTitle), "⚠ P8. §63.9 — the name-is-not-proof sentence is on screen", `${stored} (${storedTitle})`);

  /* ── the race: B opens Check out, A takes the lock, B's click is refused by the SERVER ── */
  check(await fileMenu(B.page, "Check out"), "P9. B is offered Check out… on a free file");
  await tid(B.page, "planroom-checkout").waitFor({ state: "visible", timeout: 5000 });
  check(await fileMenu(A.page, "Check out"), "P10. A is offered Check out… too");
  await tid(A.page, "planroom-checkout-note").fill("revising the stair");
  await tid(A.page, "planroom-checkout-go").click();
  await tid(A.page, "planroom-checkout").waitFor({ state: "hidden", timeout: 10000 });
  await tid(B.page, "planroom-checkout-go").click();
  await tid(B.page, "planroom-checkout-message").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
  const refusal = await text(B.page, "planroom-checkout-message");
  const iso = new Date().toISOString().slice(0, 10);
  check(refusal === `Checked out by ann@firm.example since ${iso} (drawing lock)`,
    "⚠⚠⚠ P11. B's check-out is REFUSED by the server, and the refusal NAMES THE HOLDER AND THE DATE", `"${refusal}"`);
  await B.page.getByRole("button", { name: "Cancel", exact: true }).click();
  await tid(B.page, "planroom-refresh").click();
  check(await until(B.page, () => /Checked out by ann@firm\.example since/.test(document.querySelector('[data-testid="planroom-file-checkout"]')?.textContent ?? "")),
    "⚠⚠ P12. B's tree says who holds it and since when — everywhere the file appears", await text(B.page, "planroom-file-checkout"));
  check((await text(B.page, "planroom-file-checkout")).includes(`since ${today} (drawing lock) — “revising the stair”`), "P13. …with the date in words, the lock mode and the holder's note", await text(B.page, "planroom-file-checkout"));
  check(!(await fileMenu(B.page, "Check out")), "P14. B is no longer offered Check out… on a held file");
  check(!(await fileMenu(B.page, "Break check-out")), "P15. …nor Break (host only)");

  /* ── A checks in a different PDF → v2 ──────────────────────────────────── */
  check(await fileMenu(A.page, "Check in"), "P16. the holder is offered Check in…");
  await tid(A.page, "planroom-checkin").waitFor({ state: "visible", timeout: 5000 });
  const chooser = A.page.waitForEvent("filechooser", { timeout: 30000 });
  await tid(A.page, "planroom-checkin-choose").click();
  await (await chooser).setFiles(join(FIXTURES, "multipage.pdf"));
  await tid(A.page, "planroom-checkin-diskfile").waitFor({ state: "visible", timeout: 10000 });
  await tid(A.page, "planroom-checkin-note").fill("stair moved");
  await tid(A.page, "planroom-checkin-go").click();
  await tid(A.page, "planroom-checkin-result").waitFor({ state: "visible", timeout: 20000 }).catch(() => {});
  check((await text(A.page, "planroom-checkin-result")) === "Checked in as v2. The check-out is released.", "P17. the check-in made v2 and released the lock", await text(A.page, "planroom-checkin-result"));
  await tid(A.page, "planroom-checkin-done").click();

  /* ── B's history: newest first, the superseded one unmistakable ───────── */
  await tid(B.page, "planroom-refresh").click();
  check(await until(B.page, () => document.querySelector('[data-testid="planroom-file"]')?.getAttribute("data-version") === "2" && !document.querySelector('[data-testid="planroom-file-checkout"]')),
    "P18. B's tree shows v2, and no check-out");
  await fileRow(B.page).locator('[data-testid="planroom-file-history"]').click();
  await until(B.page, () => document.querySelectorAll('[data-testid="planroom-version"]').length === 2);
  const versions = await B.page.locator('[data-testid="planroom-version"]').evaluateAll((es) => es.map((e) => `${e.getAttribute("data-version")}:${e.getAttribute("data-status")}:${e.querySelector('[data-testid="planroom-version-status"]')?.textContent}`));
  check(versions.join(" ") === "2:current:CURRENT 1:superseded:SUPERSEDED", "⚠⚠ P19. history is newest first; v1 is marked SUPERSEDED in words, not a shade", versions.join(" "));
  const tagColour = await B.page.locator('[data-testid="planroom-version"][data-version="1"] [data-testid="planroom-version-status"]').evaluate((e) => getComputedStyle(e).borderTopStyle + " " + getComputedStyle(e).fontWeight);
  check(/^solid 700$/.test(tagColour), "P20. …in a bordered, bold tag (the class resolves)", tagColour);
  check((await B.page.locator('[data-testid="planroom-version"][data-version="2"]').textContent())?.includes("ann@firm.example") && (await B.page.locator('[data-testid="planroom-version"][data-version="2"]').textContent())?.includes("“stair moved”"),
    "P21. each version says who, when and the note", await B.page.locator('[data-testid="planroom-version"][data-version="2"]').textContent());
  await B.page.locator('[data-testid="planroom-version"][data-version="1"] [data-testid="planroom-version-open"]').click();
  const banner = await until(B.page, () => document.querySelector('[data-testid="huddle-readonly"]')?.getAttribute("data-reason") === "superseded", null, 20000);
  check(banner && /v1 of .* — SUPERSEDED by v2/.test((await tid(B.page, "huddle-readonly").textContent()) ?? ""), "⚠⚠ P22. v1 opened from the history is read-only and its canvas SAYS it is superseded", await tid(B.page, "huddle-readonly").textContent().catch(() => ""));

  /* ── break: the warning FIRST, and the lock still held while it is shown ── */
  check(await fileMenu(B.page, "Check out"), "P23. B checks out the new version");
  await tid(B.page, "planroom-checkout-go").click();
  await tid(B.page, "planroom-checkout").waitFor({ state: "hidden", timeout: 10000 });
  await tid(A.page, "planroom-refresh").click();
  await until(A.page, () => /bo@firm\.example/.test(document.querySelector('[data-testid="planroom-file-checkout"]')?.textContent ?? ""));
  check(await fileMenu(A.page, "Break check-out"), "P24. the host is offered Break check-out…");
  await tid(A.page, "planroom-break-warning").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
  const warning = await text(A.page, "planroom-break-warning");
  check(/bo@firm\.example's unpublished work/.test(warning), "⚠⚠ P25. the server's WARNING is shown — whose work is lost — before anything is broken", warning);
  const planroomId = (await A.page.evaluate(async () => (await import("/src/ui/planroomSession.ts")).usePlanroomStore.getState().planroomId));
  const t = (await post(`${server.http}/planrooms/join`, { code, identity: "probe@firm.example" })).body.ticket;
  const mid = await (await fetch(`${server.http}/planrooms/${planroomId}`, { headers: { authorization: `Bearer ${t}` } })).json();
  check(mid.files?.[0]?.checkout?.holder === "bo@firm.example", "⚠⚠ P26. …and the lock is STILL HELD while the warning is up (the server, asked directly)", JSON.stringify(mid.files?.[0]?.checkout));
  await tid(A.page, "planroom-break-go").click();
  await tid(A.page, "planroom-break").waitFor({ state: "hidden", timeout: 10000 }).catch(() => {});
  const after = await (await fetch(`${server.http}/planrooms/${planroomId}`, { headers: { authorization: `Bearer ${t}` } })).json();
  check(after.files?.[0]?.checkout === null, "P27. the confirm broke it", JSON.stringify(after.files?.[0]?.checkout));
} catch (e) {
  check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await A?.browser?.close().catch(() => {});
  await B?.browser?.close().catch(() => {});
  await server.stop();
}
console.log(`\n${ok.length}/${ok.length + bad.length} passed`);
process.exit(bad.length ? 1 : 0);
