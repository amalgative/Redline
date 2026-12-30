import type { ViewportState } from "../engine/viewport/ViewportTransform";
import type { CollabHandoffTarget } from "../engine/interop/collabHandoff";

/**
 * Minimal typed pub/sub — the seed of the "central conductor" (spec §61).
 * Decouples subsystems (engine, panels, future Rust event bridge) without
 * direct imports. Grows into the schema-validated command dispatcher later.
 */
type Handler<T> = (payload: T) => void;

export class EventBus<Events extends Record<string, unknown>> {
  private readonly map = new Map<keyof Events, Set<Handler<unknown>>>();

  on<K extends keyof Events>(type: K, handler: Handler<Events[K]>): () => void {
    let set = this.map.get(type);
    if (!set) {
      set = new Set();
      this.map.set(type, set);
    }
    set.add(handler as Handler<unknown>);
    return () => {
      this.map.get(type)?.delete(handler as Handler<unknown>);
    };
  }

  emit<K extends keyof Events>(type: K, payload: Events[K]): void {
    this.map.get(type)?.forEach((h) => (h as Handler<Events[K]>)(payload));
  }
}

/** App-wide event map. Extend as subsystems land.
 *  (A `type` alias, not `interface` — needed to satisfy the Record constraint.) */
export type ViewCommand = "fit" | "fitWidth" | "actualSize" | "zoomIn" | "zoomOut";

