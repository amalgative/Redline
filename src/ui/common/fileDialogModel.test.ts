import { test } from "node:test";
import assert from "node:assert/strict";
import {
  breadcrumbs,
  extensionOf,
  formatModified,
  formatSize,
  joinPath,
  renameForFormat,
  resolveSaveName,
  visibleEntries,
  type DirEntry,
} from "./fileDialogModel.ts";

/**
 * The in-app file chooser's rules (§13).
 *
 * ⚠ **These are the boring judgements, which is exactly why they are tested.**
 * A file dialog loses work not by crashing but by writing `plan.pdf.pdf`, by
 * hiding the folder the document is in, or by putting the one file that was
 * wanted below two hundred that were not.
 *
 * ⚠ Ported from `amalgative_draft`'s vitest suite to this repo's `node:test`.
 * The ASSERTIONS are Draft's; only the runner changed. `chooserDrift.test.ts`
 * is what notices if the two implementations stop agreeing.
 */

const entry = (over: Partial<DirEntry> & { name: string }): DirEntry => ({
  path: `/d/${over.name}`,
  isDir: false,
  size: 0,
  modified: 0,
  hidden: over.name.startsWith("."),
  ...over,
});

test("⚠⚠ DIRECTORIES survive the filter, whatever it is", () => {
  // A filter says which FILES are interesting. Hiding folders because they are
  // not PDFs would hide the route to every document that is not in this one.
  const rows = visibleEntries([entry({ name: "sub", isDir: true }), entry({ name: "a.txt" })], ["pdf"], false);
  assert.deepEqual(rows.map((r) => r.name), ["sub"]);
});

test("no filter shows everything, and the match is case-insensitive", () => {
  const all = visibleEntries([entry({ name: "a.txt" }), entry({ name: "b.pdf" })], [], false);
  assert.deepEqual(all.map((r) => r.name), ["a.txt", "b.pdf"]);
  const upper = visibleEntries([entry({ name: "SHEET.PDF" })], ["pdf"], false);
  assert.deepEqual(upper.map((r) => r.name), ["SHEET.PDF"]);
});

test("dotfiles stay hidden until asked for", () => {
  const rows = [entry({ name: ".hidden.pdf" }), entry({ name: "shown.pdf" })];
  assert.deepEqual(visibleEntries(rows, ["pdf"], false).map((r) => r.name), ["shown.pdf"]);
  assert.equal(visibleEntries(rows, ["pdf"], true).length, 2);
});

test("⚠ folders first, then NATURAL order — plan10 after plan2", () => {
  // What anyone numbering sheets expects, and what a plain string sort gets
  // wrong: "plan10" sorts before "plan2" lexically.
  const rows = visibleEntries(
    [
      entry({ name: "plan10.pdf" }),
      entry({ name: "plan2.pdf" }),
      entry({ name: "zz", isDir: true }),
      entry({ name: "aa", isDir: true }),
    ],
    ["pdf"],
    false,
  );
  assert.deepEqual(rows.map((r) => r.name), ["aa", "zz", "plan2.pdf", "plan10.pdf"]);
});

test("⚠ a dotfile has no extension — `.bashrc` is hidden, not a `bashrc` file", () => {
  assert.equal(extensionOf(".bashrc"), "");
  assert.equal(extensionOf("plan.set.PDF"), "pdf");
  assert.equal(extensionOf("noext"), "");
});

test("⚠⚠ Save adds the extension only when MISSING, never twice", () => {
  assert.equal(resolveSaveName("plan", "pdf"), "plan.pdf");
  assert.equal(resolveSaveName("plan.pdf", "pdf"), "plan.pdf", "wrote plan.pdf.pdf");
  assert.equal(resolveSaveName("  plan  ", "pdf"), "plan.pdf");
  assert.equal(resolveSaveName("", "pdf"), "");
});

test("⚠ a DIFFERENT extension is respected, not corrected", () => {
  // Exporting `notes.txt` from a PDF prompt is deliberate; silently renaming it
  // leaves someone hunting for a file that does not exist.
  assert.equal(resolveSaveName("notes.txt", "pdf"), "notes.txt");
});

test("⚠⚠ the format dropdown re-points only an extension IT put there", () => {
  assert.equal(renameForFormat("plan.pdf", "pdf", "json"), "plan.json");
  // `v2` is part of a chosen name, not a format. Touching it would rename the file.
  assert.equal(renameForFormat("site.v2", "pdf", "json"), "site.v2");
  assert.equal(renameForFormat("plan", "pdf", "json"), "plan.json");
  assert.equal(renameForFormat("plan.PDF", "pdf", "json"), "plan.json", "old ext must match case-insensitively");
  // The All-files row has no extension, so it re-points nothing.
  assert.equal(renameForFormat("plan.pdf", "pdf", ""), "plan.pdf");
});

test("paths join without doubling the separator, and the root is its own crumb", () => {
  assert.equal(joinPath("/a/b", "c.pdf"), "/a/b/c.pdf");
  assert.equal(joinPath("/a/b/", "c.pdf"), "/a/b/c.pdf");
  assert.deepEqual(breadcrumbs("/home/dev/Dev"), [
    { label: "/", path: "/" },
    { label: "home", path: "/home" },
    { label: "dev", path: "/home/dev" },
    { label: "Dev", path: "/home/dev/Dev" },
  ]);
  // At the root there is still something to click.
  assert.deepEqual(breadcrumbs("/"), [{ label: "/", path: "/" }]);
});

test("sizes read as sizes, and a directory has none", () => {
  assert.equal(formatSize(4096, true), "");
  assert.equal(formatSize(512, false), "512 B");
  assert.equal(formatSize(2048, false), "2.0 kB");
  assert.equal(formatSize(15 * 1024, false), "15 kB");
});

test("⚠ modified shows a CLOCK today and a DATE when older", () => {
  // Among this morning's exports the time tells them apart; among last year's
  // the date does. One format answers only one of those.
  const noon = new Date(2026, 7, 11, 12, 0, 0).getTime();
  assert.equal(formatModified(new Date(2026, 7, 11, 9, 5).getTime(), noon), "09:05");
  assert.equal(formatModified(new Date(2025, 0, 2).getTime(), noon), "2025-01-02");
  // 0 is "the platform would not say", not 1970.
  assert.equal(formatModified(0, noon), "");
});
