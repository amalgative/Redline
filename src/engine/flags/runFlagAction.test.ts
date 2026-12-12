import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { runAction, runFlagAction } from "./runFlagAction.ts";
import { FLAG_ACTION_DEFERRED, type FlagAction, type FlagActionKind, type FlagView } from "./flags.ts";
import { useDocumentsStore } from "../../state/documentsStore.ts";
import { useLinksStore } from "../../state/linksStore.ts";
import { useSpacesStore } from "../../state/spacesStore.ts";
import { bus } from "../../ipc/bus.ts";
import type { FlagMarkup } from "../scene/markup.ts";

/**
 * Flag and hyperlink actions (§1614-1641) — the module reached by **no test at
 * all**, not even transitively, and the last such module in the repo.
 *
 * ## What it is and why the failures are silent
 *
 * `runAction` is the single runner behind both a Flag's action and a
 * hyperlink's "Edit Action" (§1738), which is the point: a flag and a link
 * pointing at the same Place must behave identically, **including when they
 * fail**. It returns `string | null` — a message to show the user, or null on
 * success — and every navigation it performs is a `bus.emit`. So a broken
 * action does not throw; it navigates somewhere wrong, or nowhere, and the user
 * is left clicking a flag that does nothing.
 *
 * ## The two properties worth sweeping
 *
 * ⚠⚠ **Every action kind must be handled.** `FlagActionKind` has seven members
 * and the `switch` has seven arms plus a `default` that reads
 * `FLAG_ACTION_DEFERRED`. That map is now EMPTY, so the default is a
 * "shouldn't happen" path — which means a kind quietly falling through to it
 * returns "This action isn't supported." for a feature that exists. The sweep
 * below drives **every kind from the union** rather than the ones I remembered.
 *
 * ⚠⚠ **Places and Spaces join by NAME (§1725), not by id**, so a renamed target
 * must report honestly rather than jump somewhere wrong or do nothing. Both
 * resolvers are case- and whitespace-insensitive, and that is asserted here
 * because a stricter match would silently break every link on a renamed Place.
 */

const DOC = "doc-flagaction-test";

/** Every kind in the union — the sweep's domain, not a list I chose. */
const ALL_KINDS: FlagActionKind[] = [
  "location", "jumpPage", "jumpPlace", "jumpSpace", "snapshot", "hyperlink", "openFile",
];

function setup(): void {
  useDocumentsStore.setState({
    documents: [{ id: DOC, path: null, amedPath: null, name: "a.pdf", pageCount: 10, currentPage: 0, schemaVersion: null }],
    activeDocId: DOC,
  });
  useLinksStore.getState().setDoc(DOC, {
    places: [{ id: "p1", name: "  Lobby  ", page: 4, x: 120, y: 340 }],
    hyperlinks: [],
  });
  useSpacesStore.getState().setDoc(DOC, {
    spaces: [{
      id: "s1", name: "Kitchen", page: 6,
      points: [{ x: 10, y: 20 }, { x: 110, y: 20 }, { x: 110, y: 90 }, { x: 10, y: 90 }],
      color: "#00a2ff",
    }],
  });
}

const flagMarkup = (page = 2): FlagMarkup =>
  ({
    id: "f1", page, layerId: null, type: "flag",
    x: 50, y: 60, width: 30, height: 18, caption: "A1",
    strokeColor: "#ff3b30", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 1, lineStyle: "solid",
    author: "dev", createdAt: 0, subject: "Flag",
  } as unknown as FlagMarkup);

/** Capture `view:revealRect` emissions for the duration of `fn`. */
function captureReveals(fn: () => void): Record<string, unknown>[] {
  const seen: Record<string, unknown>[] = [];
  const off = bus.on("view:revealRect", (p) => void seen.push(p as Record<string, unknown>));
  try {
    fn();
  } finally {
    off();
  }
  return seen;
}

