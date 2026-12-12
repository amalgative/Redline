/**
 * PROBE — §H12.7, the two-clients gate: TWO CLIENTS IN ONE HUDDLE DOCUMENT ROOM, with the
 * mouse.
 *
 * ## ⚠⚠ PORTED TO HUDDLES (H1.9, 2026-09-23) — what moved, what was dropped, and why
 *
 * This drove the Collaboration panel's saved-rooms list (`collab-add`, `collab-url`,
 * `collab-room`, `collab-connect`, `collab-state`). H1.9 REMOVED that list; the panel is
 * the Huddles panel. The proofs are the same proofs — the room is now
 * `doc:<huddleId>/A-101`, bound by `huddleSession.ts` `bindRoom`, and both browsers join
 * through the panel's Join dialog and open A-101 from its row.
 *
 * Kept, with the same meaning:
 * - H0a both clients are IN the room — now read off each document row's note
 *   ("open · 2 here": the room is bound AND each roster has the other), since the rooms
 *   list's `collab-state` line no longer exists.
 * - H0b/H0c/H0d the second client's `welcome`, its snapshot NON-EMPTY (size first), and the
 *   server keying it by the ROOM's docId (`A-101`) — plus, new and cheap, that neither
 *   client's LOCAL per-open document id is a key.
 * - H0f (new) B's canvas shows A's pre-join markup — the snapshot was APPLIED, not only
 *   received.
 * - H1 a mouse-drawn markup crosses A → B (exactly +1), as a `put` keyed by the room's docId.
 * - H2a/H2b the LIVE MOVE: the markup really moved mid-drag, and B received >1 put before
 *   mouse-up. H2c (new): B ends at A's final x.
 * - H3a/H3b/H3c ⌘Z on A removes exactly one on both — the one A drew last, by id.
 *   H3d: B's own markup survives it, now checked BY ID on both clients, not only by count.
 *
 * ⚠⚠ DROPPED: **H0e, the `displaced` badge on joining an occupied room.** It is not
 * reachable through a Huddle, by construction, on two counts:
 *   1. A Huddle document is FETCHED from the server and opened as a NEW local document
 *      (`openHuddleDocument` → `document:openBytes`), and its room is bound immediately.
 *      There is no moment at which it holds local markups the room has never heard of —
 *      which is the only thing `displaced` ever lists.
 *   2. `bindRoom`'s `welcome` handler calls `sync.applyWelcome(frame)` and DISCARDS the
 *      report; `displaced` is written only by `useCollabSession.ts`'s single-room session,
 *      which nothing in the Huddles panel starts. So even a displaced markup would never
 *      reach the badge from a Huddle room.
 *   ▶ The old fixture's "draw a local markup on each client BEFORE joining" existed only to
 *   make H0e reachable, and went with it. What still lives in that fixture — A joins and
 *   draws BEFORE B arrives, so B's welcome snapshot is non-empty — is kept, because it is
 *   what keeps H0c/H0d from passing by vacuity.
 * ⚠ DROPPED: the "fixed room is safe only because we take the LAST markup" note. The
 *   probe boots its own EMPTY server every run (`huddleServer.mjs`), so there is no
 *   previous run's state to press on. The last-markup choice is kept anyway — it is still
 *   the one just drawn.
 * ⚠ DROPPED: `@requires-tcp 127.0.0.1:8791`. It needs no hand-started server any more:
 *   `bootHuddleServer()` starts a real self-hosted one from the servers checkout, and a
 *   missing checkout THROWS (exit 1) — a probe that did not run must not read as green.
 *
 * ## ⚠⚠ WHY THIS IS NOT A UNIT TEST, AND CANNOT BE
 *
 * `collabSync.test.ts` drives the diff subscriber through a fake bridge and a fake
 * transport. It proved every rule it models and **could not see the defect that actually
 * blocked this gate**: ops were minted, sent, broadcast, received — and dropped on arrival,
 * because the two clients had bound different `docId`s. Nothing with one client in it can
 * fail that way.
 *
 * ⚠⚠ It opens TWO browsers, by calling `open()` twice, so the two clients are as
 * independent as two people are.
 *
 *   URL=http://localhost:1456/ PW_MODULES=~/.cache/pw/node_modules \
 *     AMED_FIXTURES=<main checkout>/fixtures node tools/canvas-drive/probe-h127-tworoom.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { open, PAGE } from "./drive.mjs";
import { bootHuddleServer, openCollabPanel, post } from "./huddleServer.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DOC = "A-101";
const ok = [], bad = [];
const check = (c, msg, detail = "") => { (c ? ok : bad).push(msg); console.log(`${c ? "✔" : "✖"} ${msg}${detail ? `\n      ${detail}` : ""}`); };
const note = (s) => console.log(`   · ${s}`);
const tid = (p, n) => p.locator(`[data-testid="${n}"]`).first();
const until = (p, fn, arg, ms = 15000) => p.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const docNote = async (p) => ((await p.locator(`[data-testid="huddle-doc-row"][data-doc="${DOC}"] [data-testid="huddle-doc-note"]`).first().textContent().catch(() => "")) ?? "").trim();

/**
 * Every frame both ways, TAGGED WITH ITS SOCKET'S ROOM, so a claim about the wire is read
 * off the wire. ⚠ A Huddle holds TWO sockets per client — the control room
 * (`project:<id>`, no markups) and the document room — and a frame count that mixed them
 * would count the wrong room's frames. The room is read off the socket's own `hello`; the
 * server sends nothing before it, so every inbound frame is tagged by then.
 */
