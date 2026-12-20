/**
 * ## Real files in a browser — the File System Access API, where the browser has it
 *
 * ⚠⚠ Owner's call, 2026-09-14: the web preview is **browser-native where it can
 * be**. Until this file, a browser Open was a file `<input>` (bytes, no path) and
 * every Save was a DOWNLOAD — no way back to the same file, and Open Recent could
 * only reopen a copy kept in IndexedDB (`browserOpen.ts`). Chromium browsers (Chrome,
 * Edge) offer `showOpenFilePicker` / `showSaveFilePicker`, which return HANDLES a
 * page can read and write again with the user's permission. Firefox and Safari do
 * not; they keep the input-and-download behaviour.
 *
 * ▶ A handle is represented to the rest of the app as a PATH string —
 * `fsa:<id>/<file name>` — so `openPath`, `sidecarPath`, Open Recent, the session
 * and every `readPdfBytes` / `writeFileBytes` caller work unchanged. The name after
 * the last `/` is the file's own name, which is what `fileNameOf` shows.
 * ⚠ The id is ours, not the browser's, and the handle behind it is kept in memory
 * and in IndexedDB (`HANDLE_STORE`) — Chromium allows storing handles there, which is
 * what lets Open Recent reach the real file again after a reload.
 *
 * ⚠ Permission is per session: a handle restored from IndexedDB must ask again,
 * and asking needs a user gesture — every path here is reached from a click.
 */

import { HANDLE_STORE, request } from "./browserSidecar";

export const HANDLE_PREFIX = "fsa:";

/* ── the path form — pure, tested in Node ─────────────────────────────── */

export function isHandlePath(path: string): boolean {
  return path.startsWith(HANDLE_PREFIX);
}

export function handlePath(id: string, name: string): string {
  // ⚠ A `/` or `\` inside a name would split it; file names cannot contain `/`,
  // and a backslash is replaced so `fileNameOf` still returns the whole name.
  return `${HANDLE_PREFIX}${id}/${name.replace(/[\\/]/g, "_")}`;
}

export function parseHandlePath(path: string): { id: string; name: string } | null {
  const m = /^fsa:([^/]+)\/(.+)$/.exec(path);
  return m ? { id: m[1], name: m[2] } : null;
}

/* ── the API, feature-detected ─────────────────────────────────────────── */

type Mode = "read" | "readwrite";

/** The permission methods Chromium adds to a handle — not in TypeScript's DOM types. */
interface PermissionedHandle extends FileSystemFileHandle {
  queryPermission?(o: { mode: Mode }): Promise<PermissionState>;
  requestPermission?(o: { mode: Mode }): Promise<PermissionState>;
}

interface PickerType {
  description: string;
  accept: Record<string, string[]>;
}

interface PermissionedDirHandle extends FileSystemDirectoryHandle {
  values?(): AsyncIterable<FileSystemHandle>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<PermissionedDirHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<PermissionedHandle>;
  queryPermission?(o: { mode: Mode }): Promise<PermissionState>;
  requestPermission?(o: { mode: Mode }): Promise<PermissionState>;
}

interface NativePickers {
  showOpenFilePicker?(o?: { types?: PickerType[]; multiple?: boolean; excludeAcceptAllOption?: boolean }): Promise<FileSystemFileHandle[]>;
  showSaveFilePicker?(o?: { types?: PickerType[]; suggestedName?: string }): Promise<FileSystemFileHandle>;
  showDirectoryPicker?(o?: { mode?: Mode }): Promise<PermissionedDirHandle>;
}

const pickers = (): NativePickers => (typeof window === "undefined" ? {} : (window as unknown as NativePickers));

/** Can this browser open AND save real files? Both, or neither — half a round trip is worse than a download. */
export function nativeFilesAvailable(): boolean {
  const w = pickers();
  return typeof w.showOpenFilePicker === "function" && typeof w.showSaveFilePicker === "function";
}