export type AppEvents = {
  "document:opened": { path: string; pageCount: number };
  /** Open a document the app itself produced (Overlay Pages, and anything else
   *  that builds bytes rather than reading a file). ⚠ Untitled on purpose — the
   *  result is a NEW document, and Save must ask where to put it rather than
   *  overwrite whatever it was derived from. */
  "document:openBytes": {
    name: string;
    bytes: ArrayBuffer;
    /** The new document's id once it is open, or null if the open failed — for a caller
     *  that must bind something to it (a Huddle binds the document's room). */
    onOpened?: (docId: string | null) => void;
  };
  "viewport:changed": ViewportState;
  /**
   * §509/§511 — a pane announcing where it is looking, for the other panes to
   * follow. ⚠ Carries the pane's OWN id so a follower can ignore its own echo,
   * and the sheet/surface sizes because "the same place" is a fraction of the
   * sheet, not a pixel offset (`engine/viewport/viewSync.ts`).
   */
  "viewsync:leader": {
    paneId: string;
    docId: string;
    page: number;
    viewport: ViewportState;
    sheet: { width: number; height: number };
    surface: { width: number; height: number };
  };
  /** Synchronized ghost crosshair across split revision panes. */
  "viewsync:cursor":
    | { paneId: string; docId: string; page: number; fx: number; fy: number }
    | { paneId: string; clear: true };
  /** Menu/chrome-driven viewport commands (Viewport owns the transform math). */
  "view:command": ViewCommand;
  /** Set an absolute zoom level on the active viewport (anchored at center). */
  "view:setZoom": number;
  /** Cursor position in canonical space (PDF points), or null when off-page. */
  "cursor:moved": { x: number; y: number } | null;
  /** Theme changed — viewports repaint (selection color, etc.). */
  "theme:changed": void;
  /** Dock layout changed (panel added/removed/moved) — chrome inside the dock
   *  (e.g. the activity bar) re-reads panel-open state. */
  "layout:changed": void;
  /** Open the update panel (status-bar indicator, Help ▸ Check for Updates…). */
  "updater:open": void;
  /** Open the searchable Command Palette (Ctrl/Cmd+K or Ctrl/Cmd+Shift+P). */
  "commandPalette:open": void;
  /** Focus (and optionally open the inline editor for) a form field from the contextual bar. */
  "forms:focusField": { docId: string; fieldId: string; openEditor: boolean };
  /** Close any active inline form field editor. */
  "forms:closeEditor": void;
  /** Activate an open document viewport tab by id. */
  "document:focus": { docId: string };
  /** A doc's page rasters are stale (e.g. a PDF layer/OCG was toggled) —
   *  viewports of that doc drop their cache and re-render the current page. */
  "raster:invalidated": { docId: string };
  /** A doc's page MODEL changed (reorder / insert / delete / rotate) — viewports
   *  + the Pages panel drop their per-logical-index raster/thumbnail caches and
   *  re-render, since a logical page now resolves to a different source/rotation. */
  "pages:changed": { docId: string };
  /** A doc's BOOKMARK OUTLINE changed. ⚠ `rt.outline` lives on the imperative
   *  `docRegistry`, not in a store, so nothing re-renders on its own: the
   *  Bookmarks panel only refreshed when IT made the edit. A `bookmark.create`
   *  from the conductor — the AI, the MCP bridge, an Action Wizard macro — wrote
   *  a real bookmark and left the panel reading "No bookmarks in this document".
   *  Measured. Anything that edits the outline emits this. */
  "bookmarks:changed": { docId: string };
  /** A doc's PDF BYTES were replaced in memory — properties written, an
   *  attachment added or removed, form fields filled or added, a flatten or an
   *  unflatten. ⚠ Same shape as `bookmarks:changed`: `rt.pdfBytes` lives on the
   *  imperative `docRegistry`, so File Properties / File Attachments / Forms /
   *  Layers re-rendered only when THEY made the write, and the same action
   *  dispatched from the conductor left them showing the old document. Measured.
   *  ⚠ Distinct from `pages:changed`, which means the RASTERS are stale and also
   *  fires on reorder/rotate/crop, where the bytes are untouched. Emitted by
   *  `replaceDocumentBytes` alone. */
  "document:bytesChanged": { docId: string };
  /** A document's `.amed` VERSION HISTORY changed — a commit or a tag was
   *  written. ⚠ Same family as `bookmarks:changed` and `document:bytesChanged`,
   *  and the fourth instance found: the Version Control panel loads its list
   *  once and refreshed only when IT committed, so `version.commit` from the
   *  conductor wrote a real commit and left the panel reading "No versions yet".
   *  Measured. Keyed by `.amed` PATH, not docId — the history belongs to the
   *  file, and two documents can share one. Emitted by the store wrapper in
   *  `version/amedStore.ts`, so no caller can forget it. */
  "version:changed": { amedPath: string };
  /** The Pages panel asked to insert pages from another PDF (combine). App owns
   *  the file dialog + aux-source load, then dispatches page.insertExternal. */
  "pages:insertExternalRequest": { docId: string; at: number };
  /** External PDFs / images / convertible files dropped directly onto the Pages
   *  panel — App normalises them into PDF chunks and inserts at `at`. */
  "pages:insertDroppedFiles": {
    docId: string;
    at: number;
    entries: { name: string; bytes: Uint8Array }[];
  };
  /** Set Scale tool measured a known distance — open the calibration dialog.
   *  `points` are canonical PDF points; their distance is the page-point length.
   *  `regionRect` (canonical) present → calibrating a per-region Viewport. */
  "calibrate:request": {
    docId: string;
    page: number;
    points: [{ x: number; y: number }, { x: number; y: number }];
    regionRect?: { minX: number; minY: number; maxX: number; maxY: number };
  };
  /**
   * §43.1.6 — the Measurements panel asked for a page's or a Viewport's DEFAULT
   * origin: the lower-left corner of that rect as the sheet is DISPLAYED.
   *
   * ⚠⚠ **The Viewport answers it, not the panel, and that is the point.** "Lower
   * left" is a fact about the sheet's ROTATION, and the page box carrying
   * `rotate` / `sourceWidth` / `sourceHeight` lives in the layout the Viewport
   * builds. A panel that reached for the raw page size would compute the corner
   * from a sheet nobody is looking at on every rotated page, and the arithmetic
   * downstream would stay self-consistent while it did. Same reason
   * `calibrate:request` is answered elsewhere: one place decides, so the saved
   * file cannot disagree with the screen.
   *
   * ⚠ `regionId` absent → the PAGE's origin. Present → that Viewport's, computed
   * from ITS OWN rect (§43.1.1: inside a region the page's origin is not a
   * fallback, so neither is the page's corner).
   */
  "origin:setDefault": { docId: string; page: number; regionId?: string };
  /** §43.1.6 — remove an origin. Undoable, via the same `SetOriginCommand` that set it. */
  "origin:clear": { docId: string; page: number; regionId?: string };
  /** Label-region tool dragged a rectangle — the app creates page labels from the
   *  text inside `rect` (canonical bounds) on the pending page range. */
  "pageLabels:regionPicked": {
    docId: string;
    page: number;
    rect: { minX: number; minY: number; maxX: number; maxY: number };
  };
  /** Ctrl/Cmd+F (or the Search launcher) — put the caret in the Search panel's
   *  query field. The panel itself owns the field, so the app only asks. */
  "search:focus": void;
  /**
   * Open the Search panel because a request is waiting for it.
   *
   * ⚠ **Payloadless on purpose: the request rides in `searchStore`, never here.**
   * The panel is usually not mounted when a request is made — right-click ▸
   * Search (§1344) is what opens it — and an event fired at nobody is lost,
   * whereas `requestRun`'s token survives the mount. Two senders now (the
   * Viewport's right-click and the `search.run` action) and one meaning: open
   * the dock panel, the store already holds what to run.
   */
  "search:run": void;
  /**
   * Sign the ACTIVE document with a digital ID — `spec_hard.md` §H6.3 Phase 3.
   *
   * ## ⚠⚠⚠ WHY THIS IS AN EVENT AND NOT A PANEL CALLING RUST DIRECTLY
   *
   * **What gets signed must be what would be EXPORTED**, markups included —
   * signing `rt.pdfBytes` would silently leave a user's redlines out of the very
   * thing they just put their name to. The bake is `exportOptionsFor` +
   * `exportAnnotatedPdf`, and `App.tsx` is where those options are assembled.
   * Rebuilding them in the Signatures panel would be a second copy of the one
   * decision that decides what a signature covers, free to drift from the first.
   *
   * ▶ Same shape as `search:run` above: the caller says WHAT, the owner of the
   * machinery does it.
   *
   * ⚠ The passphrase rides in this payload and goes straight to Rust. It is not
   * stored, not echoed, and the panel clears its field before emitting.
   */
  /**
   * Add a document TIMESTAMP to the active document — no identity involved.
   *
   * ⚠ Same shape and the same reason as `sign:document`: what gets timestamped
   * must be what would be EXPORTED, and the bake lives in `App.tsx`.
   */
  "timestamp:document": { outputPath: string; timestampUrl: string };
  /**
   * Gather validation material for every signature and write it in, then
   * timestamp the result — §H6.3 Phase 4.
   *
   * ⚠ Same shape and reason as `sign:document`: what gets the material must be
   * what would be EXPORTED, and the bake lives in `App.tsx`.
   */
  "ltv:document": { outputPath: string; timestampUrl: string };
  /**
   * Open the DocuSign send dialog for the active document — §H6b.
   *
   * ⚠⚠ **A REQUEST TO OPEN A DIALOG, NOT A REQUEST TO SEND.** Nothing leaves
   * the machine until a person has read the confirmation naming the file, the
   * recipients and the destination. An event that sent would be an event an
   * injected instruction could reach, which is why this feature has no
   * conductor action at all.
   */
  "docusign:open": Record<string, never>;
  "sign:document": {
    /** Where the signed file goes. ⚠ A NEW file — the open document is never
     *  replaced, because every save path here would destroy the signature. */
    outputPath: string;
    /** Which digital ID, from `idList()`. */
    id: string;
    passphrase: string;
    name: string;
    reason: string;
    location: string;
    /** An RFC 3161 timestamp authority, or `""`. ⚠ A configured one that fails
     *  fails the signing rather than degrading to an untimestamped signature. */
    timestampUrl: string;
    /** `""` to sign, or a `DocMdpLevel` to CERTIFY at that level. ⚠ Only one
     *  certification is allowed per document, and it is refused by name. */
    certify: string;
    /** Existing unsigned `/FT /Sig` field name to sign into, if any. */
    targetField?: string;
    /** Visible appearance settings & optional raster graphic. */
    appearance?: import("./commands").SignAppearancePayload;
    /** Open the newly written signed PDF automatically (default true). */
    openAfter?: boolean;
    /** Optional signing-request envelope context so completion records `signedSha256`. */
    sigReqContext?: {
      reqId: string;
      signerId?: string;
      server?: string;
      signerEmail?: string;
      recordJobId?: string;
      recordWorkspace?: string;
    };
    /** Callback invoked once signing completes or fails, keeping the dialog able to surface errors. */
    onDone?: (error: string | null) => void;
  };
  /** Open the Sign Document dialog (optionally targeting an unsigned field or freshly dragged box). */
  "sign:open": {
    targetField?: string;
    placement?: { page: number; rect: [number, number, number, number]; visualSize?: { w: number; h: number } };
    certify?: boolean;
    sigReqContext?: {
      reqId: string;
      signerId?: string;
      server?: string;
      signerEmail?: string;
      recordJobId?: string;
      recordWorkspace?: string;
    };
  };
  /** Open the Manage Digital IDs / Trusted Certificates / Appearances modal. */
  "digitalIds:manage": Record<string, never>;
  /** Emitted after Digital IDs or trusted certificates are modified in Manage IDs. */
  "digitalIds:changed": Record<string, never>;
  /** Emitted after a document is signed or timestamped so panels/banners refresh. */
  "signatures:changed": { docId: string };
  /**
   * Open a dock panel by id — the generalisation of `search:run`'s "open the
   * dock, the store already holds what to run".
   *
   * ⚠ **A panel is the one thing a panel or the Viewport cannot open for
   * itself**: `togglePanel` lives on the shell context, and the canvas is not
   * inside it. Right-click ▸ Properties is the first sender; any menu item that
   * needs to *show* something rather than change it belongs here.
   * ⚠ Typed as a plain string rather than `PanelId` on purpose — `bus.ts` is the
   * transport and importing the shell's union would tie the IPC layer to the
   * React shell. App.tsx validates the id against the panels it actually has,
   * because an unknown id must be a no-op, not a crash.
   */
  "panel:open": { id: string };
  /**
   * §179 — start Apply Redactions from outside the Redaction panel.
   *
   * ⚠⚠ **This ASKS; it does not apply.** The panel answers by revealing its own
   * confirmation, so the one destructive path and the one confirmation stay in
   * one place. A Menu Bar item that applied directly would be a second
   * implementation of the most dangerous action in the app, and the two would
   * eventually disagree about what they were going to do to the file.
   */
  "redaction:apply": void;
  /** Visual Search's region picker dragged a rectangle around a symbol
   *  (Feature_list §1376). The panel uses it as the match template. */
  "search:visualRegion": {
    docId: string;
    page: number;
    rect: { minX: number; minY: number; maxX: number; maxY: number };
  };
  /** Snapshot-region tool dragged a rectangle — the app stores it as an unlinked
   *  flag's Snapshot View action target (Feature_list.md §1635, "Get Rectangle"). */
  "flags:snapshotPicked": {
    docId: string;
    page: number;
    rect: { minX: number; minY: number; maxX: number; maxY: number };
  };
  /** Hyperlink tool dragged a rectangle — the app creates a clickable link area
   *  there (Feature_list §1736). */
  "links:areaPicked": {
    docId: string;
    page: number;
    rect: { minX: number; minY: number; maxX: number; maxY: number };
  };
  /** A cutout was drawn on an Area measurement (§645, §647). Carries geometry
   *  only — the app validates, applies and reports. */
  "cutout:picked": {
    docId: string;
    markupId: string;
    ring?: { x: number; y: number }[];
    ellipse?: { cx: number; cy: number; rx: number; ry: number };
  };
  /** Dynamic Fill tool clicked a point — the app floods from there and turns
   *  the traced boundary into an Area measurement (§649). A POINT, not a rect:
   *  the boundary comes from the drawing, which is the whole feature. */
  /** §1742 — a matchline was drawn. Endpoint ORDER is meaningful (start-to-start). */
  "stitch:matchlinePicked": {
    docId: string;
    page: number;
    a: { x: number; y: number };
    b: { x: number; y: number };
  };
  /** §1742 — a stitching region was dragged. */
  "stitch:regionPicked": {
    docId: string;
    page: number;
    rect: { minX: number; minY: number; maxX: number; maxY: number };
  };
  /** §171 — a registration point was clicked. Six of these (three per sheet)
   *  define the affine that aligns one sheet onto the other. */
  "registration:pointPicked": {
    docId: string;
    page: number;
    point: { x: number; y: number };
  };
  /** §141 / §1814 — place a legend markup on the current sheet, centred and selected. */
  "legend:place": {
    scope: "page" | "document" | "toolset";
    /** §1814 — a tool-set legend's snapshot: the subjects its tools tag, and its name. */
    toolSubjects?: string[];
    toolSetName?: string;
  };
  /** §141 — open the settings of one placed legend. */
  "legend:edit": { docId: string; id: string };
  "fill:pointPicked": {
    docId: string;
    page: number;
    point: { x: number; y: number };
  };
  /** Space tool dragged a rectangle — the app defines a room/zone there. */
  "spaces:areaPicked": {
    docId: string;
    page: number;
    /** Present for the rectangle tool. */
    rect?: { minX: number; minY: number; maxX: number; maxY: number };
    /** Present for the polygon tool — an L-shaped room. */
    points?: { x: number; y: number }[];
  };
  /** Crop Pages tool dragged a rectangle — it becomes the page's visible area. */
  /**
   * A dragged rect that becomes a form field (§587-599).
   *
   * ⚠ It does NOT carry the field type — an older comment here claimed it did.
   * The type is whatever `armFieldPlacement` was last called with, and it is
   * held in `engine/forms/fieldPlacement.ts` precisely so that TWO panels can
   * offer placement without both writing a field for one drag.
   */
  "forms:fieldPicked": {
    docId: string;
    page: number;
    rect: { minX: number; minY: number; maxX: number; maxY: number };
  };
  /**
   * The outcome of a placement — success carries the generated name, failure
   * carries the engine's own sentence.
   *
   * ⚠ A bus event rather than a callback passed to `armFieldPlacement`: the arm
   * is module state that outlives a render, and a captured callback would go
   * stale against the panel that set it.
   */
  "forms:fieldPlaced": {
    docId: string;
    page: number;
    type: string;
    /** Present on success. Generated names are made unique, so it can differ. */
    name?: string;
    /** Present on failure — the §H6 refusal reaches the panel through this. */
    error?: string;
  };
  "pages:cropPicked": {
    docId: string;
    page: number;
    rect: { minX: number; minY: number; maxX: number; maxY: number };
  };
  /** User dragged a title-block rectangle for Save a Tagged Copy Phase 3. */
  "a11y:titleBlockPicked": {
    docId: string;
    page: number;
    rect: { minX: number; minY: number; maxX: number; maxY: number };
  };
  /** User dragged a schedule table region for Schedule Extractor. */
  "schedule:regionPicked": {
    docId: string;
    page: number;
    rect: { minX: number; minY: number; maxX: number; maxY: number };
  };
  /** User dragged a high-DPI region crop for the AI Assistant. */
  "ai:regionPicked": {
    docId: string;
    page: number;
    rect: { minX: number; minY: number; maxX: number; maxY: number };
  };
  /**
   * Erase Content (`Feature_list.md:340`) — a region was dragged; take the text,
   * vectors and images under it out of the page.
   *
   * ⚠⚠ The only picked-region event that REWRITES THE DOCUMENT'S BYTES. Its
   * handler keeps the previous ones so Edit ▸ Undo Erase Content can put them
   * back; see `engine/edit/eraseRun.ts`.
   */
  "edit:erasePicked": {
    docId: string;
    page: number;
    rect: { minX: number; minY: number; maxX: number; maxY: number };
  };
  /** §45.1 — the Edit Text tool clicked here (canonical page space). */
  "edit:textPicked": {
    docId: string;
    page: number;
    point: { x: number; y: number };
  };
  /** §45.2 — the Edit Paragraph tool clicked here (canonical page space); `shift` adds or removes the line. */
  "edit:paragraphPicked": {
    docId: string;
    page: number;
    point: { x: number; y: number };
    shift: boolean;
  };
  /** Prompt user to pick an image file and embed it on the current page. */
  "edit:insertImage": {
    docId: string;
    page: number;
  };
  /** Prompt user to pick a replacement image for the currently selected embedded image. */
  "edit:replaceImage": {
    docId: string;
    page: number;
  };
  /** Click-to-place point picked on sheet for Insert Text Block dialog (canonical Y-up page space). */
  "edit:insertTextPicked": {
    docId: string;
    page: number;
    point: { x: number; y: number };
  };
  /** Triggered by the on-canvas Visual Auto-Count review bar to commit checked hits. */
  "search:applyAutoCount": undefined;
  /** Scroll to and temporarily highlight a chat message in Huddles or Plan Room. */
  "collab:highlightMessage": {
    roomKind: "huddle" | "planroom";
    messageId: string;
  };
  /**
   * Navigate the view within `page` — flag actions and search-hit jumps.
   *
   * `fit` zooms so `rect` fills the pane (Snapshot View); `center` keeps the
   * current zoom and pans to `rect` (search hits — stepping through hits
   * shouldn't keep re-zooming); the remaining modes are the page-level zoom
   * settings of a flag's Jump to Page action (§1625) and ignore `rect`.
   *
   * The viewport QUEUES this until the target page's raster is up, so a caller
   * may set the page and emit in the same tick.
   */
  "view:revealRect": {
    docId: string;
    page: number;
    rect?: { minX: number; minY: number; maxX: number; maxY: number };
    mode: "fit" | "center" | "fitPage" | "fitWidth" | "actualSize" | "inherit";
  };
  /** User manually panned or zoomed in the viewport (breaks Huddle follow mode). */
  "viewport:userGesture": {
    docId: string;
    kind: "pan" | "zoom";
  };
  /** Follow mode: mirror the Huddle presenter's page + viewport without treating it as a user gesture. */
  "viewport:applyPresenter": {
    docId: string;
    page: number;
    zoom?: number;
    x?: number;
    y?: number;
    fit?: "page" | "width" | "custom";
  };
  /** Open the Keyboard Shortcuts Reference modal dialog. */
  "ui:openShortcuts": void;
  /** Open the Role-Based Interactive Onboarding Tour modal. */
  "onboarding:open": void;
  /** Open the Offline Sync Queue conflict-preview modal. */
  "offlineQueue:open": void;
  /** Open the Quick Sheet-Number / Label Jump bar. */
  "sheetJump:open": void;
  /** Route a Draft/web URL handoff directly into Collaboration (Plan Room / Huddle). */
  "collab:handoff": CollabHandoffTarget;
  /** Open the Send-to-Sequence task/punch dialog prefilled with item context. */
  "sequence:sendOpen": {
    title: string;
    notes?: string;
    markupId?: string;
    page?: number;
  };
  /** Focus and select a specific 3D Issue Pin inside the 3D Model panel. */
  "model3d:focusPin": {
    pinId: string;
    isolate?: boolean;
  };
  /** Focus and highlight a specific 3D BIM element/node (and optional viewpoint) in the 3D Model panel. */
  "model3d:focusElement": {
    elementId: string;
    viewpointId?: string;
    isolate?: boolean;
  };
  /** Notify 2D Spaces panel when a 3D BIM room/space node is selected or requested. */
  "model3d:roomSelected": {
    roomName: string;
    roomId?: string;
    docId?: string;
  };
  /** Synchronize a clicked 2D sheet coordinate to the 3D BIM camera & storey cut plane. */
  "model3d:syncFrom2D": {
    xPt: number;
    yPt: number;
    pageW: number;
    pageH: number;
    sheetLabel?: string;
    spaceName?: string;
    storeyName?: string;
  };
  /** Open the multi-signer Request Signatures workflow dialog. */
  "sigreq:open": {
    reqId?: string;
    signerEmail?: string;
    signerToken?: string;
    server?: string;
    code?: string;
    fileId?: string;
    recordJobId?: string;
    recordWorkspace?: string;
  };
  /** Push a live 4D ScheduleStatusDocument (e.g. from Sequence Punch sync) into the 3D Model panel. */
  "model3d:apply4dSchedule": {
    doc: import("../engine/interop/draftBimInterop").ScheduleStatusDocument;
    sourceLabel: string;
  };
  /** Open the Submittal Package / O&M Turnover Binder dialog. */
  "submittal:open": { mode?: "submittal" | "om-turnover" } | void;
  /** Open the Automated Draft Revision Round-Trip dialog. */
  "draft:revisionRoundTrip": { bytes?: Uint8Array; name?: string } | void;
  /** Open the Title-Block Auto-OCR Sheet Naming Wizard dialog. */
  "titleblockWizard:open": void;
};

export const bus = new EventBus<AppEvents>();
