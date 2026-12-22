import type { OcrPage } from "../engine/ocr/textLayer";
import { isProfileFileName } from "../engine/settings/profileRegistry";
import type { InstallSource } from "../updater/core/host";
import type { PopoutMeta, PopoutTransfer, PopoutWindowInfo } from "../ui/shell/popout";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { requestFilePath, requestFilePaths } from "../ui/common/fileDialogRequest";
import { browserSidecar } from "./browserSidecar";
import { CONVERTIBLE_FILES, isBrowserDirPath, isBrowserFilePath, isHandlePath, JSON_FILES, listBrowserDirectory, nativeFilesAvailable, parentBrowserDirectory, PDF_FILES, pickBrowserFiles, pickBrowserFolder, pickBrowserSaveDirectory, pickOpenNative, pickSaveNative, readBrowserFileBytes, statHandle, writeBrowserDirFile, writeHandleBytes } from "./browserFiles";
import { resolveWebPkiRelayUrl } from "../state/serverAuthStore";
import { useSettingsStore } from "../state/settingsStore";

const isCloudPath = (p: string): boolean => p.startsWith("cloud:");

/**
 * Typed wrappers over the Rust command surface. All filesystem/DB access crosses
 * this bridge (plan.md §3) — the frontend never touches fs directly.
 *
 * DEV fallback: when running in a plain browser (no Tauri runtime), these degrade
 * to browser-friendly stand-ins (sample PDF via fetch, settings via localStorage)
 * so the app can be exercised without the desktop shell. Production always runs
 * inside Tauri and takes the real paths.
 */
export function hasTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * The one sentence a browser build says when something needs the desktop app.
 *
 * ⚠⚠ **The alternative was not a worse message — it was NO message.** Several IPC
 * calls reached `invoke` with no `hasTauri()` check, and in a browser
 * `@tauri-apps/api` dereferences `window.__TAURI_INTERNALS__` unguarded:
 * *"Cannot read properties of undefined (reading 'invoke')"*. Found 2026-09-14 by
 * an inventory for the web preview (the owner's call: desktop-only features stay
 * visible, disabled, and SAY "desktop app"). `ipc/tauriGuard.test.ts` now fails
 * on any Tauri call a browser can reach without a check.
 *
 * @param what the thing that cannot happen here, as the start of a sentence —
 *   "Printing", "Reading a file from your computer"
 */
export function desktopOnly(what: string): Error {
  return new Error(`${what} needs the desktop app.`);
}

const LS_SETTINGS = "amalgative-settings";
const LS_PROFILES = "amalgative-profiles";
const LS_RECENT = "amalgative-recent";
const LS_SESSION = "amalgative-session";
/**
 * The browser stand-in for the `.amedprofile` registry DIRECTORY — a JSON
 * object of `{ "<file name>": "<contents>" }`.
 *
 * ⚠ A directory, not a file, which is why it is not `LS_PROFILES`. The two hold
 * different things: that one is the saved full-settings snapshots
 * (`profiles.json`), this one is the discovery directory of layout views.
 */
const LS_PROFILE_REGISTRY = "amalgative-profile-registry";

/**
 * Pick MANY PDFs at once — the input to every Automate/batch operation
 * (§364-390), each of which is phrased "…of multiple PDFs".
 *
 * Desktop only, deliberately: a batch reads a group of files and writes a group
 * of files, and the web build has neither real paths nor a directory to write
 * to. Returns [] there rather than a bundled sample, so the caller can say the
 * feature needs the desktop app instead of silently batching one fake document.
 */
export async function pickDocuments(): Promise<string[]> {
  // ⚠ Browser-native (2026-09-14): it returned [] here, so Combine's "Add PDFs…"
  // silently did nothing. Native handles in Chromium, uploads elsewhere.
  if (!hasTauri()) return await pickBrowserFiles(PDF_FILES, true);
  const paths = await requestFilePaths({
    mode: "open",
    title: "Select PDFs",
    multiple: true,
    formats: [{ label: "PDF", extensions: ["pdf"] }],
  });
  return paths ?? [];
}

/** Pick one or more non-PDF files (images, plain text, Markdown, HTML, CSV) to convert into PDF. */
export async function pickConvertibleFiles(): Promise<string[]> {
  if (!hasTauri()) return await pickBrowserFiles(CONVERTIBLE_FILES, true);
  const paths = await requestFilePaths({
    mode: "open",
    title: "Create PDF from Files",
    multiple: true,
    formats: [
      {
        label: "Supported Files",
        extensions: [
          "png",
          "jpg",
          "jpeg",
          "webp",
          "tif",
          "tiff",
          "txt",
          "md",
          "html",
          "htm",
          "csv",
          "docx",
          "doc",
          "xlsx",
          "xls",
          "pptx",
          "ppt",
          "odt",
          "ods",
          "odp",
          "rtf",
          "amdr",
          "amdt",
          "amsys",
          "dxf",
          "dwg",
          "dwt",
          "dwf",
          "dwfx",
          "svg",
          "ai",
          "stl",
          "obj",
          "ply",
          "ifc",
          "step",
          "stp",
          "igs",
          "iges",
          "3dm",
          "glb",
          "gltf",
          "3mf",
          "amsq",
          "xer",
          "xml",
          "ics",
        ],
      },
    ],
  });
  return paths ?? [];
}


/* ── Folder panel: Explorer mode (§1652-1662) ────────────────────────────── */

/** One entry of a browsed directory, as the Rust side reports it. */
export interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
  /** Bytes; 0 for directories. */
  size: number;
}

/**
 * Pick a folder to browse (native folder picker on desktop or in the browser).
 */
export async function pickFolder(): Promise<string | null> {
  if (!hasTauri()) return await pickBrowserFolder();
  return await requestFilePath({ mode: "folder", title: "Choose Folder", formats: [] });
}

/**
 * List a folder's sub-folders and openable documents (PDF / .amed), directories
 * first then case-insensitively by name.
 *
 * Not recursive: the panel navigates a level at a time, so a folder holding a
 * large tree costs one cheap read rather than a walk nobody asked for.
 */
export async function listDirectory(path: string): Promise<DirEntry[]> {
  if (isCloudPath(path)) {
    const { listCloudDirectory } = await import("../engine/cloud/registry");
    return await listCloudDirectory(path);
  }
  if (!hasTauri()) return await listBrowserDirectory(path);
  const rows = await invoke<{ name: string; path: string; is_dir: boolean; size: number }[]>(
    "list_directory",
    { path },
  );
  return rows.map((r) => ({ name: r.name, path: r.path, isDir: r.is_dir, size: r.size }));
}

/** The parent of a folder, or null at the filesystem/picked-folder root. */
export async function parentDirectory(path: string): Promise<string | null> {
  if (isCloudPath(path)) {
    const { parentCloudDirectory } = await import("../engine/cloud/registry");
    return parentCloudDirectory(path);
  }
  if (!hasTauri()) return parentBrowserDirectory(path);
  return (await invoke<string | null>("parent_directory", { path })) ?? null;
}

/** A picked document source: a real filesystem path (desktop native dialog) or
 *  an in-memory file the user chose via the browser input (web preview build). */
export type PickedDoc =
  | { kind: "path"; path: string }
  | { kind: "bytes"; name: string; bytes: ArrayBuffer };

/**
 * The REAL "Open": a native file dialog on the desktop (returns a path), or a
 * browser file input in the web preview (returns the chosen file's bytes, since
 * the web build has no filesystem paths). Resolves null if cancelled.
 */
export async function pickDocumentSource(): Promise<PickedDoc | null> {
  if (hasTauri()) {
    const path = await requestFilePath({ mode: "open", title: "Open", formats: [
      { label: "Amalgative or PDF", extensions: ["amed", "pdf"] },
      { label: "Amalgative project", extensions: ["amed"] },
      { label: "PDF", extensions: ["pdf"] },
    ] });
    return path ? { kind: "path", path } : null;
  }
  // ⚠ Browser-native where the browser can (owner's call, 2026-09-14): a real file
  // HANDLE, returned as a path so Save writes back to it — see browserFiles.ts.
  if (nativeFilesAvailable()) {
    const path = await pickOpenNative();
    return path ? { kind: "path", path } : null;
  }
  // Otherwise (Firefox, Safari): the file input — bytes, no way back to the file.
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".pdf,application/pdf";
    input.style.display = "none";
    let settled = false;
    const done = (val: { kind: "bytes"; name: string; bytes: ArrayBuffer } | null) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(val);
    };
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return done(null);
      const reader = new FileReader();
      reader.onload = () => done({ kind: "bytes", name: f.name, bytes: reader.result as ArrayBuffer });
      reader.onerror = () => done(null);
      reader.readAsArrayBuffer(f);
    };
    input.addEventListener("cancel", () => done(null));
    document.body.appendChild(input);
    input.click();
  });
}

/** Insert Image: pick a raster off disk (native input in both builds) and decode
 *  it to a self-contained data URL plus its natural pixel size. */
export function pickImage(): Promise<{ src: string; w: number; h: number } | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/png,image/jpeg,image/*";
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      const reader = new FileReader();
      reader.onload = () => {
        const src = reader.result as string;
        const img = new Image();
        img.onload = () => resolve({ src, w: img.naturalWidth, h: img.naturalHeight });
        img.onerror = () => resolve(null);
        img.src = src;
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(f);
    };
    input.click();
  });
}

/**
 * Read an image off the system clipboard (Bluebeam-style paste-image) → a data
 * URL + natural pixel size, or null if the clipboard has no image / access is
 * denied. Uses the async Clipboard API (available in the browser + Tauri webview).
 */
export async function readClipboardImage(): Promise<{ src: string; w: number; h: number } | null> {
  const clip = navigator.clipboard as Clipboard & { read?: () => Promise<ClipboardItems> };
  if (!clip?.read) return null;
  let items: ClipboardItems;
  try {
    items = await clip.read();
  } catch {
    return null; // no permission or nothing readable
  }
  for (const item of items) {
    const type = item.types.find((t) => t.startsWith("image/"));
    if (!type) continue;
    let blob: Blob;
    try {
      blob = await item.getType(type);
    } catch {
      continue;
    }
    const src = await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
    if (!src) continue;
    const dim = await new Promise<{ w: number; h: number }>((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ w: img.naturalWidth || 240, h: img.naturalHeight || 240 });
      img.onerror = () => resolve({ w: 240, h: 240 });
      img.src = src;
    });
    return { src, w: dim.w, h: dim.h };
  }
  return null;
}

/**
 * Write an image (a `data:` URL, as image markups carry) to the system
 * clipboard — the write half of `readClipboardImage`, so a Capture can be
 * pasted straight into another app. Returns false when the browser/webview
 * refuses (no permission, or no PNG support in ClipboardItem).
 *
 * The clipboard only reliably accepts PNG, so anything else is re-encoded
 * through a canvas first.
 */