function tap(d) {
  const log = [];
  d.page.on("websocket", (ws) => {
    const sock = { room: null };
    ws.on("framesent", (f) => {
      const raw = String(f.payload);
      if (sock.room === null && raw.includes('"t":"hello"')) { try { sock.room = JSON.parse(raw).room; } catch { /* not ours */ } }
      log.push({ dir: "out", raw, sock });
    });
    ws.on("framereceived", (f) => log.push({ dir: "in", raw: String(f.payload), sock }));
  });
  return log;
}
const framesOf = (log, room, dir, t, from = 0) =>
  log.slice(from).filter((f) => f.sock.room === room && f.dir === dir && f.raw.includes(`"t":"${t}"`)).map((f) => JSON.parse(f.raw));

async function joinAndOpen(d, server, code, who) {
  await openCollabPanel(d.page);
  await tid(d.page, "huddle-open-join").click();
  await tid(d.page, "huddle-join-server").fill(server);
  await tid(d.page, "huddle-join-code").fill(code);
  await tid(d.page, "huddle-join-identity").fill(who);
  await tid(d.page, "huddle-join-go").click();
  if (!(await until(d.page, (doc) => !!document.querySelector(`[data-testid="huddle-doc-row"][data-doc="${doc}"]`), DOC))) {
    throw new Error(`${who}: the Huddle's document list never showed ${DOC}`);
  }
  await d.page.locator(`[data-testid="huddle-doc-row"][data-doc="${DOC}"] [data-testid="huddle-doc-open"]`).click();
  if (!(await until(d.page, (doc) => /^open/.test(document.querySelector(`[data-testid="huddle-doc-row"][data-doc="${doc}"] [data-testid="huddle-doc-note"]`)?.textContent ?? ""), DOC, 20000))) {
    throw new Error(`${who}: ${DOC} never opened — its note reads "${await docNote(d.page)}"`);
  }
  await d.page.waitForTimeout(800);
}
const rect = async (d, ax, ay, bx, by) => {
  await d.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ });
  await d.dragCanonical(ax, ay, bx, by, { size: PAGE });
};
/** The active document's markups — ids, and the local id of the document itself. */
const sceneOf = (d) => d.page.evaluate(() => {
  const doc = window.__amed.documents.getState().activeDocId;
  const ms = window.__amed.scene.getState().scenes[doc]?.markups ?? [];
  return { doc, ids: ms.map((m) => m.id) };
});

