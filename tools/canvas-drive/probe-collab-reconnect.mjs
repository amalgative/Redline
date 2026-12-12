/**
 * PROBE — a RECONNECT that the server answers with a DELTA, not a `welcome`, in a Huddle
 * document room.
 *
 * ## ⚠⚠ PORTED TO HUDDLES (H1.9, 2026-09-23) — what moved, what was dropped, and why
 *
 * This drove the Collaboration panel's saved-rooms list against a hand-started server on
 * :8791. H1.9 REMOVED that list. The branch under test is the same code — `collabClient.ts`
 * serves the Huddle's document room exactly as it served a saved room — so the drive was
 * rewritten and the assertions kept:
 * - the server is BOOTED by this probe (`huddleServer.mjs`), empty, on a free port, and the
 *   browser is given the PROXY's address as the Huddle's server. ⚠⚠ A Huddle needs HTTP
 *   (join, the document fetch, ticket renewal) AND the WebSocket on that one address, so
 *   the proxy is a raw TCP pipe — it carries both without knowing either.
 * - frames are tagged by their socket's ROOM: a Huddle client holds TWO sockets (the control
 *   room `project:<id>` and the document room), and every drop cuts both. Every wire
 *   assertion below is about the DOCUMENT room.
 * - "the client rejoined — In the room." read the rooms list's `collab-state` line, which is
 *   gone. The document room's phase is shown nowhere, so "it joined" is now proved by what
 *   only a JOINED client does: `collabClient.send` refuses unless `phase === "joined"`, and
 *   `collabSync.flush` keeps a refused op queued until `onStateChange` reports joined. So
 *   an op drawn WHILE THE SOCKET IS DOWN that leaves on the wire AFTER the empty delta is
 *   the join, read off the wire — which is also the exact failure the old header records
 *   (*"every op queued while the socket was down stayed queued"*), now driven rather than
 *   described.
 * - the retry screen IS checked again, on the panel's control-room line (`huddle-connection`):
 *   the second drop HOLDS the proxy shut for a few seconds, so the retry window is real
 *   rather than instantaneous. (The old probe dropped this check because a proxy that
 *   reconnects at once never shows it; holding makes it reachable.)
 *
 * ⚠⚠ DROPPED: `SERVER_NAMES` and `COLLAB_SERVER_CWD`. They existed to find the servers
 * checkout by name; `huddleServer.mjs` `findServers()` does that now, with its own list.
 * ⚠ `collabProtocolDrift.test.ts` registers THIS file as a copy of that list — the register
 * must be re-pointed at `huddleServer.mjs`, not left reading a declaration that is gone.
 * ⚠ DROPPED: `@requires-tcp 127.0.0.1:8791` and the fixed proxy port 8792 — the server is
 * booted here, and the proxy takes a free port, so concurrent probes cannot collide on it.
 * ⚠ DROPPED: the fixed-room `doc:reconnect/<time>` room — a fresh server has one Huddle.
 *
 * ## ⚠⚠⚠ THE BRANCH THAT USED TO HANG THE CLIENT FOR EVER
 *
 * When a client sends `hello.since` and the room's op-log still covers it, `Room.join`
 * returns `{ kind: "delta" }` and the host answers with an ORDINARY OP FRAME —
 * `{ t: "op", ops, from: "server", clock }` — **and no `welcome` at all.** Until `90b3d59`
 * the client reached `joined` only on a `welcome`, so every reconnect inside the replay
 * window left it in `handshaking` for ever: backoff never reset, `startPing()` never ran,
 * and `onStateChange`'s `phase === "joined"` never fired — **so every op queued while the
 * socket was down stayed queued**, over a live working socket.
 *
 * ⚠⚠ **THE ZERO-OP DELTA IS THE SHARPEST CASE, AND IT IS THE ONE THIS DRIVES.** A client
 * whose `since` equals the room's clock gets `ops: []`. **Nothing else in that exchange
 * tells the client it has joined** — no snapshot, no op to apply, only the frame's
 * existence.
 *
 * ## ⚠⚠ WHY A PROXY DROP, AND NOT SOMETHING GENTLER OR HARSHER
 *
 * Measured before, and still true:
 * - `context.setOffline(true)` **does not close the socket** (macOS 2026-09-10 and Linux
 *   2026-09-11 agree): frames buffer and flush, no `hello` is re-sent. A reconnect that
 *   never happened looks exactly like a passing test.
 * - `/admin/kick` is correctly FATAL, so the client stops rather than reconnecting.
 * - Restarting the server resets the room's clock and op-log, and the server then answers
 *   `welcome` — the branch this exists to drive, skipped. (Bouncing also left the port dead
 *   on the Linux host once — `import.meta.url` percent-encoding a path with a space.)
 * ▶ **So the server is never touched.** The proxy's sockets are destroyed; the room keeps
 * its clock and op-log, which is what `since` needs to land inside the window. The check
 * that the server is STILL listening is kept as the control on the proxy: the client cannot
 * tell "my socket was cut" from "the server died".
 *
 *   URL=http://localhost:1456/ PW_MODULES=~/.cache/pw/node_modules \
 *     AMED_FIXTURES=<main checkout>/fixtures node tools/canvas-drive/probe-collab-reconnect.mjs
 */