export async function writeClipboardImage(dataUrl: string): Promise<boolean> {
  const clip = navigator.clipboard as Clipboard & { write?: (items: ClipboardItems) => Promise<void> };
  if (!clip?.write || typeof ClipboardItem === "undefined") return false;
  try {
    let blob: Blob;
    if (dataUrl.startsWith("data:image/png")) {
      blob = await (await fetch(dataUrl)).blob();
    } else {
      const img = await new Promise<HTMLImageElement | null>((resolve) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => resolve(null);
        el.src = dataUrl;
      });
      if (!img) return false;
      const c = document.createElement("canvas");
      c.width = img.naturalWidth || 1;
      c.height = img.naturalHeight || 1;
      c.getContext("2d")?.drawImage(img, 0, 0);
      const png = await new Promise<Blob | null>((resolve) => c.toBlob(resolve, "image/png"));
      if (!png) return false;
      blob = png;
    }
    await clip.write([new ClipboardItem({ "image/png": blob })]);
    return true;
  } catch {
    return false; // denied or unsupported — the caller reports it
  }
}

/** Read a file's bytes via Rust; returns an ArrayBuffer for pdf.js. */
export async function readPdfBytes(path: string): Promise<ArrayBuffer> {
  if (isCloudPath(path)) {
    const { readCloudBytes } = await import("../engine/cloud/registry");
    const buf = await readCloudBytes(path);
    if (!looksLikePdf(buf)) throw new Error(`Cloud file is not a valid PDF`);
    return buf;
  }
  if (!hasTauri()) {
    if (isBrowserFilePath(path)) {
      const buf = await readBrowserFileBytes(path);
      if (!looksLikePdf(buf)) throw new Error(`${path.split("/").pop()} is not a PDF`);
      return buf;
    }
    const res = await fetch(path);
    if (!res.ok) throw new Error(`Failed to load ${path}`);
    const buf = await res.arrayBuffer();
    /* ⚠⚠ A 200 is not a PDF. The dev server answers an unknown path with its own
       index.html, and `openPath` used to store that HTML as the document's PDF
       copy before pdf.js failed on it (2026-09-14). */
    if (!looksLikePdf(buf)) throw new Error(`${path} is not a PDF`);
    return buf;
  }
  return await invoke<ArrayBuffer>("read_pdf_bytes", { path });
}

/**
 * Does this look like a PDF? `%PDF-` within the first 1024 bytes — ISO 32000 lets a
 * file carry leading bytes before the header, and readers accept that.
 */
export function looksLikePdf(buf: ArrayBuffer): boolean {
  const head = new Uint8Array(buf, 0, Math.min(buf.byteLength, 1024));
  const sig = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
  outer: for (let i = 0; i + sig.length <= head.length; i++) {
    for (let j = 0; j < sig.length; j++) if (head[i + j] !== sig[j]) continue outer;
    return true;
  }
  return false;
}

/** Open/create the sidecar .amed SQLite doc; returns its schema version. */
export async function amedOpen(path: string): Promise<number> {
  if (!hasTauri()) return 1;
  return await invoke<number>("amed_open", { path });
}

/** Phase 0 save stub. */
export async function amedSave(path: string): Promise<void> {
  if (!hasTauri()) return;
  await invoke("amed_save", { path });
}

/** Save the document's markups (JSON) into the .amed file. */
export async function amedSaveDoc(path: string, markups: string): Promise<void> {
  if (!hasTauri()) {
    // ⚠ IndexedDB, not localStorage — see browserSidecar.ts for what filled the quota.
    await (await browserSidecar()).set("amed-doc:" + path, markups);
    return;
  }
  await invoke("amed_save_doc", { path, markups });
}

/** Load the document's markups JSON, or null. */
export async function amedLoadDoc(path: string): Promise<string | null> {
  if (!hasTauri()) return await (await browserSidecar()).get("amed-doc:" + path);
  return await invoke<string | null>("amed_load_doc", { path });
}

/**
 * This copy's Huddle links (JSON) — §63.10's carry-back base — under the sidecar's own
 * `huddle` key. ⚠ Deliberately NOT in the markups envelope: see `amed_save_huddle`.
 */
export async function amedSaveHuddle(path: string, links: string): Promise<void> {
  if (!hasTauri()) {
    await (await browserSidecar()).set("amed-huddle:" + path, links);
    return;
  }
  await invoke("amed_save_huddle", { path, links });
}

/** This copy's Huddle links JSON, or null. */
export async function amedLoadHuddle(path: string): Promise<string | null> {
  if (!hasTauri()) return await (await browserSidecar()).get("amed-huddle:" + path);
  return await invoke<string | null>("amed_load_huddle", { path });
}

/** Embed the source PDF (base64) into the .amed (once). */
export async function amedEmbedPdf(path: string, pdfBase64: string): Promise<void> {
  if (!hasTauri()) {
    // ⚠⚠ This was the entry that filled localStorage: a whole PDF, as base64, per path.
    await (await browserSidecar()).set("amed-pdf:" + path, pdfBase64);
    return;
  }
  await invoke("amed_embed_pdf", { path, pdfBase64 });
}

/** Load the embedded PDF (base64) from a .amed, or null. */
export async function amedLoadPdf(path: string): Promise<string | null> {
  if (!hasTauri()) return await (await browserSidecar()).get("amed-pdf:" + path);
  return await invoke<string | null>("amed_load_pdf", { path });
}

/** ArrayBuffer -> base64 (chunked to avoid call-stack limits). */
export function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** base64 -> ArrayBuffer. */
export function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/**
 * Where this PDF's editable sidecar lives.
 *
 * ## ⚠⚠⚠ IT USED TO SIT BESIDE THE PDF
 *
 * Opening `plan.pdf` created `plan.amed` next to it, and so did every Save As —
 * **two files in the user's folder, one of which means nothing to anybody
 * else.** Reported by the owner on 2026-09-08: Save As should produce only the PDF, with its markups in it. New sidecars go under the app data dir; the PDF stays the only
 * thing in their folder, and the markups are inside it regardless because
 * `exportAnnotatedPdf` embeds the editable payload.
 *
 * ⚠⚠ **An existing sibling `.amed` WINS** — the Rust side checks. Anybody
 * already using this build has one holding real work, and ignoring it would move
 * their markups out from under them silently, because a missing sidecar looks
 * exactly like a document that never had one.
 *
 * ⚠ In the BROWSER there is no filesystem and no sidecar at all; callers already
 * treat a failure here as "no sidecar", which is the pre-existing behaviour for
 * that build.
 */
export async function sidecarPath(pdfPath: string): Promise<string> {
  if (!hasTauri()) return pdfPath.replace(/\.pdf$/i, "") + ".amed";
  return await invoke<string>("sidecar_path", { pdfPath });
}

/**
 * Documents the OS has asked us to open — "Open With", a double-click, a drag
 * onto the dock icon — collected once and cleared.
 *
 * ## ⚠⚠⚠ THERE WAS NO PATH FOR THIS AT ALL
 *
 * Reported by the owner on macOS: right-click ▸ Open With ▸ Redline did nothing.
 * Measured in the source: `src-tauri/` had no `RunEvent`, no `env::args`, and no
 * deep-link handling of any kind. The app launched and ignored whatever it was
 * handed — on every platform.
 *
 * ⚠ **TAKING, not reading.** Two collections of one launch would open the
 * document twice. The app asks once at startup and then listens for the
 * `open-with` event, which is how a document opened while it is ALREADY running
 * arrives.
 */
export async function takePendingOpens(): Promise<string[]> {
  // ⚠ The browser build has no filesystem and no OS to be asked by.
  if (!hasTauri()) return [];
  return (await invoke<string[]>("take_pending_opens")) ?? [];
}

/**
 * Documents the OS asks us to open while the app is ALREADY RUNNING.
 *
 * ⚠⚠ The startup queue alone is not enough: `take_pending_opens` is collected
 * once, so a second "Open With" on a running app would sit in a queue nothing
 * ever looks at again. macOS in particular reuses the running instance rather
 * than launching a second one, which is exactly when this fires.
 *
 * ⚠ Returns a no-op unlisten in the browser, so the caller's cleanup is
 * unconditional and cannot be forgotten on one branch.
 */
export async function onOpenWith(handler: (paths: string[]) => void): Promise<() => void> {
  if (!hasTauri()) return () => {};
  const un = await listen<string[]>("open-with", (e) => handler(e.payload ?? []));
  return un;
}

