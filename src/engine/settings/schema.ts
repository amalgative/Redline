import { z } from "zod";
import { DEFAULT_STRUCTURE } from "../bookmarks/structures";
import { HEX6, MAX_PALETTE_COLORS } from "../palettes/palettes";
import { MAX_SET_NAME } from "../palettes/setRules";
import { MAX_STYLES_PER_SET, normalizeStyle } from "../palettes/lineStyleSets";
import { MAX_PATTERNS_PER_SET, normalizePattern } from "../palettes/hatchSets";
import {
  AiSchema,
  AppSchema,
  BatchPresetSchema,
  BehaviorSchema,
  BookmarkStructureSchema,
  CloudConnectionSchema,
  CollabSchema,
  CustomToolSchema,
  DEFAULT_STATUSES,
  DimensionStyleSchema,
  LayoutSchema,
  MEASURE_TOOL_IDS,
  SavedHotFolderSchema,
  SavedMacroSchema,
  SignatureSchema,
  SketchToScaleSchema,
  survivors,
  TakeoffAssemblySchema,
  TextDefaultsSchema,
  ThemeSchema,
  ToolDefaultsSchema,
  UnitsSchema,
  UpdatesSchema,
  type StyleDefaults,
} from "./subSchemas";

export {
  AiProviderSchema,
  AiSchema,
  AppSchema,
  BatchPresetSchema,
  BehaviorSchema,
  CloudConnectionSchema,
  CollabSchema,
  CustomToolSchema,
  CustomToolbarSchema,
  DimensionStyleSchema,
  EdgeSchema,
  FractionalPrecisionSchema,
  ImperialUnitSchema,
  LayoutSchema,
  LineStyleSchema,
  MEASURE_TOOL_IDS,
  MetricUnitSchema,
  SavedHotFolderSchema,
  SavedMacroSchema,
  SignatureSchema,
  StampPromptFieldSchema,
  StyleDefaultsSchema,
  TextDefaultsSchema,
  ThemePresetSchema,
  ThemeSchema,
  ToolDefaultsSchema,
  UnitsSchema,
  UnitSystemSchema,
  UpdatesSchema,
  type AiConfig,
  type AiProvider,
  type AppSettings,
  type BatchPreset,
  type CloudConnection,
  type CollabConfig,
  type CollabRoom,
  type CustomTool,
  type CustomToolbar,
  type DimensionStyle,
  type Edge,
  type HuddleEntry,
  type HuddleEntryInput,
  type LayoutSettings,
  type OverridableTool,
  type PlanroomEntry,
  type SavedHotFolder,
  type SavedMacro,
  type SignatureSettings,
  type StampPromptField,
  type StyleDefaults,
  type TextDefaults,
  type ThemeSettings,
  type ToolDefaults,
  type Units,
} from "./subSchemas";

/** Supported types for user-defined Markups List columns. */
export const MarkupCustomColumnTypeSchema = z.enum([
  "text",
  "number",
  "choice",
  "checkbox",
  "date",
  "formula",
]);
export type MarkupCustomColumnType = z.infer<typeof MarkupCustomColumnTypeSchema>;

export const SummaryFormatSchema = z.enum(["pdf", "csv", "xlsx"]);
export const SummaryGroupBySchema = z.enum(["page", "subject", "author", "space", "layer", "costCode", "none"]);
export const SummaryColumnIdSchema = z.enum([
  "index",
  "type",
  "subject",
  "author",
  "date",
  "page",
  "space",
  "layer",
  "costCode",
  "status",
  "measurement",
  "comments",
]);
export const SummaryReportTemplateSchema = z.object({
  id: z.string(),
  name: z.string().catch(""),
  format: SummaryFormatSchema.catch("pdf"),
  groupBy: SummaryGroupBySchema.catch("page"),
  columns: z.array(SummaryColumnIdSchema).catch(["index", "type", "subject", "author", "date", "page", "measurement", "comments"]),
  onlyWithComments: z.boolean().catch(false),
  includePhotos: z.boolean().catch(true),
  includeCoverTotals: z.boolean().catch(true),
  wasteFactorPct: z.number().min(0).max(500).catch(0).optional(),
});
export type SummaryReportTemplateSetting = z.infer<typeof SummaryReportTemplateSchema>;