import { execFileSync } from "node:child_process";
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
const note = (s) => console.log(`   · ${s}`);

const server = await bootHuddleServer();
const PORT = Number(new URL(server.http).port);

/**
 * ⚠⚠ The browser dials the PROXY, not the server — for HTTP and WebSocket alike. Destroying
 * these sockets is the drop; the server sees only a disconnect. `hold` refuses new
 * connections for a while, which is what gives the client a real retry window.
 */
const live = new Set();
let accepted = 0;
let hold = false;
const proxy = net.createServer((c) => {
  if (hold) { c.destroy(); return; }
  accepted += 1;
  const u = net.connect(PORT, "127.0.0.1");
  live.add(c); live.add(u);
  c.pipe(u); u.pipe(c);
  const bye = () => { live.delete(c); live.delete(u); c.destroy(); u.destroy(); };
  for (const sock of [c, u]) { sock.on("error", bye); sock.on("close", bye); }
});
await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
const PROXY_PORT = proxy.address().port;
const PROXY_HTTP = `http://127.0.0.1:${PROXY_PORT}`;
const dropAll = () => { const n = live.size; for (const sock of live) sock.destroy(); live.clear(); return n; };
note(`server :${PORT}, proxy :${PROXY_PORT} — the browser is only ever given the proxy`);

/** ⚠ `grep '^p'` FIRST. `lsof -Fp` emits `p<pid>` AND `f<fd>` lines, and a bare
 *  `sed 's/^p//'` hands a caller a file descriptor. */