const currentPage = () => useDocumentsStore.getState().documents.find((d) => d.id === DOC)!.currentPage;
/**
 * ⚠ `openExternal` is part of the baseline deps now. The `hyperlink` branch used
 * to call `window.open` directly; a macOS WKWebView refuses that, so clicking a
 * link in a PDF did nothing and said nothing (the owner, 2026-09-08). The opener is
 * injected, like `openFile`, so this file can drive it without a host.
 */
let externallyOpened: string | null = null;
const noop = {
  openFile: () => {},
  openExternal: (u: string) => {
    externallyOpened = u;
  },
};

beforeEach(setup);

test("⚠⚠ FLAG_ACTION_DEFERRED is EMPTY — the default arm is a shouldn't-happen path", () => {
  // The module's docstring used to say two kinds were deferred to unbuilt
  // subsystems. Both shipped. If this map ever regains an entry, the sweep
  // below needs to know which kinds are legitimately unsupported.
  assert.deepEqual(FLAG_ACTION_DEFERRED, {}, "a kind is deferred again — update the sweep");
});

test("⚠⚠ EVERY kind in FlagActionKind is HANDLED — none falls through to 'isn't supported'", () => {
  // Driven from the union, not from a list I remembered. A new kind added to
  // the type without a switch arm returns a refusal for a feature that exists.
  const configured: Record<FlagActionKind, FlagAction> = {
    location: { kind: "location" },
    jumpPage: { kind: "jumpPage", page: 3 },
    jumpPlace: { kind: "jumpPlace", place: "Lobby" },
    jumpSpace: { kind: "jumpSpace", space: "Kitchen" },
    snapshot: { kind: "snapshot", page: 5, rect: { minX: 0, minY: 0, maxX: 10, maxY: 10 } },
    hyperlink: { kind: "hyperlink", url: "https://example.test/x" },
    openFile: { kind: "openFile", path: "/tmp/x.pdf" },
  };
  assert.deepEqual(Object.keys(configured).sort(), [...ALL_KINDS].sort(), "the fixture and the union have diverged");

  // ⚠ `hyperlink` no longer touches `window` at all — it calls the injected
  // opener. The `window` stub is kept only so a REGRESSION to `window.open`
  // fails the assertion below rather than throwing a ReferenceError, which
  // would read as a broken test rather than a restored defect.
  const g = globalThis as unknown as { window?: unknown };
  const saved = g.window;
  let opened: string | null = null;
  g.window = { open: (u: string) => { opened = u; } };
  try {
    for (const kind of ALL_KINDS) {
      const err = runAction(DOC, configured[kind], { ...noop, markup: flagMarkup(), fallbackPage: 1 });
      assert.equal(err, null, `kind "${kind}" refused a fully-configured action: ${err}`);
    }
  } finally {
    g.window = saved;
  }
  // ⚠ The INJECTED opener, not `window.open`. This assertion read `opened` until
  // 2026-09-08 and passing it was what a macOS WKWebView could not do.
  assert.equal(externallyOpened, "https://example.test/x", "the hyperlink kind did not open its URL");
  assert.equal(opened, null, "a kind reached `window.open`, which macOS refuses");
});

test("⚠⚠ EVERY kind refuses HONESTLY when its target is missing — never silently nothing", () => {
  // The other half: an unconfigured or unresolvable action must return a
  // message. Returning null here means the user clicks and nothing happens,
  // with no explanation — the failure this module's design is built to avoid.
  const broken: Partial<Record<FlagActionKind, FlagAction>> = {
    jumpPlace: { kind: "jumpPlace", place: "Nowhere" },
    jumpSpace: { kind: "jumpSpace", space: "Nowhere" },
    snapshot: { kind: "snapshot", page: 1 }, // no rect
    hyperlink: { kind: "hyperlink" }, // no url
    openFile: { kind: "openFile" }, // no path
  };
  for (const [kind, action] of Object.entries(broken)) {
    const err = runAction(DOC, action as FlagAction, { ...noop, fallbackPage: 0 });
    assert.ok(err && err.length > 10, `kind "${kind}" failed SILENTLY (returned ${JSON.stringify(err)})`);
  }
  // A `location` action whose markup is gone is the same class.
  assert.ok(runAction(DOC, { kind: "location" }, noop), "a location action with no markup failed silently");
});