/** Launch a validated companion Amalgative suite URL (`amalgative-draft://`, `https://`). */
export async function openSuiteUrl(url: string): Promise<void> {
  if (hasTauri()) {
    await invoke("open_suite_url", { url });
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

/** Load the persisted settings JSON (config dir, or localStorage in browser). */
export async function settingsLoad(): Promise<string | null> {
  if (!hasTauri()) return localStorage.getItem(LS_SETTINGS);
  return await invoke<string | null>("settings_load");
}

/** Persist the settings JSON (config dir, or localStorage in browser). */
export async function settingsSave(json: string): Promise<void> {
  if (!hasTauri()) {
    localStorage.setItem(LS_SETTINGS, json);
    return;
  }
  await invoke("settings_save", { json });
}

/**
 * Secrets are WRITE-ONLY from here (spec_hard §H1.6 gate 5).
 *
 * ⚠⚠ **There is no `secretsLoad`, and its absence is the point.** It used to
 * hand the whole `provider → key` map to the webview, where `secretsStore` kept
 * it and `App.tsx` round-tripped it on every keystroke — so gate 5's *"the key
 * string never appears in a webview-reachable object"* was simply false, and in
 * a browser the map landed in `localStorage` where anything could read it.
 *
 * ⚠ §H1.2 is what made removing it possible rather than merely desirable: the
 * webview no longer needs a key for anything, because Rust reads `secrets.json`
 * and attaches the credential itself. So TypeScript writes keys and reads back
 * only NAMES.
 *
 * ⚠ **In a browser there is nowhere safe to put a key, so we refuse to.** The
 * old `localStorage` fallback was the worst version of this problem.
 *
 * ⚠⚠ **THIS USED TO SAY A BROWSER HAD "no way to reach a provider", AND IT WAS
 * SHOWN TO USERS.** That was true when it was written and stopped being true
 * when `engine/ai/browserHost.ts` shipped: a page now reaches the KEYLESS local
 * runtimes (Ollama, LM Studio) directly. The sentence survived the change
 * because nothing tied it to the fact it described — a settings hint told
 * browser users AI could not reach anything, while it could.
 *
 * ⚠ It deliberately does NOT name the keyless providers. `browserHost.ts`'s
 * `browserUnsupportedReason` already derives that list from `KEYLESS_PROVIDERS`,
 * and a second copy here would be a second answer to the same question — the
 * thing that comment warns against — as well as pulling the AI gateway into the
 * IPC layer.
 */
export const SECRETS_UNAVAILABLE_IN_BROWSER =
  "API keys can only be set in the desktop app. A browser has no secure place to keep one, and " +
  "the desktop app stores it locally outside the page. Providers that need no " +
  "key are unaffected and still work here.";

/** Store one provider's API key. A blank key clears it. */
export async function secretSet(provider: string, key: string): Promise<void> {
  if (!hasTauri()) throw new Error(SECRETS_UNAVAILABLE_IN_BROWSER);
  await invoke("secret_set", { provider, key });
}

/** Forget one provider's API key. */
export async function secretClear(provider: string): Promise<void> {
  if (!hasTauri()) throw new Error(SECRETS_UNAVAILABLE_IN_BROWSER);
  await invoke("secret_clear", { provider });
}

/** Which providers have a key configured. ⚠ Names, never values. */
export async function secretProviders(): Promise<string[]> {
  if (!hasTauri()) return [];
  return await invoke<string[]>("secret_providers");
}

/** Load saved workspace profiles JSON (config dir, or localStorage in browser). */
export async function profilesLoad(): Promise<string | null> {
  if (!hasTauri()) return localStorage.getItem(LS_PROFILES);
  return await invoke<string | null>("profiles_load");
}

/** Persist workspace profiles JSON (config dir, or localStorage in browser). */
export async function profilesSave(json: string): Promise<void> {
  if (!hasTauri()) {
    localStorage.setItem(LS_PROFILES, json);
    return;
  }
  await invoke("profiles_save", { json });
}

/** One candidate file found in the `.amedprofile` registry directory. */
export interface ProfileRegistryFile {
  name: string;
  /** Absolute path on the desktop; the bare name in a browser build. */
  path: string;
  /** The file's bytes, or `null` when the file itself could not be read. */
  raw: string | null;
  /** Why `raw` is null. ⚠ Reported, never swallowed — see `profileRegistry.ts`. */
  error?: string;
}

/**
 * Where `.amedprofile` workspace views are auto-discovered
 * (`Feature_list.md:18`). Null in a browser build, which has no config dir —
 * the caller says "desktop app" rather than inventing a path.
 *
 * ⚠ `create` is false by default: resolving the path must not make a directory.
 */
export async function profileRegistryDir(create = false): Promise<string | null> {
  if (!hasTauri()) return null;
  return await invoke<string>("profiles_dir", { create });
}

/**
 * Read every candidate file out of the registry directory.
 *
 * ## ⚠⚠ AN ABSENT DIRECTORY IS AN EMPTY REGISTRY, NOT AN ERROR
 *
 * Nobody has to have one. `list_dir` errors on a directory that does not exist
 * — correctly, it cannot tell "absent" from "unreadable" — so the empty result
 * is produced here, where the difference does not matter to the caller: either
 * way there are no views to add and the five presets stand.
 *
 * ⚠ **A file that cannot be READ is reported, not dropped.** It is the one case
 * a user can act on (a permissions change, a bad mount), and a registry that
 * silently loses a view is indistinguishable from one the user never wrote.
 */
export async function profileRegistryRead(): Promise<ProfileRegistryFile[]> {
  if (!hasTauri()) {
    /**
     * ⚠⚠ **`isProfileFileName` HERE TOO, AND IT WAS MISSING UNTIL 2026-09-19.**
     * The desktop branch below filtered the directory listing and this one did
     * not, so in a browser build EVERY key in the stand-in object was parsed as
     * a candidate profile — a `notes.txt` beside the views produced a warning
     * reading *"notes.txt: not valid JSON"*, which is the app complaining that a
     * file it was never supposed to look at is not a profile.
     * ⚠ Found by `probe-profiles.mjs`'s own CONTROL (*"a file that is not a
     * `.amedprofile` is not scanned"*), which is exactly the assertion a reader
     * would be tempted to call redundant. `CLAUDE.md`: *"when a rule is
     * duplicated, count the copies before fixing one."* There were two.
     */
    const store = readBrowserProfileRegistry();
    return Object.entries(store)
      .filter(([name]) => isProfileFileName(name))
      .map(([name, raw]) => ({ name, path: name, raw }));
  }
  const dir = await invoke<string>("profiles_dir", { create: false });
  let rows: { name: string; path: string; isDir: boolean }[];
  try {
    rows = await invoke<{ name: string; path: string; isDir: boolean }[]>("list_dir", { path: dir });
  } catch {
    return [];
  }
  const out: ProfileRegistryFile[] = [];
  for (const row of rows) {
    /**
     * ⚠ `isProfileFileName`, not a second `.endsWith(".amedprofile")` here.
     * `CLAUDE.md`: *"when a rule is duplicated, count the copies before fixing
     * one"* — the extension is the registry's decision and this is the only
     * other place that would have spelled it out.
     */
    if (row.isDir || !isProfileFileName(row.name)) continue;
    try {
      out.push({ name: row.name, path: row.path, raw: await invoke<string>("read_text_file", { path: row.path }) });
    } catch (e) {
      out.push({ name: row.name, path: row.path, raw: null, error: String(e) });
    }
  }
  // ⚠ Sorted by NAME, not by the directory's order. `readdir` order is the
  // filesystem's and varies between machines — and `buildRegistry`'s duplicate
  // rule is "the first wins", which must not mean "whichever one the filesystem
  // happened to hand back first".
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/**
 * Write one `.amedprofile` into the registry directory, and return its path.
 *
 * ⚠ `fileName` is a BARE NAME. The path is composed on the desktop side from
 * the directory this module resolved, so a caller cannot write outside it —
 * and `profileRegistry.ts`'s `IdSchema` has already refused any id that could
 * carry a separator. Two guards, because the id also arrives from imported
 * files, not only from the Creator.
 */
export async function profileRegistryWrite(fileName: string, contents: string): Promise<string> {
  if (/[/\\]/.test(fileName) || fileName.includes("..")) {
    throw new Error(`refusing to write ${JSON.stringify(fileName)}: not a bare file name`);
  }
  if (!hasTauri()) {
    const store = readBrowserProfileRegistry();
    store[fileName] = contents;
    localStorage.setItem(LS_PROFILE_REGISTRY, JSON.stringify(store));
    return fileName;
  }
  const dir = await invoke<string>("profiles_dir", { create: true });
  // ⚠ The separator is the platform's. Windows accepts `/` in a path it is
  // handed, and every other path this app composes goes through Rust — so this
  // is the one place a join happens in TypeScript, and it is a join of a
  // directory the OS just gave us with a name that cannot contain a separator.
  const path = `${dir}${dir.includes("\\") ? "\\" : "/"}${fileName}`;
  await invoke("write_text_file", { path, contents });
  return path;
}

/** ⚠ Tolerates rubbish in the key: a browser stand-in must not be able to
 *  break the feature it stands in for. */
function readBrowserProfileRegistry(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(LS_PROFILE_REGISTRY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** Load the Open Recent list JSON (config dir, or localStorage in browser). */
export async function recentLoad(): Promise<string | null> {
  if (!hasTauri()) return localStorage.getItem(LS_RECENT);
  return await invoke<string | null>("recent_load");
}

/** Persist the Open Recent list JSON (config dir, or localStorage in browser). */
export async function recentSave(json: string): Promise<void> {
  if (!hasTauri()) {
    localStorage.setItem(LS_RECENT, json);
    return;
  }
  await invoke("recent_save", { json });
}

/**
 * Load / persist the app session (§1662).
 *
 * ⚠ Kept in its own slot rather than folded into the Open Recent list: a
 * session is rotated per launch and a recents list is not, so one file holding
 * both would have to be written on two different schedules.
 *
 * Desktop reuses the recents command surface via a distinct key rather than
 * needing a new Rust command; in the browser it is its own localStorage entry.
 */
export async function sessionLoad(): Promise<string | null> {
  if (!hasTauri()) return localStorage.getItem(LS_SESSION);
  /**
   * ⚠⚠⚠ **THIS `.catch(() => null)` MADE THE BOOT-LOADER FIX INERT, ONE LAYER
   * BELOW IT.** `App.tsx` routes every persisted-preferences file through
   * `settings/bootLoad.ts`, which classifies a REJECTION as `unreadable` and
   * suppresses the write-back. A `null` returned from here is classified
   * `absent` instead — a first run — so `mayOverwrite` said yes and the
   * autosave went ahead. **The guard was in place, correct, and could not see
   * the failure, because the failure had already been converted to a plausible
   * answer before it arrived.**
   *
   * ⚠ It mattered most here of the four: `useSessionStore.begin()` rotates
   * `current` into `previous`, so the write-back does not merely forget this
   * launch — it overwrites §1662's stored previous session with an empty one.
   *
   * ▶ `settingsLoad`, `profilesLoad` and `recentLoad` never had this, which is
   * why the fix worked for three files and silently did nothing for the fourth.
   * `ui/prefsBootWiring.test.ts` now checks this layer too: it reads the loader
   * names out of `App.tsx`'s `bootLoad(…)` calls and asserts none of their
   * definitions here swallows. **Two instruments pointed at ONE layer agree with
   * each other and miss the layer below.**
   */
  return await invoke<string | null>("session_load");
}

export async function sessionSave(json: string): Promise<void> {
  if (!hasTauri()) {
    localStorage.setItem(LS_SESSION, json);
    return;
  }
  /**
   * ⚠⚠ **A WRITE THAT DID NOT HAPPEN**, which `state/saveHealthStore.ts`'s own
   * preamble argues is exactly the case worth surfacing: *"A write that did not
   * happen is exactly the thing worth interrupting somebody for, and this app
   * was the only party that knew."*
   *
   * ⚠⚠⚠ **AND `saveHealthStore` CANNOT HOLD IT — MEASURED, NOT ASSUMED.** That
   * store is keyed by `docId` (`failures: Record<string, string>`,
   * `reasonFor(docId)`) and is read by the document TAB. A session save belongs
   * to no document, so a sentinel key would be written and rendered by nothing —
   * **an invisible record, which is the defect class this whole sweep is about,
   * created by the fix for it.** The owner's 2026-09-08 ruling chose that store for
   * this site; the store's shape refuses, and forcing it would have been worse
   * than the swallow.
   *
   * ▶ So it takes the ruling's DEFAULT channel — subsystem-prefixed
   * `console.warn` — and the mismatch is written down rather than smoothed over.
   * ⛔ OWED: whether `saveHealthStore` should grow a document-less slot, or
   * whether a failed session write deserves the banner. The owner's, not a sweep's.
   */
  await invoke("session_save", { json }).catch((e) => {
    console.warn(
      `session: the session file could not be written (${String(e)}). ` +
        `"Restore my last session" will offer this launch nothing.`,
    );
  });
}

/** Read a text file by path (settings import). */
export async function readTextFile(path: string): Promise<string> {
  if (!hasTauri()) {
    if (isBrowserFilePath(path)) return new TextDecoder().decode(await readBrowserFileBytes(path));
    throw desktopOnly("Reading a file from your computer");
  }
  return await invoke<string>("read_text_file", { path });
}

/** Write a text file by path (settings export). */
export async function writeTextFile(path: string, contents: string, mime = "text/plain"): Promise<void> {
  if (!hasTauri()) {
    // ⚠ A native handle is written in place; anything else downloads.
    if (isHandlePath(path)) return await writeHandleBytes(path, new TextEncoder().encode(contents));
    /**
     * ⚠⚠ **This used to `return` — a silent no-op in every browser build.** Any
     * caller that "saved" a text file there got no file and no error, which is
     * indistinguishable from a save that worked. Found while building F13's
     * text export, whose whole output goes through here.
     */
    downloadBlob(new Blob([contents], { type: mime }), path, "export.txt");
    return;
  }
  await invoke("write_text_file", { path, contents });
}

/**
 * APPEND to a text file, creating it when absent (§55 — the hot folder's
 * audit log).
 *
 * ⚠⚠ **Not `writeTextFile` with the old contents in front of it.** See the
 * Rust command: `fs::write` truncates, so a read-modify-write log loses
 * everything already recorded if the write is interrupted — and a daemon's log
 * is the only evidence that unattended work happened at all.
 *
 * ⚠ **Desktop only, and it says so rather than downloading.** Every other
 * writer here falls back to a browser download, which is right for a file the
 * user asked for and wrong for this: a daemon appends a line per processed file,
 * and a browser build would either spray downloads or silently drop the record.
 * A hot folder cannot run in the web preview anyway — it has no filesystem to
 * watch.
 */
export async function appendTextFile(path: string, contents: string): Promise<void> {
  if (!hasTauri()) throw desktopOnly("Appending to a file on your computer");
  await invoke("append_text_file", { path, contents });
}

/**
 * Hand a blob to the browser as a download.
 *
 * ⚠ One owner: the byte and text paths both need it, and the object URL has to
 * be revoked on both or a long export session leaks a blob per file.
 */
function downloadBlob(blob: Blob, path: string, fallbackName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = path.split(/[\\/]/).pop() || fallbackName;
  a.click();
  URL.revokeObjectURL(url);
}

/** Write raw bytes to a path (PDF save). In the browser, triggers a download. */
export async function writeFileBytes(
  path: string,
  bytes: Uint8Array,
  /**
   * ⚠ Defaulted to PDF so every existing caller is untouched. It was HARDCODED
   * to `application/pdf`, so F13's image export would have handed the browser a
   * PNG labelled as a PDF — the extension usually saves it, but "usually" is
   * not a thing to rely on for the bytes a user is filing.
   */
  mime = "application/pdf",
): Promise<void> {
  if (isCloudPath(path)) {
    const { writeCloudBytes } = await import("../engine/cloud/registry");
    await writeCloudBytes(path, bytes, mime);
    return;
  }
  if (!hasTauri()) {
    // ⚠ A native handle or picked folder writes IN PLACE; anything else downloads.
    if (isHandlePath(path)) return await writeHandleBytes(path, bytes);
    if (isBrowserDirPath(path)) return await writeBrowserDirFile(path, bytes);
    downloadBlob(new Blob([bytes as BlobPart], { type: mime }), path, "markup.pdf");
    return;
  }
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  await invoke("write_file_bytes", { path, base64Data: arrayBufferToBase64(buf as ArrayBuffer) });
}

/** Open an embedded PDF attachment in its OS default application (desktop only). */
export async function openAttachmentTemp(name: string, bytes: Uint8Array): Promise<void> {
  if (!hasTauri()) {
    throw new Error("Opening attachments in their default app requires the desktop app.");
  }
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  await invoke("open_attachment_temp", {
    name,
    base64Bytes: arrayBufferToBase64(buf as ArrayBuffer),
  });
}

/** File picker for saving a PDF; browser returns just a filename for download. */
export async function pickSavePdf(defaultName: string): Promise<string | null> {
  if (!hasTauri()) return nativeFilesAvailable() ? await pickSaveNative(defaultName) : defaultName;
  return await requestFilePath({
    mode: "save",
    title: "Save PDF",
    defaultName,
    formats: [{ label: "PDF", extensions: ["pdf"] }],
  });
}

/**
 * Pick an output DIRECTORY for a multi-file save (e.g. Split Document). Returns
 * the chosen directory path on desktop, or the empty string in the web preview
 * (no filesystem — callers download each file by name instead). Null if cancelled.
 */
export async function pickSaveDirectory(): Promise<string | null> {
  if (!hasTauri()) return await pickBrowserSaveDirectory();
  return await requestFilePath({ mode: "folder", title: "Choose Output Folder", formats: [] });
}

/** File picker for saving a portable settings template (desktop only). */
/**
 * Save any file under a name of the user's choosing — used to extract a PDF's
 * embedded attachments (§1117 "Saves a copy of the selected file locally,
 * outside of the document it's attached to").
 *
 * No extension filter: an attachment is whatever someone embedded, and forcing
 * one would rename a `.xlsx` to `.pdf` on the way out.
 */
/**
 * Pick ANY file to attach (§1119), and read it.
 *
 * No extension filter: an attachment is whatever someone wants to embed.
 * Reading reuses the `read_pdf_bytes` command, which is a plain `fs::read` —
 * the name is historical, not a restriction.
 */
export async function pickAnyFile(): Promise<string | null> {
  if (!hasTauri()) return (await pickBrowserFiles(null, false))[0] ?? null;
  // No formats: the chooser appends All files itself, so nothing is unreachable.
  return await requestFilePath({ mode: "open", title: "Open File", formats: [] });
}

/** Read any file's bytes. See {@link pickAnyFile} on the command's name. */
export async function readFileBytes(path: string): Promise<ArrayBuffer> {
  if (isCloudPath(path)) {
    const { readCloudBytes } = await import("../engine/cloud/registry");
    return await readCloudBytes(path);
  }
  // ⚠ Throws, never returns empty bytes: `document.combine` would otherwise merge
  // nothing and call it a success, and Sets would read "absent" as a fact.
  // ⚠ A file the browser picked (a handle or an upload) is readable; any other
  // path is a filesystem path, which only the desktop app can reach.
  if (!hasTauri()) {
    if (isBrowserFilePath(path)) return await readBrowserFileBytes(path);
    throw desktopOnly("Reading a file from your computer");
  }
  return await invoke<ArrayBuffer>("read_pdf_bytes", { path });
}

/** Stat a local file (Tauri `list_dir` via `hotFolderFs.stat`) or browser `fsa:` handle. */
export async function statFile(path: string): Promise<{ size: number; modified: number } | null> {
  if (!hasTauri()) return await statHandle(path);
  const { hotFolderFs } = await import("./hotFolderFs");
  const st = await hotFolderFs.stat(path);
  if (!st) return null;
  return { size: st.size, modified: st.mtimeMs ?? 0 };
}

export async function pickSaveAnyFile(defaultName: string): Promise<string | null> {
  /**
   * ⚠⚠ **Returns the default NAME in a browser build, as `pickSavePdf` already
   * did — it used to return `null`.** Every caller reads `if (!path) return;`,
   * so in a browser they all did **nothing at all, silently**: saving an
   * attachment, saving a licence record, and F13's text export each looked
   * exactly like a cancel. ⚠ There is no path to pick in a browser; the name is
   * what `writeFileBytes`/`writeTextFile` use for the download, which is the
   * same contract `pickSavePdf` has always had.
   */
  // ⚠ Native save picker in Chromium (any file type — an attachment keeps its own);
  // elsewhere the default NAME, which writeFileBytes turns into a download.
  if (!hasTauri()) return nativeFilesAvailable() ? await pickSaveNative(defaultName, null) : defaultName;
  return await requestFilePath({ mode: "save", title: "Save As", defaultName, formats: [] });
}

export async function pickSaveJson(defaultName: string): Promise<string | null> {
  // ⚠ It returned null in a browser — settings template Export silently did nothing.
  if (!hasTauri()) return nativeFilesAvailable() ? await pickSaveNative(defaultName, JSON_FILES) : defaultName;
  return await requestFilePath({
    mode: "save",
    title: "Save JSON",
    defaultName,
    formats: [{ label: "JSON", extensions: ["json"] }],
  });
}

/** File picker for importing a settings template (desktop only). */
export async function pickOpenJson(): Promise<string | null> {
  // ⚠ It returned null in a browser — settings template Import silently did nothing.
  if (!hasTauri()) return (await pickBrowserFiles(JSON_FILES, false))[0] ?? null;
  return await requestFilePath({
    mode: "open",
    title: "Open JSON",
    formats: [{ label: "JSON", extensions: ["json"] }],
  });
}

/** Save text via a native Save dialog (desktop) or a browser download. Returns
 *  true if written/downloaded, false if the user cancelled. */
export async function saveTextViaPicker(
  defaultName: string,
  ext: string,
  contents: string,
  mime = "text/plain",
): Promise<boolean> {
  if (!hasTauri()) {
    const blob = new Blob([contents], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = defaultName;
    a.click();
    URL.revokeObjectURL(url);
    return true;
  }
  const res = await requestFilePath({
    mode: "save",
    title: `Save ${ext.toUpperCase()}`,
    defaultName,
    formats: [{ label: ext.toUpperCase(), extensions: [ext] }],
  });
  if (!res) return false;
  await writeTextFile(res, contents);
  return true;
}

/** Read a text file the user picks. Uses a browser file input (works in both the
 *  web build and the Tauri webview). Resolves null if cancelled. */
/**
 * Read a BINARY file the user picks. ⚠ The sibling of {@link pickTextFile};
 * §605 Merge Data needs a whole PDF, and `readAsText` would mangle it.
 */
export function pickBinaryFile(accept: string): Promise<ArrayBuffer | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => resolve(null);
      reader.readAsArrayBuffer(f);
    };
    input.click();
  });
}

export function pickTextFile(accept: string): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.style.display = "none";
    let settled = false;
    const done = (val: string | null) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(val);
    };
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return done(null);
      const reader = new FileReader();
      reader.onload = () => done(String(reader.result ?? ""));
      reader.onerror = () => done(null);
      reader.readAsText(f);
    };
    input.addEventListener("cancel", () => done(null));
    document.body.appendChild(input);
    input.click();
  });
}

