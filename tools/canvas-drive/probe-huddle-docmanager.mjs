/**
 * PROBE — the document manager's ADD and RENAME (`spec.md` §63.5: "add, remove, rename,
 * reorder"; `docs/COLLAB_PLAN.md` H1.9), two browsers: host A, Markup attendee B.
 *
 * What it must prove, not "it rendered":
 * - the host adds an OPEN document to a running Huddle; it lands under a fresh id, and the
 *   other client's list shows it LIVE;
 * - ⚠ the added copy is remembered BY CONTENT in My Huddles (§63.10's offer depends on it);
 * - rename reaches the other client live; Escape cancels and changes nothing;
 * - a Markup attendee is offered neither.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { open } from "./drive.mjs";
import { bootHuddleServer, openCollabPanel, post } from "./huddleServer.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FIXTURES = process.env.AMED_FIXTURES || join(ROOT, "fixtures");
const ok = [], bad = [];
const check = (c, msg, detail = "") => { (c ? ok : bad).push(msg); console.log(`${c ? "✔" : "✖"} ${msg}${detail ? `\n      ${detail}` : ""}`); };
const tid = (p, n) => p.locator(`[data-testid="${n}"]`).first();
const until = (p, fn, arg, ms = 15000) => p.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const docRows = (p) => p.locator('[data-testid="huddle-doc-row"]').evaluateAll((es) => es.map((e) => `${e.getAttribute("data-doc")}=${e.querySelector('[data-testid="huddle-doc-open"]')?.textContent?.trim() ?? ""}`));

const server = await bootHuddleServer();
let A, B;
try {
  const pdf = readFileSync(join(FIXTURES, "multipage.pdf"));
  const sampleSha = createHash("sha256").update(readFileSync(join(FIXTURES, "sample.pdf"))).digest("hex");
  const h = await post(`${server.http}/huddles`, { title: "Manager probe", identity: "ann@firm.example", mode: "open", openRole: "markup" }, { authorization: `Bearer ${server.admin}` });
  const hostT = (await post(`${server.http}/huddles/join`, { code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey })).body.ticket;
  await fetch(`${server.http}/huddles/${h.body.huddleId}/documents/sample?name=A-101.pdf`, { method: "PUT", headers: { authorization: `Bearer ${hostT}` }, body: pdf });

  /* The host — with the harness's sample.pdf open, which is what it will add. */
  A = await open();
  await A.page.evaluate(({ entry }) => {
    const s = JSON.parse(localStorage.getItem("amalgative-settings") ?? "{}");
    s.collab = { ...(s.collab ?? {}), huddles: [entry] };
    localStorage.setItem("amalgative-settings", JSON.stringify(s));
  }, { entry: { huddleId: h.body.huddleId, server: server.http, title: "Manager probe", code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey, deviceToken: "", role: "host", state: "open", lastJoinedAt: Date.now() } });
  await A.page.reload();
  await A.page.waitForTimeout(1500);
  /* ⚠ The reload closed the harness's document — open sample.pdf again, the way a person does. */
  {
    const chooser = A.page.waitForEvent("filechooser", { timeout: 60_000 });
    await A.page.getByRole("button", { name: "File", exact: true }).click();
    await A.page.locator("button").filter({ hasText: /^Open…/ }).first().click();
    await (await chooser).setFiles(join(FIXTURES, "sample.pdf"));
    await A.page.waitForTimeout(4000);
  }
  await openCollabPanel(A.page);
  await A.page.locator('[data-testid="huddle-mine-row"] .pnl-linkbtn').first().click();
  await tid(A.page, "huddle-join-go").click();
  await until(A.page, () => /\bHost\b/.test(document.querySelector('[data-testid="huddle-state"]')?.textContent ?? ""));

  B = await open();
  await openCollabPanel(B.page);
  await tid(B.page, "huddle-open-join").click();
  await tid(B.page, "huddle-join-server").fill(server.http);
  await tid(B.page, "huddle-join-code").fill(h.body.code);
  await tid(B.page, "huddle-join-identity").fill("bo@firm.example");
  await tid(B.page, "huddle-join-go").click();
  await until(B.page, () => document.querySelectorAll('[data-testid="huddle-doc-row"]').length === 1);

  check((await B.page.locator('[data-testid="huddle-add-open"], [data-testid="huddle-doc-actions"]').count()) === 0,
    "M1. a Markup attendee is offered neither Add nor Rename", JSON.stringify(await docRows(B.page)));

  /* ── Add: the host's open sample.pdf, into a Huddle that already has a doc called "sample" ── */
  await tid(A.page, "huddle-add-open").click();
  await tid(A.page, "huddle-add").waitFor({ state: "visible", timeout: 5000 });
  await A.page.locator('[data-testid="huddle-add-docs"] [role="switch"]').first().click();
  await tid(A.page, "huddle-add-go").click();
  const added = await until(A.page, () => document.querySelector('[data-testid="huddle-add-upload"]')?.getAttribute("data-phase") === "done", null, 30000);
  await tid(A.page, "huddle-add-done").click();
  const live = await until(B.page, () => document.querySelectorAll('[data-testid="huddle-doc-row"]').length === 2);
  const rows = await docRows(B.page);
  check(added && live && rows.length === 2 && new Set(rows.map((r) => r.split("=")[0])).size === 2,
    "M2. the host ADDS an open document to a running Huddle — under a FRESH id beside the one it would have clashed with — and the other client sees it live", JSON.stringify(rows));
  /* Read from the live settings store (the dev server serves the same module instance). */
  const docs = await A.page.evaluate(async () => {
    const { useSettingsStore } = await import("/src/state/settingsStore.ts");
    return useSettingsStore.getState().settings.collab.huddles[0]?.docs ?? [];
  });
  check(docs.some((d) => d.sha256 === sampleSha), "⚠ M3. the added copy is remembered BY CONTENT in My Huddles — §63.10's offer matches on it", JSON.stringify(docs.map((d) => `${d.docId}:${d.sha256.slice(0, 8)}`)));

  /* ── Rename ── */
  const first = A.page.locator('[data-testid="huddle-doc-row"]').first();
  const docId = await first.getAttribute("data-doc");
  await first.locator('[data-testid="huddle-doc-actions"]').click();
  await A.page.locator('[role="menu"].context-menu [role="menuitem"]', { hasText: /^Rename…$/ }).first().click();
  await tid(A.page, "huddle-doc-rename-input").fill("Level 2 plan.pdf");
  await A.page.keyboard.press("Escape");
  await A.page.waitForTimeout(800);
  const afterEsc = await docRows(B.page);
  check(afterEsc.some((r) => r === `${docId}=A-101.pdf`), "M4. Escape cancels a rename — nothing changes", JSON.stringify(afterEsc));
  await first.locator('[data-testid="huddle-doc-actions"]').click();
  await A.page.locator('[role="menu"].context-menu [role="menuitem"]', { hasText: /^Rename…$/ }).first().click();
  await tid(A.page, "huddle-doc-rename-input").fill("Level 2 plan.pdf");
  await A.page.keyboard.press("Enter");
  const renamed = await until(B.page, (id) => document.querySelector(`[data-testid="huddle-doc-row"][data-doc="${id}"] [data-testid="huddle-doc-open"]`)?.textContent?.trim() === "Level 2 plan.pdf", docId);
  check(renamed, "M5. a rename reaches the other client LIVE — same id, new name", JSON.stringify(await docRows(B.page)));
} catch (e) {
  check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await A?.browser?.close().catch(() => {});
  await B?.browser?.close().catch(() => {});
  await server.stop();
}
console.log(`\n${ok.length}/${ok.length + bad.length} passed`);
process.exit(bad.length ? 1 : 0);
