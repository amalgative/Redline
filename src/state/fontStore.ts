import { create } from "zustand";
import { fontFileBytes, fontList, hasTauri } from "../ipc/commands";
import { faceFor, familiesOf, installedFallbacks, isPrivateFamily, parseStyleName, type CatalogFace, type FontFamilyEntry } from "../engine/fonts/fontCatalog";
import { extractFace, faceOffsets, fontMetaOf, isSfntBytes } from "../engine/fonts/sfnt";
import type { ExportFonts, FaceFile } from "../engine/fonts/prepareFace";
import { LOOKALIKES, type PdfaFontSource } from "../engine/pdfa/pdfaFontNames";

/**
 * `spec.md` §62 — the computer's fonts, for the picker and for export.
 *
 * Two sources behind one seam: the desktop app's `font_list`, and the browser's
 * Local Font Access API in the web preview. ⚠ The seam is also how tests and
 * probes stand in a known set of faces (`setSource`), as `updaterStore.setHost`
 * does for the updater.
 */

export interface SourceFace extends CatalogFace {
  /** Whatever the source needs to read this face's file back. */
  readonly handle: unknown;
}

export interface FontSource {
  readonly kind: "desktop" | "web" | "none";
  list(): Promise<SourceFace[]>;
  file(face: SourceFace): Promise<FaceFile>;
}

type Status = "idle" | "loading" | "ready" | "unavailable";

interface FontStore {
  status: Status;
  sourceFaces: SourceFace[];
  uploadedFaces: SourceFace[];
  faces: SourceFace[];
  families: FontFamilyEntry[];
  /** Why the list is short or absent — shown by the picker (§62.1). */
  reason: string | null;
  source: FontSource;
  /** Load once; later calls return the same promise's result (`retry` re-asks after unavailability). */
  load(opts?: { retry?: boolean }): Promise<void>;
  /** Load desktop fonts, or web fonts ONLY if `local-fonts` permission is already granted (never prompts). */
  loadIfGranted(): Promise<void>;
  /** §62.3 — the export's lookup, or undefined when there is no list to look in. */
  exportFonts(): ExportFonts | undefined;
  /** Tests and probes only: swap the source and forget what was loaded. */
  setSource(source: FontSource): void;
}

interface UploadedHandle {
  readonly uploaded: true;
  readonly bytes: Uint8Array;
  readonly index?: number;
  readonly postScriptName?: string;
}

function isUploadedHandle(handle: unknown): handle is UploadedHandle {
  return typeof handle === "object" && handle !== null && (handle as { uploaded?: unknown }).uploaded === true;
}

async function readFaceFile(source: FontSource, face: SourceFace): Promise<FaceFile> {
  if (isUploadedHandle(face.handle)) {
    return {
      bytes: face.handle.bytes,
      ...(face.handle.index !== undefined ? { index: face.handle.index } : {}),
      ...(face.handle.postScriptName !== undefined ? { postScriptName: face.handle.postScriptName } : {}),
    };
  }
  return await source.file(face);
}

const faceSlotKey = (f: CatalogFace) => `${f.family.trim().toLowerCase()}|${f.weight >= 600 ? 1 : 0}|${f.italic ? 1 : 0}`;

function mergeCatalogFaces(base: readonly SourceFace[], extra: readonly SourceFace[]): SourceFace[] {
  const merged = [...base];
  const seen = new Set(base.map(faceSlotKey));
  for (const f of extra) {
    const k = faceSlotKey(f);
    if (!seen.has(k)) {
      seen.add(k);
      merged.push(f);
    }
  }
  return merged;
}

/* ── the two real sources ──────────────────────────────────────────────── */

export const desktopSource = (): FontSource => {
  // ⚠ One read per FILE per launch: a .ttc holds every weight of a family, and
  // export asks once per family AND style — and per markup on the annotations path —
  // so without this one collection would cross the IPC bridge again for each ask.
  // (Reasoned from the call pattern, not measured.)
  const files = new Map<string, Promise<Uint8Array>>();
  return {
    kind: "desktop",
    async list() {
      return (await fontList()).map((f) => ({ ...f, handle: { path: f.path, index: f.index } }));
    },
    async file(face) {
      const { path, index } = face.handle as { path: string; index: number };
      if (!files.has(path)) {
        const p = fontFileBytes(path);
        files.set(path, p);
        p.catch(() => files.delete(path));
      }
      return { bytes: await files.get(path)!, index };
    },
  };
};

