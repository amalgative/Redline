/**
 * PROBE — **can a pointer actually REACH every interactive thing on screen?**
 *
 * ⚠⚠ This exists because of a bug found by accident. `.text-layer` carried
 * `pointer-events: auto` and sat at z-index 3, under `CanvasStack`'s interaction
 * canvas at 4 — so `elementFromPoint` over a text span returned the CANVAS, a
 * drag selected nothing, and **Text Select and the text Highlight tool could not
 * work by pointer and never had.** The feature has unit tests, and
 * `probe-textmarkup` drives the very markups it produces — through the SEARCH
 * panel, which never touches the overlay. Every check reached the model; **not
 * one went through the pointer.**
 *
 * That is rule 22, and it is a CLASS, not an incident. This probe is the
 * mechanical half of the answer: for every element that declares itself
 * interactive, ask the browser what is actually on top at that spot. If the
 * answer is not that element or something inside it, the element is occluded —
 * it can be styled, focused, tested and shipped, and no user can click it.
 *
 * ## What it does NOT claim
 *
 * ⚠ Occlusion is not always a defect. A control behind an open modal is
 * *supposed* to be unreachable, and a menu on top of a toolbar is the menu
 * working. So the probe reports **findings, not failures**, in every state
 * except the ones it has an explicit expectation for — and the expectations are
 * the assertions. A list of suspects that a human triages is the honest output;
 * a red tick on "13 things are covered" would be noise nobody reads twice.
 *
 * ⚠ It also cannot see the second half of the class — a feature reachable by
 * pointer that no probe has ever POINTED at. That is `--coverage` below, which
 * is a different question and is answered from the source.
 *
 *   node tools/canvas-drive/probe-occlusion.mjs               (see README.md)
 *   node --import tsx tools/canvas-drive/probe-occlusion.mjs --coverage
 *
 * ⚠ `--coverage` needs `--import tsx` because it imports the app's own tool
 * table rather than scraping it. It starts no browser and needs no dev server.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { open } from "./drive.mjs";

const HERE = fileURLToPath(new globalThis.URL(".", import.meta.url));

/**
 * `--coverage`: the OTHER half of rule 22, answered from the source and without
 * a browser.
 *
 * Occlusion asks "could a pointer reach this?". This asks the question that
 * actually let the text-layer bug live for months: **which tools has no probe
 * ever pointed at?** `probe-textmarkup` drives the four text markups through the
 * Search panel; nothing had ever armed a text tool and dragged.
 *
 * ⚠⚠ **Arming is a LOWER BOUND on driving, and the gap is the point.** A probe
 * that arms a tool and never clicks appears here as covered. So a name missing
 * from this list means "some probe armed it", NOT "somebody has driven it" — and
 * a name present means nothing has even armed it, which is a much stronger
 * statement. Read it as a floor, not a score.
 */
