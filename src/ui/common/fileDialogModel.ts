/**
 * What the file chooser SHOWS and what it hands back — the decisions, with no
 * React and no filesystem in sight.
 *
 * ⚠ **Separated because a dialog is where the boring rules live and boring rules
 * are where a drafter loses a file.** "Which files match this filter", "does
 * this name already end in the extension", "what does Save actually write" —
 * each is a one-line judgement that is wrong in a way nobody notices until a
 * drawing is saved as `plan.amdr.amdr` or an existing file is silently replaced.
 * Ordinary functions with ordinary assertions, which is what this repo reaches
 * for whenever a decision would otherwise sit inside a component.
 */

export interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modified: number;
  hidden: boolean;
}

/** The extension of `name`, lower-case and without the dot, or "". */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  // ⚠ `> 0`, not `>= 0`: a dotfile is hidden, not an extension. `.bashrc` has
  // no extension, and treating "bashrc" as one would let it match a filter.
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/**
 * The entries to show, in the order to show them.
 *
 * ⚠ **Directories always survive the filter.** A filter says which FILES are
 * interesting; hiding folders because they are not `.amdr` would hide the route
 * to every drawing that is not in this one.
 */
export function visibleEntries(
  entries: readonly DirEntry[],
  extensions: readonly string[],
  showHidden: boolean,
): DirEntry[] {
  const wanted = extensions.map((e) => e.toLowerCase());
  const kept = entries.filter((e) => {
    if (e.hidden && !showHidden) return false;
    if (e.isDir) return true;
    return wanted.length === 0 || wanted.includes(extensionOf(e.name));
  });
  return kept.sort((a, b) => {
    // Folders first — a drafter navigating is looking for the route, and a
    // route mixed alphabetically into two hundred files is not one.
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });
}

/**
 * The filename a Save should actually write, given what was typed.
 *
 * ⚠ **The extension is added only when it is MISSING, never a second time.**
 * Typing `plan.amdr` must not save `plan.amdr.amdr`, and typing `plan` must not
 * save a file the drawing loader will refuse to see.
 *
 * ⚠ **A DIFFERENT extension is respected rather than corrected.** Someone
 * exporting `notes.txt` from a DXF prompt has said something deliberate; the
 * writer decides the format, and silently renaming their file would leave them
 * hunting for one that does not exist. Only an empty extension is filled in.
 */
export function resolveSaveName(typed: string, extension: string): string {
  const name = typed.trim();
  if (!name || !extension) return name;
  return extensionOf(name) === "" ? `${name}.${extension}` : name;
}

/**
 * Re-point a typed name at a newly chosen format.
 *
 * ⚠ **Only an extension this dialog PUT there is replaced.** Switching the
 * format dropdown from Drawing to DXF should turn `plan.amdr` into `plan.dxf` —
 * that is the whole point of the dropdown — but it must not touch `site.v2`,
 * where `v2` is part of the name a drafter chose and not a format at all. So the
 * old format's extension is the key: matched, it is swapped; absent, the name is
 * left exactly as typed and only gains an extension at Save.
 */
export function renameForFormat(typed: string, fromExt: string, toExt: string): string {
  const name = typed.trim();
  if (!name || !toExt) return name;
  const current = extensionOf(name);
  if (current === "") return `${name}.${toExt}`;
  if (fromExt && current === fromExt.toLowerCase()) {
    return `${name.slice(0, name.length - current.length - 1)}.${toExt}`;
  }
  return name;
}

/** Join a directory and a leaf into a path, without doubling the separator. */
export function joinPath(dir: string, leaf: string): string {
  if (!dir) return leaf;
  return dir.endsWith("/") ? `${dir}${leaf}` : `${dir}/${leaf}`;
}

/**
 * The trail of {label, path} a breadcrumb shows for an absolute path.
 *
 * ⚠ **The root is its own crumb**, so a drafter at `/` still has something to
 * click; a bare list of segments would leave the top of the tree unreachable.
 */
export function breadcrumbs(path: string): { label: string; path: string }[] {
  const parts = path.split("/").filter(Boolean);
  const out = [{ label: "/", path: "/" }];
  let acc = "";
  for (const part of parts) {
    acc += `/${part}`;
    out.push({ label: part, path: acc });
  }
  return out;
}

/** A size a drafter reads, rather than a number of bytes. */
export function formatSize(bytes: number, isDir: boolean): string {
  if (isDir) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["kB", "MB", "GB"];
  let n = bytes / 1024;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

/**
 * A modified time a drafter reads.
 *
 * ⚠ **Today shows a CLOCK and anything older shows a DATE**, because the
 * question changes with age: among this morning's exports you need the time to
 * tell them apart, and among last year's you need the date. A single format
 * answers one of those badly.
 */
export function formatModified(ms: number, now: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const sameDay = new Date(now).toDateString() === d.toDateString();
  if (sameDay) {
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