/** The Local Font Access API's face, as far as this module reads it. */
interface LocalFontData {
  family: string;
  postscriptName: string;
  style: string;
  blob(): Promise<Blob>;
}

/** True on web builds running in a browser exposing `window.queryLocalFonts()`. */
export function supportsLocalFonts(): boolean {
  if (hasTauri() || typeof window === "undefined") return false;
  return typeof (window as unknown as { queryLocalFonts?: unknown }).queryLocalFonts === "function";
}

export const webSource = (): FontSource => ({
  kind: "web",
  async list() {
    const query =
      typeof window !== "undefined"
        ? (window as unknown as { queryLocalFonts?: () => Promise<readonly LocalFontData[]> }).queryLocalFonts
        : undefined;
    if (typeof query !== "function") throw new Error("NO_API");
    const all = await query.call(window);
    // ⚠ Chromium resolves `[]` instead of throwing when `local-fonts` permission is
    // denied or called without user activation. Treat empty as denied so we do not
    // lock into "ready" with 0 families and flag every font as not installed.
    if (!all || all.length === 0) throw new Error("PERMISSION_DENIED");
    const faces: SourceFace[] = [];
    for (const d of all) {
      const family = typeof d.family === "string" ? d.family.replace(/["']/g, "").trim() : "";
      const postScriptName = typeof d.postscriptName === "string" ? d.postscriptName.trim() : "";
      // ⚠ Either name: macOS's system font is "System Font" by family and `.`-prefixed by PostScript name.
      if (!family || isPrivateFamily(family) || isPrivateFamily(postScriptName)) continue;
      // ⚠ Keep `handle: d` unspread so WebIDL prototype methods (`d.blob()`) stay intact.
      faces.push({
        family,
        postScriptName,
        ...parseStyleName(typeof d.style === "string" ? d.style : ""),
        handle: d,
      });
    }
    return faces;
  },
  async file(face) {
    const d = face.handle as LocalFontData;
    // ⚠ By NAME: the blob may be a whole collection, and the API gives no index.
    return { bytes: new Uint8Array(await (await d.blob()).arrayBuffer()), postScriptName: d.postscriptName };
  },
});

const defaultSource = (): FontSource => (hasTauri() ? desktopSource() : webSource());

/* ── the store ─────────────────────────────────────────────────────────── */

let inflight: Promise<void> | null = null;

export const useFontStore = create<FontStore>((set, get) => ({
  status: "idle",
  sourceFaces: [],
  uploadedFaces: [],
  faces: [],
  families: [],
  reason: null,
  source: defaultSource(),

  load(opts) {
    if (get().status === "ready") return Promise.resolve();
    if (get().status === "unavailable" && !opts?.retry) return Promise.resolve();
    if (inflight) return inflight;
    set({ status: "loading", reason: null });
    const source = get().source;
    inflight = source
      .list()
      .then((listed) => {
        if (get().source !== source) return;
        const faces = mergeCatalogFaces(listed, get().uploadedFaces);
        set({
          status: "ready",
          sourceFaces: listed,
          faces,
          families: familiesOf(faces),
          reason: faces.length ? null : "No fonts were found on this computer.",
        });
      })
      .catch((e: unknown) => {
        if (get().source !== source) return;
        const msg = e instanceof Error ? e.message : String(e);
        // ⚠ Each says what the user can do about it, and none reads as a crash.
        const reason =
          source.kind === "web"
            ? msg === "NO_API"
              ? "This browser cannot list your computer's fonts. Chromium-based browsers and the desktop app can, or you can load a font file below."
              : "Permission to use your computer's fonts was not given, so only the standard fonts are listed."
            : `Your computer's fonts could not be listed: ${msg}`;
        const uploadedFaces = get().uploadedFaces;
        set({
          status: "unavailable",
          sourceFaces: [],
          faces: uploadedFaces,
          families: familiesOf(uploadedFaces),
          reason,
        });
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  },

  async loadIfGranted() {
    const { status, source } = get();
    if (status === "ready") return;
    if (source.kind === "desktop") {
      await get().load();
      return;
    }
    if (source.kind !== "web" || !supportsLocalFonts()) return;
    try {
      const perms = typeof navigator !== "undefined" ? navigator.permissions : undefined;
      if (!perms || typeof perms.query !== "function") return;
      const perm = await perms.query({ name: "local-fonts" as PermissionName });
      if (perm?.state !== "granted") return;
    } catch {
      return;
    }
    if (get().source !== source) return;
    await get().load({ retry: true });
  },

  exportFonts() {
    const { status, faces, uploadedFaces, families, source } = get();
    // ⚠ No list and no uploaded font file, no lookup: without one every family
    // would be reported as "not installed", which is false for a web preview that
    // was simply never given permission.
    if (status !== "ready" && uploadedFaces.length === 0) return undefined;
    return {
      lookup: async (family, bold, italic) => {
        const face = faceFor(faces, family, bold, italic);
        return face ? await readFaceFile(source, face) : null;
      },
      fallbackFamilies: installedFallbacks(families),
    };
  },

  setSource(source) {
    inflight = null;
    set({ source, status: "idle", sourceFaces: [], uploadedFaces: [], faces: [], families: [], reason: null });
  },
}));

const cleanFamilyName = (raw: string): string =>
  raw.replace(/[\u0000-\u001f"']/g, "").replace(/\s+/g, " ").trim();

const familyFromFileName = (fileName: string): string =>
  cleanFamilyName(fileName.replace(/^.*[/\\]/, "").replace(/\.(ttf|otf|ttc|woff2?)$/i, "").replace(/[_-]+/g, " "));

export type LoadFontFileResult =
  | { readonly status: "loaded"; readonly family: string }
  | { readonly status: "failed" };

/**
 * Register local font file bytes (`.ttf`, `.otf`, `.ttc`, `.woff`, `.woff2`) into
 * `document.fonts` for canvas rendering and into `useFontStore` for export. Works
 * in Safari, Firefox, and Chromium without requiring `window.queryLocalFonts()`.
 */
export async function loadFontFileBytes(fileName: string, bytes: Uint8Array): Promise<LoadFontFileResult> {
  const candidates: {
    family: string;
    postScriptName: string;
    weight: number;
    italic: boolean;
    faceBytes: Uint8Array;
  }[] = [];

  if (isSfntBytes(bytes)) {
    const offsets = faceOffsets(bytes);
    if (offsets.length === 0) return { status: "failed" };
    for (let index = 0; index < offsets.length; index++) {
      const meta = fontMetaOf(bytes, offsets[index]!);
      const fam = cleanFamilyName(meta.family ?? familyFromFileName(fileName));
      if (!fam || isPrivateFamily(fam)) continue;
      const standalone = extractFace(bytes, index);
      if (!standalone) return { status: "failed" };
      const { weight, italic } = parseStyleName(meta.style ?? fileName);
      candidates.push({
        family: fam,
        postScriptName: meta.postScriptName?.trim() || `${fam}-${weight}${italic ? "i" : ""}`,
        weight,
        italic,
        faceBytes: standalone,
      });
    }
  } else {
    const fam = familyFromFileName(fileName);
    if (!fam || isPrivateFamily(fam)) return { status: "failed" };
    const { weight, italic } = parseStyleName(fileName);
    candidates.push({
      family: fam,
      postScriptName: `${fam}-${weight}${italic ? "i" : ""}`,
      weight,
      italic,
      faceBytes: bytes.slice(),
    });
  }

  if (candidates.length === 0) return { status: "failed" };

  if (
    typeof FontFace === "function" &&
    typeof document !== "undefined" &&
    document.fonts &&
    typeof document.fonts.add === "function"
  ) {
    for (const c of candidates) {
      try {
        const ff = new FontFace(c.family, c.faceBytes.slice().buffer, {
          weight: String(c.weight),
          style: c.italic ? "italic" : "normal",
        });
        await ff.load();
        document.fonts.add(ff);
      } catch {
        return { status: "failed" };
      }
    }
  }

  const nextUploaded = [...useFontStore.getState().uploadedFaces];
  for (const c of candidates) {
    const face: SourceFace = {
      family: c.family,
      postScriptName: c.postScriptName,
      weight: c.weight,
      italic: c.italic,
      handle: {
        uploaded: true,
        bytes: c.faceBytes,
        index: 0,
        postScriptName: c.postScriptName,
      } satisfies UploadedHandle,
    };
    const key = faceSlotKey(face);
    const existing = nextUploaded.findIndex((u) => faceSlotKey(u) === key);
    if (existing >= 0) nextUploaded[existing] = face;
    else nextUploaded.push(face);
  }
  const { sourceFaces } = useFontStore.getState();
  const faces = mergeCatalogFaces(sourceFaces, nextUploaded);
  useFontStore.setState({
    uploadedFaces: nextUploaded,
    faces,
    families: familiesOf(faces),
  });
  return { status: "loaded", family: candidates[0]!.family };
}

/** Open a file picker to load `.ttf`, `.otf`, `.ttc`, `.woff`, or `.woff2` fonts in the browser. */
export async function pickAndLoadFontFiles(): Promise<string[]> {
  if (hasTauri() || typeof document === "undefined") return [];
  const files = await new Promise<File[]>((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".ttf,.otf,.ttc,.woff,.woff2";
    input.multiple = true;
    input.style.display = "none";
    document.body.appendChild(input);
    let settled = false;
    const finish = (selected: FileList | null): void => {
      if (settled) return;
      settled = true;
      input.removeEventListener("change", onChange);
      input.removeEventListener("cancel", onCancel);
      input.remove();
      resolve(selected ? Array.from(selected) : []);
    };
    const onChange = (): void => finish(input.files);
    const onCancel = (): void => finish(null);
    input.addEventListener("change", onChange);
    input.addEventListener("cancel", onCancel);
    input.click();
  });
  const loaded: string[] = [];
  for (const file of files) {
    const res = await loadFontFileBytes(file.name, new Uint8Array(await file.arrayBuffer()));
    if (res.status === "loaded") loaded.push(res.family);
  }
  return loaded;
}

/**
 * §62.3 — the fonts an export should embed, read at the moment of export.
 *
 * ⚠ ONE function for every export path (Save, Save As, the close prompt's bake,
 * `export.pdf`): on the desktop it waits for the list if launch has not finished
 * loading it, so an early save does not export every font as a StandardFont. The
 * web preview never waits — its list costs a permission prompt (§62.1).
 */
export async function exportFontsNow(): Promise<ExportFonts | undefined> {
  await useFontStore.getState().loadIfGranted();
  return useFontStore.getState().exportFonts();
}

/**
 * `spec.md` §58.1.1 — the computer's fonts as the PDF/A converter asks about them.
 *
 * ⚠ `exact` is by PostScript name FIRST — `ArialMT` is Arial's own name for its
 * regular face and needs no guessing — and only then by family and style.
 * ⚠ `lookalikes` offers only families that are INSTALLED: a lookalike the user
 * cannot have would be a question with no possible yes.
 */
export function pdfaSourceFrom(faces: readonly SourceFace[], file: (f: SourceFace) => Promise<FaceFile>): PdfaFontSource {
  const families = new Map(faces.map((f) => [f.family.trim().toLowerCase(), f.family.trim()]));
  return {
    async exact(name) {
      const byName = faces.find((f) => f.postScriptName === name.postScriptName);
      const face = byName ?? faceFor(faces, name.family, name.bold, name.italic);
      return face ? await file(face) : null;
    },
    lookalikes(name) {
      const wanted = LOOKALIKES[name.family.trim().toLowerCase()] ?? [];
      return wanted.flatMap((w) => (families.has(w.toLowerCase()) ? [families.get(w.toLowerCase())!] : []));
    },
    async face(family, bold, italic) {
      // ⚠ The style or nothing: a lookalike family without a bold face does not get to
      // stand in for Helvetica-Bold in its regular weight. That becomes a refusal.
      const face = faceFor(faces, family, bold, italic);
      return face ? await file(face) : null;
    },
  };
}

/** §58.1 — the converter's font source now; loads the list on desktop or granted web first. */
export async function pdfaFontSourceNow(): Promise<PdfaFontSource> {
  await useFontStore.getState().loadIfGranted();
  const { faces, source } = useFontStore.getState();
  return pdfaSourceFrom(faces, (f) => readFaceFile(source, f));
}