const UserSettingsObject = z.object({
  version: z.number().int().catch(1),
  app: AppSchema,
  theme: ThemeSchema,
  layout: LayoutSchema,
  behavior: BehaviorSchema,
  /**
   * §138 Sketch to Scale — precision keyboard input.
   *
   * ⚠⚠⚠ **A GROUP OF ITS OWN, AND THE REASON IS MEASURED.** `ortho` lived under
   * `behavior` beside the snap toggles, which reads fine and left the feature
   * INVISIBLE: `tools/command-census.mjs` takes the settings surface from the
   * TOP-LEVEL KEYS of this schema, so a feature buried inside `behavior` has no
   * name anywhere in the product. The Command Register reported Sketch to Scale
   * **Absent** on 2026-09-01 — correctly, by its own definition (*"nothing in
   * the product refers to it at all"*) — while the feature shipped that morning.
   * ⚠ The precedent is `bates`, and the register records that it exists for the
   * same reason: a settings group is how a CAPABILITY that is not a command
   * becomes findable. **Naming it here is not bookkeeping; it is the surface.**
   */
  sketchToScale: SketchToScaleSchema,
  ai: AiSchema,
  collab: CollabSchema,
  updates: UpdatesSchema,
  units: UnitsSchema,
  toolDefaults: ToolDefaultsSchema,
  text: TextDefaultsSchema,
  dimension: DimensionStyleSchema,
  signature: SignatureSchema,
  customTools: survivors(CustomToolSchema).catch([]).default([]),
  /** Takeoff Hanger panel view prefs (id kept `toolbox` so pre-split saved
   *  settings + dock layout don't break). `view` toggles Symbol (swatch grid)
   *  vs Detail (named rows); `iconSize` scales the tool swatches (px). */
  toolbox: z
    .object({
      view: z.enum(["symbol", "detail"]).catch("detail").default("detail"),
      iconSize: z.number().min(20).max(64).catch(32).default(32),
      /** Section keys hidden from the panel (e.g. "tko-electrical", "default"). */
      hiddenSections: z.array(z.string()).catch([]).default([]),
      /** User-created My Tools sections, in display order. */
      sections: z.array(z.string()).catch([]).default([]),
      /** Catalog category keys in display order (drag-reorder in Settings). */
      categoryOrder: z.array(z.string()).catch([]).default([]),
      /**
       * §1826 **Maximum Recents** — how many tools the Recent Tools set keeps.
       * Was `MAX_RECENTS = 12`, a hardcoded constant where the spec makes it a
       * user setting.
       *
       * ⚠ Defaulted to **12**, the old constant, so nobody's Recents behave
       * differently until they say so.
       *
       * ⚠⚠ **This caps the Toolbox's Recent Tools, and only its own —
       * `push` applies it PER PANEL.** Measured before it was: `recents` is one
       * shared array holding hanger tools and stamps alike, so placing 12 stamps
       * emptied Recent Tools completely — and the Stamp Collection panel has no
       * Recents section, so those 12 entries were displayed NOWHERE while
       * evicting everything that was. A cap on a list the user cannot see is not
       * the setting §1826 describes.
       *
       * ⚠ It lives on `toolbox` and not on `stampCollection` deliberately: the
       * two prefs objects are otherwise mirrors, but only this panel shows a
       * Recent Tools set, and a control that governs nothing visible is the
       * thing rule 22 is about.
       */
      maxRecents: z.number().int().min(1).max(50).catch(12).default(12),
    })
    .catch({ view: "detail", iconSize: 32, hiddenSections: [], sections: [], categoryOrder: [], maxRecents: 12 })
    .default({ view: "detail", iconSize: 32, hiddenSections: [], sections: [], categoryOrder: [], maxRecents: 12 }),
  /** Stamp Collection panel view prefs — mirrors `toolbox` for the split-out
   *  symbol/stamp library. Hydrates from defaults for pre-split saved settings. */
  stampCollection: z
    .object({
      view: z.enum(["symbol", "detail"]).catch("symbol").default("symbol"),
      iconSize: z.number().min(20).max(64).catch(32).default(32),
      hiddenSections: z.array(z.string()).catch([]).default([]),
      sections: z.array(z.string()).catch([]).default([]),
      categoryOrder: z.array(z.string()).catch([]).default([]),
    })
    .catch({ view: "symbol", iconSize: 32, hiddenSections: [], sections: [], categoryOrder: [] })
    .default({ view: "symbol", iconSize: 32, hiddenSections: [], sections: [], categoryOrder: [] }),
  /**
   * **The user's custom colour palettes** — the Palettes panel (`color-palettes`).
   *
   * ⚠⚠ **USER palettes only.** `BUILTIN_PALETTES` is a module constant in
   * `engine/palettes/palettes.ts` and is deliberately NOT written here: a
   * built-in copied into a settings file would freeze at whatever this release
   * shipped, so a later correction would reach nobody who had ever opened the
   * panel. `allPalettes()` joins the two for display.
   *
   * ⚠ In SETTINGS and not in the document, on `bookmarkStructures`' precedent: a
   * palette is a standard that outlives any one file, and the colours it applies
   * go into the document as ordinary markup style.
   *
   * ⚠⚠ **`colors` FILTERS rather than validating, and that is the difference
   * between losing one colour and losing the palette.** `survivors()` drops a
   * whole entry that fails to parse, so a strict `z.array(z.string().regex(…))`
   * would let one hand-edited typo delete a set somebody authored. A transform
   * that filters cannot throw. ⚠ It slices to {@link MAX_PALETTE_COLORS} for the
   * same reason the adder refuses past it — read from that constant, never a
   * second literal.
   */
  colorPalettes: survivors(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1).max(60),
      colors: z
        .array(z.unknown())
        .catch([])
        .transform((a) => a.filter((c): c is string => typeof c === "string" && HEX6.test(c)).slice(0, MAX_PALETTE_COLORS)),
    }),
  )
    .catch([])
    .default([]),
  /**
   * **§725's custom LINE STYLE sets** — the Palettes panel's second collection.
   *
   * ⚠⚠ **A style is validated ALL-OR-NOTHING, which is NOT what `colorPalettes`
   * above does, and the difference is the point.** A palette's colours are
   * independent: one hand-edited typo costs a swatch, and the gap is visible.
   * §725's elements are *"multiple lines, text and vector content"* composed
   * into ONE mark — drop the second line of a double line and what survives is a
   * single line, a different style that still looks like a style. Nobody reads
   * that as damage. `normalizeStyle` therefore refuses the whole style, and
   * `survivors()` drops it, so what the user sees is a name missing from a list.
   *
   * ⚠ The rules live in `engine/palettes/lineStyleSets.ts` and this reads them.
   * A second zod spelling of `LineStyleElement` here would be a copy of a shape
   * the editor also has to agree with, and the two would drift the first time an
   * element gained a field.
   */
  lineStyleSets: survivors(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1).max(MAX_SET_NAME),
      styles: z
        .array(z.unknown())
        .catch([])
        .transform((a) =>
          a
            .map((st) => normalizeStyle(st))
            .filter((st): st is NonNullable<typeof st> => st !== null)
            .slice(0, MAX_STYLES_PER_SET),
        ),
    }),
  )
    .catch([])
    .default([]),
  /**
   * **§796's custom HATCH PATTERN sets**, including anything imported from a
   * `.pat` file.
   *
   * ⚠⚠ Same all-or-nothing rule as `lineStyleSets`, for the same reason one
   * clause over: crosshatch is two line families, and a crosshatch that lost one
   * renders as single diagonals. See `engine/palettes/hatchSets.ts`, whose
   * `normalizePattern` this calls rather than restating.
   */
  hatchPatternSets: survivors(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1).max(MAX_SET_NAME),
      patterns: z
        .array(z.unknown())
        .catch([])
        .transform((a) =>
          a
            .map((p) => normalizePattern(p))
            .filter((p): p is NonNullable<typeof p> => p !== null)
            .slice(0, MAX_PATTERNS_PER_SET),
        ),
    }),
  )
    .catch([])
    .default([]),
  /**
   * §1463 **Bookmark Structures** — predefined bookmark trees a user applies to
   * a drawing set instead of retyping the same headings.
   *
   * ⚠ Defaulted to the one pre-installed Structure the spec describes (§1471),
   * so the feature is usable before anyone has authored anything — and so no
   * saved settings file changes meaning by gaining the key.
   *
   * ⚠⚠ Stored in SETTINGS, not in the document. A Structure is a naming
   * standard that outlives any one file — that is the whole reason it exists —
   * and the bookmarks it creates go into the document as ordinary bookmarks.
   * ⚠ The spec also stores them as shareable XML files; import/export is not
   * built and is costed in `docs/TODO.md` F5 rather than half-done.
   */
  bookmarkStructures: survivors(BookmarkStructureSchema)
    .catch([DEFAULT_STRUCTURE])
    .default([DEFAULT_STRUCTURE]),
  /** User-customizable Markups List review statuses (the "" = none option is
   *  always available implicitly and is not stored here). */
  markupStatuses: survivors(z.string()).catch(DEFAULT_STATUSES).default(DEFAULT_STATUSES),