test("⚠⚠ jumpPlace and jumpSpace join by NAME, case- and whitespace-insensitively (§1725)", () => {
  // The stored Place is "  Lobby  ". A stricter match would break every link
  // the moment someone types a trailing space — and links join by name because
  // moving a Place must NOT break them.
  for (const name of ["Lobby", "lobby", "LOBBY", "  Lobby  ", "\tlobby "]) {
    assert.equal(runAction(DOC, { kind: "jumpPlace", place: name }, noop), null, `Place lookup failed for ${JSON.stringify(name)}`);
    assert.equal(currentPage(), 4, "jumpPlace went to the wrong page");
  }
  for (const name of ["Kitchen", "  kitchen"]) {
    assert.equal(runAction(DOC, { kind: "jumpSpace", space: name }, noop), null, `Space lookup failed for ${JSON.stringify(name)}`);
    assert.equal(currentPage(), 6, "jumpSpace went to the wrong page");
  }
});

test("⚠ a RENAMED target says so — it must not read like an empty action", () => {
  const renamed = runAction(DOC, { kind: "jumpPlace", place: "Old Name" }, noop);
  assert.match(String(renamed), /renamed/i, "a missing Place must hint that it may have been renamed");
  const unset = runAction(DOC, { kind: "jumpPlace" }, noop);
  assert.match(String(unset), /no Place set/i, "an unset Place must be distinguishable from a renamed one");
  assert.notEqual(renamed, unset, "the two failures must not report identically");
});

test("⚠⚠ jumpSpace reveals the Space's BOUNDS, not a point — a room is an area", () => {
  const seen = captureReveals(() => runAction(DOC, { kind: "jumpSpace", space: "Kitchen" }, noop));
  assert.equal(seen.length, 1, "exactly one reveal expected");
  assert.deepEqual(seen[0].rect, { minX: 10, minY: 20, maxX: 110, maxY: 90 }, "the Space's polygon bounds");
  assert.equal(seen[0].mode, "fit", "an area is fitted, not centred");
  assert.equal(seen[0].page, 6);
});

test("⚠ jumpPlace CENTRES on its point rather than fitting a degenerate rect", () => {
  const seen = captureReveals(() => runAction(DOC, { kind: "jumpPlace", place: "Lobby" }, noop));
  assert.equal(seen[0].mode, "center", "fitting a ~2pt rect would slam the view to maximum zoom");
  assert.deepEqual(seen[0].rect, { minX: 119, minY: 339, maxX: 121, maxY: 341 });
});

test("⚠⚠ location centres on the MARKUP and uses its own page, ignoring fallbackPage", () => {
  const m = flagMarkup(7);
  const seen = captureReveals(() => runAction(DOC, { kind: "location" }, { ...noop, markup: m, fallbackPage: 0 }));
  assert.equal(currentPage(), 7, "a linked flag jumps to the markup's page, not the fallback");
  assert.equal(seen[0].page, 7);
  assert.equal(seen[0].mode, "center", "a flag tab is tiny — fitting it would slam the zoom to maximum");
});

test("⚠⚠ jumpPage FALLS BACK to the owner's page when the action names none", () => {
  // §1615: an unlinked flag's default action is "jump to the page it was set
  // on". A 0 default instead of the fallback sends every such flag to page 1.
  assert.equal(runAction(DOC, { kind: "jumpPage" }, { ...noop, fallbackPage: 8 }), null);
  assert.equal(currentPage(), 8, "jumpPage ignored fallbackPage");
  assert.equal(runAction(DOC, { kind: "jumpPage", page: 2 }, { ...noop, fallbackPage: 8 }), null);
  assert.equal(currentPage(), 2, "an explicit page must win over the fallback");
});

