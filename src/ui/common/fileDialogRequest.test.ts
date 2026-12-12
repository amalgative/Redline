import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fileDialogShowing,
  requestFilePath,
  requestFilePaths,
  serveFileDialog,
} from "./fileDialogRequest.ts";

/**
 * The seam between a command that needs a path and the surface that answers.
 *
 * ⚠⚠ **`fileDialogShowing` is a SAFETY interlock, not a convenience.** The
 * chooser is modal on screen and was not modal to the keyboard: `Viewport`'s
 * window-level handler skipped only events aimed at a text field, so with a file
 * row selected — one click, the ordinary way to pick a file — bare letters still
 * switched the active tool and **Delete deleted the selected markup in the
 * document behind the dialog.** Driven and counted in the built app: 74 markups,
 * one Delete pressed inside an open chooser, 73 left, canvas hidden the whole
 * time. These tests pin the predicate that interlock reads.
 *
 * ⚠ They cannot pin the GUARD ITSELF — there is no DOM in this suite and nothing
 * here renders a component, so "Viewport consults this" is checked by driving the
 * app, not by a test. If the call site is deleted these still pass. That is
 * recorded rather than hidden, because it is exactly the gap that let a chooser
 * ship with no stylesheet through five green gates.
 */

/** A listener that parks every request and hands back its resolver. */
function parkingSurface(): { answer: (paths: string[] | null) => void; unmount: () => void } {
  let last: ((paths: string[] | null) => void) | null = null;
  const unmount = serveFileDialog((_req, resolve) => {
    last = resolve;
  });
  return {
    answer: (paths) => {
      assert.ok(last, "no request arrived at the surface");
      last(paths);
    },
    unmount,
  };
}

test("nothing is showing before anything asks", () => {
  assert.equal(fileDialogShowing(), false);
});

test("⚠ a request with NO surface mounted never counts as showing", async () => {
  /**
   * Headless use — a test, an export driven from a script — has no dialog, and
   * `requestFilePaths` answers null immediately. Counting that as "a dialog is
   * open" would suspend the app's keyboard forever in a build where the surface
   * is simply absent.
   */
  assert.equal(await requestFilePaths({ mode: "open", title: "Open", formats: [] }), null);
  assert.equal(fileDialogShowing(), false);
});

test("⚠⚠ it is showing from the moment a request is parked until it is answered", async () => {
  const surface = parkingSurface();
  try {
    const asked = requestFilePath({ mode: "open", title: "Open", formats: [] });
    assert.equal(fileDialogShowing(), true, "the request is on screen and unanswered");
    surface.answer(["/tmp/plan.pdf"]);
    assert.equal(await asked, "/tmp/plan.pdf");
    assert.equal(fileDialogShowing(), false, "answered, so the keyboard comes back");
  } finally {
    surface.unmount();
  }
});

test("a CANCELLED request stops showing too", async () => {
  const surface = parkingSurface();
  try {
    const asked = requestFilePath({ mode: "save", title: "Save PDF", formats: [] });
    assert.equal(fileDialogShowing(), true);
    surface.answer(null);
    assert.equal(await asked, null);
    assert.equal(fileDialogShowing(), false);
  } finally {
    surface.unmount();
  }
});

test("⚠ answering TWICE does not stop showing twice", async () => {
  /**
   * The dialog closing and a double-click landing can both answer. The second
   * answer is already dropped for the promise; if it also decremented the count
   * a single dialog could report "no dialog open" while still on screen — and
   * with two open, the app's keyboard would come back under the top one.
   */
  const surface = parkingSurface();
  try {
    const asked = requestFilePath({ mode: "open", title: "Open", formats: [] });
    surface.answer(["/tmp/a.pdf"]);
    surface.answer(["/tmp/b.pdf"]);
    assert.equal(await asked, "/tmp/a.pdf", "the first answer wins");
    assert.equal(fileDialogShowing(), false);

    // And the count is not now NEGATIVE, which would make the next dialog
    // invisible to the interlock.
    const second = requestFilePath({ mode: "open", title: "Open", formats: [] });
    assert.equal(fileDialogShowing(), true);
    surface.answer(null);
    await second;
    assert.equal(fileDialogShowing(), false);
  } finally {
    surface.unmount();
  }
});

test("⚠ two overlapping requests: still showing until BOTH are answered", async () => {
  /**
   * `serveFileDialog` keeps one listener and a second request displaces the
   * first, so overlapping asks are already a bug the app guards against — but the
   * interlock must not be the thing that lies about it. A flag set by the second
   * and cleared by the first would read "nothing open" with one still up.
   */
  const resolvers: ((paths: string[] | null) => void)[] = [];
  const unmount = serveFileDialog((_req, resolve) => resolvers.push(resolve));
  try {
    const first = requestFilePath({ mode: "open", title: "Open", formats: [] });
    const second = requestFilePath({ mode: "open", title: "Open File", formats: [] });
    assert.equal(fileDialogShowing(), true);
    resolvers[1](["/tmp/second.pdf"]);
    assert.equal(await second, "/tmp/second.pdf");
    assert.equal(fileDialogShowing(), true, "the first is still on screen");
    resolvers[0](["/tmp/first.pdf"]);
    assert.equal(await first, "/tmp/first.pdf");
    assert.equal(fileDialogShowing(), false);
  } finally {
    unmount();
  }
});

test("⚠⚠ a surface that THROWS while opening does not suspend the keyboard for good", async () => {
  /**
   * The request never gets answered in this case, so nothing else would ever
   * clear the count — and a permanently "open" dialog means an app whose
   * shortcuts are dead until it is restarted.
   *
   * ⚠ It arrives as a REJECTED PROMISE rather than a synchronous throw, because
   * the surface is called inside the promise's executor. That is the right shape
   * for the callers — every one of them is awaited inside a `try` that reports to
   * `setError` — and it is asserted here so the shape is a decision rather than
   * an accident.
   */
  const unmount = serveFileDialog(() => {
    throw new Error("the surface blew up while opening");
  });
  try {
    await assert.rejects(
      requestFilePaths({ mode: "open", title: "Open", formats: [] }),
      /blew up/,
    );
    assert.equal(fileDialogShowing(), false);
  } finally {
    unmount();
  }
});