/* ── Digital IDs — §H6.3 Phase 2 ─────────────────────────────────────────────
 *
 * ⚠⚠ **These MANAGE identities. None of them signs anything** — signing is Phase
 * 3 and does not exist yet. A caller wiring these into a "sign" button would be
 * wiring it to nothing.
 *
 * ⚠ §0.2: what crosses back is PUBLIC — subject, issuer, fingerprint. There is
 * no command that returns a private key or a passphrase, and the two verbs that
 * TAKE a passphrase use it once, in Rust, and drop it. That the value passes
 * through the page once, in the `<input>`, is irreducible and is the same limit
 * `secretSet` above states.
 */

/** The public half of a digital ID. ⚠ Deliberately has no key or passphrase. */
export interface DigitalId {
  id: string;
  subject: string;
  commonName?: string;
  dn?: string;
  issuer: string;
  fingerprint: string;
  selfSigned: boolean;
  notBefore?: number;
  notAfter?: number;
  chain?: string[];
}

export interface DigitalIdDetails {
  email?: string;
  organization?: string;
  organizationalUnit?: string;
  country?: string;
}

/** ⚠ Desktop only: the store is a directory, and a browser has none. */
export const IDS_UNAVAILABLE_IN_BROWSER =
  "Digital IDs are only available in the desktop app — they are kept in a local directory, and a " +
  "browser has nowhere to put a private key.";