/** A kind of file to pick: the native picker's type, and the file input's `accept`. */
export interface FileKind {
  type: PickerType;
  inputAccept: string;
}
export const PDF_FILES: FileKind = { type: { description: "PDF", accept: { "application/pdf": [".pdf"] } }, inputAccept: ".pdf,application/pdf" };
export const JSON_FILES: FileKind = { type: { description: "JSON", accept: { "application/json": [".json"] } }, inputAccept: ".json,application/json" };
export const CONVERTIBLE_FILES: FileKind = {
  type: {
    description: "Images, TIFF, DOCX, XLSX, PPTX, Text, Markdown, HTML, CSV, Draft/CAD, Sequence Schedules",
    accept: {
      "image/png": [".png"],
      "image/jpeg": [".jpg", ".jpeg"],
      "image/webp": [".webp"],
      "image/tiff": [".tif", ".tiff"],
      "image/svg+xml": [".svg"],
      "text/plain": [".txt", ".dxf", ".xer", ".stl", ".obj", ".ply", ".ifc", ".step", ".stp", ".igs", ".iges"],
      "text/markdown": [".md"],
      "text/html": [".html", ".htm"],
      "text/csv": [".csv"],
      "text/calendar": [".ics"],
      "application/xml": [".xml"],
      "application/json": [".amdr", ".amdt", ".amsys", ".amsq", ".gltf"],
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
      "application/vnd.openxmlformats-officedocument.presentationml.presentation": [".pptx"],
    },
  },
  inputAccept:
    ".png,.jpg,.jpeg,.webp,.tif,.tiff,.txt,.md,.html,.htm,.csv,.docx,.xlsx,.pptx,.amdr,.amdt,.amsys,.dxf,.svg,.ai,.stl,.obj,.ply,.ifc,.step,.stp,.igs,.iges,.3dm,.glb,.gltf,.3mf,.amsq,.xer,.xml,.ics",
};

const PDF_TYPE: PickerType = PDF_FILES.type;

/* ── the handle registry ───────────────────────────────────────────────── */

const live = new Map<string, FileSystemFileHandle>();

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
}

async function remember(handle: FileSystemFileHandle): Promise<string> {
  const id = newId();
  live.set(id, handle);
  try {
    await request<unknown>("readwrite", (s) => s.put(handle, id), HANDLE_STORE);
  } catch (e) {
    // ⚠ Not fatal: the document still opens and saves in this session. Only Open
    // Recent after a reload loses the file, and it falls back to the kept copy.
    console.warn("amalgative: could not keep this file's handle for Open Recent", e);
  }
  return handlePath(id, handle.name);
}

async function handleOf(path: string): Promise<PermissionedHandle | null> {
  const parsed = parseHandlePath(path);
  if (!parsed) return null;
  const inMemory = live.get(parsed.id);
  if (inMemory) return inMemory as PermissionedHandle;
  try {
    const stored = await request<unknown>("readonly", (s) => s.get(parsed.id), HANDLE_STORE);
    if (stored && typeof stored === "object" && "getFile" in stored) {
      live.set(parsed.id, stored as FileSystemFileHandle);
      return stored as PermissionedHandle;
    }
  } catch {
    /* no stored handle — the caller says so */
  }
  return null;
}

async function ensurePermission(handle: PermissionedHandle, mode: Mode): Promise<void> {
  // ⚠ A handle without the permission methods (an older Chromium) is used as-is:
  // the read or write below then fails with the browser's own reason.
  if (!handle.queryPermission || !handle.requestPermission) return;
  if ((await handle.queryPermission({ mode })) === "granted") return;
  if ((await handle.requestPermission({ mode })) === "granted") return;
  throw new Error(`Permission to ${mode === "read" ? "open" : "save"} "${handle.name}" was not given.`);
}

const isAbort = (e: unknown) => e instanceof DOMException && e.name === "AbortError";

/* ── what commands.ts calls ────────────────────────────────────────────── */

/** Open a PDF through the native picker. `null` when cancelled. */
export async function pickOpenNative(): Promise<string | null> {
  try {
    const [handle] = (await pickers().showOpenFilePicker!({ types: [PDF_TYPE], multiple: false })) ?? [];
    return handle ? await remember(handle) : null;
  } catch (e) {
    if (isAbort(e)) return null;
    throw e;
  }
}

