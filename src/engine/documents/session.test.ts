import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_SESSION,
  canReopen,
  filesToReopen,
  parseSession,
  recordClose,
  recordFolder,
  recordOpen,
  recordPage,
  serializeSession,
  startSession,
  type SessionState,
} from "./session.ts";

const f = (path: string, page = 0) => ({ path, name: path.split("/").pop() as string, page });

/** A launch that opened `paths`, then quit. */
function sessionWith(paths: string[], at = 1000): SessionState {
  let s = startSession(EMPTY_SESSION, at);
  for (const p of paths) s = recordOpen(s, f(p));
  return s;
}

// ── the rotation, which is the whole feature ────────────────────────────────

test("a launch rotates the last session's files into `previous`", () => {
  const first = sessionWith(["/a.pdf", "/b.pdf"]);
  const second = startSession(first, 2000);
  assert.deepEqual(second.previous.map((x) => x.path), ["/a.pdf", "/b.pdf"]);
  assert.deepEqual(second.current, [], "the new session starts empty");
});

test("⚠ rotating twice in one launch must not destroy the list", () => {
  // React strict mode double-invokes effects and a hot reload re-runs module
  // init. A second rotation would move the freshly-emptied `current` into
  // `previous` and lose exactly what the user is reaching for.
  const first = sessionWith(["/a.pdf"]);
  const once = startSession(first, 2000);
  const twice = startSession(once, 2000);
  assert.deepEqual(twice.previous.map((x) => x.path), ["/a.pdf"]);
  assert.equal(twice, once, "the same launch is a no-op, not a re-rotation");
});

test("⚠ a launch that opened nothing preserves the session before it", () => {
  // Open the app, open nothing, quit — the commonest way to silently lose the
  // thing you wanted back, because the menu entry just goes grey.
  const worked = sessionWith(["/a.pdf", "/b.pdf"]);
  const idle = startSession(worked, 2000); // launched, opened nothing
  const next = startSession(idle, 3000);
  assert.deepEqual(next.previous.map((x) => x.path), ["/a.pdf", "/b.pdf"]);
  assert.equal(canReopen(next), true);
});

test("the very first launch has nothing to reopen", () => {
  const s = startSession(EMPTY_SESSION, 1000);
  assert.equal(canReopen(s), false);
  assert.deepEqual(filesToReopen(s), []);
});

// ── recording ───────────────────────────────────────────────────────────────

test("files are recorded in the order they were opened", () => {
  const s = sessionWith(["/c.pdf", "/a.pdf", "/b.pdf"]);
  assert.deepEqual(s.current.map((x) => x.order), [0, 1, 2]);
  const back = filesToReopen(startSession(s, 2000));
  assert.deepEqual(back.map((x) => x.path), ["/c.pdf", "/a.pdf", "/b.pdf"], "tab order is restored");
});

test("reopening a path mid-session updates it instead of duplicating it", () => {
  // Otherwise closing and reopening a drawing restores it as two tabs.
  let s = sessionWith(["/a.pdf"]);
  s = recordPage(s, "/a.pdf", 4);
  s = recordOpen(s, f("/a.pdf"));
  assert.equal(s.current.length, 1);
  assert.equal(s.current[0].page, 4, "an update must not reset the remembered page");
});

test("§1662 — the page a file was on is what gets restored", () => {
  let s = sessionWith(["/a.pdf", "/b.pdf"]);
  s = recordPage(s, "/b.pdf", 11);
  const back = filesToReopen(startSession(s, 2000));
  assert.equal(back.find((x) => x.path === "/b.pdf")?.page, 11);
  assert.equal(back.find((x) => x.path === "/a.pdf")?.page, 0);
});

test("recordPage on a file that isn't in the session changes nothing", () => {
  const s = sessionWith(["/a.pdf"]);
  assert.equal(recordPage(s, "/nope.pdf", 3), s);
});

test("closing a file removes it and renumbers, so the restore has no gaps", () => {
  let s = sessionWith(["/a.pdf", "/b.pdf", "/c.pdf"]);
  s = recordClose(s, "/b.pdf");
  assert.deepEqual(s.current.map((x) => x.path), ["/a.pdf", "/c.pdf"]);
  assert.deepEqual(s.current.map((x) => x.order), [0, 1]);
});

test("closing something that was never open is a no-op", () => {
  const s = sessionWith(["/a.pdf"]);
  assert.equal(recordClose(s, "/nope.pdf"), s);
});

// ── persistence ─────────────────────────────────────────────────────────────

test("a session round-trips through serialize/parse", () => {
  let s = sessionWith(["/a.pdf", "/b.pdf"]);
  s = recordPage(s, "/a.pdf", 7);
  s = startSession(s, 2000);
  const back = parseSession(JSON.parse(serializeSession(s)));
  assert.deepEqual(back, s);
});