/** Every digital ID this user has. ⚠ Needs no passphrase. */
export async function idList(): Promise<DigitalId[]> {
  if (!hasTauri()) {
    const { webIdList } = await import("../engine/sign/webIdStore");
    return await webIdList();
  }
  return await invoke<DigitalId[]>("id_list");
}

/** Certificates this user trusts. ⚠ NOT identities they can sign with. */
export async function idListTrusted(): Promise<DigitalId[]> {
  if (!hasTauri()) {
    const { webIdListTrusted } = await import("../engine/sign/webIdStore");
    return await webIdListTrusted();
  }
  return await invoke<DigitalId[]>("id_list_trusted");
}

/** Import a PKCS#12 (`.p12`/`.pfx`) on desktop, or PEM key + cert on web. ⚠ The passphrase is used to decrypt/re-encrypt and dropped. */
export async function idImport(path: string, passphrase: string): Promise<DigitalId> {
  if (!hasTauri()) {
    const buf = await readBrowserFileBytes(path);
    const { webIdImportBytes } = await import("../engine/sign/webIdStore");
    return await webIdImportBytes(new Uint8Array(buf), passphrase);
  }
  return await invoke<DigitalId>("id_import", { path, passphrase });
}

/** Generate a self-signed ID. */
export async function idGenerate(
  commonName: string,
  passphrase: string,
  details?: DigitalIdDetails,
): Promise<DigitalId> {
  if (!hasTauri()) {
    const { webIdGenerate } = await import("../engine/sign/webIdStore");
    return await webIdGenerate(commonName, passphrase, details);
  }
  return await invoke<DigitalId>("id_generate", {
    commonName,
    passphrase,
    email: details?.email?.trim() || null,
    organization: details?.organization?.trim() || null,
    organizationalUnit: details?.organizationalUnit?.trim() || null,
    country: details?.country?.trim() || null,
  });
}

/** The PUBLIC certificate as PEM — what you send a counterparty. */
/**
 * The PEM of a certificate the user has chosen to TRUST.
 *
 * ⚠ A different list from {@link idExport}, which returns one of the user's own
 * identities. `Feature_list.md:625` asks for *"importing, **exporting**, and
 * managing identity certificates"*; import and manage shipped on 2026-09-09 and
 * export did not, so `store::export_trusted` sat behind three internal callers
 * and nothing a user could press.
 */
/* ── DocuSign — `spec_hard.md` §H6b ─────────────────────────────────────────
 *
 * ⚠⚠⚠ **NONE OF THESE IS A CONDUCTOR ACTION AND NONE MAY BECOME ONE.**
 * `id.import` is kept out of that registry because its params cross the MCP
 * bridge and land in macro JSON. The reason here is larger: an action named
 * *"send this document to DocuSign"* in a tool list is the shape an injected
 * instruction goes looking for, and the consequence is not a bad local edit
 * that ⌘Z undoes — it is a client's drawing in a stranger's inbox, unrecallable.
 */

/** Whether a DocuSign account is connected, and which. ⚠ Never the tokens. */
export interface DocusignSession {
  connected: boolean;
  accountId: string;
  /** `"demo"` | `"production"` | `""`. */
  environment: string;
}

export interface DocusignConnectStart {
  /** ⚠ Open in the SYSTEM browser, never an app webview — see below. */
  url: string;
  redirectUri: string;
}

/**
 * Begin a DocuSign sign-in. Returns the URL to open; nothing is sent yet.
 *
 * ⚠⚠ **The URL goes to the system browser.** The user is typing a password for
 * a signing service, and it belongs where they can see the address bar and
 * their own password manager works — a consent screen inside our chrome is
 * indistinguishable from one we drew.
 * ⚠ The PKCE verifier never crosses this boundary; it stays in the Rust
 * process. A one-time secret handed to a webview is a secret in a console.
 */
export async function docusignBeginConnect(
  integrationKey: string,
  production: boolean,
): Promise<DocusignConnectStart> {
  if (!hasTauri()) throw desktopOnly("Sending documents through DocuSign");
  return await invoke<DocusignConnectStart>("docusign_begin_connect", { integrationKey, production });
}

/**
 * Wait for the browser to come back and finish the sign-in.
 *
 * ⚠ Resolves only when the user finishes — call it right after opening the
 * browser and show that you are waiting.
 */
export async function docusignCompleteConnect(): Promise<{
  accountId: string;
  accountName: string;
  baseUri: string;
  environment: string;
  remembered?: boolean;
}> {
  if (!hasTauri()) throw desktopOnly("Sending documents through DocuSign");
  return await invoke("docusign_complete_connect", {});
}

/** Start an ephemeral `127.0.0.1` loopback listener for Amalgative Server `/login` handoff. */
export async function serverAuthBeginLoopback(): Promise<{ redirectUri: string }> {
  if (!hasTauri()) throw desktopOnly("Desktop browser sign-in loopback");
  return await invoke<{ redirectUri: string }>("server_auth_begin_loopback", {});
}

/** Wait for the browser to deliver the `ams_...` session token to the local loopback listener. */
export async function serverAuthWaitLoopback(timeoutSecs = 300): Promise<string> {
  if (!hasTauri()) throw desktopOnly("Desktop browser sign-in loopback");
  return await invoke<string>("server_auth_wait_loopback", { timeoutSecs });
}

/** Cancel any active desktop browser sign-in loopback listener. */
export async function serverAuthCancelLoopback(): Promise<void> {
  if (!hasTauri()) throw desktopOnly("Desktop browser sign-in loopback");
  await invoke("server_auth_cancel_loopback", {});
}

/**
 * Restore a saved connection without a browser round trip.
 *
 * ⚠ Called on demand — never at startup. Reaching DocuSign the moment the app
 * opens would tell them when this user sits down, which is the same privacy fact
 * that makes revocation checking a button.
 * ⚠⚠ A refusal means the saved connection is gone (revoked, expired, account
 * removed); Rust clears the stored token, so the next attempt asks for a
 * sign-in rather than replaying the same failure.
 */
export async function docusignRestore(
  integrationKey: string,
  production: boolean,
): Promise<DocusignSession> {
  if (!hasTauri()) throw desktopOnly("Sending documents through DocuSign");
  return await invoke<DocusignSession>("docusign_restore", { integrationKey, production });
}

export async function docusignSession(): Promise<DocusignSession> {
  if (!hasTauri()) throw desktopOnly("Sending documents through DocuSign");
  return await invoke<DocusignSession>("docusign_session", {});
}

/**
 * Forget the connection.
 *
 * ⚠ Present because `id.untrust` taught it: a control that can only connect is
 * not a control, and signing out on a shared machine is the case it is for.
 */
export async function docusignDisconnect(): Promise<DocusignSession> {
  if (!hasTauri()) throw desktopOnly("Sending documents through DocuSign");
  return await invoke<DocusignSession>("docusign_disconnect", {});
}

/** Where one signature goes, in Redline's canonical space. */
export interface DocusignTabRequest {
  /** 0-based, as everywhere else in this app. Rust converts to DocuSign's 1-based. */
  pageIndex: number;
  /** Canonical points, Y-**up**, origin at the CropBox corner. */
  x: number;
  y: number;
  /**
   * ⚠⚠ The **CropBox**, not the MediaBox. An architectural sheet routinely has
   * them differing, and the wrong height puts the signature block in the margin
   * of a D-size drawing. Rust refuses a tab that lands off the sheet rather than
   * clamping it.
   */
  pageWidth: number;
  pageHeight: number;
  /** The CropBox origin. 0 on an untrimmed page; not on a trimmed one. */
  pageX0?: number;
  pageY0?: number;
}

export interface DocusignSignerRequest {
  email: string;
  name: string;
  /**
   * ⚠⚠ True = signs INSIDE the app; false = emailed a link. They are different
   * objects to DocuSign and **cannot be converted once the envelope has gone**.
   */
  signInApp?: boolean;
  tabs: DocusignTabRequest[];
}

/**
 * Send the open document for signature. Resolves the envelope id.
 *
 * ## ⚠⚠⚠ THE CALLER MUST HAVE ASKED THE USER FIRST
 *
 * §H6b.1 requires an explicit confirmation naming the file, the recipients and
 * the destination — and neither this function nor the Rust command can verify
 * it happened. That is exactly why **this is not a conductor action**: the only
 * caller is the app's own dialog, and no registry entry exists for anything else
 * to reach.
 *
 * ⚠ `productionSend` is what the user CONFIRMED, and Rust refuses if the
 * connected account is the other environment — the difference between a test
 * and an email to a client is silent, and both report success.
 * ⚠ One attempt. A failed send is never retried, because "did it go?" must have
 * exactly one answer.
 */
export async function docusignSend(req: {
  pdf: ArrayBuffer;
  fileName: string;
  subject: string;
  signers: DocusignSignerRequest[];
  productionSend: boolean;
}): Promise<string> {
  if (!hasTauri()) throw desktopOnly("Sending documents through DocuSign");
  return await invoke<string>("docusign_send", {
    pdfBase64: arrayBufferToBase64(req.pdf),
    fileName: req.fileName,
    subject: req.subject,
    signers: req.signers,
    productionSend: req.productionSend,
  });
}

/**
 * Open the embedded signing view for one recipient who signs in this app.
 *
 * Resolves DocuSign's own event name. ⚠⚠ **`"signing_complete"` is the ONLY one
 * that means signed.** `cancel`, `decline`, `session_timeout`, `ttl_expired` and
 * `viewing_complete` all mean NOT signed, and reporting any of them as success
 * would tell a firm that a consultant had signed a drawing they had not.
 *
 * ⚠ `recipientIndex` is the recipient's position in the array passed to
 * {@link docusignSend}. It has to match, because it is what the captive
 * recipient's identity was built from at send time.
 * ⚠⚠ The page renders in a SEPARATE window with no access to this application:
 * `capabilities/default.json` grants permissions to `"main"` only, and
 * `docusign/isolation.rs` guards that. The signing URL never comes back here —
 * it is a single-use credential.
 */
