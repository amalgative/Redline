#!/usr/bin/env node
/**
 * The MENU census — the command vocabulary a user actually sees, DRIVEN.
 *
 * ⚠⚠ **THIS ONE CANNOT BE AN IMPORT, AND THAT IS THE POINT.** `MenuBar.tsx`
 * builds its `menus` array inside the component, at render time, from live
 * store state — labels, `checked`, and `disabled` all depend on what is open and
 * what is selected. A source scan would report a static approximation of a tree
 * that does not exist until it is rendered. So this opens the real app and
 * clicks every menu.
 *
 * ⚠⚠ **AND `disabled` HERE MEANS TWO COMPLETELY DIFFERENT THINGS.** Measured
 * 2026-08-30, with nothing selected, 26 items read as disabled. Only 10 of
 * those were unbuilt. The other 16 were STATE — Undo with no history, Cut with
 * no selection, Paste Pages with an empty clipboard. Proved by control rather
 * than argued: dispatching `markup.draw` then `selection.all` flipped Undo, Cut,
 * Copy, Delete, Offset, Multiply, Hide, Lock and Format Painter to ENABLED.
 * **A register that read this file naively would report nine shipped features
 * as missing.** The authoritative unbuilt marker is `soon()` in `MenuBar.tsx`,
 * which this file also extracts.
 *
 *   PW_MODULES=~/.cache/pw/node_modules URL=http://localhost:1440/ \
 *     node tools/menu-census.mjs
 *
 * ⚠ Verify the server is THIS tree's first — `/proc/<pid>/cwd`, or fetch a
 * Redline-only module and read the BODY. A status code proves nothing here.
 */
import { writeFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { open } from "./canvas-drive/drive.mjs";

const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/[^\n]*/g, "$1 ");
const MENUBAR = stripComments(readFileSync(fileURLToPath(new URL("../src/ui/MenuBar.tsx", import.meta.url)), "utf8"));
/** The deliberate "signposted, not built" set — `soon(label)` renders disabled. */
const SOON_RE = /soon\("([^"]+)"\)/g;
const syntheticMatch = [..."soon(\"Synthetic…\")".matchAll(SOON_RE)].map((m) => m[1]);
if (syntheticMatch.length !== 1 || syntheticMatch[0] !== "Synthetic…") {
  throw new Error("menu-census: CONTROL FAILED — soon() extractor regex stopped matching synthetic input.");
}
const signposted = [...MENUBAR.matchAll(SOON_RE)].map((m) => m[1]).sort();

const d = await open();
const { page } = d;
await page.setViewportSize({ width: 1600, height: 1000 });
await page.waitForTimeout(500);

const bar = await page.$$eval(".menubar .menu > button", (bs) => bs.map((b) => b.textContent.trim()));
const menus = [];
for (const name of bar) {
  await page.getByRole("button", { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }).first().click();
  await page.waitForTimeout(250);
  const read = () =>
    page.$$eval(".menu-dropdown .menu-item", (els) =>
      els
        .map((e) => ({
          label: e.querySelector(".menu-label")?.textContent?.trim() ?? "",
          shortcut: e.querySelector(".menu-shortcut")?.textContent?.trim() || null,
          disabled: e.className.includes("disabled"),
          parent: e.className.includes("menu-parent"),
          inSub: !!e.closest(".menu-submenu"),
        }))
        .filter((x) => x.label),
    );
  const items = (await read()).map((i) => ({ ...i, submenuOf: null }));

  /*
   * ⚠⚠ **SUBMENUS ARE NOT IN THE DOM UNTIL THEY ARE OPENED.** `MenuRow` renders
   * `.menu-submenu` only while `openSub` is true, so a reader that takes one
   * snapshot of an open dropdown sees the PARENT rows and none of their
   * children. Measured 2026-08-30: that silently lost 4 of the 13 `soon()`
   * placeholders — including "From Scanner/Camera…" — and the absence test
   * built on it reported scanner import as ABSENT when it is SIGNPOSTED. Caught
   * by the completeness control below, not by the top-level counts, which
   * looked entirely healthy at 113 items.
   */
  const parents = await page.$$(".menu-dropdown .menu-item.menu-parent");
  for (const h of parents) {
    const label = (await h.evaluate((e) => e.querySelector(".menu-label")?.textContent?.trim() ?? "")) || "";
    await h.hover();
    await page.waitForTimeout(220);
    for (const c of (await read()).filter((x) => x.inSub)) {
      if (!items.some((i) => i.label === c.label && i.submenuOf === label)) {
        items.push({ ...c, submenuOf: label });
      }
    }
  }
  menus.push({ menu: name, items });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(120);
}