/** User-defined Markups List columns. Each markup stores its per-column value
   *  in `markup.custom[id]` (formula columns compute dynamically from row data). */
  markupCustomColumns: survivors(
    z.object({
      id: z.string(),
      name: z.string().catch(""),
      type: MarkupCustomColumnTypeSchema.catch("text").optional(),
      decimals: z.number().int().min(0).max(6).catch(2).optional(),
      currency: z.string().max(6).catch("").optional(),
      unit: z.string().max(16).catch("").optional(),
      choices: z.array(z.string()).catch([]).optional(),
      formula: z.string().catch("").optional(),
      includeInTotal: z.boolean().catch(true).optional(),
    }),
  )
    .catch([])
    .default([]),
  /** User-saved Markup & Takeoff Summary report presets. */
  summaryReportTemplates: survivors(SummaryReportTemplateSchema).catch([]).default([]),
  /**
   * Saved views of the Markups List (`ui/panels/markupViews.ts`): named arrangements of its
   * columns, sort, grouping and search. Column ids are kept as written — a view naming a
   * column that no longer exists simply does not show it.
   */
  markupListViews: survivors(
    z.object({
      id: z.string(),
      name: z.string().catch(""),
      colVis: z.record(z.boolean()).catch({}),
      colOrder: z.array(z.string()).catch([]),
      sortCol: z.string().nullable().catch(null),
      sortDir: z.union([z.literal(1), z.literal(-1)]).catch(1),
      groupBy: z.string().nullable().catch(null),
      search: z.string().catch(""),
      statusFilter: z.string().optional(),
      uncheckedOnly: z.boolean().optional(),
      measurementsOnly: z.boolean().optional(),
    }),
  )
    .catch([])
    .default([]),
  /** The view last applied or saved — the one the menu ticks. Null = none. */
  markupListActiveView: z.string().nullable().catch(null).default(null),
  /**
   * The Markups List's arrangement as it was last left — columns, order, sort, grouping —
   * put back at start (`ui/panels/markupListMemory.ts`). Null = never arranged. ⚠ No search:
   * a filter restored at start would hide rows with nothing on screen to say why.
   */
  markupListArrangement: z
    .object({
      colVis: z.record(z.boolean()).catch({}),
      colOrder: z.array(z.string()).catch([]),
      sortCol: z.string().nullable().catch(null),
      sortDir: z.union([z.literal(1), z.literal(-1)]).catch(1),
      groupBy: z.string().nullable().catch(null),
      colWidths: z.record(z.number()).optional().catch(undefined),
    })
    .nullable()
    .catch(null)
    .default(null),
  /** Scale-preset customization (Settings ▸ Defaults ▸ Scales): built-in preset
   *  ids the user has hidden from the Measurements dropdown, plus their own saved
   *  scales. Custom scales store the calibration directly. */
  scalePresets: z
    .object({
      hidden: z.array(z.string()).catch([]).default([]),
      custom: survivors(
          z.object({
            id: z.string(),
            name: z.string(),
            scaleX: z.number(),
            scaleY: z.number(),
            unit: z.string(),
            isAnisotropic: z.boolean().catch(false).default(false),
          }),
        )
        .catch([])
        .default([]),
    })
    .catch({ hidden: [], custom: [] })
    .default({ hidden: [], custom: [] }),
  /** Bates numbering config for the {bates} dynamic-stamp token: a prefix/suffix
   *  around a zero-padded sequence number that advances on each stamp placed. */
  bates: z
    .object({
      prefix: z.string().catch(""),
      suffix: z.string().catch(""),
      next: z.number().int().min(0).catch(1),
      digits: z.number().int().min(1).max(12).catch(6),
    })
    .catch({ prefix: "", suffix: "", next: 1, digits: 6 })
    .default({ prefix: "", suffix: "", next: 1, digits: 6 }),
  /** Auto-increment stamp counters: `{count}` (next integer) and `{alpha}` (next
   *  0-based letter index — 0=A, 25=Z, 26=AA). Advanced once per placement of a
   *  stamp whose text embeds the token. */
  counters: z
    .object({
      count: z.number().int().min(0).catch(1),
      alpha: z.number().int().min(0).catch(0),
    })
    .catch({ count: 1, alpha: 0 })
    .default({ count: 1, alpha: 0 }),
  /**
   * How markups are written into a saved PDF.
   *
   * - `annotations` (default): real PDF annotations with `/AP` appearance
   *   streams, and nothing burned into the page. Bluebeam Revu and Acrobat are
   *   both annotation-native — this is what makes a markup selectable, movable
   *   and deletable there.
   * - `both`: annotations AND drawn into the page content. Only for consumers
   *   that IGNORE annotations (some print pipelines, thumbnailers, basic mobile
   *   viewers). The cost is real: every markup exists twice, so moving one in
   *   Revu leaves the flattened copy behind and deleting one can't remove it at
   *   all — plus translucent markups double in darkness.
   * - `content`: drawn only, the pre-2026-07 behaviour (permanently flattened).
   */
  pdfMarkupOutput: z.enum(["annotations", "both", "content"]).catch("annotations").default("annotations"),
  /**
   * ⌨ Keyboard overrides, `binding id → chord` (`engine/input/keymap.ts`).
   *
   * ⚠⚠ Only the DIFFERENCES from the built-in keymap are stored. Writing the
   * whole map would freeze a user's file against every future default: a tool
   * added next year would arrive unbound for everybody who had ever opened this
   * panel, and nothing would say why.
   *
   * ⚠ Chords are stored as `Mod+Shift+S`, never `Ctrl+`/`Cmd+`. This file is
   * explicitly portable between machines (see the header), and a
   * platform-spelled modifier would mean something different on the other one.
   *
   * ⚠⚠ **Plain `.catch({})`, NOT element-wise, and that is the same decision
   * `toolGroupOrder` records.** A keymap with a HOLE is worse than one that
   * reset: the user has a tool that silently stops responding to its key and no
   * way to tell that from a bug. Resetting the overrides is visible, recoverable
   * in a few keystrokes, and honest. ▶ An override that does not PARSE is
   * ignored per-entry by `effectiveChords`, which is a different thing: the
   * default survives, and the map is not discarded for one bad line.
   */
  shortcuts: z.record(z.string(), z.string()).catch({}),
  /**
   * Shortcuts the user ADDED, on top of whatever a tool ships with — Settings ▸
   * Shortcuts ▸ "Add a shortcut".
   *
   * ⚠⚠ **A LIST, not a record, and that is the point.** `shortcuts` above is
   * keyed by tool id, so it holds exactly ONE chord per tool; a tool with two
   * keys is inexpressible there. It also cannot reach a tool that ships with no
   * key at all — 18 of the 38 enabled tools, measured — because `toolChords()`
   * never emits a row for one. This carries both.
   *
   * ⚠ Same portable `Mod+Shift+S` spelling as `shortcuts`, and the same
   * whole-value `.catch([])` for the same reason: a keymap with a HOLE is worse
   * than one that reset. An entry that does not parse is skipped per-entry by
   * `chordIndex`, which is the different, gentler case.
   */
  extraShortcuts: z
    .array(z.object({ toolId: z.string(), chord: z.string() }))
    .catch([])
    .default([]),
  /**
   * Saved signature PICTURES — Fill-&-Sign, not cryptography.
   *
   * ⚠⚠ **These prove nothing.** A saved signature is an image the user drew,
   * typed or imported, stamped on a page as an ordinary image markup. Real
   * signing (`redline.sign.digitalIds`) needs a certificate stack this app does
   * not have, and the signature FIELDS the Signatures panel places are a third,
   * separate thing. Nothing here may be worded as if it were either.
   *
   * ⚠ `src` is a self-contained data URL, so a settings file carries the picture
   * with it and a signature survives being copied to another machine — which is
   * the whole point of saving one.
   *
   * ⚠⚠ **`survivors`, NOT a plain `.catch([])`, and this file's own domain note
   * is why.** A saved signature is CONTENT THE USER AUTHORED — they drew it —
   * and nothing in the app can reconstruct one. Plain `.catch` on the array is
   * all-or-nothing: one malformed entry in a hand-edited file would discard
   * every signature, which is indistinguishable from a user who never made one.
   * Element-wise is right here for the reason the note gives — the entries are
   * INDEPENDENT, and two surviving signatures are strictly better than none.
   */
  signatures: survivors(
    z.object({
      id: z.string(),
      label: z.string(),
      src: z.string(),
      w: z.number(),
      h: z.number(),
      placedHeight: z.number().positive().optional(),
    }),
  )
    .catch([])
    .default([]),
  /** Which saved signature the Signature tool stamps. ⚠ Empty = none chosen. */
  activeSignatureId: z.string().catch("").default(""),
  /** Saved cryptographic signature appearance templates (Bluebeam Manage Appearances style). */
  signatureAppearances: survivors(
    z.object({
      id: z.string(),
      name: z.string(),
      graphicId: z.string(),
      graphicLayout: z.enum(["left", "top", "background", "only"]),
      showName: z.boolean(),
      showDn: z.boolean().catch(true).default(true),
      showDate: z.boolean(),
      showReason: z.boolean(),
      showLocation: z.boolean(),
      showLabels: z.boolean(),
      showBorder: z.boolean(),
    }),
  )
    .catch([])
    .default([]),
  /** Active signature appearance template id, or `""` for built-in default. */
  activeSignatureAppearanceId: z.string().catch("").default(""),
  /**
   * Believe the operating system's root certificates as well as the ones the
   * user imported — `spec_hard.md` §H6.6.
   *
   * ## ⚠⚠ ON BY DEFAULT, AND THAT IS A JUDGEMENT WORTH STATING
   *
   * Off, every commercial certificate reads *"signer's identity is unknown"* —
   * which is true, useless, and the common case for a consultant's sealed
   * drawing. Bluebeam Revu validates against the Windows Certificate Store by
   * default and so does nearly everything else.
   *
   * ⚠⚠ **The OS store is a TLS root program.** Those CAs were audited to vouch
   * for web servers; Adobe's AATL exists because vouching for a DOCUMENT
   * signature is a different undertaking. So the verdict carries WHICH source
   * vouched (`CryptoFindings.trustedVia`) and the panel says so — the setting
   * is on by default, and the difference is reported rather than hidden.
   *
   * ⚠ A firm that only accepts certificates it has vetted turns this off and
   * gets the previous behaviour exactly.
   */
  trustSystemRoots: z.boolean().catch(true).default(true),
  /**
   * DocuSign's integration key (client ID) — `spec_hard.md` §H6b.2.
   *
   * ## ⚠⚠ THIS IS NOT A SECRET, AND SAYING SO MATTERS
   *
   * In an Authorization Code + PKCE flow the client ID is **public by design**:
   * it ships inside every desktop binary and anyone can read it out. PKCE is
   * what replaces the secret a desktop app cannot keep. So it belongs in
   * settings, where the user can see and change it — and ⚠ **moving it to the
   * keychain would be security theatre that makes it harder to configure.**
   *
   * ⚠⚠ The REFRESH TOKEN is the opposite and must never come here: it is a
   * bearer credential that can send envelopes, and this file is deliberately
   * copyable between machines (`MySignatures` puts pictures in it).
   *
   * ⚠ Empty means no DocuSign account can be connected. The owner obtains this
   * from a DocuSign developer account; nothing in the app can generate one.
   */
  docusignIntegrationKey: z.string().catch("").default(""),
  /**
   * Talk to DocuSign's PRODUCTION environment rather than the demo one.
   *
   * ⚠⚠⚠ **DEMO BY DEFAULT, AND THIS IS THE SAFE DIRECTION.** Production sends
   * real email to real clients; demo does not. A default of `true` would make
   * the first experimental send a letter to somebody's customer, and both
   * report success. Turning it on is a deliberate act.
   */
  docusignProduction: z.boolean().catch(false).default(false),
  /**
   * A timestamp authority (RFC 3161) to ask for the signing time — `spec_hard.md`
   * §H6.3 Phase 4. ⚠ Empty means none, which is the default.
   *
   * ⚠ This line USED to say "revocation and LTV are not built"; both shipped on
   * 2026-09-09, revocation over OCSP and then over a CRL. It is corrected here
   * rather than deleted because the claim was load-bearing — it is why this
   * setting exists on its own instead of inside a revocation block.
   *
   * ## ⚠⚠ WHAT IT CHANGES, IN ADOBE'S OWN WORDS
   *
   * Without one, Acrobat tells every recipient *"Signing time is from the clock
   * on the signer's computer"* — the date is a claim by the person who benefits
   * from it. With one, a third party signs the time.
   * ▶ Measured 2026-09-09 against Acrobat: `dateTrusted` goes **false → true**.
   *
   * ⚠⚠ **A PREFERENCE, so `.catch` and not `survivors`** — this is a setting a
   * user typed, not authored content, and a corrupt value should fall back to
   * "no timestamp" rather than take the settings file down with it.
   *
   * ⚠ Falling back to empty means falling back to signing WITHOUT a timestamp,
   * which is a real behaviour change and not a silent one: the panel shows what
   * is configured, and a signing run whose configured TSA fails REFUSES rather
   * than quietly producing an untimestamped signature.
   */
  timestampUrl: z.string().catch("").default(""),
  /** Optional stateless CORS relay base URL for web OCSP/CRL/AIA/TSA requests. */
  pkiRelayUrl: z.string().catch("").default(""),
  /** Default appearance of a NEW unlinked flag — written by Flag Properties ▸
   *  Set as Default (Feature_list.md §1610-1612, which is explicit that this
   *  applies to unlinked flags only; a linked flag takes its colour from the
   *  markup's tool defaults like any other markup). */
  flagDefaults: z
    .object({
      color: z.string().catch("#e53935"),
      bold: z.boolean().catch(false),
      italic: z.boolean().catch(false),
    })
    .catch({ color: "#e53935", bold: false, italic: false })
    .default({ color: "#e53935", bold: false, italic: false }),
  /** Free-form values behind the non-counting dynamic-stamp tokens. `rev` is the
   *  current revision string ({rev}) — typed once per issue and stamped across a
   *  set, so it lives here rather than being re-entered per stamp. */
  stampVars: z
    .object({
      rev: z.string().catch(""),
    })
    .catch({ rev: "" })
    .default({ rev: "" }),
  /** Saved automation scripts / recorded macros (§39) and hot folder configs (§55.0). */
  savedMacros: survivors(SavedMacroSchema).catch([]).default([]),
  hotFolders: survivors(SavedHotFolderSchema).catch([]).default([]),
  /** Saved Compare, Overlay, and Slip-Sheet batch automation presets. */
  batchPresets: survivors(BatchPresetSchema).catch([]).default([]),
  /** Non-secret cloud storage & CDE connector profiles (`cloud:` URIs). */
  cloudConnections: survivors(CloudConnectionSchema).catch([]).default([]),
  /** Custom or overridden Parametric Takeoff Assemblies + unit cost library. */
  takeoffAssemblies: survivors(TakeoffAssemblySchema).catch([]).default([]),
});
export type CustomScalePreset = z.infer<typeof UserSettingsObject>["scalePresets"]["custom"][number];
export type MarkupCustomColumn = z.infer<typeof UserSettingsObject>["markupCustomColumns"][number];
export type SignatureAppearanceTemplate = z.infer<typeof UserSettingsObject>["signatureAppearances"][number];
export const UserSettingsSchema = UserSettingsObject.default({});
export type UserSettings = z.infer<typeof UserSettingsObject>;