/**
 * Choose where to save through the native picker. `null` when cancelled.
 * @param kind the file kind to offer, or `null` for any file (an attachment keeps
 *   whatever type it was embedded as).
 */
export async function pickSaveNative(suggestedName: string, kind: FileKind | null = PDF_FILES): Promise<string | null> {
  try {
    const handle = await pickers().showSaveFilePicker!({ ...(kind ? { types: [kind.type] } : {}), suggestedName });
    return handle ? await remember(handle) : null;
  } catch (e) {
    if (isAbort(e)) return null;
    throw e;
  }
}

export async function readHandleBytes(path: string): Promise<ArrayBuffer> {
  const handle = await handleOf(path);
  if (!handle) throw new Error(`"${parseHandlePath(path)?.name ?? path}" is no longer available to this browser. Use File ▸ Open… to choose it.`);
  await ensurePermission(handle, "read");
  return await (await handle.getFile()).arrayBuffer();
}

/** Stat a `fsa:` file handle without re-prompting when session read permission is held. */
export async function statHandle(path: string): Promise<{ size: number; modified: number } | null> {
  if (!isHandlePath(path)) return null;
  try {
    const handle = await handleOf(path);
    if (!handle) return null;
    const f = await handle.getFile();
    return { size: f.size, modified: f.lastModified };
  } catch {
    return null;
  }
}

/** Open a file via File System Access API, retaining its handle for live polling/hot-reload. */
export async function pickOpenFileWithHandle(
  accept?: string,
): Promise<{ path: string; name: string; bytes: Uint8Array; modified: number } | null> {
  if (!nativeFilesAvailable()) return null;
  const exts = accept
    ? accept.split(",").map((s) => s.trim()).filter((s) => s.startsWith("."))
    : [];
  const types = exts.length
    ? [{ description: "Files", accept: { "application/octet-stream": exts } }]
    : undefined;
  try {
    const handles = await pickers().showOpenFilePicker!({ multiple: false, ...(types ? { types } : {}) });
    const handle = handles?.[0];
    if (!handle) return null;
    const path = await remember(handle);
    const f = await handle.getFile();
    return {
      path,
      name: f.name,
      bytes: new Uint8Array(await f.arrayBuffer()),
      modified: f.lastModified,
    };
  } catch (e) {
    if (isAbort(e)) return null;
    throw e;
  }
}

/**
 * Write to the SAME file.
 * ⚠ `createWritable` writes to a temporary file and swaps it in on `close()`, so a
 * write that fails part-way leaves the original intact — the same guarantee the
 * desktop build's atomic write gives.
 */
export async function writeHandleBytes(path: string, bytes: Uint8Array): Promise<void> {
  const handle = await handleOf(path);
  if (!handle) throw new Error(`"${parseHandlePath(path)?.name ?? path}" is no longer available to this browser. Use File ▸ Save As… to choose where to save.`);
  await ensurePermission(handle, "readwrite");
  const w = await handle.createWritable();
  await w.write(bytes as BufferSource);
  await w.close();
}

/* ── pointing users to Chromium ────────────────────────────────────────── */

/**
 * The owner's wording, 2026-09-14: users of a browser without real file access
 * (Firefox, Safari) are pointed to Chromium — where Save writes back to the file
 * instead of downloading a copy. Shown on the start screen, and once per session
 * after a save that could only be a download.
 */
export const CHROMIUM_HINT = "Use a Chromium browser for the best experience.";

/**
 * Should this browser be told? A browser with no native pickers, and not the
 * desktop app. ⚠ The Tauri check is inline rather than `hasTauri()`: commands.ts
 * imports this file, and importing commands.ts back would make a cycle.
 */
export function chromiumHintWanted(): boolean {
  if (typeof window === "undefined" || "__TAURI_INTERNALS__" in window) return false;
  return !nativeFilesAvailable();
}

let saveHintShown = false;

/**
 * The notice after a save that became a download — ONCE per page session, and
 * never over a notice the save already has to say (a degraded markup outranks it).
 * Returns the text to show, or null.
 */