const total = menus.reduce((n, m) => n + m.items.length, 0);
/* ⚠ Floors under what was REACHED. A driven census that matches nothing looks
   exactly like an app with no menus, and would write that as fact. */
if (menus.length < 5) throw new Error(`menu-census: only ${menus.length} menus reached — the menu-bar selector has stopped matching`);
if (total < 60) throw new Error(`menu-census: only ${total} items across ${menus.length} menus — the dropdown selector has stopped matching`);

/*
 * ⚠⚠ **THE COMPLETENESS CONTROL, AND IT IS THE ONE THAT ACTUALLY BITES.** The
 * item counts above look healthy whether or not the reader can see submenus —
 * 113 top-level items is a plausible, confident, incomplete number. `soon()` is
 * extracted from the SOURCE, so it is an independent list of things that must
 * be locatable in the DRIVEN tree. If one is not, the walker is missing part of
 * the menu and every ABSENT downstream is suspect.
 */
const seen = new Set(menus.flatMap((m) => m.items.map((i) => i.label)));
const unreachable = signposted.filter((s) => !seen.has(s));
if (unreachable.length) {
  throw new Error(
    `menu-census: ${unreachable.length} soon() placeholder(s) are in MenuBar.tsx but were NOT reached by ` +
      `walking the rendered menus: ${unreachable.join(", ")}. The walker is missing part of the tree — ` +
      "almost certainly a submenu that renders only while open. Every absence measured from this census " +
      "would be an artefact of that.",
  );
}

/**
 * ## ⚠⚠⚠ THIS FILE IS HOST-SHAPED, AND A COMMIT OF IT FROM THE WRONG MACHINE IS
 * A SILENT REGRESSION FOR EVERYONE ELSE
 *
 * Every accelerator in the census carries the DRIVING host's modifier: macOS
 * renders `⌘N` and Linux renders `Ctrl+N`. Measured 2026-09-10 — a Linux
 * regeneration's ENTIRE diff against the committed file was **20 shortcut lines,
 * ⌘ → Ctrl, and nothing else.** Committing that would flip all twenty back on
 * the next macOS run, and the run after that would flip them again: a file that
 * churns forever while nothing about the product changes.
 *
 * ⚠⚠ Worse than churn, it hides the signal. The reason this census is committed
 * at all is so a REAL change — a menu item gained, lost or renamed — shows up as
 * a diff. A file whose diff is always twenty lines of modifiers trains the
 * reader to skip it, which is how the one line that mattered gets skipped too.
 *
 * ▶ **So: regenerate and commit this from ONE host, and say which.** If the diff
 * is only accelerators, do not commit it — that is the tell that you are on the
 * other machine, not that anything moved. The same distinction as the
 * suite's 284 runtime skips versus `skipCensus`'s 295 static sites: two numbers
 * that look like disagreement and are measuring different things.
 */
writeFileSync(
  "menu-census.json",
  JSON.stringify({ measuredBy: "node tools/menu-census.mjs (driven)", signposted, menus, counts: { menus: menus.length, items: total, signposted: signposted.length } }, null, 2) + "\n",
);
console.log(`menu-census: ${menus.length} menus, ${total} items, ${signposted.length} signposted-unbuilt`);
process.exit(0);