test("⚠⚠ every FlagZoom maps to a navigation mode — and an unset zoom INHERITS", () => {
  // §1625 lists Fit Page, Actual Size, Fit Width and Inherit Zoom. A wrong
  // mapping changes the zoom on arrival, which looks like a rendering bug.
  const cases: [FlagAction["zoom"], string][] = [
    ["fitPage", "fitPage"], ["fitWidth", "fitWidth"], ["actualSize", "actualSize"],
    ["inherit", "inherit"], [undefined, "inherit"],
  ];
  for (const [zoom, want] of cases) {
    const seen = captureReveals(() => runAction(DOC, { kind: "jumpPage", page: 1, zoom }, noop));
    assert.equal(seen[0].mode, want, `zoom ${String(zoom)} should navigate as ${want}`);
  }
});

test("⚠ snapshot fits the stored rectangle on its page", () => {
  const rect = { minX: 5, minY: 6, maxX: 55, maxY: 66 };
  const seen = captureReveals(() => runAction(DOC, { kind: "snapshot", page: 3, rect }, noop));
  assert.equal(currentPage(), 3);
  assert.deepEqual(seen[0].rect, rect);
  assert.equal(seen[0].mode, "fit");
});

test("⚠ openFile hands the path to its caller — the runner does no I/O itself", () => {
  let got: string | null = null;
  assert.equal(runAction(DOC, { kind: "openFile", path: "/tmp/plans.pdf" }, { openFile: (p) => { got = p; } }), null);
  assert.equal(got, "/tmp/plans.pdf");
});

test("⚠⚠ runFlagAction delegates to runAction with the flag's OWN page as the fallback", () => {
  // The thin wrapper is where a linked flag's page could be lost. A view on
  // page 9 with no markup must still fall back to 9, not to 0.
  const view = { id: "v1", page: 9, action: { kind: "jumpPage" } as FlagAction } as unknown as FlagView;
  assert.equal(runFlagAction(DOC, view, undefined, noop), null);
  assert.equal(currentPage(), 9, "runFlagAction did not pass the view's page as the fallback");
});


/* ─────────────────────────────────────────────────────────────────────────
 * ⚠⚠⚠ A LINK MUST OPEN IN THE BROWSER — and `window.open` is not how
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠⚠⚠ a hyperlink goes through the INJECTED opener, never `window.open`", () => {
  /**
   * Reported by the owner on macOS, 2026-09-08: clicking a link in a PDF did nothing
   * and the app said nothing. A Tauri WKWebView refuses a scripted
   * `window.open`, and this branch was exactly that — under a comment claiming
   * it *"opens in the OS browser (desktop) / a new tab (web)"*.
   *
   * ▶ The app already had the right path and this module did not use it:
   * `redlineHost.openExternal` invokes `license_open_external` on the desktop,
   * the same route `Help ▸ Documentation…` takes.
   */
  const g = globalThis as unknown as { window?: unknown };
  const saved = g.window;
  let viaWindow: string | null = null;
  g.window = { open: (u: string) => { viaWindow = u; } };
  externallyOpened = null;
  try {
    const err = runAction(DOC, { kind: "hyperlink", url: "https://example.test/x" }, { ...noop, fallbackPage: 1 });
    assert.equal(err, null);
    assert.equal(externallyOpened, "https://example.test/x", "the injected opener was not called");
    assert.equal(viaWindow, null, "it went through `window.open` — the call a macOS WKWebView refuses");
  } finally {
    g.window = saved;
  }
});

test("⚠⚠ a build with NO opener says so rather than doing nothing", () => {
  /**
   * ⚠ No default fallback to `window.open`, deliberately: a silent no-op IS the
   * defect. A caller that forgets the dep gets a sentence the user can report.
   */
  const err = runAction(DOC, { kind: "hyperlink", url: "https://example.test/x" }, { openFile: () => {}, fallbackPage: 1 });
  assert.match(err ?? "", /cannot open external links/);
});