const listenerPids = () => {
  try {
    return execFileSync("/bin/sh", ["-c",
      `lsof -nP -iTCP:${PORT} -sTCP:LISTEN -Fp 2>/dev/null | grep '^p' | sed 's/^p//'`,
    ], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  } catch { return []; }
};

let d;
try {
  const pdf = readFileSync(join(ROOT, "fixtures", "sample.pdf"));
  const h = await post(`${server.http}/huddles`, { title: "Reconnect", identity: "ann@firm.example", mode: "open", openRole: "markup" }, { authorization: `Bearer ${server.admin}` });
  if (h.status !== 200 && h.status !== 201) throw new Error(`creating the Huddle: ${h.status} ${JSON.stringify(h.body)}`);
  const hostT = (await post(`${server.http}/huddles/join`, { code: h.body.code, identity: "ann@firm.example", hostKey: h.body.hostKey })).body.ticket;
  const up = await fetch(`${server.http}/huddles/${h.body.huddleId}/documents/${DOC}?name=${DOC}.pdf`, { method: "PUT", headers: { authorization: `Bearer ${hostT}` }, body: pdf });
  if (!up.ok) throw new Error(`uploading ${DOC}: ${up.status}`);
  const ROOM = `doc:${h.body.huddleId}/${DOC}`;

  d = await open();
  const { page } = d;
  const tid = (n) => page.locator(`[data-testid="${n}"]`).first();
  const textOf = async (n) => ((await tid(n).count()) ? ((await tid(n).textContent())?.trim() ?? "") : "");
  const until = (fn, arg, ms = 20000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);

  /** Every frame, tagged with its socket's URL and ROOM (read off that socket's `hello`). */
  const log = [];
  const urls = [];
  page.on("websocket", (ws) => {
    urls.push(ws.url());
    const sock = { room: null };
    ws.on("framesent", (f) => {
      const raw = String(f.payload);
      if (sock.room === null && raw.includes('"t":"hello"')) { try { sock.room = JSON.parse(raw).room; } catch { /* not ours */ } }
      log.push({ dir: "out", raw, sock });
    });
    ws.on("framereceived", (f) => log.push({ dir: "in", raw: String(f.payload), sock }));
  });
  const docFrames = (from, dir, t) => log.slice(from).map((f, i) => ({ ...f, i: from + i }))
    .filter((f) => f.sock.room === ROOM && f.dir === dir && f.raw.includes(`"t":"${t}"`))
    .map((f) => ({ i: f.i, frame: JSON.parse(f.raw) }));

  /* ── join through the proxy, open the document, put a markup in the room ───── */
  await openCollabPanel(page);
  await tid("huddle-open-join").click();
  await tid("huddle-join-server").fill(PROXY_HTTP);
  await tid("huddle-join-code").fill(h.body.code);
  await tid("huddle-join-identity").fill("ann@firm.example");
  await tid("huddle-join-go").click();
  if (!(await until((doc) => !!document.querySelector(`[data-testid="huddle-doc-row"][data-doc="${doc}"]`), DOC))) throw new Error("the Huddle's document list never appeared");
  await page.locator(`[data-testid="huddle-doc-row"][data-doc="${DOC}"] [data-testid="huddle-doc-open"]`).click();
  if (!(await until((doc) => /^open/.test(document.querySelector(`[data-testid="huddle-doc-row"][data-doc="${doc}"] [data-testid="huddle-doc-note"]`)?.textContent ?? ""), DOC))) throw new Error(`${DOC} never opened`);
  await page.waitForTimeout(1000);

  const firstWelcome = docFrames(0, "in", "welcome");
  check(firstWelcome.length === 1, `joined the document room THROUGH THE PROXY — one welcome (${firstWelcome.length})`);
  /* ⚠ The page also holds Vite's own HMR socket (to the dev server's origin), which is not
     the Huddle's and is left out; every OTHER socket must be the proxy's. */
  const appOrigin = new URL(process.env.URL || "http://localhost:1420/").host;
  const huddleUrls = urls.filter((u) => new URL(u).host !== appOrigin);
  check(huddleUrls.length === 2 && huddleUrls.every((u) => new URL(u).port === String(PROXY_PORT)) && accepted > huddleUrls.length,
    "⚠ CONTROL — both Huddle sockets AND the HTTP join/fetch went through the proxy, so a drop there cuts them",
    `sockets ${JSON.stringify(huddleUrls)} (+ ${urls.length - huddleUrls.length} dev-server socket); proxy accepted ${accepted} connection(s)`);

  await d.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ });
  await d.dragCanonical(100, 480, 190, 560, { size: PAGE });
  await page.waitForTimeout(2000);
  const idsNow = () => page.evaluate(() => {
    const doc = window.__amed.documents.getState().activeDocId;
    return (window.__amed.scene.getState().scenes[doc]?.markups ?? []).map((m) => m.id);
  });
  const ids0 = await idsNow();
  const firstId = ids0[0];
  const sentPut = docFrames(0, "out", "op").some(({ frame }) => (frame.ops ?? []).some((o) => o.kind === "put" && o.markup?.id === firstId));
  check((await d.countRows()) === 1 && ids0.length === 1 && sentPut, "a markup is in the room before the drop — drawn, and its put went out", `rows ${await d.countRows()}, put sent ${sentPut}`);

  /* ── the first drop ──────────────────────────────────────────────────────── */
  /**
   * ⚠⚠ **THE WINDOW STARTS AT THE DROP, AND AN EARLIER VERSION GOT THIS WRONG.** It read
   * frames from before the drop and captured the ORIGINAL JOIN's `welcome`, so "no
   * welcome" failed against correct behaviour. Log INDICES, not wall-clock: an instrument
   * whose window includes the setup measures the setup.
   */
  check(listenerPids().length > 0, `the server is listening on ${PORT} before the drop`);
  const at1 = log.length;
  const dropped = dropAll();
  check(dropped > 0, `the sockets are DROPPED at the proxy (${dropped} destroyed) — the server is not touched`);
  for (let i = 0; i < 60 && !(docFrames(at1, "in", "op").length || docFrames(at1, "in", "welcome").length); i++) await page.waitForTimeout(250);
  await page.waitForTimeout(1500);
  /* ⚠⚠ THE CONTROL ON THE PROXY: if the drop had taken the server down, every assertion
     below would read the same from the client's side. */
  check(listenerPids().length > 0, `⚠⚠ the server is STILL listening on ${PORT} — the drop cut the sockets, not the process`);

  const hellos1 = docFrames(at1, "out", "hello").map((x) => x.frame);
  const welcomes1 = docFrames(at1, "in", "welcome");
  const ops1 = docFrames(at1, "in", "op").map((x) => x.frame);
  check(hellos1.length > 0, `the reconnect sent a fresh hello on the document room (${hellos1.length})`);
  check(hellos1.length > 0 && hellos1.every((x) => typeof x.since === "number"),
    `⚠⚠ …carrying \`since\` — ${JSON.stringify(hellos1.map((x) => x.since))}. A reconnect with no \`since\` gets a snapshot and this branch is never reached`);
  check(welcomes1.length === 0, `⚠⚠⚠ the server answered with NO welcome (${welcomes1.length}) — this is the delta branch`);
  check(ops1.length > 0 && ops1.every((o) => o.from === "server"),
    `⚠⚠⚠ …and with an op frame from "server" (${ops1.length}, from ${JSON.stringify([...new Set(ops1.map((o) => o.from))])})`);

  /* ── the second drop — HELD shut, with a markup drawn while the socket is down ── */
  /**
   * ⚠⚠ **IT TAKES A SECOND DROP, AND THE REASON IS THE WHOLE POINT.** Whatever `since`
   * the first reconnect carried, its delta is what brings the client's cursor up to the
   * room's clock; only then does `since` EQUAL that clock and `opsSince(since)` return
   * nothing. The first delta is setup; the second is the sharp case.
   * ⚠⚠ **AND THE MARKUP DRAWN DURING THE HOLD IS THE JOIN'S WITNESS.** While the socket is
   * down `send` refuses and `collabSync` keeps the op queued; it can only leave once the
   * client reaches `joined` — which, with no welcome and an empty delta, happens on that
   * frame's existence or not at all. Drawing it does not move the room's clock (it never
   * reached the room), so the delta stays empty.
   */
  const at2 = log.length;
  hold = true;
  const dropped2 = dropAll();
  check(dropped2 > 0, `a SECOND drop, now that the client has the room's clock (${dropped2} socket(s)), and the proxy HELD shut`);
  const retrying = await until(() => /Trying again/.test(document.querySelector('[data-testid="huddle-connection"]')?.textContent ?? ""), null, 6000);
  const retryText = await textOf("huddle-connection");
  check(retrying, "⚠ while it is held, the panel SAYS it lost the connection and when it will try again — not a silent hang", `"${retryText}"`);
  await d.arm("Rectangle", { group: /^Shapes|^Draw|^Markup/ });
  await d.dragCanonical(300, 480, 390, 560, { size: PAGE });
  await page.waitForTimeout(600);
  const ids1 = await idsNow();
  const queuedId = ids1.find((x) => !ids0.includes(x));
  const leftWhileDown = docFrames(at2, "out", "op").some(({ frame }) => (frame.ops ?? []).some((o) => o.markup?.id === queuedId));
  check(typeof queuedId === "string" && !leftWhileDown,
    "⚠⚠ CONTROL — a markup drawn while the socket is down did NOT go out (it is queued, not sent)", `id ${queuedId}, sent while down: ${leftWhileDown}`);
  hold = false;

  /* ⚠ No hello can go into the held proxy — it destroys the TCP connection before the
     WebSocket opens, and `hello` is sent on open — so every hello counted below got through. */
  for (let i = 0; i < 120; i++) {
    const hs = docFrames(at2, "out", "hello");
    const last = hs.at(-1);
    if (last && docFrames(last.i, "in", "op").length) break;
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(2500);
  const hellos2 = docFrames(at2, "out", "hello");
  const accepted2 = hellos2.at(-1);
  const welcomes2 = docFrames(at2, "in", "welcome");
  const answer = accepted2 ? docFrames(accepted2.i, "in", "op")[0] : undefined;
  note(`hellos after the second drop: ${hellos2.length} — since ${JSON.stringify(hellos2.map((x) => x.frame.since))}`);
  check(accepted2 !== undefined && (accepted2.frame.since ?? 0) > 0,
    `⚠⚠ the hello that got through carries \`since\` > 0 — the room's clock`, `since=${accepted2?.frame.since}`);
  check(welcomes2.length === 0, `⚠⚠⚠ still NO welcome on the second reconnect (${welcomes2.length})`);
  /**
   * ⚠⚠⚠ **ZERO OPS IS THE POINT, NOT A DISAPPOINTMENT.** The client's `since` equals the
   * room's clock, so the delta is empty — the one exchange where NOTHING but the frame's
   * existence says the handshake succeeded. Waiting for a `welcome` here is what hung.
   */
  check(answer !== undefined && answer.frame.from === "server" && Array.isArray(answer.frame.ops) && answer.frame.ops.length === 0,
    "⚠⚠⚠ the server's answer to it was an EMPTY delta — an op frame from \"server\" with 0 ops, and nothing else",
    answer ? `from=${answer.frame.from} ops=${answer.frame.ops?.length} clock=${answer.frame.clock}` : "no op frame after the accepted hello");
  const flushed = answer ? docFrames(answer.i, "out", "op").find(({ frame }) => (frame.ops ?? []).some((o) => o.kind === "put" && o.markup?.id === queuedId)) : undefined;
  check(flushed !== undefined && flushed.frame.ops.find((o) => o.markup?.id === queuedId).docId === DOC,
    "⚠⚠⚠ …and the client JOINED on it: the markup queued while down left AFTER the empty delta, keyed by the room's docId",
    flushed ? `put for ${queuedId} at frame ${flushed.i}, after the delta at ${answer.i}` : "the queued markup never left — the client is stuck short of joined");
  const panelQuiet = await until(() => !document.querySelector('[data-testid="huddle-connection"]'), null, 10000);
  check(panelQuiet, "…and the panel's connection warning cleared (the control room rejoined too)", `"${await textOf("huddle-connection")}"`);

  const ids2 = await idsNow();
  check(ids2.length === 2 && ids2.includes(firstId) && ids2.includes(queuedId) && (await d.countRows()) === 2,
    "the markups survived both drops — the first, and the one drawn while down", `ids ${JSON.stringify(ids2)}`);
  if (d.pageErrors.length) console.log(`   ⚠ page errors: ${JSON.stringify(d.pageErrors.slice(0, 3))}`);
} catch (e) {
  check(false, "FATAL", String(e?.stack ?? e).slice(0, 800));
} finally {
  await d?.browser?.close().catch(() => {});
  /* ⚠ Or node keeps the event loop alive on the listening socket and the probe never
     exits — which `run-all` reports as a timeout, not a result. */
  dropAll();
  proxy.close();
  await server.stop();
}

console.log(`\n${bad.length ? "✖" : "✓"} a reconnect answered with a DELTA — no welcome, and the client still joins — ${ok.length}/${ok.length + bad.length}`);
for (const b of bad) console.log(`   FAILED: ${b}`);
process.exit(bad.length ? 1 : 0);
