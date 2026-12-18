/**
 * PROBE — §63.5's counts, two browsers against a REAL Huddle server: the host ann (A) and
 * bo (B, Markup). "The open Huddle: its documents (name, status, page count, how many
 * markups, who is looking at it), its people (… and what they are looking at)", and My
 * Huddles' "how many people are in it now".
 *
 * ⚠⚠ Every number the panel shows is read against something OTHER than the frame the panel
 * rendered from — or a server that counted wrong, and a panel that faithfully showed it,
 * would pass together:
 * - markups: a raw socket of this probe joins the document's room and counts its WELCOME
 *   snapshot — the room's own answer;
 * - "looking": B's own document store (which document is in front, which page);
 * - pages: the host's own copy's page count, and the server's join reply;
 * - My Huddles' "N others": a fresh HTTP join's `othersHere`, taken at the same moment.
 *
 * What it must prove, not "it rendered":
 * - C1 a document added from an OPEN copy carries its page count; one uploaded with none says
 *   "— pages" until this computer has its own copy;
 * - C2 who is looking, and at which page, reaches the other person — and a document that is
 *   merely open in the background is NOT "looked at";
 * - C3 the markup count follows drawing AND deleting, and equals the room's own count;
 * - C4 My Huddles, after leaving, says how many others were there "when you last looked" —
 *   never as if live;
 * - C5 the rows stay readable at the panel's width (nothing overflows), with a screenshot.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { open, PAGE } from "./drive.mjs";
import { bootHuddleServer, openCollabPanel, post } from "./huddleServer.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FIXTURES = process.env.AMED_FIXTURES || join(ROOT, "fixtures");
/* The panel screenshot goes OUTSIDE the tree (a probe must not dirty the working copy). */
const SHOTS = process.env.PROBE_SHOTS || join(tmpdir(), "probe-huddle-counts");
const ok = [], bad = [];
const check = (c, msg, detail = "") => { (c ? ok : bad).push(msg); console.log(`${c ? "✔" : "✖"} ${msg}${detail ? `\n      ${detail}` : ""}`); };
const tid = (p, n) => p.locator(`[data-testid="${n}"]`).first();
const until = (p, fn, arg, ms = 15000) => p.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const text = async (loc) => ((await loc.count()) ? ((await loc.first().textContent())?.trim() ?? "") : "");
const rowOf = (p, docId) => p.locator(`[data-testid="huddle-doc-row"][data-doc="${docId}"]`);
const countsOf = (p, docId) => text(rowOf(p, docId).locator('[data-testid="huddle-doc-counts"]'));
const personRow = (p, name) => p.locator('[data-testid="huddle-person"]').filter({ hasText: name });

/** Which document is in front of this browser, and its 0-based page — from its own store. */
const whereIs = (d) => d.page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const s = useDocumentsStore.getState();
  const doc = s.documents.find((x) => x.id === s.activeDocId);
  return doc ? { name: doc.name, page: doc.currentPage, pageCount: doc.pageCount } : null;
});
const goToPage = async (d, n) => {
  await d.page.locator('[aria-label="Page number (click to edit)"]').first().click();
  const box = d.page.locator('[aria-label="Page number or sheet label"]').first();
  await box.fill(String(n));
  await box.press("Enter");
  await d.page.waitForTimeout(600);
};

const server = await bootHuddleServer();
/* The hello a raw socket sends needs the wire's two versions — read from the server we booted. */
const PROTOCOL = Number(/export const PROTOCOL_VERSION = (\d+)/.exec(readFileSync(join(server.servers, "packages/protocol/src/messages.ts"), "utf8"))?.[1]);
const SCHEMA = /export const SCHEMA_VERSION = "([^"]+)"/.exec(readFileSync(join(server.servers, "packages/protocol/src/markup.ts"), "utf8"))?.[1];