export async function docusignSignInApp(req: {
  envelopeId: string;
  email: string;
  name: string;
  recipientIndex: number;
}): Promise<string> {
  if (!hasTauri()) throw desktopOnly("Sending documents through DocuSign");
  return await invoke<string>("docusign_sign_in_app", {
    envelopeId: req.envelopeId,
    email: req.email,
    name: req.name,
    recipientIndex: req.recipientIndex,
  });
}

/** What an envelope's recipients have done. */
export interface DocusignEnvelopeStatus {
  /**
   * DocuSign's own word — `sent`, `delivered`, `completed`, `declined`,
   * `voided`. ⚠ Passed through, never paraphrased.
   */
  status: string;
  /**
   * ⚠⚠ True only for `completed`. `sent` and `delivered` mean nothing is
   * signed; `declined` means somebody REFUSED — the fact a firm needs most
   * urgently, and the one most easily lost in a green tick.
   */
  complete: boolean;
  /** One line per recipient: name, and what they have done. */
  recipients: string[];
}

/**
 * Has this envelope been signed yet?
 *
 * ⚠ A button, never a poll. A background poller would tell DocuSign when this
 * user is at their desk — the same privacy rule that makes revocation checking
 * a button.
 */
export async function docusignStatus(envelopeId: string): Promise<DocusignEnvelopeStatus> {
  if (!hasTauri()) throw desktopOnly("Sending documents through DocuSign");
  return await invoke<DocusignEnvelopeStatus>("docusign_status", { envelopeId });
}

/**
 * Save the signed document and its certificate of completion.
 *
 * ⚠⚠ **BOTH FILES.** The signed PDF alone does not say who signed or when —
 * that is what the certificate of completion is for, and keeping one without
 * the other keeps the half that cannot be audited.
 * ⚠⚠⚠ Refuses unless the envelope is `completed`: DocuSign will serve the
 * document of an envelope nobody has signed, and it is the same PDF with no
 * signature on it. Saving that as "the signed drawing" would have a firm file
 * an unsigned sheet believing it executed.
 */
export async function docusignDownload(req: {
  envelopeId: string;
  documentPath: string;
  certificatePath: string;
}): Promise<void> {
  if (!hasTauri()) throw desktopOnly("Sending documents through DocuSign");
  await invoke("docusign_download", {
    envelopeId: req.envelopeId,
    documentPath: req.documentPath,
    certificatePath: req.certificatePath,
  });
}

export async function idExportTrusted(id: string): Promise<string> {
  if (!hasTauri()) {
    const { webIdExportTrusted } = await import("../engine/sign/webIdStore");
    return await webIdExportTrusted(id);
  }
  return await invoke<string>("id_export_trusted", { id });
}

export async function idExport(id: string): Promise<string> {
  if (!hasTauri()) {
    const { webIdExport } = await import("../engine/sign/webIdStore");
    return await webIdExport(id);
  }
  return await invoke<string>("id_export", { id });
}

export async function idDelete(id: string): Promise<void> {
  if (!hasTauri()) {
    const { webIdDelete } = await import("../engine/sign/webIdStore");
    await webIdDelete(id);
    return;
  }
  await invoke("id_delete", { id });
}

/** Export a browser-stored digital ID as a passphrase-protected `.p12` backup. */
export async function idExportPkcs12(
  id: string,
  passphrase: string,
): Promise<{ filename: string; bytes: Uint8Array }> {
  if (hasTauri()) throw desktopOnly("PKCS#12 backup export is intended for browser-stored digital IDs.");
  const { webIdExportPkcs12 } = await import("../engine/sign/webIdStore");
  return await webIdExportPkcs12(id, passphrase);
}

/** Add someone else's certificate to the local trust store. */
export async function idTrust(pem: string): Promise<DigitalId> {
  if (!hasTauri()) {
    const { webIdTrust } = await import("../engine/sign/webIdStore");
    return await webIdTrust(pem);
  }
  return await invoke<DigitalId>("id_trust", { pem });
}

/** Add every PEM certificate block from a bundle/file to the local trust store. */
export async function idTrustBundle(pem: string): Promise<DigitalId[]> {
  if (!hasTauri()) {
    const { webIdTrustBundle } = await import("../engine/sign/webIdStore");
    return await webIdTrustBundle(pem);
  }
  const matches = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
  if (matches.length === 0) {
    throw new Error("Provide one or more valid PEM certificates (-----BEGIN CERTIFICATE-----).");
  }
  const out: DigitalId[] = [];
  for (const block of matches) {
    out.push(await invoke<DigitalId>("id_trust", { pem: block }));
  }
  return out;
}

/**
 * Stop trusting a certificate.
 *
 * ⚠⚠ `idTrust` shipped without this, which made the trust store one-way: a
 * certificate accepted by mistake could only be removed by deleting a folder by
 * hand. **A security decision you cannot reverse is worse than one you cannot
 * make.**
 *
 * ⚠ Removes it from the TRUST list only — the user's own digital IDs live in a
 * different directory and are untouched.
 */
export async function idUntrust(id: string): Promise<void> {
  if (!hasTauri()) {
    const { webIdUntrust } = await import("../engine/sign/webIdStore");
    await webIdUntrust(id);
    return;
  }
  await invoke("id_untrust", { id });
}

/**
 * Sign a document with a digital ID — `spec_hard.md` §H6.3 Phase 3.
 *
 * ## ⚠⚠⚠ THE SIGNED FILE NEVER COMES BACK, AND THAT IS DELIBERATE
 *
 * A signature covers the bytes of the file it sits in, so **anything that
 * re-serialises those bytes destroys it** — and every save and export path in
 * this app goes through pdf-lib, which rewrites the whole file. Rust writes the
 * signed document straight to `outputPath` and returns nothing, so there is no
 * buffer for anyone to hand back into the document model and later "save".
 *
 * ⚠ The OPEN document is untouched. Same COPY-NOW rule `security.set` states,
 * and for a sharper reason: a re-save there loses encryption, a re-save here
 * loses the thing the whole feature is for.
 *
 * ⚠⚠ `passphrase` passes through the page once, in the `<input>` the user types
 * into. That is irreducible — something has to accept the keystrokes — and it is
 * the same limit `secretSet` and `idImport` state. It is never stored, never
 * re-read, and the panel clears the field before this is called.
 *
 * ⚠ **Not a conductor action, and must never become one.** An action's params
 * reach `manifest()`, the MCP bridge and a macro on disk; see
 * `engine/conductor/actions.ts`'s Digital IDs block.
 */
export interface SignAppearancePayload {
  page: number;
  rect: [number, number, number, number];
  showName: boolean;
  showDn: boolean;
  showDate: boolean;
  showReason: boolean;
  showLocation: boolean;
  showLabels: boolean;
  showBorder: boolean;
  graphicLayout: "left" | "top" | "background" | "only";
  graphicWidth?: number;
  graphicHeight?: number;
  graphicRgbBase64?: string;
  graphicAlphaBase64?: string;
}

export async function signDocument(req: {
  /** The BAKED bytes — what would be exported, markups included (or raw bytes when countersigning). */
  pdf: Uint8Array;
  outputPath: string;
  id: string;
  passphrase: string;
  name: string;
  reason: string;
  location: string;
  /**
   * An RFC 3161 timestamp authority, or `""` for none.
   *
   * ⚠⚠ **A configured TSA that fails FAILS THE SIGNING.** An untimestamped
   * signature is not a lesser success: it reads *"Signing time is from the clock
   * on the signer's computer"* to every recipient, for years.
   */
  timestampUrl: string;
  /**
   * `""` to sign, or a `DocMdpLevel` to CERTIFY at that permission level.
   *
   * ⚠⚠ Certifying is not "signing, but more". It says what may still be changed
   * afterwards, a reader words it differently ("certified by"), and only ONE
   * certification is allowed per document.
   */
  certify: string;
  /** Existing unsigned `/FT /Sig` field name to bind this signature to. */
  targetField?: string;
  /** Visual appearance settings & optional raster graphic for visible signatures. */
  appearance?: SignAppearancePayload;
}): Promise<Uint8Array | void> {
  if (!hasTauri()) {
    const { signPdfWeb } = await import("../engine/sign/webPdfSign");
    const signed = await signPdfWeb({
      pdf: req.pdf,
      id: req.id,
      passphrase: req.passphrase,
      name: req.name,
      reason: req.reason,
      location: req.location,
      timestampUrl: req.timestampUrl,
      relayUrl: resolveWebPkiRelayUrl(useSettingsStore.getState().settings.pkiRelayUrl),
      certify: req.certify,
      targetField: req.targetField,
      appearance: req.appearance,
    });
    await writeFileBytes(req.outputPath, signed, "application/pdf");
    return signed;
  }
  await invoke("pdf_sign", {
    // ⚠ Chunked by `arrayBufferToBase64` — a naive `String.fromCharCode(...bytes)`
    // blows the call stack on any real drawing.
    pdfBase64: arrayBufferToBase64(
      req.pdf.buffer.slice(req.pdf.byteOffset, req.pdf.byteOffset + req.pdf.byteLength) as ArrayBuffer,
    ),
    outputPath: req.outputPath,
    id: req.id,
    passphrase: req.passphrase,
    name: req.name,
    reason: req.reason,
    location: req.location,
    timestampUrl: req.timestampUrl,
    certify: req.certify,
    targetField: req.targetField ?? null,
    appearance: req.appearance ?? null,
  });
}

/**
 * What the Rust verifier establishes — `spec_hard.md` §H6.4, `pdf/verify.rs`.
 *
 * ⚠⚠ **FIVE INDEPENDENT FINDINGS, NOT A VERDICT.** The mapping below turns them
 * into one `SignatureStatus` because a panel row shows one sentence, and the
 * ORDER it checks them in is the whole design — see `verdict`.
 */
export interface CryptoFindings {
  field: string;
  coversWholeDocument: boolean;
  bytesAfter: number;
  digestMatches: boolean;
  signatureValid: boolean;
  signer: string;
  issuer: string;
  selfSigned: boolean;
  trusted: boolean;
  expired: boolean;
  notYetValid: boolean;
  timestamped: boolean;
  notBefore?: number;
  notAfter?: number;
  chain?: string[];
  /** ⚠ Set when a question could not be ASKED. Everything else is then
   *  meaningless and this must be reported rather than a verdict. */
  unsupported: string | null;
  /**
   * `"explicit"` | `"system"` | `""` — **which source vouched for the signer.**
   *
   * ⚠⚠ `explicit` means a person looked at the certificate and chose to believe
   * it. `system` means the operating system's root store, which is a **TLS**
   * root program — those CAs were audited to vouch for web servers, and Adobe's
   * AATL exists because vouching for a document signature is a different
   * undertaking. Both are real evidence, they are not equally strong, and one
   * green tick for both would flatten the difference rather than report it.
   * ⚠ Empty whenever `trusted` is false.
   */
  trustedVia: "explicit" | "system" | "";
}

