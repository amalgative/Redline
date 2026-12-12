import { create } from "zustand";
import { fontFileBytes, fontList, hasTauri } from "../ipc/commands";
import { faceFor, familiesOf, installedFallbacks, isPrivateFamily, parseStyleName, type CatalogFace, type FontFamilyEntry } from "../engine/fonts/fontCatalog";
import type { ExportFonts, FaceFile } from "../engine/fonts/prepareFace";
import { LOOKALIKES, type PdfaFontSource } from "../engine/pdfa/pdfaFonts";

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
  faces: SourceFace[];
  families: FontFamilyEntry[];
  /** Why the list is short or absent — shown by the picker (§62.1). */
  reason: string | null;
  source: FontSource;
  /** Load once; later calls return the same promise's result. */
  load(): Promise<void>;
  /** §62.3 — the export's lookup, or undefined when there is no list to look in. */
  exportFonts(): ExportFonts | undefined;
  /** Tests and probes only: swap the source and forget what was loaded. */
  setSource(source: FontSource): void;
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

export const webSource = (): FontSource => ({
  kind: "web",
  async list() {
    const query = (window as unknown as { queryLocalFonts?: () => Promise<LocalFontData[]> }).queryLocalFonts;
    if (!query) throw new Error("NO_API");
    const all = await query.call(window);
    return all
      // ⚠ Either name: macOS's system font is "System Font" by family and `.`-prefixed by PostScript name.
      .filter((d) => !isPrivateFamily(d.family) && !isPrivateFamily(d.postscriptName))
      .map((d) => ({ family: d.family, postScriptName: d.postscriptName, ...parseStyleName(d.style), handle: d }));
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
  faces: [],
  families: [],
  reason: null,
  source: defaultSource(),

  load() {
    if (get().status === "ready" || get().status === "unavailable") return Promise.resolve();
    if (inflight) return inflight;
    set({ status: "loading" });
    const source = get().source;
    inflight = source
      .list()
      .then((faces) => {
        if (get().source !== source) return;
        set({ status: "ready", faces, families: familiesOf(faces), reason: faces.length ? null : "No fonts were found on this computer." });
      })
      .catch((e: unknown) => {
        if (get().source !== source) return;
        const msg = e instanceof Error ? e.message : String(e);
        // ⚠ Each says what the user can do about it, and none reads as a crash.
        const reason =
          source.kind === "web"
            ? msg === "NO_API"
              ? "This browser cannot list your computer's fonts. Chromium-based browsers and the desktop app can."
              : "Permission to use your computer's fonts was not given, so only the standard fonts are listed."
            : `Your computer's fonts could not be listed: ${msg}`;
        set({ status: "unavailable", faces: [], families: [], reason });
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  },

  exportFonts() {
    const { status, faces, families, source } = get();
    // ⚠ No list, no lookup: without one every family would be reported as "not
    // installed", which is false for a web preview that was simply never given
    // permission. Export then behaves exactly as it did before §62.
    if (status !== "ready") return undefined;
    return {
      lookup: async (family, bold, italic) => {
        const face = faceFor(faces, family, bold, italic);
        return face ? await source.file(face) : null;
      },
      fallbackFamilies: installedFallbacks(families),
    };
  },

  setSource(source) {
    inflight = null;
    set({ source, status: "idle", faces: [], families: [], reason: null });
  },
}));

/**
 * §62.3 — the fonts an export should embed, read at the moment of export.
 *
 * ⚠ ONE function for every export path (Save, Save As, the close prompt's bake,
 * `export.pdf`): on the desktop it waits for the list if launch has not finished
 * loading it, so an early save does not export every font as a StandardFont. The
 * web preview never waits — its list costs a permission prompt (§62.1).
 */
export async function exportFontsNow(): Promise<ExportFonts | undefined> {
  const store = useFontStore.getState();
  if (store.source.kind === "desktop") await store.load();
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

/** §58.1 — the converter's font source now; loads the list on the desktop first. */
export async function pdfaFontSourceNow(): Promise<PdfaFontSource> {
  const store = useFontStore.getState();
  if (store.source.kind === "desktop") await store.load();
  const { faces, source } = useFontStore.getState();
  return pdfaSourceFrom(faces, (f) => source.file(f));
}