export function saveHintOnce(existingNotice: string | null): string | null {
  if (saveHintShown || existingNotice || !chromiumHintWanted()) return null;
  saveHintShown = true;
  return `Saved as a download. ${CHROMIUM_HINT}`;
}

/* ── picking ANY file, in every browser ────────────────────────────────── */

/**
 * ## Files picked through the file INPUT (Firefox, Safari) — a path of their own
 *
 * ⚠⚠ Combine's "Add PDFs…", settings template Import and attachment Add all take
 * PATHS, and in a browser their pickers returned `[]` / `null` — silent no-ops
 * (found by the 2026-09-14 web-preview inventory). Chromium now answers with handle
 * paths (`fsa:`). A browser without the pickers answers with `mem:<id>/<name>`: the
 * `File` the input returned, kept in memory for this page. It cannot be written back
 * to and does not survive a reload — which is exactly what an upload is.
 */
export const MEM_PREFIX = "mem:";

const uploaded = new Map<string, File>();

export function isMemPath(path: string): boolean {
  return path.startsWith(MEM_PREFIX);
}

/** A path the browser can read — a native handle, or an uploaded file. */
export function isBrowserFilePath(path: string): boolean {
  return isHandlePath(path) || isMemPath(path);
}

export function memPath(id: string, name: string): string {
  return `${MEM_PREFIX}${id}/${name.replace(/[\\/]/g, "_")}`;
}

function rememberUpload(file: File): string {
  const id = newId();
  uploaded.set(id, file);
  return memPath(id, file.name);
}

/**
 * Pick one or more files. Native handles where the browser has them, otherwise the
 * file input. `[]` when cancelled.
 * @param kind the kind of file, or `null` for any file.
 */
export async function pickBrowserFiles(kind: FileKind | null, multiple: boolean): Promise<string[]> {
  if (nativeFilesAvailable()) {
    try {
      const handles = await pickers().showOpenFilePicker!({ ...(kind ? { types: [kind.type] } : {}), multiple });
      const out: string[] = [];
      for (const h of handles ?? []) out.push(await remember(h));
      return out;
    } catch (e) {
      if (isAbort(e)) return [];
      throw e;
    }
  }
  return await new Promise<string[]>((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = multiple;
    input.style.display = "none";
    if (kind) input.accept = kind.inputAccept;
    let settled = false;
    const done = (paths: string[]) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(paths);
    };
    input.onchange = () => done([...(input.files ?? [])].map(rememberUpload));
    // ⚠ Without this a cancelled picker leaves the promise pending for ever.
    input.addEventListener("cancel", () => done([]));
    document.body.appendChild(input);
    input.click();
  });
}

/** Read a browser file path — a native handle or an upload. */
export async function readBrowserFileBytes(path: string): Promise<ArrayBuffer> {
  if (isHandlePath(path)) return await readHandleBytes(path);
  const m = /^mem:([^/]+)\//.exec(path);
  const file = m ? uploaded.get(m[1]) : undefined;
  if (!file) throw new Error(`"${path.split("/").pop()}" is no longer available — choose it again.`);
  return await file.arrayBuffer();
}

/* ── Browsing folders in the browser ───────────────────────────────────── */

export interface BrowserDirEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
}

const DIR_PREFIX = "dir:";
const liveDirs = new Map<string, PermissionedDirHandle>();
const virtualDirs = new Map<string, Map<string, { subdirs: Set<string>; files: File[] }>>();
const dirFilePaths = new Map<string, string>();

function isOpenableDocName(name: string): boolean {
  return /\.(pdf|amed)$/i.test(name);
}

function sortDirEntries(entries: BrowserDirEntry[]): BrowserDirEntry[] {
  return [...entries].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });
}

function parseBrowserDirPath(path: string): { id: string; root: string; segments: string[] } | null {
  if (!path.startsWith(DIR_PREFIX)) return null;
  const rest = path.slice(DIR_PREFIX.length);
  const parts = rest.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  return { id: parts[0]!, root: parts[1]!, segments: parts.slice(2) };
}