/** Fully-populated defaults (produced by parsing an empty object). */
export const DEFAULT_SETTINGS: UserSettings = UserSettingsObject.parse({});

/** One value the schema replaced: it was present in the file and did not survive. */
export interface ReplacedField {
  /** Dotted path from the root of the settings file, e.g. `behavior.spellUserWords`. */
  path: string;
  was: unknown;
  now: unknown;
}

/**
 * Paths PRESENT in `raw` whose parsed value differs — i.e. the schema replaced them.
 *
 * ## ⚠⚠⚠ WHY A DIFF AND NOT INSTRUMENTED `.catch` SITES
 *
 * `spec.md:149` requires *"strip that key, **log a warning**, and apply the system
 * default"*. This file implements strip-and-default across **180 `.catch` sites**
 * and has never implemented the warning — so a replacement is invisible, and
 * `App.tsx`'s autosave then writes the degraded value back over the user's file.
 *
 * zod 3.25 does support `.catch(fn)`, so instrumenting each site is possible. It
 * was rejected: 180 hand-edits to the one file governing every user's stored
 * state, each needing a path string that is silently wrong when mistyped, to
 * obtain something obtainable for free.
 *
 * ▶ Comparing the input against the output needs **no schema change at all**,
 * reports the path from the ROOT (a `.catch` site only knows its own subtree),
 * and covers any `.catch` added later without anyone remembering to instrument
 * it.
 *
 * ⚠ Only paths PRESENT in the input are walked, so `.default()` filling an absent
 * key is correctly not a replacement. Measured 2026-09-07: a clean realistic file
 * and a full `DEFAULT_SETTINGS` round-trip both report `[]` — the harshest
 * over-report tests available — while one bad word names
 * `behavior.spellUserWords` and a malformed `signature` names all three
 * casualties.
 *
 * ⚠ It reports a REPLACEMENT, not a diagnosis. A value the schema legitimately
 * normalises would also appear; none currently does, and the tests pin that.
 */
