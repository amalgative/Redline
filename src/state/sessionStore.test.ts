import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { useSessionStore } from "./sessionStore.ts";
import { EMPTY_SESSION } from "../engine/documents/session.ts";

/**
 * The app session (§1662) — which files were open at the last launch.
 *
 * Every rule lives in `engine/documents/session.ts` and is tested there. What
 * was untested is the store, and the store has one hazard of its own that no
 * engine test can see.
 *
 * ## ⚠⚠ The hazard the store's own docstring names
 *
 * *"Hydrating must happen BEFORE `begin`, or the launch rotates an empty
 * in-memory session and throws away what was on disk."*
 *
 * That is an ORDERING rule on the caller, and it is unenforceable from inside
 * the store — but its consequence is exactly reproducible, so it is pinned here
 * as a characterisation test. Getting it wrong on boot silently loses the
 * previous session: "Reopen files from last session" comes back empty and the
 * user has no way to tell it apart from having closed everything.
 *
 * ⚠ These tests assert the ORDER's effect, not that the store prevents it. If
 * someone later makes `begin` a no-op on an unhydrated session, the second test
 * here should be updated to say so rather than deleted.
 */

const S = () => useSessionStore.getState();

/** A session as it would come off disk from a previous launch. */
const onDisk = () => ({
  current: [
    { path: "/a.pdf", name: "a.pdf", page: 3, order: 0 },
    { path: "/b.pdf", name: "b.pdf", page: 0, order: 1 },
  ],
  previous: [],
  startedAt: 1000,
  folderDir: "/jobs/1234",
});

beforeEach(() => useSessionStore.setState({ session: EMPTY_SESSION }));

test("⚠⚠ hydrate THEN begin rotates the loaded files into `previous` — the correct boot order", () => {
  S().hydrate(onDisk());
  S().begin(2000);
  assert.deepEqual(S().toReopen().map((f) => f.path), ["/a.pdf", "/b.pdf"], "the previous session was not preserved");
  assert.equal(S().canReopen(), true);
  assert.deepEqual(S().session.current, [], "the new session starts empty");
  assert.equal(S().session.startedAt, 2000);
});

test("⚠⚠ begin BEFORE hydrate loses the previous session — the documented hazard, pinned", () => {
  // The wrong order: rotate an empty in-memory session, then load from disk.
  S().begin(2000);
  S().hydrate(onDisk());
  // Hydrate replaces wholesale, so what is now in `previous` is whatever the
  // file said — which for a file written by a correct shutdown is empty.
  assert.deepEqual(S().session.previous, [], "this test documents the hazard; if it changed, say so here");
  assert.equal(S().canReopen(), false, "⚠ Reopen is silently unavailable — the failure this ordering causes");
});

test("⚠ toReopen preserves the ORDER files were opened in — the tab order is restored", () => {
  S().hydrate({
    ...onDisk(),
    current: [
      { path: "/third.pdf", name: "third", page: 0, order: 2 },
      { path: "/first.pdf", name: "first", page: 0, order: 0 },
      { path: "/second.pdf", name: "second", page: 0, order: 1 },
    ],
  });
  S().begin(2000);
  assert.deepEqual(
    S().toReopen().map((f) => f.path),
    ["/first.pdf", "/second.pdf", "/third.pdf"],
    "restoring must rebuild the tab order, not the array order",
  );
});

test("⚠ open / page / close move through the engine and land on `current`", () => {
  S().begin(1000);
  S().open({ path: "/a.pdf", name: "a.pdf" });
  S().open({ path: "/b.pdf", name: "b.pdf" });
  assert.deepEqual(S().session.current.map((f) => f.path), ["/a.pdf", "/b.pdf"]);

  S().page("/a.pdf", 7);
  assert.equal(S().session.current.find((f) => f.path === "/a.pdf")!.page, 7, "the viewed page was not recorded");

  S().close("/a.pdf");
  assert.deepEqual(S().session.current.map((f) => f.path), ["/b.pdf"], "closing did not remove the file");
});

test("⚠ re-opening a path already in the session does not duplicate it", () => {
  S().begin(1000);
  S().open({ path: "/a.pdf", name: "a.pdf" });
  S().page("/a.pdf", 4);
  S().open({ path: "/a.pdf", name: "a.pdf" });
  assert.equal(S().session.current.filter((f) => f.path === "/a.pdf").length, 1, "the file was recorded twice");
});

test("⚠⚠ the folder directory lives in the SESSION, not in settings", () => {
  // The engine's own note: settings.json is the PORTABLE export, and a local
  // job folder must not travel with it to another machine.
  S().setFolderDir("/jobs/5678");
  assert.equal(S().session.folderDir, "/jobs/5678");
  S().setFolderDir(null);
  assert.equal(S().session.folderDir, null, "clearing the folder must be possible");
});

test("⚠ canReopen is false with nothing to restore, and does not throw on a fresh store", () => {
  assert.equal(S().canReopen(), false, "an empty session must not offer Reopen");
  assert.deepEqual(S().toReopen(), [], "…and must hand back an empty list rather than undefined");
  S().begin(1000);
  assert.equal(S().canReopen(), false, "a first-ever launch has no previous session");
});

test("⚠⚠ launching twice WITHOUT opening anything PRESERVES the restorable session", () => {
  // ⚠ I expected this to rotate the old session away, and it does not — by
  // design. `startSession` reads
  //   previous = state.current.length ? state.current : state.previous
  // so an empty launch carries the previous session forward rather than
  // replacing it with nothing. That matters: opening the app, changing your
  // mind and quitting would otherwise destroy "Reopen files from last session"
  // permanently, and the loss is invisible until the day it is needed.
  S().hydrate(onDisk());
  S().begin(2000);
  assert.equal(S().toReopen().length, 2);

  S().begin(3000); // nothing opened in between
  assert.deepEqual(S().toReopen().map((f) => f.path), ["/a.pdf", "/b.pdf"], "an empty launch destroyed the restorable session");
  assert.equal(S().session.startedAt, 3000, "…while still starting a new session");

  // But a launch in which files WERE opened does rotate.
  S().open({ path: "/c.pdf", name: "c.pdf" });
  S().begin(4000);
  assert.deepEqual(S().toReopen().map((f) => f.path), ["/c.pdf"], "a used session must become the restorable one");
});

test("⚠⚠ folderDir is CARRIED across a launch, not rotated away with `current`", () => {
  // `startSession` rebuilds the object from scratch, so omitting this field
  // would drop the folder on every start — it would persist perfectly all
  // session and be gone the one time it matters, with only an absent key to
  // show for it. The engine says so; this pins it through the store.
  S().hydrate(onDisk());
  assert.equal(S().session.folderDir, "/jobs/1234");
  S().begin(2000);
  assert.equal(S().session.folderDir, "/jobs/1234", "the browsed folder was lost on launch");
});