/** Human-readable display path for a browser folder (`Root/Sub`), or the path unchanged. */
export function browserDirDisplayPath(path: string): string {
  const parsed = parseBrowserDirPath(path);
  if (!parsed) return path;
  return [parsed.root, ...parsed.segments].join("/");
}

/** Return the parent of a browser folder path, or `null` at the picked folder root. */
export function parentBrowserDirectory(path: string): string | null {
  const parsed = parseBrowserDirPath(path);
  if (!parsed || parsed.segments.length === 0) return null;
  const parentSegs = parsed.segments.slice(0, -1);
  return `${DIR_PREFIX}${parsed.id}/${[parsed.root, ...parentSegs].join("/")}`;
}

export function isBrowserDirPath(path: string): boolean {
  return path.startsWith(DIR_PREFIX);
}

/** Can this browser pick a local folder for writing outputs (`showDirectoryPicker`)? */
export function nativeSaveDirectoryAvailable(): boolean {
  return typeof pickers().showDirectoryPicker === "function";
}

async function ensureDirPermission(handle: PermissionedDirHandle, mode: Mode = "read"): Promise<void> {
  if (!handle.queryPermission || !handle.requestPermission) return;
  if ((await handle.queryPermission({ mode })) === "granted") return;
  if ((await handle.requestPermission({ mode })) === "granted") return;
  throw new Error(
    `Permission to ${mode === "read" ? "read" : "write to"} folder "${handle.name}" was not given.`,
  );
}

/** Pick a local folder in Chromium (`showDirectoryPicker`) or via directory input elsewhere. */
export async function pickBrowserFolder(): Promise<string | null> {
  const picker = pickers().showDirectoryPicker;
  if (typeof picker === "function") {
    let handle: PermissionedDirHandle;
    try {
      handle = await picker({ mode: "readwrite" });
    } catch (e) {
      if (isAbort(e)) return null;
      // Some folders/origins reject readwrite up front; fall back to read-only browse.
      try {
        handle = await picker({ mode: "read" });
      } catch (e2) {
        if (isAbort(e2)) return null;
        throw e2;
      }
    }
    const id = newId();
    liveDirs.set(id, handle);
    return `${DIR_PREFIX}${id}/${handle.name.replace(/[\\/]/g, "_")}`;
  }

  return await new Promise<string | null>((resolve) => {
    const input = document.createElement("input") as HTMLInputElement & { webkitdirectory?: boolean };
    input.type = "file";
    input.multiple = true;
    input.webkitdirectory = true;
    input.style.display = "none";
    let settled = false;
    const done = (res: string | null) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(res);
    };
    input.onchange = () => {
      const files = [...(input.files ?? [])];
      if (!files.length) return done(null);
      const id = newId();
      const firstRel = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath || files[0]!.name;
      const rootName = firstRel.split("/").filter(Boolean)[0] || "Folder";
      const tree = new Map<string, { subdirs: Set<string>; files: File[] }>();
      const ensureNode = (relDir: string) => {
        let node = tree.get(relDir);
        if (!node) {
          node = { subdirs: new Set(), files: [] };
          tree.set(relDir, node);
        }
        return node;
      };
      ensureNode("");
      for (const f of files) {
        const rel = ((f as File & { webkitRelativePath?: string }).webkitRelativePath || `${rootName}/${f.name}`)
          .split("/")
          .filter(Boolean);
        const parts = rel.length > 1 ? rel.slice(1) : [f.name];
        const fileName = parts[parts.length - 1]!;
        if (fileName.startsWith(".")) continue;
        let cur = "";
        for (let i = 0; i < parts.length - 1; i++) {
          const seg = parts[i]!;
          if (seg.startsWith(".")) { cur = "__skip__"; break; }
          const next = cur ? `${cur}/${seg}` : seg;
          ensureNode(cur).subdirs.add(seg);
          ensureNode(next);
          cur = next;
        }
        if (cur !== "__skip__" && isOpenableDocName(fileName)) {
          ensureNode(cur).files.push(f);
        }
      }
      virtualDirs.set(id, tree);
      done(`${DIR_PREFIX}${id}/${rootName.replace(/[\\/]/g, "_")}`);
    };
    input.addEventListener("cancel", () => done(null));
    document.body.appendChild(input);
    input.click();
  });
}

