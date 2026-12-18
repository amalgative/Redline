/**
 * PROBE — other people's cursors in a HUDDLE document (§63.6 "who is looking at it", §H12.3),
 * two browsers, a real server.
 *
 * Before 2026-09-23 the canvas drew only the single-room session's peers and reported the
 * pointer only to it, so in a Huddle nobody saw anybody. What it must prove, not "it
 * rendered":
 * - ⚠⚠ B moves over the page and A's canvas shows B's cursor WITH NO GESTURE on A — pixels
 *   on A's top (overlay) layer that were not there before;
 * - ⚠⚠⚠ and NOT on the markup layer — that layer is what an export bakes into the PDF, and a
 *   colleague's name must never ship inside a drawing (`probe-collabcursors.mjs`'s rule);
 * - B's cursor leaves A's page when B goes to another page.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { open, PAGE } from "./drive.mjs";
import { bootHuddleServer, openCollabPanel, post } from "./huddleServer.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FIXTURES = process.env.AMED_FIXTURES || join(ROOT, "fixtures");
const ok = [], bad = [];
const check = (c, msg, detail = "") => { (c ? ok : bad).push(msg); console.log(`${c ? "✔" : "✖"} ${msg}${detail ? `\n      ${detail}` : ""}`); };
const tid = (p, n) => p.locator(`[data-testid="${n}"]`).first();
const until = (p, fn, arg, ms = 15000) => p.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);

/** Opaque pixels on A's top (overlay) layer and on its markup layer. */
const layers = (d) => d.page.evaluate(() => {
  const byParent = new Map();
  for (const c of document.querySelectorAll("canvas")) {
    if (!byParent.has(c.parentElement)) byParent.set(c.parentElement, []);
    byParent.get(c.parentElement).push(c);
  }
  let stack = null;
  for (const [, cs] of byParent) {
    if (cs.length < 3) continue;
    const z = cs.slice().sort((a, b) => Number(a.style.zIndex || 0) - Number(b.style.zIndex || 0));
    if (!stack || z[0].width * z[0].height > stack[0].width * stack[0].height) stack = z;
  }
  if (!stack) return null;
  const count = (c) => {
    const px = c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < px.length; i += 4) if (px[i] > 128) n += 1;
    return n;
  };
  const top = stack[stack.length - 1];
  const raster = stack[0];
  const wash = stack.find((c) => c.style.mixBlendMode === "multiply") ?? null;
  const markup = stack.filter((c) => c !== raster && c !== wash && c !== top)[0];
  return { top: count(top), markup: markup ? count(markup) : -1 };
});

const server = await bootHuddleServer();
let A, B;
try {
  const pdf = readFileSync(join(FIXTURES, "multipage.pdf"));
  const h = await post(`${server.http}/huddles`, { title: "Cursor probe", identity: "ann@firm.example", mode: "open", openRole: "markup" }, { authorization: `Bearer ${server.admin}` });
  const hostT = (await post(`${server.http}/huddles/join`, { code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey })).body.ticket;
  await fetch(`${server.http}/huddles/${h.body.huddleId}/documents/A-101?name=A-101.pdf`, { method: "PUT", headers: { authorization: `Bearer ${hostT}` }, body: pdf });

  const joinAndOpen = async (d, who) => {
    await openCollabPanel(d.page);
    await tid(d.page, "huddle-open-join").click();
    await tid(d.page, "huddle-join-server").fill(server.http);
    await tid(d.page, "huddle-join-code").fill(h.body.code);
    await tid(d.page, "huddle-join-identity").fill(who);
    await tid(d.page, "huddle-join-go").click();
    await until(d.page, () => !!document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"]'));
    await d.page.locator('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-open"]').click();
    await until(d.page, () => /^open/.test(document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-note"]')?.textContent ?? ""), null, 20000);
    await d.page.waitForTimeout(1500);
  };
  A = await open();
  await joinAndOpen(A, "ann@firm.example");
  B = await open();
  await joinAndOpen(B, "bo@firm.example");
  await until(A.page, () => /2 here/.test(document.querySelector('[data-testid="huddle-doc-row"][data-doc="A-101"] [data-testid="huddle-doc-note"]')?.textContent ?? ""));

  /* A's pointer is parked OFF the canvas and A does nothing from here on. */
  await A.page.mouse.move(5, 5);
  await A.page.waitForTimeout(800);
  const before = await layers(A);
  check(before !== null, "setup: A's canvas stack was found", JSON.stringify(before));

  /* B moves over page 1. */
  const p1 = await B.toClient(300, 300, PAGE);
  await B.page.mouse.move(p1.x, p1.y);
  await B.page.mouse.move(p1.x + 20, p1.y + 15, { steps: 6 });
  await B.page.waitForTimeout(1200);
  const seen = await layers(A);
  check(seen && seen.top - before.top > 40,
    "⚠⚠ B's cursor appears on A's canvas with NO gesture on A — a cursor and a name tag, not a stray pixel", `top layer ${before.top} → ${seen?.top}`);
  check(seen && seen.markup === before.markup,
    "⚠⚠⚠ …and NOT on the markup layer — what an export bakes into the PDF", `markup layer ${before.markup} → ${seen?.markup}`);

  /* B goes to another page: its cursor must leave A's page 1. */
  await B.page.locator('[aria-label="Page number (click to edit)"]').first().click();
  await B.page.locator('[aria-label="Page number or sheet label"]').first().fill("4");
  await B.page.locator('[aria-label="Page number or sheet label"]').first().press("Enter");
  await B.page.waitForTimeout(800);
  const p4 = await B.toClient(300, 300, PAGE);
  await B.page.mouse.move(p4.x, p4.y, { steps: 4 });
  await B.page.waitForTimeout(1500);
  const gone = await layers(A);
  check(gone && gone.top - before.top <= 5, "B's cursor leaves A's page when B is on another page", `top layer ${before.top} → ${gone?.top}`);
} catch (e) {
  check(false, `the probe threw: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await A?.browser?.close().catch(() => {});
  await B?.browser?.close().catch(() => {});
  await server.stop();
}
console.log(`\n${ok.length}/${ok.length + bad.length} passed`);
process.exit(bad.length ? 1 : 0);