if (process.argv.includes("--coverage")) {
  /**
   * ⚠⚠ **The app's OWN tool table, imported — not a regex over its source.**
   * The first version scraped `{ id, label }` pairs and got two things wrong at
   * once: it counted the four GROUP headings as tools, and its `[^}]*` ran past
   * each group's opening brace and swallowed that group's FIRST tool. Select,
   * Text, Line and Set Scale were silently absent from a report whose whole
   * purpose is to list what is absent. **A coverage report with a parser bug
   * under-reports in the direction that makes it look good.**
   *
   * ⚠ Needs `node --import tsx` — see the header. Importing the real module is
   * the same discipline as `toolList.test.ts`'s: sweep from the union, never
   * from a remembered list.
   */
  const { TOOL_GROUPS } = await import("../../src/ui/toolList.ts");
  const tools = TOOL_GROUPS.flatMap((g) => g.tools)
    // `enabled: false` is a placeholder for an unbuilt tool — its id is "a slug,
    // not a live ToolId". Reporting those as undriven reports that they do not
    // exist.
    .filter((t) => t.enabled !== false);
  const probes = readdirSync(HERE).filter((f) => f.startsWith("probe-") && f.endsWith(".mjs"));
  const text = probes.map((f) => readFileSync(HERE + f, "utf8")).join("\n");
  /**
   * ⚠⚠ **The metric changed once already, because it lied.** The first version
   * counted only literal `arm("Label")` calls — and `probe-tools.mjs` arms from
   * a TABLE, so the day 17 tools gained a real driven gesture the report still
   * said none of them were covered. **A coverage number that cannot see the
   * coverage it is measuring is worse than no number**: it reads as a standing
   * gap and nobody re-checks it.
   *
   * So: a tool counts as driven if any probe names it — as an `arm("Label")`
   * literal, as a `setActiveTool("id")`, or as an `id: "..."` entry in a gesture
   * table. Still a LOWER bound on *driving*, and now at least an upper bound
   * that includes everything that is.
   *
   * ⚠ `probe-occlusion` itself ARMS all 34 from their menu items and drives no
   * gesture at all, so it is deliberately not counted here — arming is the floor
   * this number sits above.
   */
  const armed = new Set();
  for (const m of text.matchAll(/\barm\(\s*"([^"]+)"/g)) armed.add(m[1]);
  for (const m of text.matchAll(/setActiveTool\(\s*"([a-z]+)"/g)) armed.add(m[1]);
  for (const m of text.matchAll(/\bid:\s*"([a-z]+)"\s*,\s*label:/g)) armed.add(m[1]);
  const missed = tools.filter((t) => !armed.has(t.label) && !armed.has(t.id));
  console.log(`\nTOOLS NO PROBE DRIVES A GESTURE WITH — ${missed.length} of ${tools.length} live tools\n`);
  for (const t of missed) console.log(`   ${t.id.padEnd(16)} ${t.label}`);
  // ⚠ Intersected with the real taxonomy before printing. The raw match set
  // picks up stray words ("id", "Label") from the probes' own source, and a
  // report padded with non-tools is one nobody reads twice.
  const known = new Set(tools.flatMap((t) => [t.id, t.label]));
  console.log(
    `\nDriven by some probe: ${[...armed].filter((a) => known.has(a)).sort().join(", ")}`,
  );
  console.log(
    "\n⚠ Naming is a LOWER BOUND on driving — a probe that arms and never gestures counts as covered here." +
      "\n⚠ Separately, `probe-occlusion` arms ALL 34 from their menu items; that floor is not counted above.",
  );
  process.exit(0);
}

const d = await open();
const { page } = d;

/**
 * Every element that declares itself interactive, with what is really on top of
 * it at its own centre.
 *
 * ⚠ `pointer-events: none` is EXCLUDED, and deliberately: click-through is a
 * choice, and the inactive text overlay is exactly that. What this hunts is the
 * contradiction — "I take pointer events" plus "nothing can reach me".
 *
 * ⚠ The centre AND four inset probe points. A control can be centred under a
 * label or an icon and still be perfectly clickable at its edges; a control
 * that is covered at all five is covered.
 */
const SELECTOR = [
  "button",
  "a[href]",
  "input",
  "select",
  "textarea",
  "[role=button]",
  "[role=switch]",
  "[role=checkbox]",
  "[role=menuitem]",
  "[role=tab]",
  "[contenteditable=true]",
  ".text-layer",
].join(",");

const scan = () =>
  page.evaluate((sel) => {
    const out = [];
    const describe = (el) => {
      if (!el) return "none";
      const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
      return `${el.tagName.toLowerCase()}${cls ? "." + cls : ""}`;
    };
    /**
     * The part of an element that is actually PAINTED: its own rect clipped by
     * every scrolling or hidden ancestor, and by the window.
     *
     * ⚠⚠ Without this the probe's first run reported nine tools as unreachable
     * and blamed the Markups List panel for covering them. They were scrolled
     * out of the tool rail — `.tools-panel--vertical` is `overflow-y: auto` with
     * 54 buttons, 994 px of content in a 708 px viewport — so the panel was
     * merely what is painted where those buttons are NOT. **An element outside
     * its own scroller is not occluded; it is off-screen, and a user reaches it
     * by scrolling.** Conflating the two would have buried the real class under
     * every long list in the app.
     */
    const painted = (el) => {
      let r = el.getBoundingClientRect();
      let box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
        const ar = a.getBoundingClientRect();
        box = {
          left: Math.max(box.left, ar.left),
          top: Math.max(box.top, ar.top),
          right: Math.min(box.right, ar.right),
          bottom: Math.min(box.bottom, ar.bottom),
        };
      }
      box = {
        left: Math.max(box.left, 0),
        top: Math.max(box.top, 0),
        right: Math.min(box.right, innerWidth),
        bottom: Math.min(box.bottom, innerHeight),
      };
      return { left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top };
    };

    for (const el of document.querySelectorAll(sel)) {
      const r = painted(el);
      if (r.width < 3 || r.height < 3) continue;
      const cs = getComputedStyle(el);
      if (cs.pointerEvents === "none" || cs.visibility === "hidden" || cs.display === "none") continue;
      if (Number(cs.opacity) === 0) continue;
      // ⚠ A disabled control is unreachable BY DESIGN. Reporting it would bury
      // the real findings under every greyed-out button in the app.
      if (el.disabled || el.getAttribute("aria-disabled") === "true") continue;
      // ⚠ Five points across the PAINTED part, not the element's own rect: a
      // control half-scrolled into view is reachable on the half you can see.
      const px = [
        [r.left + r.width / 2, r.top + r.height / 2],
        [r.left + r.width * 0.15, r.top + r.height * 0.5],
        [r.left + r.width * 0.85, r.top + r.height * 0.5],
        [r.left + r.width * 0.5, r.top + r.height * 0.15],
        [r.left + r.width * 0.5, r.top + r.height * 0.85],
      ];
      let reachable = 0;
      let blocker = null;
      for (const [x, y] of px) {
        const top = document.elementFromPoint(x, y);
        if (top === el || (top && el.contains(top))) reachable++;
        else if (!blocker) blocker = top;
      }
      if (reachable === 0) {
        out.push({
          el: describe(el),
          label: (el.getAttribute("aria-label") || el.innerText || el.value || "").trim().slice(0, 32),
          rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
          blockedBy: describe(blocker),
          z: cs.zIndex,
        });
      }
    }
    return out;
  }, SELECTOR);

/** Arm a tool and report what the scan finds while it is armed. */
async function inState(name, setup) {
  await setup();
  await page.waitForTimeout(900);
  const found = await scan();
  console.log(`\n── ${name} — ${found.length} unreachable`);
  for (const f of found) {
    console.log(`   ${f.el} "${f.label}" at [${f.rect}] z=${f.z} — blocked by ${f.blockedBy}`);
  }
  return found;
}

/* ── ⚠⚠ every tool's MENU PATH, driven ────────────────────────────────────── */

/**
 * **Arm every live tool from the Tools menu and check the arm actually took.**
 *
 * ⚠⚠ Two failures hide in here and neither is visible from the source.
 * `getTool(id)` falls back to Select **SILENTLY** (HANDOFF trap 12), so a menu
 * item that resolves to nothing arms Select and the app looks fine; and a menu
 * item that cannot be CLICKED — the occlusion class above, one level up — never
 * arms anything at all. Before this, `--coverage` says **28 of 34 live tools had
 * never been armed by any probe**, which is the gap the text-layer bug lived in.
 *
 * ⚠ This checks the MENU PATH and the arm, not the tool's gesture. Driving 34
 * tools' gestures is a project; knowing that all 34 can be reached and armed is
 * a floor, and a floor nobody had measured.
 */
const { TOOL_GROUPS } = await import("../../src/ui/toolList.ts");
const live = TOOL_GROUPS.flatMap((g) => g.tools.filter((t) => t.enabled !== false).map((t) => ({ ...t, group: g.label })));
/**
 * Arm one tool from the Tools menu, clicking INSIDE the open dropdown.
 *
 * ⚠⚠ Not `d.arm`. That helper resolves its item with
 * `getByRole("button", { name: /Label/ })` over the WHOLE page, and the Activity
 * Bar carries panel buttons called "Flags" and "Takeoff Hanger" — so arming
 * "Flag" clicked the Flags PANEL and arming "Takeoff" opened the Takeoff Hanger.
 * Both then reported the previously-armed tool as "armed instead", which reads
 * as two broken menu items. Scoping to `.menu-dropdown` and matching the
 * `.menu-label` EXACTLY removes both the substring and the out-of-menu match.
 */
async function armFromMenu(label, groupLabel) {
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page.waitForTimeout(250);
  /**
   * ⚠⚠ Match the group by its `.menu-label`, never by `innerText`. A menu item
   * renders `<span class="menu-check">✓</span>` BEFORE its label, so the group
   * holding the currently-armed tool has an innerText that starts with "✓" and
   * `startsWith("Navigation")` misses it. The failure then MOVES as the loop
   * arms tools — 18 tools "not found", a different 18 each pass — which reads
   * like flakiness in the app rather than a checkmark in the probe.
   */
  // ⚠⚠ A REAL HOVER, not a synthetic `mouseover` inside `evaluate`. A dispatched
  // event fires on ANY element — hidden, covered, detached — so the submenu
  // "opening" proved only that a node existed. `hover()` moves the mouse and
  // requires actionability, which is the question a probe is asking.
  // ⚠ `opened` now means the group was VISIBLE and hoverable, not merely that a
  // node with that label existed somewhere in the document.
  const __group = page
    .locator(".menu-dropdown .menu-parent", { has: page.getByText(groupLabel, { exact: true }) })
    .first();
  const opened = await __group.isVisible().catch(() => false);
  if (opened) await __group.hover();
  await page.waitForTimeout(250);
  /*
   * ⚠⚠⚠ **THIS SITE FOUND A PRODUCT DEFECT, and only because it became a REAL
   * mouse click.** As a `.click()` inside `page.evaluate` it passed for as long
   * as it existed. Converted on 2026-09-03 it failed on a
   * `<textarea class="text-editor-overlay">` intercepting pointer events over
   * the **Tools menu title** — a locator this sweep never touched.
   *
   * ▶ The cause was in the product, not here: `Viewport.onPointerLeave`
   * synthesised a pointer-UP so a drag running off the canvas still finishes,
   * and `NoteTool` places on the up ALONE — so **moving the mouse off the canvas
   * placed a note and opened its editor**, with no click at all. This loop arms
   * Note as its 11th tool, and the 12th iteration's journey to the menu bar
   * placed one straight over it.
   *
   * ⚠⚠ **A synthetic `element.click()` never crosses the canvas boundary, so it
   * cannot fire `pointerleave`.** The old instrument was *incapable of producing
   * the gesture that triggers the defect* — which is why fifteen unit tests, a
   * green suite and this probe all reported health.
   */
  const __item = page.locator(".menu-dropdown .menu-item:not(.disabled)", {
    has: page.getByText(label, { exact: true }),
  }).first();
  const clicked = await __item.isVisible().catch(() => false);
  if (clicked) await __item.click();
  await page.waitForTimeout(400);
  if (!clicked) await page.keyboard.press("Escape");
  return { opened, clicked };
}

const armFailures = [];
for (const t of live) {
  const { clicked } = await armFromMenu(t.label, t.group);
  const ok = clicked;
  /**
   * ⚠ Read from the UI, not from a test-only global. `ToolsPanel` marks the
   * armed tool with `aria-pressed` — that is the same fact a user reads off the
   * rail, and adding a `window.__activeTool` bridge would make the probe pass on
   * a build nobody ships.
   */
  const active = ok
    ? await page.evaluate(
        () =>
          /**
           * ⚠⚠ `[aria-label="Tools"]`, and the CLASS alone is not enough.
           * `ActivityBar` and `ToolsPanel` both render
           * `<div class="tools-panel tools-panel--vertical" role="toolbar">`
           * full of `.tool-btn[aria-pressed]` — identical markup, different
           * meaning. Scoping to `.tools-panel` still returned the Activity Bar
           * and reported 24 of 34 tools as failing to arm, naming PANELS
           * ("Flags", "Takeoff Hanger") as the tool that armed. The two are told
           * apart only by their `aria-label`: "Tools" vs "Panels".
           */
          document
            .querySelector('[role="toolbar"][aria-label="Tools"] .tool-btn[aria-pressed="true"]')
            ?.getAttribute("aria-label") ?? null,
      )
    : null;
  if (!ok) armFailures.push({ ...t, why: "the menu item was not found or not clickable" });
  /**
   * ⚠⚠ **`takeoff` is the ONE exemption, and it carries its own expectation.**
   * `ToolsPanel.activate` routes it to `activateHangerTool()`, which applies the
   * last hanger tool or — in a fresh session, which this is — falls back to
   * `setActiveTool("length")`. So it must arm **Length**, not itself.
   * `toolList.test.ts` carries the same exemption from the other side.
   *
   * ⚠ Stated as what it MUST do rather than as a skip. An exemption that only
   * says "not this one" is a hole nobody is watching — this repo audited twelve
   * of those and eight were wrong.
   */
  else if (t.id === "takeoff") {
    if (active !== "Length") armFailures.push({ ...t, why: `the hanger fallback armed "${active}", expected "Length"` });
  } else if (active && active !== t.label) {
    armFailures.push({ ...t, why: `the rail shows "${active}" armed instead` });
  }
}
console.log(`\n── Tools menu — ${armFailures.length} of ${live.length} tools failed to arm`);
for (const f of armFailures) console.log(`   ${f.id.padEnd(14)} ${f.label} (${f.group}) — ${f.why}`);
d.check(
  armFailures.length === 0,
  `every live tool arms from its menu item — ${live.length} tools across ${TOOL_GROUPS.length} groups (takeoff exempted, and checked)`,
);

const states = [];
states.push({ name: "as opened", found: await inState("as opened", async () => {}) });
states.push({
  name: "Text Select armed",
  found: await inState("Text Select armed", () => d.arm("Text Select", { group: /^Annotate/ })),
});
states.push({
  name: "Highlight armed",
  found: await inState("Highlight armed", () => d.arm("Highlight", { group: /^Annotate/ })),
});
states.push({
  name: "Rectangle armed",
  found: await inState("Rectangle armed", () => d.arm("Rectangle", { group: /^Markup/ })),
});
states.push({
  name: "Markups List open",
  found: await inState("Markups List open", async () => {
    await page.locator('button[aria-label="Markups list"]').first().click().catch(() => {});
  }),
});

/* ── the expectation this probe asserts ───────────────────────────────────── */

/**
 * ⚠⚠ **The text overlay must be reachable exactly when it is armed.** That is
 * the bug this probe was written from, stated as a property: with a text tool
 * armed the overlay takes the pointer, and with a drawing tool armed it must NOT
 * (or it would swallow every drag). Both directions, because a fix that raised
 * it unconditionally would pass the half that is easy to remember.
 */
const overlayBlocked = (found) => found.some((f) => f.el.startsWith("div.text-layer"));
d.check(
  !overlayBlocked(states[1].found) && !overlayBlocked(states[2].found),
  "the text overlay IS reachable with a text tool armed (the bug this probe exists for)",
);
const drawingState = await page.evaluate(() => {
  const h = document.querySelector(".text-layer");
  return h ? getComputedStyle(h).pointerEvents : "missing";
});
d.check(
  drawingState === "none",
  `and it is click-through with a drawing tool armed, so it cannot swallow a drag (pointer-events: ${drawingState})`,
);

const total = states.reduce((n, s) => n + s.found.length, 0);
console.log(`\n${total} unreachable-element findings across ${states.length} states — triage, not a verdict.`);
process.exit(await d.report("pointer reachability"));