export function replacedFields(raw: unknown, parsed: unknown, path = "", out: ReplacedField[] = []): ReplacedField[] {
  if (raw === null || typeof raw !== "object") {
    if (JSON.stringify(raw) !== JSON.stringify(parsed)) out.push({ path, was: raw, now: parsed });
    return out;
  }
  if (Array.isArray(raw)) {
    if (!Array.isArray(parsed) || parsed.length !== raw.length) {
      out.push({ path, was: `array[${raw.length}]`, now: Array.isArray(parsed) ? `array[${parsed.length}]` : typeof parsed });
      return out;
    }
    raw.forEach((v, i) => replacedFields(v, (parsed as unknown[])[i], `${path}[${i}]`, out));
    return out;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    out.push({ path, was: "object", now: parsed === null ? "null" : typeof parsed });
    return out;
  }
  for (const k of Object.keys(raw as Record<string, unknown>)) {
    replacedFields(
      (raw as Record<string, unknown>)[k],
      (parsed as Record<string, unknown>)[k],
      path ? `${path}.${k}` : k,
      out,
    );
  }
  return out;
}

/**
 * Parse, and say what did not survive.
 *
 * ⚠⚠ **A caller that ignores `replaced` is choosing the old behaviour.** The boot
 * path in `App.tsx` must not: an unnoticed replacement there is written back over
 * the user's file 800 ms later, which turns a one-session degradation into
 * permanent loss.
 *
 * ⚠ `parseSettings` below is deliberately UNCHANGED and still returns bare
 * `UserSettings`. `profilesStore` has two callers with different needs — a
 * snapshot of live settings that should never degrade, and applying an old
 * profile where degradation is expected and must not block — and neither is a
 * boot load. Changing the shared signature to fix the boot path would have made
 * both of them decide something they have no stake in.
 */
