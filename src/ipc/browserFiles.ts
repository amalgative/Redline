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

interface NativePickers {
  showOpenFilePicker?(o?: { types?: PickerType[]; multiple?: boolean; excludeAcceptAllOption?: boolean }): Promise<FileSystemFileHandle[]>;
  showSaveFilePicker?(o?: { types?: PickerType[]; suggestedName?: string }): Promise<FileSystemFileHandle>;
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