test("⚠ a corrupt stored session yields an empty one rather than throwing", () => {
  // This is read at startup; a bad entry must not stop the app launching.
  assert.deepEqual(parseSession(null), EMPTY_SESSION);
  assert.deepEqual(parseSession("nonsense"), EMPTY_SESSION);
  assert.deepEqual(parseSession(42), EMPTY_SESSION);
  // ⚠ Spelled out rather than compared to EMPTY_SESSION, so that adding a field
  // to SessionState has to be acknowledged here. `folderDir` is the first one
  // that did — this assertion is what reported the shape change.
  assert.deepEqual(parseSession({}), { current: [], previous: [], startedAt: 0, folderDir: null });
});

test("entries missing a path are discarded; the rest survive", () => {
  const back = parseSession({
    previous: [{ path: "/a.pdf", name: "a.pdf", page: 2, order: 0 }, { name: "orphan" }, null],
    current: [],
    startedAt: 5,
  });
  assert.deepEqual(back.previous.map((x) => x.path), ["/a.pdf"]);
});

test("a malformed page or order is repaired rather than trusted", () => {
  const back = parseSession({
    previous: [
      { path: "/a.pdf", page: -3 },
      { path: "/b.pdf", page: "x" },
      { path: "/c.pdf", page: 2.7 },
    ],
    current: [],
    startedAt: 1,
  });
  assert.deepEqual(back.previous.map((x) => x.page), [0, 0, 2]);
  assert.deepEqual(back.previous.map((x) => x.order), [0, 1, 2], "order falls back to position");
  assert.equal(back.previous[0].name, "a.pdf", "a missing name is derived from the path");
});

/**
 * §1662's neighbour — the Folder panel's last directory.
 *
 * ⚠⚠ **The trap this exists for: `startSession` REBUILDS the state object.**
 * It returns `{ current: [], previous, startedAt }` from scratch rather than
 * spreading, so a field added to `SessionState` and not added there is dropped
 * on **every launch** — the folder would persist perfectly for a whole session
 * and be gone the one time it matters, with nothing in the file to see but a
 * missing key. Same family as the `markupPatch` zod whitelist.
 *
 * ⚠ It lives in the SESSION and not in `settings.json`: settings is the
 * portable exported template, and a machine-specific absolute path in it would
 * travel to another machine and point at nothing.
 */

test("⚠⚠ the folder SURVIVES the launch rotation — the field startSession could silently drop", () => {
  const withFolder = recordFolder(EMPTY_SESSION, "/Users/dev/Drawings");
  const next = startSession(withFolder, 1000);
  assert.equal(next.folderDir, "/Users/dev/Drawings", "the folder was dropped by the launch rotation");
  // And the rotation still did its actual job.
  assert.deepEqual(next.current, []);
});

test("⚠ the folder survives a rotation that also rotates FILES — not just the empty case", () => {
  // A test on EMPTY_SESSION alone would pass on an implementation that carried
  // the folder only when there was nothing else to do.
  const s = recordFolder(recordOpen(EMPTY_SESSION, { path: "/a/b.pdf", name: "b.pdf" }), "/Users/dev/Drawings");
  const next = startSession(s, 2000);
  assert.equal(next.folderDir, "/Users/dev/Drawings");
  assert.equal(next.previous.length, 1, "the file rotation broke");
});

test("recordFolder sets, replaces and clears", () => {
  assert.equal(recordFolder(EMPTY_SESSION, "/one").folderDir, "/one");
  assert.equal(recordFolder(recordFolder(EMPTY_SESSION, "/one"), "/two").folderDir, "/two");
  assert.equal(recordFolder(recordFolder(EMPTY_SESSION, "/one"), null).folderDir, null);
});

test("⚠ recordFolder is a NO-OP when unchanged — the panel re-browses on every mode switch", () => {
  // Identity, not just equality: a new object each time would churn the file
  // and fire the debounced save for a folder that had not moved.
  const s = recordFolder(EMPTY_SESSION, "/one");
  assert.equal(recordFolder(s, "/one"), s, "an unchanged folder produced a new state object");
});

test("⚠ a session file written BEFORE folderDir existed parses to null, not undefined", () => {
  // The normal case on the first run after an update — not a corruption.
  const old = parseSession({ current: [], previous: [], startedAt: 5 });
  assert.equal(old.folderDir, null);
  // And a malformed value is discarded rather than trusted into the UI.
  assert.equal(parseSession({ folderDir: 42 }).folderDir, null);
  assert.equal(parseSession({ folderDir: "" }).folderDir, null);
});

test("the folder round-trips through serialize → parse", () => {
  const s = recordFolder(EMPTY_SESSION, "/Users/dev/Drawings");
  assert.equal(parseSession(JSON.parse(serializeSession(s))).folderDir, "/Users/dev/Drawings");
});