/** List sub-folders and openable documents inside a picked browser folder. */
export async function listBrowserDirectory(path: string): Promise<BrowserDirEntry[]> {
  const parsed = parseBrowserDirPath(path);
  if (!parsed) throw new Error("Invalid browser folder path.");

  const rootHandle = liveDirs.get(parsed.id);
  if (rootHandle) {
    await ensureDirPermission(rootHandle);
    let dirHandle = rootHandle;
    for (const seg of parsed.segments) {
      dirHandle = await dirHandle.getDirectoryHandle(seg);
    }
    const entries: BrowserDirEntry[] = [];
    const iter = dirHandle.values?.();
    if (!iter) throw new Error("This browser cannot enumerate folder contents.");
    for await (const child of iter) {
      if (child.name.startsWith(".")) continue;
      if (child.kind === "directory") {
        entries.push({ name: child.name, path: `${path}/${child.name}`, isDir: true, size: 0 });
      } else if (child.kind === "file" && isOpenableDocName(child.name)) {
        const fh = child as FileSystemFileHandle;
        const cacheKey = `${path}/${child.name}`;
        let fsa = dirFilePaths.get(cacheKey);
        if (!fsa) {
          fsa = await remember(fh);
          dirFilePaths.set(cacheKey, fsa);
        }
        const file = await fh.getFile();
        entries.push({ name: child.name, path: fsa, isDir: false, size: file.size });
      }
    }
    return sortDirEntries(entries);
  }

  const tree = virtualDirs.get(parsed.id);
  if (!tree) {
    throw new Error("Folder access expires on page reload — click Open Folder… to browse again.");
  }
  const relDir = parsed.segments.join("/");
  const node = tree.get(relDir);
  if (!node) return [];
  const entries: BrowserDirEntry[] = [];
  for (const sub of node.subdirs) {
    entries.push({ name: sub, path: `${path}/${sub}`, isDir: true, size: 0 });
  }
  for (const f of node.files) {
    const cacheKey = `${path}/${f.name}`;
    let mem = dirFilePaths.get(cacheKey);
    if (!mem) {
      mem = rememberUpload(f);
      dirFilePaths.set(cacheKey, mem);
    }
    entries.push({ name: f.name, path: mem, isDir: false, size: f.size });
  }
  return sortDirEntries(entries);
}

/**
 * Pick an output directory in the browser for batch results.
 * Returns a `dir:<id>/<name>` handle path when Chromium's `showDirectoryPicker`
 * is available (`null` if cancelled), or `""` where the browser falls back to
 * downloading individual files.
 */
export async function pickBrowserSaveDirectory(): Promise<string | null> {
  const picker = pickers().showDirectoryPicker;
  if (typeof picker !== "function") return "";
  try {
    const handle = await picker({ mode: "readwrite" });
    const id = newId();
    liveDirs.set(id, handle);
    return `${DIR_PREFIX}${id}/${handle.name.replace(/[\\/]/g, "_")}`;
  } catch (e) {
    if (isAbort(e)) return null;
    throw e;
  }
}

/** Write bytes to a file (creating any intermediate subdirectories) under a picked browser folder. */
export async function writeBrowserDirFile(path: string, bytes: Uint8Array): Promise<void> {
  const parsed = parseBrowserDirPath(path);
  if (!parsed || parsed.segments.length < 1 || parsed.segments.some((s) => s === "." || s === "..")) {
    throw new Error(`Invalid output folder path "${path}".`);
  }
  const rootHandle = liveDirs.get(parsed.id);
  if (!rootHandle) {
    throw new Error("Output folder access expired — please choose the folder again.");
  }
  await ensureDirPermission(rootHandle, "readwrite");
  let dirHandle = rootHandle;
  for (const seg of parsed.segments.slice(0, -1)) {
    dirHandle = await dirHandle.getDirectoryHandle(seg, { create: true });
  }
  const fileName = parsed.segments[parsed.segments.length - 1]!;
  const fileHandle = await dirHandle.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(bytes as BufferSource);
  await writable.close();
}