export function parseSettingsChecked(raw: unknown): { settings: UserSettings; replaced: ReplacedField[] } {
  const input = raw ?? {};
  const result = UserSettingsObject.safeParse(input);
  const settings = result.success ? result.data : DEFAULT_SETTINGS;
  return { settings, replaced: replacedFields(input, settings) };
}

/** Validate/normalize an arbitrary parsed JSON value into UserSettings. */
export function parseSettings(raw: unknown): UserSettings {
  return parseSettingsChecked(raw).settings;
}

/** Effective style for a drawing tool = global defaults + per-tool override.
 *  Measurement tools share the `measure` override; tools without one (poly, pen,
 *  …) fall back to global. */
export function resolveToolStyle(settings: UserSettings, tool: string): StyleDefaults {
  const overrides = settings.toolDefaults as unknown as Record<
    string,
    Partial<StyleDefaults> | undefined
  >;
  const key = MEASURE_TOOL_IDS.has(tool) ? "measure" : tool;
  return { ...settings.toolDefaults.global, ...(overrides[key] ?? {}) };
}

/**
 * The `settings.toolDefaults` slot a tool's style override is WRITTEN to — the
 * write-side counterpart of {@link resolveToolStyle}'s read.
 *
 * ## ⚠⚠ MOVED HERE 2026-09-20 FROM `PropertiesBar.tsx`, WHERE IT WAS THE ONLY COPY
 *
 * It is the same rule `resolveToolStyle` reads, in the same file, and it lived
 * in a component. The Palettes panel needs it to set the armed tool's colour
 * when nothing is selected, and CLAUDE.md's rule is explicit: *"when a rule is
 * duplicated, count the copies before fixing one"* — three instances in one day,
 * each found only when the last copy broke something. A second hand-rolled
 * `toolSlot` in a panel would be the fourth.
 *
 * ⚠ **The asymmetry with `resolveToolStyle` is real and deliberate, not drift.**
 * The reader falls back to `global` for any tool with no override; the WRITER
 * must name a slot that exists, so a tool outside the five named ones writes to
 * `global`. Reading `overrides[key] ?? {}` and writing `global` are the same
 * policy seen from two ends.
 */
export function toolSlot(tool: string): "measure" | "line" | "rectangle" | "ellipse" | "arrow" | "global" {
  if (MEASURE_TOOL_IDS.has(tool)) return "measure";
  if (tool === "line" || tool === "rectangle" || tool === "ellipse" || tool === "arrow") return tool;
  return "global";
}