/**
 * Check every signature in a document — `spec_hard.md` §H6.4.
 *
 * ## ⚠⚠ FINDINGS, NEVER A VERDICT
 *
 * Five independent answers come back — coverage, digest, signature, identity,
 * validity dates. `signatures.ts`'s `verdict()` turns them into one sentence,
 * and the ORDER it checks them in is the design.
 *
 * ⚠⚠ **In a browser this returns `[]`, and `[]` means "not checked".** Every row
 * then reads *unsupported*, never *invalid* — §H6.4: claiming a good signature
 * is bad is the worst error this subsystem can make, and a missing desktop
 * bridge must not be able to make it.
 *
 * ⚠ No passphrase and no key: verifying is entirely public.
 */
export async function verifySignatures(
  pdf: ArrayBuffer,
  /** ⚠ Defaulted rather than required: every existing caller keeps the
   *  behaviour the setting's own default describes, and a caller that has the
   *  setting to hand passes it. */
  trustSystemRoots = true,
): Promise<CryptoFindings[]> {
  if (!hasTauri()) {
    const { verifyPdfSignaturesWeb } = await import("../engine/sign/webPdfSign");
    return await verifyPdfSignaturesWeb(pdf);
  }
  return await invoke<CryptoFindings[]>("pdf_verify", {
    pdfBase64: arrayBufferToBase64(pdf),
    trustSystemRoots,
  });
}

/**
 * Add a document timestamp — LTV, `spec_hard.md` §H6.3 Phase 4.
 *
 * ## ⚠⚠ NO IDENTITY IS INVOLVED
 *
 * A `/DocTimeStamp` says *when*, not *who*: no key, no passphrase, no digital
 * ID. Anybody can timestamp a document, **including one somebody else signed**,
 * and it is what keeps an earlier signature checkable after its certificate
 * expires.
 *
 * ⚠⚠ **It does NOT make a document LTV-enabled on its own.** Measured against
 * Acrobat 2026-09-09, which said in its own words: *"Signature is not LTV
 * enabled and will expire after 2037/11/04"*. LTV also needs revocation
 * information in a `/DSS`, which needs OCSP, which needs a certificate from a
 * real CA. What this DOES do is prove the file existed in this form at a time a
 * third party vouches for.
 *
 * ⚠ Writes a NEW file, for the same reason `signDocument` does.
 */
export async function timestampDocument(req: {
  pdf: Uint8Array;
  outputPath: string;
  timestampUrl: string;
}): Promise<Uint8Array | void> {
  if (!hasTauri()) {
    const { timestampPdfWeb } = await import("../engine/sign/webPdfSign");
    const stamped = await timestampPdfWeb({
      pdf: req.pdf,
      timestampUrl: req.timestampUrl,
      relayUrl: resolveWebPkiRelayUrl(useSettingsStore.getState().settings.pkiRelayUrl),
    });
    await writeFileBytes(req.outputPath, stamped, "application/pdf");
    return stamped;
  }
  await invoke("pdf_timestamp_document", {
    pdfBase64: arrayBufferToBase64(
      req.pdf.buffer.slice(req.pdf.byteOffset, req.pdf.byteOffset + req.pdf.byteLength) as ArrayBuffer,
    ),
    outputPath: req.outputPath,
    timestampUrl: req.timestampUrl,
  });
}

/** One signature's revocation answer. ⚠ Three states, and two are not "fine". */
export interface RevocationReport {
  field: string;
  status: "good" | "revoked" | "unknown";
  /** Why, when `unknown`. ⚠ "could not ask" and "responder does not know it"
   *  are different facts; a panel that conflates them lies by omission. */
  detail: string;
  revokedAt: number | null;
  /**
   * `"ocsp"` | `"crl"` | `""` — **which channel answered.**
   *
   * ⚠ An OCSP response was generated for this question minutes ago; a CRL is a
   * periodic publication that may be a week old and still perfectly valid. Both
   * are `good`, and showing them as the same green tick flattens something a
   * reader checking a contract would want to know.
   * ⚠ Empty when nothing answered — always paired with `unknown`.
   */
  source: "ocsp" | "crl" | "";
}

/**
 * Ask each signature's issuer whether its certificate has been revoked.
 *
 * ## ⚠⚠⚠ OPT-IN, AND THAT IS A PRIVACY DECISION
 *
 * This makes a NETWORK REQUEST to the certificate authority. Doing it whenever
 * a document opened would tell that CA **which documents this user opens and
 * when** — so it is a button the user presses, never a side effect of opening
 * a file. Acrobat treats it as a preference for the same reason.
 *
 * ⚠⚠ `unknown` is never "fine": a signature whose revocation could not be
 * established is exactly as unproven as one nobody asked about.
 */
export async function checkRevocation(
  pdf: ArrayBuffer,
  trustSystemRoots = true,
): Promise<RevocationReport[]> {
  if (!hasTauri()) {
    const { checkWebRevocation } = await import("../engine/sign/webRevocation");
    const { reports } = await checkWebRevocation(pdf, {
      relayUrl: resolveWebPkiRelayUrl(useSettingsStore.getState().settings.pkiRelayUrl),
    });
    return reports;
  }
  return await invoke<RevocationReport[]>("pdf_check_revocation", {
    pdfBase64: arrayBufferToBase64(pdf),
    trustSystemRoots,
  });
}

/**
 * Add long-term validation material and a document timestamp — §H6.3 Phase 4.
 *
 * ## ⚠⚠ WHAT "LONG-TERM" BUYS
 *
 * Checking a signature normally means going and asking: fetching the issuer's
 * certificate, asking a responder whether it was revoked. **In ten years the
 * responder will not answer and the CA may not exist.** This gathers those
 * answers now, writes them into the document, and timestamps the result so a
 * reader can see the material was there before anything expired.
 *
 * ⚠⚠ **Resolves with the GAPS, and an empty array means it was complete.** A
 * `/DSS` written over a partial answer looks exactly like one written over a
 * whole answer; only this list tells them apart, so a caller that ignores it is
 * claiming more than it checked.
 *
 * ⚠ Network: one OCSP request per certificate in each path, plus a timestamp.
 */
export async function addLtv(req: {
  pdf: Uint8Array;
  outputPath: string;
  timestampUrl: string;
  /** ⚠ Widens the pool a chain may be built through, NOT what is trusted. */
  trustSystemRoots?: boolean;
}): Promise<string[]> {
  if (!hasTauri()) {
    const { addWebLtv } = await import("../engine/sign/webDss");
    const { bytes, gaps } = await addWebLtv({
      pdf: req.pdf,
      timestampUrl: req.timestampUrl,
      relayUrl: resolveWebPkiRelayUrl(useSettingsStore.getState().settings.pkiRelayUrl),
    });
    await writeFileBytes(req.outputPath, bytes, "application/pdf");
    return gaps;
  }
  return await invoke<string[]>("pdf_add_ltv", {
    pdfBase64: arrayBufferToBase64(
      req.pdf.buffer.slice(req.pdf.byteOffset, req.pdf.byteOffset + req.pdf.byteLength) as ArrayBuffer,
    ),
    outputPath: req.outputPath,
    timestampUrl: req.timestampUrl,
    trustSystemRoots: req.trustSystemRoots ?? true,
  });
}

/** One file's outcome in a batch sign. ⚠ Exactly one of `output`/`error` is set. */
export interface BatchSignResult {
  input: string;
  output: string | null;
  error: string | null;
}

/**
 * Sign or certify a batch of documents — `spec_hard.md` §H6.3 Phase 5.
 *
 * ## ⚠⚠⚠ EVERY INPUT PRODUCES A ROW
 *
 * §H6.3 makes it the requirement, not a nicety: *"a serial loop that reports
 * per-file success or failure and never skips silently."* A file missing from
 * the report is indistinguishable from one that was never given — and on a
 * drawing set that is **a sheet issued unsigned**.
 *
 * ⚠ The passphrase crosses the bridge ONCE for the whole run, and the key is
 * opened once rather than per file.
 *
 * ⚠⚠ **Not a conductor action, and it cannot be one** — for exactly the reason
 * `signDocument` is not: an action's params reach the manifest, the MCP bridge
 * and a macro on disk, and this one carries a passphrase.
 */
export async function batchSign(req: {
  paths: string[];
  outputDir: string;
  id: string;
  passphrase: string;
  name: string;
  reason: string;
  certify: string;
  timestampUrl: string;
}): Promise<BatchSignResult[]> {
  if (!hasTauri()) throw new Error(IDS_UNAVAILABLE_IN_BROWSER);
  return await invoke<BatchSignResult[]>("pdf_batch_sign", {
    paths: req.paths,
    outputDir: req.outputDir,
    id: req.id,
    passphrase: req.passphrase,
    name: req.name,
    reason: req.reason,
    certify: req.certify,
    timestampUrl: req.timestampUrl,
  });
}


/**
 * §H4b — recognise one page raster.
 *
 * ⚠ **base64, not a `Uint8Array`.** A byte array over the IPC boundary is
 * serialised as a JSON array of NUMBERS — roughly four bytes of transport per
 * byte of image, against base64's 1.33. `pdf_verify` and `pdf_sign` take the
 * same form for the same reason.
 *
 * ⚠⚠ `dpi` is carried into the result and **never given to the engine** —
 * measured, `--dpi` takes recognition on this repo's own fixture from nine words
 * to zero and returns a clean empty page while doing it (`docs/OCR_SIDECAR.md`).
 * It is here because `engine/ocr/textLayer.ts` needs it for the px-to-pt
 * conversion.
 */
export async function ocrPage(req: {
  imageBase64: string;
  lang: string;
  dpi: number;
  pageRotation: number;
}): Promise<OcrPage> {
  if (!hasTauri()) throw new Error("OCR is not available in the browser preview.");
  return await invoke<OcrPage>("ocr_page", {
    imageBase64: req.imageBase64,
    lang: req.lang,
    dpi: req.dpi,
    pageRotation: req.pageRotation,
  });
}

/** §H4b — what this build can tell the user about OCR. ⚠ Never throws for
 *  "unavailable": absence is an answer a dialog has to render. */
export async function ocrEngine(): Promise<OcrEngineReport> {
  if (!hasTauri()) {
    return { available: false, version: null, languages: [], reason: "OCR is not available in the browser preview." };
  }
  return await invoke<OcrEngineReport>("ocr_engine");
}