/** The room's OWN answer: join the document's room on a raw socket and count its welcome snapshot. */
async function roomCount(huddleId, docId, ticket) {
  const ws = new WebSocket(server.ws);
  return await new Promise((res, rej) => {
    const t = setTimeout(() => { ws.close(); rej(new Error("no welcome from the document room")); }, 8000);
    ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL, schemaVersion: SCHEMA, room: `doc:${huddleId}/${docId}`, clientId: `probe-${Math.random().toString(36).slice(2, 8)}`, token: ticket, presence: { name: "probe", color: "#999" } }));
    ws.onmessage = (e) => {
      const f = JSON.parse(String(e.data));
      if (f.t === "welcome") { clearTimeout(t); ws.close(); res(Object.values(f.snapshot.markups).reduce((n, l) => n + l.length, 0)); }
      if (f.t === "error") { clearTimeout(t); ws.close(); rej(new Error(`the room refused the probe: ${f.message}`)); }
    };
  });
}

let A, B;
try {
  if (!PROTOCOL || !SCHEMA) throw new Error(`could not read the wire versions from ${server.servers}`);
  const pdf = readFileSync(join(FIXTURES, "multipage.pdf"));
  const h = await post(`${server.http}/huddles`, { title: "Counts probe", identity: "ann@firm.example", mode: "open", openRole: "markup" }, { authorization: `Bearer ${server.admin}` });
  const hostJoin = (await post(`${server.http}/huddles/join`, { code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey })).body;
  const hostT = hostJoin.ticket;
  const HID = h.body.huddleId;
  /* A-101 goes in over HTTP with NO page count — the case a Plan Room or a disk file makes. */
  await fetch(`${server.http}/huddles/${HID}/documents/A-101?name=A-101.pdf`, { method: "PUT", headers: { authorization: `Bearer ${hostT}` }, body: pdf });
  const serverDocs = async () => (await post(`${server.http}/huddles/join`, { code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey })).body;

  /* ── A, the host, with sample.pdf open — which she will ADD, so its page count travels ── */
  A = await open();
  await A.page.evaluate(({ entry }) => {
    const s = JSON.parse(localStorage.getItem("amalgative-settings") ?? "{}");
    s.collab = { ...(s.collab ?? {}), huddles: [entry] };
    localStorage.setItem("amalgative-settings", JSON.stringify(s));
  }, { entry: { huddleId: HID, server: server.http, title: "Counts probe", code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey, deviceToken: "", role: "host", state: "open", lastJoinedAt: Date.now() } });
  await A.page.reload();
  await A.page.waitForTimeout(1500);
  {
    const chooser = A.page.waitForEvent("filechooser", { timeout: 60_000 });
    await A.page.getByRole("button", { name: "File", exact: true }).click();
    await A.page.locator("button").filter({ hasText: /^Open…/ }).first().click();
    await (await chooser).setFiles(join(FIXTURES, "sample.pdf"));
    await A.page.waitForTimeout(4000);
  }
  const aLocal = await whereIs(A);
  await openCollabPanel(A.page);
  await A.page.locator('[data-testid="huddle-mine-row"] .pnl-linkbtn').first().click();
  await tid(A.page, "huddle-join-go").click();
  await until(A.page, () => /\bHost\b/.test(document.querySelector('[data-testid="huddle-state"]')?.textContent ?? ""));

  await tid(A.page, "huddle-add-open").click();
  await tid(A.page, "huddle-add").waitFor({ state: "visible", timeout: 5000 });
  await A.page.locator('[data-testid="huddle-add-docs"] [role="switch"]').first().click();
  await tid(A.page, "huddle-add-go").click();
  await until(A.page, () => document.querySelector('[data-testid="huddle-add-upload"]')?.getAttribute("data-phase") === "done", null, 30000);
  await tid(A.page, "huddle-add-done").click();
  await until(A.page, () => document.querySelectorAll('[data-testid="huddle-doc-row"]').length === 2);
  const added = (await serverDocs()).documents.find((d) => d.docId !== "A-101");
  const addedText = added ? await countsOf(A.page, added.docId) : "";
  const a101Before = await countsOf(A.page, "A-101");
  check(!!added && added.pages === aLocal?.pageCount && addedText.startsWith(`${aLocal?.pageCount} page`) && a101Before.startsWith("— pages"),
    "C1. a document added from an OPEN copy carries its page count (the server holds the same number); one uploaded with none says \"— pages\"",
    `local ${aLocal?.pageCount}, server ${added?.pages}, row "${addedText}" | A-101 "${a101Before}"`);

  /* ── B, bo, joins; opens A-101; goes to page 3 ── */
  B = await open();
  await openCollabPanel(B.page);
  await tid(B.page, "huddle-open-join").click();
  await tid(B.page, "huddle-join-server").fill(server.http);
  await tid(B.page, "huddle-join-code").fill(h.body.code);
  await tid(B.page, "huddle-join-identity").fill("bo@firm.example");
  await tid(B.page, "huddle-join-go").click();
  await until(B.page, () => !!document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"]'));
  const bBeforeOpen = await countsOf(B.page, "A-101");
  await rowOf(B.page, "A-101").locator('[data-testid="huddle-doc-open"]').click();
  await until(B.page, () => /^open/.test(document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-note"]')?.textContent ?? ""), null, 20000);
  await goToPage(B, 3);
  const bAt = await whereIs(B);
  const bAfterOpen = await countsOf(B.page, "A-101");
  check(bBeforeOpen.startsWith("— pages") && bAt && bAfterOpen.startsWith(`${bAt.pageCount} pages`),
    "C1b. …and once this computer HAS its own copy, it fills the page count from it", `before "${bBeforeOpen}", after "${bAfterOpen}", B's copy ${bAt?.pageCount} pages`);

  const want = `on A-101.pdf, page ${(bAt?.page ?? -9) + 1}`;
  const aSeesLooking = await until(A.page, (w) => [...document.querySelectorAll('[data-testid="huddle-person"]')].some((r) => r.textContent?.includes("bo@firm.example") && r.querySelector('[data-testid="huddle-person-looking"]')?.textContent?.trim() === w), want);
  const aRow = await countsOf(A.page, "A-101");
  check(aSeesLooking && /looking: bo@firm\.example/.test(aRow) && bAt?.name === "A-101.pdf",
    "⚠⚠ C2. who is looking, and at which PAGE, reaches the other person — equal to B's own view", `B's store ${JSON.stringify(bAt)} | A sees "${await text(personRow(A.page, "bo@firm.example").locator('[data-testid="huddle-person-looking"]'))}" · row "${aRow}"`);

  /* ── B draws three, deletes one ── */
  const draw = async (x0, y0, x1, y1) => { await B.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ }); await B.dragCanonical(x0, y0, x1, y1, { size: PAGE }); await B.page.waitForTimeout(500); };
  await draw(100, 150, 220, 260);
  await draw(300, 150, 380, 220);
  await draw(100, 400, 200, 480);
  await A.page.waitForTimeout(1500);
  const room3 = await roomCount(HID, "A-101", hostT);
  const shown3 = await until(A.page, (n) => new RegExp(`· ${n} markups`).test(document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-counts"]')?.textContent ?? ""), room3);
  check(room3 === 3 && shown3, "⚠⚠ C3. the markup count follows drawing — and equals the ROOM's own count", `room ${room3}, A's row "${await countsOf(A.page, "A-101")}"`);

  /* Delete the first: select it by its edge, then Delete. */
  await B.arm("Select", { group: /^Tools|^Select|^Measure/ });
  await B.clickCanonical(100, 200, { size: PAGE });
  await B.page.waitForTimeout(300);
  await B.page.keyboard.press("Delete");
  await A.page.waitForTimeout(1500);
  const room2 = await roomCount(HID, "A-101", hostT);
  const shown2 = await until(A.page, (n) => new RegExp(`· ${n} markups?`).test(document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-counts"]')?.textContent ?? ""), room2);
  check(room2 === 2 && shown2, "⚠⚠ C3b. …and deleting — a deleted markup is not counted, on the panel or in the room", `room ${room2}, A's row "${await countsOf(A.page, "A-101")}"`);

  /* ── C5: readable at the panel's width ── */
  const layout = await A.page.evaluate(() => {
    const panel = document.querySelector('[data-testid="huddles-panel"]');
    const rows = [...document.querySelectorAll('[data-testid="huddle-doc-row"], [data-testid="huddle-person"]')];
    const over = rows.flatMap((r) => [...r.querySelectorAll(".huddle-row-detail")].filter((d) => d.getBoundingClientRect().right > r.getBoundingClientRect().right + 1 || d.scrollWidth > d.clientWidth + 1).map((d) => d.textContent));
    const details = rows.flatMap((r) => [...r.querySelectorAll(".huddle-row-detail")]);
    /* On its own line: the detail's top is below the row's first child's bottom. */
    const ownLine = details.every((d) => d.getBoundingClientRect().top >= (d.parentElement?.firstElementChild?.getBoundingClientRect().bottom ?? 0) - 1);
    return { width: Math.round(panel?.getBoundingClientRect().width ?? 0), details: details.length, over, ownLine, scroll: panel ? panel.scrollWidth - panel.clientWidth : -1 };
  });
  mkdirSync(SHOTS, { recursive: true });
  const shot = join(SHOTS, "probe-huddle-counts-panel.png");
  await A.page.locator('[data-testid="huddles-panel"]').first().screenshot({ path: shot });
  check(layout.details >= 3 && layout.over.length === 0 && layout.ownLine && layout.scroll <= 0,
    "C5. every count line sits on its own line inside its row — nothing overflows the panel", `${JSON.stringify(layout)} · screenshot ${shot}`);

  /* ── C2b: B brings a DIFFERENT document to the front — A-101 is open behind it, not looked at ── */
  const other = await B.page.evaluate(async () => {
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    const s = useDocumentsStore.getState();
    const d = s.documents.find((x) => x.id !== s.activeDocId);
    if (d) s.setActiveDoc(d.id);
    return d?.name ?? null;
  });
  const cleared = await until(A.page, () => {
    const row = [...document.querySelectorAll('[data-testid="huddle-person"]')].find((r) => r.textContent?.includes("bo@firm.example"));
    const counts = document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-counts"]')?.textContent ?? "";
    return !!row && !row.querySelector('[data-testid="huddle-person-looking"]') && !/looking:/.test(counts);
  });
  const stillOpen = await text(rowOf(B.page, "A-101").locator('[data-testid="huddle-doc-note"]'));
  check(!!other && cleared && /^open/.test(stillOpen),
    "⚠ C2b. a document merely OPEN behind another is not \"looked at\" — the looking line goes, the room stays open", `B brought "${other}" forward; A-101 on B: "${stillOpen}"; A's row "${await countsOf(A.page, "A-101")}"`);

  /* ── C4: A leaves while B is still there; My Huddles says what it SAW ── */
  await tid(A.page, "huddle-leave").click();
  await until(A.page, () => !!document.querySelector('[data-testid="huddle-mine-here"]'));
  const here = await text(tid(A.page, "huddle-mine-here"));
  const truth = (await post(`${server.http}/huddles/join`, { code: h.body.code, identity: "zed@firm.example" })).body.othersHere;
  /* ⚠ And from bo, who IS connected: "others" must not count the joiner. A stranger's join
     cannot tell — they have no window open — and a mutation counting the joiner survived
     this clause until it asked bo too. */
  const bosTruth = (await post(`${server.http}/huddles/join`, { code: h.body.code, identity: "bo@firm.example" })).body.othersHere;
  check(truth === 1 && bosTruth === 0 && here === "1 other there when you last looked" && !/\bnow\b/.test(here),
    "⚠⚠ C4. after leaving, My Huddles says how many OTHERS were there \"when you last looked\" — never as live", `row "${here}", server's othersHere now: to a stranger ${truth}, to bo ${bosTruth}`);
} catch (e) {
  check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await A?.browser?.close().catch(() => {});
  await B?.browser?.close().catch(() => {});
  await server.stop();
}
console.log(`\n${ok.length}/${ok.length + bad.length} passed`);
process.exit(bad.length ? 1 : 0);