const server = await bootHuddleServer();
let A, B;
try {
  const pdf = readFileSync(join(ROOT, "fixtures", "sample.pdf"));
  const h = await post(`${server.http}/huddles`, { title: "Two clients", identity: "ann@firm.example", mode: "open", openRole: "markup" }, { authorization: `Bearer ${server.admin}` });
  if (h.status !== 200 && h.status !== 201) throw new Error(`creating the Huddle: ${h.status} ${JSON.stringify(h.body)}`);
  const hostT = (await post(`${server.http}/huddles/join`, { code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey })).body.ticket;
  const put = await fetch(`${server.http}/huddles/${h.body.huddleId}/documents/${DOC}?name=${DOC}.pdf`, { method: "PUT", headers: { authorization: `Bearer ${hostT}` }, body: pdf });
  if (!put.ok) throw new Error(`uploading ${DOC}: ${put.status}`);
  const ROOM = `doc:${h.body.huddleId}/${DOC}`;
  note(`room ${ROOM}`);

  A = await open();
  const logA = tap(A);
  B = await open();
  const logB = tap(B);

  /* ⚠⚠ A joins and draws BEFORE B does, deliberately: it is the only way
     `welcome.snapshot.markups` is non-empty when B arrives, and an empty snapshot makes the
     key assertions below pass while checking nothing. */
  await joinAndOpen(A, server.http, h.body.code, "ann@firm.example");
  await rect(A, 300, 150, 420, 260);
  await A.page.waitForTimeout(1500);
  const aLocal = (await sceneOf(A)).doc;
  const bJoinAt = logB.length;
  await joinAndOpen(B, server.http, h.body.code, "bo@firm.example");
  const bLocal = (await sceneOf(B)).doc;

  /* ── H0 ─────────────────────────────────────────────────────────────────── */
  const both = (await until(A.page, (doc) => /^open.*2 here/.test(document.querySelector(`[data-testid="huddle-doc-row"][data-doc="${doc}"] [data-testid="huddle-doc-note"]`)?.textContent ?? ""), DOC))
    && (await until(B.page, (doc) => /^open.*2 here/.test(document.querySelector(`[data-testid="huddle-doc-row"][data-doc="${doc}"] [data-testid="huddle-doc-note"]`)?.textContent ?? ""), DOC));
  check(both, "H0a. both clients are IN the document room against a real self-hosted server — each row says 2 here",
    `A: "${await docNote(A.page)}"   B: "${await docNote(B.page)}"`);

  /* ── ⚠⚠⚠ MEASURED, NOT ASSUMED: how the server KEYS the snapshot ─────── */
  const welcomeB = framesOf(logB, ROOM, "in", "welcome", bJoinAt)[0];
  const keys = welcomeB ? Object.keys(welcomeB.snapshot?.markups ?? {}) : null;
  check(welcomeB !== undefined, "H0b. the second client to join the document room received a `welcome`");
  note(`welcome.snapshot.markups keys = ${JSON.stringify(keys)}   (room's docId = "${DOC}", A local = "${aLocal}", B local = "${bLocal}")`);
  /* ⚠⚠⚠ NOT `keys.length === 0 || …`. That is what this once said, and the room was empty,
     so it passed having compared nothing. A snapshot key assertion is only evidence when
     there IS a snapshot. */
  const snapCount = keys === null ? 0 : Object.values(welcomeB.snapshot.markups).reduce((n, v) => n + (Array.isArray(v) ? v.length : Object.keys(v ?? {}).length), 0);
  check(keys !== null && keys.length > 0 && snapCount > 0,
    "⚠⚠ H0c. …and it is NOT empty — A's in-room markup is in it, so the key below is real evidence",
    `keys=${JSON.stringify(keys)} markups in snapshot=${snapCount}`);
  check(keys !== null && keys.includes(DOC) && !keys.includes(aLocal) && !keys.includes(bLocal),
    "⚠⚠⚠ H0d. the server keys the snapshot by the ROOM's docId — never either client's local per-open id",
    `keys=${JSON.stringify(keys)}`);
  const bRowsAtJoin = await B.countRows();
  check(bRowsAtJoin === 1, "H0f. …and B's canvas SHOWS it: A's pre-join markup is B's one row", `B rows = ${bRowsAtJoin}`);

  /* ── CLAUSE 1 ─────────────────────────────────────────────────────────── */
  const b0 = await B.countRows(), sentBefore = framesOf(logA, ROOM, "out", "op").length;
  await rect(A, 120, 200, 300, 320);
  await A.page.waitForTimeout(2000);
  const b1 = await B.countRows();
  const sent = framesOf(logA, ROOM, "out", "op").slice(sentBefore);
  const firstPut = sent.flatMap((f) => f.ops ?? []).find((o) => o.kind === "put");
  check(b1 === b0 + 1, "⚠⚠⚠ H1. a markup drawn WITH THE MOUSE on A appears on B — exactly one more", `B rows ${b0} -> ${b1}`);
  check(sent.length > 0 && firstPut !== undefined && firstPut.docId === DOC,
    "…and it went out as a `put` keyed by the ROOM's docId, not A's local id",
    firstPut ? `docId=${firstPut.docId} kind=${firstPut.kind} (A local "${aLocal}")` : `${sent.length} op frame(s), no put`);

  /* ── CLAUSE 2: visible AS IT HAPPENS ──────────────────────────────────── */
  /**
   * ⚠⚠⚠ **THE ROW COUNT IS THE WRONG INSTRUMENT AND IT FAILED THIS CLAUSE ONCE.** A drag
   * creates ONE markup and then resizes it, so the count goes 0→1 exactly once however
   * the ops arrive — it cannot tell a stream from a jump. What distinguishes coalescing
   * from suppression is **how many `op` frames B RECEIVES during one drag**, and whether
   * the geometry moves between them. Read off the wire.
   *
   * §H12.7: *"a live drag is visible as it happens, not as a jump — if it arrives as a
   * jump, coalescing has become suppression."* The gesture is MOVING an existing markup
   * (`Viewport.tsx`'s `replaceMarkup`), and the assertion is how many `put`s cross for ONE
   * drag. Exactly one, at mouse-up, is the clause FAILING.
   *
   * ⚠⚠ **THE GRAB POINT IS LOAD-BEARING AND COST A WHOLE RUN.** A rectangle is drawn with
   * `fillColor: null`, so its INTERIOR IS NOT A HIT TARGET — clicking the centre
   * deselects, clicking an EDGE selects. A drag begun at the centre moves nothing, emits
   * nothing, and looks exactly like suppression. So: grab the LEFT EDGE, and assert on the
   * markup's own x as well as on the frames.
   */
  const g = await A.page.evaluate(() => {
    const s = window.__amed.scene.getState();
    const d = window.__amed.documents.getState().activeDocId;
    const m = s.scenes[d].markups[s.scenes[d].markups.length - 1];
    return { id: m.id, x: m.x, y: m.y, w: m.width, h: m.height };
  });
  const xOf = async (d) => await d.page.evaluate((id) => {
    const s = window.__amed.scene.getState();
    const doc = window.__amed.documents.getState().activeDocId;
    const m = s.scenes[doc].markups.find((k) => k.id === id);
    return m ? Math.round(m.x) : null;
  }, g.id);

  const putsForB = () => framesOf(logB, ROOM, "in", "op").filter((f) => (f.ops ?? []).some((o) => o.kind === "put" && o.markup?.id === g.id)).length;
  const x0 = await xOf(A), bPuts0 = putsForB();
  const edge = await A.toClient(g.x, g.y + g.h / 2, PAGE);
  await A.page.mouse.move(edge.x, edge.y);
  await A.page.mouse.down();
  for (let i = 1; i <= 20; i++) {
    await A.page.mouse.move(edge.x - (110 * i) / 20, edge.y + (90 * i) / 20);
    await A.page.waitForTimeout(45);
  }
  const midX = await xOf(A), midPuts = putsForB() - bPuts0;
  await A.page.mouse.up();
  await A.page.waitForTimeout(1500);
  const totalPuts = putsForB() - bPuts0;
  const bX = await xOf(B), aX = await xOf(A);

  check(midX !== null && x0 !== null && midX !== x0,
    "⚠⚠ H2a. CONTROL — the markup really MOVED while the button was down",
    `x ${x0} -> ${midX} mid-drag; without this a frame count proves nothing about a drag`);
  /**
   * ⚠⚠ **THIS MEASURES "NOT A JUMP". IT DOES NOT MEASURE COALESCING** — the two want
   * opposite pacing. `>1 put before mouse-up` rules out suppression. Coalescing (FEWER
   * puts than pointer samples) needs sub-frame samples, which a ~21 ms CDP `mouse.move`
   * round trip cannot deliver; it belongs to `src/ipc/collabSync.test.ts`, against a FAKE
   * frame scheduler.
   */
  check(midPuts > 1,
    "⚠⚠⚠ H2b. B receives the drag as a STREAM before mouse-up — NOT a single jump at the end",
    `${midPuts} put(s) for this markup reached B before mouse-up, ${totalPuts} in total. Exactly 1 would be a jump.`);
  check(bX !== null && bX === aX && bX !== x0, "H2c. …and B ends where A ends", `A x=${aX} B x=${bX} (was ${x0})`);

  /*
   * ── CLAUSE 3: ⌘Z on A reverses only A's; B's survives ──────────────────
   *
   * ⚠⚠ **A DRAWS AGAIN HERE, AND THE ORDER IS THE ASSERTION.** The clause is *"⌘Z on A
   * reverses only what A did, and a markup B drew IN BETWEEN survives"* — so the sequence
   * is A-draws, B-draws, A-undoes. Without this fresh draw the top of A's undo stack is the
   * MOVE from H2, ⌘Z reverses that instead, and the row counts do not change on either
   * side: both checks below then fail on correct behaviour. (They did, once.)
   */
  await rect(A, 200, 620, 300, 700);
  await A.page.waitForTimeout(1500);
  const aLast = (await sceneOf(A)).ids.at(-1);

  const bOwnBefore = await A.countRows();
  await rect(B, 120, 450, 260, 540);
  await B.page.waitForTimeout(2000);
  const bMine = (await sceneOf(B)).ids.at(-1);
  const aAfterB = await A.countRows();
  check(aAfterB === bOwnBefore + 1,
    "⚠⚠⚠ H3a. B's markup reaches A — measured as a DELTA, not a count above zero",
    `A ${bOwnBefore} -> ${aAfterB}`);

  const aPre2 = await A.countRows(), bPre2 = await B.countRows();
  await A.page.keyboard.press(`${A.accel}+z`);
  await A.page.waitForTimeout(2500);
  const aPost = await A.countRows(), bPost = await B.countRows();
  const [aIds, bIds] = [(await sceneOf(A)).ids, (await sceneOf(B)).ids];
  check(aPre2 > 0 && aPost === aPre2 - 1 && !aIds.includes(aLast), "⚠⚠⚠ H3b. ⌘Z on A removes exactly ONE markup — the one A drew last", `A ${aPre2} -> ${aPost}`);
  check(bPre2 > 0 && bPost === bPre2 - 1 && !bIds.includes(aLast), "⚠⚠⚠ H3c. …exactly that one goes on B too",
    `B ${bPre2} -> ${bPost}; a whole-array undo would drop B's as well`);
  check(typeof bMine === "string" && bIds.includes(bMine) && aIds.includes(bMine),
    "⚠⚠⚠ H3d. B's OWN markup survives A's ⌘Z — on BOTH clients, by id", `B's markup ${bMine}: on A ${aIds.includes(bMine)}, on B ${bIds.includes(bMine)}`);

  console.log(`\n   A: "${await docNote(A.page)}"   B: "${await docNote(B.page)}"`);
  for (const [n, d] of [["A", A], ["B", B]]) if (d.pageErrors.length) console.log(`   ⚠ ${n} page errors: ${JSON.stringify(d.pageErrors.slice(0, 3))}`);
} catch (e) {
  check(false, "FATAL", String(e?.stack ?? e).slice(0, 800));
} finally {
  await A?.browser?.close().catch(() => {});
  await B?.browser?.close().catch(() => {});
  await server.stop();
}

console.log(`\n${bad.length ? "✖" : "✓"} §H12.7 (Huddle document room) — ${ok.length}/${ok.length + bad.length}`);
for (const b of bad) console.log(`   FAILED: ${b}`);
process.exit(bad.length ? 1 : 0);