export interface OcrEngineReport {
  available: boolean;
  version: string | null;
  languages: string[];
  reason: string | null;
}

/**
 * How this build was installed — `updates.md` U3. See `install_source` in Rust
 * (vendored `src-tauri/src/updater.rs`) for how each platform is told apart.
 *
 * ⚠ Narrowed rather than cast (Draft's rule): an unrecognised string must become
 * `unknown`, the value that WITHHOLDS the install button, not a lie typed into
 * the union by an `as`. ⚠ The list includes `windows-installer` and `macos-app`
 * since 2026-09-14 — a narrowing that forgot them would quietly turn Windows and
 * macOS back into "cannot self-update".
 */
// ⚠⚠ A `Record` over the union, not a list: a new InstallSource that is not added here
// fails to COMPILE. Draft's hand-written subset dropped `windows-installer` and
// `macos-app` silently (Draft 5d929132, 2026-09-14).
const INSTALL_SOURCES: Record<InstallSource, true> = {
  appimage: true,
  "windows-installer": true,
  "macos-app": true,
  package: true,
  dev: true,
  unknown: true,
};
export async function installSource(): Promise<InstallSource> {
  if (!hasTauri()) return "unknown";
  const raw = await invoke<string>("install_source");
  return Object.prototype.hasOwnProperty.call(INSTALL_SOURCES, raw) ? (raw as InstallSource) : "unknown";
}

/**
 * `spec.md` §62.1 — one face installed on this computer, as `font_list` reports it
 * (`src-tauri/src/fonts.rs`, camelCase by `rename_all`).
 */
export interface InstalledFontFace {
  family: string;
  postScriptName: string;
  /** CSS weight, 1-1000; a file declaring nothing sensible reads as 400. */
  weight: number;
  italic: boolean;
  monospaced: boolean;
  path: string;
  /** The face's index inside `path` — a `.ttc` holds several. */
  index: number;
}

/**
 * §62.1 — every face the OS has. ⚠ In the browser preview the list comes from the
 * Local Font Access API instead (`engine/fonts/`), so this returns `[]` there rather
 * than throwing: an empty desktop list and "not the desktop" are handled by the
 * caller, which knows which source it is asking.
 */
export async function fontList(): Promise<InstalledFontFace[]> {
  if (!hasTauri()) return [];
  return await invoke<InstalledFontFace[]>("font_list");
}

/**
 * §62.3 — a listed font FILE's bytes, for export to embed a face from. The Rust side
 * refuses any path its own list did not return.
 */
export async function fontFileBytes(path: string): Promise<Uint8Array> {
  if (!hasTauri()) throw desktopOnly("Reading an installed font file");
  return new Uint8Array(base64ToArrayBuffer(await invoke<string>("font_file_bytes", { path })));
}

/* ── Desktop multi-window pop-out tabs ────────────────────────────────────── */

export async function windowOpenPopout(
  meta: PopoutMeta,
  pdfBase64: string,
  bounds?: { x?: number; y?: number; width?: number; height?: number } | null,
): Promise<string> {
  if (!hasTauri()) throw desktopOnly("Opening a detached document window");
  return await invoke<string>("window_open_popout", { meta, pdfBase64, bounds: bounds ?? null });
}

export async function windowGetBounds(): Promise<{ x?: number; y?: number; width?: number; height?: number } | null> {
  if (!hasTauri()) return null;
  return await invoke<{ x?: number; y?: number; width?: number; height?: number }>("window_get_bounds");
}

export async function windowTakePopoutInit(): Promise<PopoutTransfer | null> {
  if (!hasTauri()) return null;
  return await invoke<PopoutTransfer | null>("window_take_popout_init");
}

export async function windowClosePopout(): Promise<void> {
  if (!hasTauri()) return;
  await invoke("window_close_popout");
}

export async function windowSetTitle(title: string): Promise<void> {
  if (!hasTauri()) return;
  await invoke("window_set_title", { title });
}

export async function windowReattachToMain(meta: PopoutMeta, pdfBase64: string): Promise<void> {
  if (!hasTauri()) throw desktopOnly("Moving a document back to the main window");
  await invoke("window_reattach_to_main", { meta, pdfBase64 });
}

export async function windowTakeReattach(token: string): Promise<PopoutTransfer | null> {
  if (!hasTauri()) return null;
  return await invoke<PopoutTransfer | null>("window_take_reattach", { token });
}

export async function windowListPopouts(): Promise<PopoutWindowInfo[]> {
  if (!hasTauri()) return [];
  return await invoke<PopoutWindowInfo[]>("window_list_popouts");
}

export async function windowFocus(label: string): Promise<void> {
  if (!hasTauri()) return;
  await invoke("window_focus", { label });
}

export async function onPopoutReattach(cb: (token: string) => void): Promise<() => void> {
  if (!hasTauri()) return () => {};
  return await listen<string>("popout:reattach", (e) => {
    if (typeof e.payload === "string") cb(e.payload);
  });
}

/* ── Track 7B: Office & CAD external CLI conversion bridge ───────────────── */

export interface ConverterAvailability {
  officeAvailable: boolean;
  officeTool: string | null;
  cadAvailable: boolean;
  cadTool: string | null;
}

export async function converterProbe(): Promise<ConverterAvailability> {
  if (!hasTauri()) {
    return { officeAvailable: false, officeTool: null, cadAvailable: false, cadTool: null };
  }
  return await invoke<ConverterAvailability>("converter_probe");
}

export async function convertFileToPdf(path: string): Promise<ArrayBuffer> {
  if (!hasTauri()) {
    throw desktopOnly("Converting Office or CAD files to PDF");
  }
  const b64 = await invoke<string>("convert_file_to_pdf", { path });
  return base64ToArrayBuffer(b64);
}

export async function extractDraftDocument(path: string): Promise<string> {
  if (!hasTauri()) {
    throw desktopOnly("Reading binary SQLite Amalgative Draft containers");
  }
  return await invoke<string>("extract_draft_document", { path });
}

export async function extractSequenceDocument(path: string): Promise<string> {
  if (!hasTauri()) {
    throw desktopOnly("Reading binary SQLite Amalgative Sequence containers");
  }
  return await invoke<string>("extract_sequence_document", { path });
}

/* ── Track 7C: Native hardware scanner (SANE / ICA / WIA) ────────────────── */

export interface ScannerDevice {
  id: string;
  name: string;
  backend: string;
}

export interface ScannerListResult {
  backend: string;
  available: boolean;
  devices: ScannerDevice[];
  message: string;
}

export interface ScannerAcquireResult {
  pngBase64: string;
  pages?: string[];
  dpi: number;
  deviceId: string;
}

export async function listScanners(): Promise<ScannerListResult> {
  if (!hasTauri()) {
    return {
      backend: "browser",
      available: false,
      devices: [],
      message: "Hardware scanners require the desktop app. Use Camera mode here or import a scanned PDF.",
    };
  }
  return await invoke<ScannerListResult>("scanner_list");
}

export async function acquireFromScanner(
  deviceId: string,
  dpi: number,
  colorMode: string,
  source?: string,
): Promise<ScannerAcquireResult> {
  if (!hasTauri()) {
    throw desktopOnly("Direct hardware scanning");
  }
  return await invoke<ScannerAcquireResult>("scanner_acquire", {
    deviceId,
    dpi,
    colorMode,
    source: source ?? null,
  });
}

export async function openScanApp(): Promise<string> {
  if (!hasTauri()) {
    throw desktopOnly("Launching the OS scanning application");
  }
  return await invoke<string>("scanner_open_app");
}

/* ── Track G2: PKCS#11 / Smart-card probe bridge ─────────────────────────── */

export interface Pkcs11TokenInfo {
  slot: string;
  label: string;
}

export interface Pkcs11ProbeResult {
  available: boolean;
  toolPath: string | null;
  discoveredModules: string[];
  tokens: Pkcs11TokenInfo[];
  reason: string | null;
}

export async function pkcs11Probe(modulePath?: string): Promise<Pkcs11ProbeResult> {
  if (!hasTauri()) {
    return {
      available: false,
      toolPath: null,
      discoveredModules: [],
      tokens: [],
      reason: "Hardware PKCS#11 smart-card tokens require the desktop app.",
    };
  }
  return await invoke<Pkcs11ProbeResult>("pkcs11_probe", { modulePath: modulePath ?? null });
}

/* ── Track G4: Local AI model discovery (Ollama / LM Studio) ─────────────── */

export async function aiListLocalModels(provider: "ollama" | "lmstudio", baseUrl?: string): Promise<string[]> {
  if (!hasTauri()) {
    throw desktopOnly("Desktop local model discovery");
  }
  return await invoke<string[]>("ai_list_local_models", { provider, baseUrl: baseUrl ?? null });
}

/* ── LAN server discovery (mDNS `_amalgative._tcp.local` + :8788 probe) ──── */

export interface DiscoveredLanServer {
  url: string;
  name: string;
  source: "mdns" | "probe" | string;
  signRequests: boolean;
  resumableUploads: boolean;
  cloudClientApi: boolean;
}

export async function discoverLanServers(knownUrls: readonly string[] = []): Promise<DiscoveredLanServer[]> {
  if (hasTauri()) {
    return await invoke<DiscoveredLanServer[]>("discover_lan_servers");
  }
  const candidates = [
    ...new Set(
      ["http://127.0.0.1:8788", "http://localhost:8788", ...knownUrls]
        .map((u) => u.trim().replace(/\/+$/, ""))
        .filter(Boolean),
    ),
  ];
  const found: DiscoveredLanServer[] = [];
  await Promise.all(
    candidates.map(async (url) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 800);
      try {
        const res = await fetch(`${url}/info`, { signal: ctrl.signal });
        if (!res.ok) return;
        const body = (await res.json()) as Record<string, unknown>;
        if (!body || typeof body !== "object") return;
        const looksLike =
          (typeof body.service === "string" && body.service.toLowerCase().includes("amalgative")) ||
          (typeof body.name === "string" && body.name.toLowerCase().includes("amalgative")) ||
          "huddles" in body ||
          "planrooms" in body ||
          "signRequests" in body ||
          "resumableUploads" in body ||
          "connectUri" in body ||
          "mdns" in body;
        if (!looksLike) return;
        const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : "Amalgative Server";
        found.push({
          url,
          name,
          source: "probe",
          signRequests: Boolean((body.signRequests as { enabled?: boolean } | undefined)?.enabled),
          resumableUploads: Boolean((body.resumableUploads as { enabled?: boolean } | undefined)?.enabled),
          cloudClientApi: Boolean(
            (body.capabilities as { cloud?: { clientApi?: boolean } } | undefined)?.cloud?.clientApi,
          ),
        });
      } catch {
        /* unreachable on browser / CORS / mixed content */
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return found;
}
