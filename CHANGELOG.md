# Changelog — Amalgative Redline

Written for **testers**, not for developers: what changed for you, not which
module moved. `Removed` is never skipped — it is what justifies a major bump.

Versions are `X.Y.Z` with a channel suffix: **B**eta, **RC**, **R**elease.
`0.7.1 B` is a beta of 0.7.1 — every new beta is the next number, so an installed
copy is always offered it. (`0.7.0 B1`, the first, kept its build number.)

## Unreleased

### Added

### Changed

### Fixed

### Removed

---

## 0.9.51 R — 2026-12-31
### Added

- **Menu-Bar Notification Center & Inline Quick-Reply**: Moved top-of-window import notices and signature status alerts into a dedicated menu-bar notification bell and floating popover so zero vertical canvas height is lost. Plan Room chat, Huddle chat, and AI Assistant notifications include an inline Quick-Reply box and `Reply` button directly inside the popover.
- **Instant 5D/6D Auto-Pricing on Auto-Takeoff**: Auto-takeoff pipelines now automatically bind generated finish, partition, cladding, plumbing, and electrical markups to built-in commercial 5D/6D assemblies so live Direct Cost, `$/SF`, and embodied carbon (`tCO2e`) populate immediately.
- **Full-Set Batch Auto-Takeoff & Double-Line Partitions/Cutouts**: Added multi-sheet batch takeoff planning across full bid sets (automatically skipping cover, general notes, and schedule-only sheets), parallel double-line partition wall framing with wall-type tag matching, and automatic interior room column/chase cutouts.
- **Multi-Trade Auto-Takeoff (Elevations/Siding, Electrical & Plumbing Slope)**: Unlocked `A-2xx` Exterior Elevations for siding and masonry veneer takeoff with automatic window/door cutouts and perimeter flashing linear footage; added Electrical & Fire-Alarm device counts and conduit home-runs with wire-tick conductor multipliers (`3#12` → `4×` wire LF); and added Plumbing domestic vs. gravity DWV slope takeoff with automatic vertical fixture stub-out risers.
- **On-Canvas Slip-Sheet Visual Diff & Click-to-Re-Snap**: Slip-sheet revision matching now paints revised CAD wall geometry as an emerald dashed overlay and clickable amber drift badges directly on the viewport so estimators can re-snap shifted takeoffs in one click.
- **Estimating Bench v2**: Added a full-screen Estimating & Bid-Leveling Bench modal featuring live Overhead & Profit, Contingency, and Retainage sliders, an inline Unit-Rate (`$/unit`) editor with 1-click Reset Default Rates, a Goal-Seek Target Bid Solver (`Solve OH&P %` or value-engineering gap), 1-click `Promote Winners to SOV`, and `Export Pivot CSV`.

### Changed

- **Signed Linux APT & DNF Repositories & Faster macOS Builds**: Release deployments now publish signed APT (`.deb`) and DNF (`.rpm`) package repositories alongside installers, and macOS OCR sidecar builds broaden cache restoration keys to cut Intel build times.

### Fixed

- **Estimating Bench Selector Stability**: Fixed an infinite re-render in the Estimating Bench dialog when opening a document that has not yet initialized room spaces.

### Removed

---

## 0.9.50 R — 2026-12-30
### Added

- **Competitive Leapfrog v3 + Suite 5D Integration**:
  - **Live Sequence 5D Workbook Sync & Shared Rate Book Pull**: Atomic `sheet.upsertGrid` client with automatic `-32601` fallback to `sheet.readSnapshot` / `sheet.writeCell` / `sheet.addRow`, 1-based `amalgative-redline://punch` provenance jump links, 1-click **Sync Sequence SOV** and **Sync Sequence** (Bid Leveling) push actions, and **Pull Sequence Rates** to apply shared company unit rates (reading typed `rawValue` when present) straight into Redline takeoff assemblies.
  - **Interactive Canvas Click-to-Trace (`Pick on Sheet`)**: Toggleable live canvas hover preview (glowing cyan CAD contour + calibrated measurement badge), 1-click commit to calibrated `Polylength` or `Area` markups, `Shift+Click` branching onto the selected `Polylength` run, and `Esc` to disarm.
  - **MEP Linear Network, Fitting & Riser Auto-Takeoff**: Built-in HVAC Ductwork (CSI 23), Copper Piping (CSI 22), and EMT Conduit (CSI 26) assemblies plus **MEP Fittings & Risers** analysis that detects 90° elbows, 45° bends, tees, crosses, and adjacent `UP`/`DN`/`RISER` text callouts, emitting grouped fitting `Count` markups and setting vertical `riseDrop` allowances via `setRiseDrop`.
  - **1-Click Trade Bid-Invite Package (`.zip`)**: Exports CSI-filtered `drawings-subset.pdf`, `scope-summary.md` (with optional spec excerpt and Plan Room invite URL), and a pre-keyed `subcontractor-quote-template.csv` that round-trips directly back into Subcontractor Bid Leveling.
  - **Executive Revision & Change-Order Visual Binder (PDF + `.xlsx`)**: Generates an Owner/PM-ready Addendum Impact PDF pairing 5D cost/quantity delta tables with clouded drawing region crops and clickable `/URI` deep links back into Redline, plus a companion formula-driven Change-Order `.xlsx` summary.
- **Competitive Leapfrog v4 + Closed-Loop 5D Suite**:
  - **Bidirectional Sequence Pay-App Roll-Forward & Award Pull-Back**: **Pull Pay-App** reads approved Sequence SOV rows (`rawValue`-aware) to roll completed work forward into `previousCompleted` and sync `% Complete` / `storedMaterials` onto linked markups; **Pull Awards** imports leveled subcontractor quotes and winning CSI award amounts from Sequence back into Redline.
  - **Civil Cut/Fill Earthwork & Pitched-Roof Slope Auto-Takeoff**: **Cut/Fill & Roof Slope** parses existing (`EX`/`EG`) vs. proposed (`FG`/`FF`/`TW`) spot elevations inside `Area` polygons via 12×12 sub-grid integration into Cut CY, Fill CY, and swell/shrink Haul/Import CY, and auto-applies detected roof pitch/grade callouts (`4:12`, `6:12`, `2% slope`) onto `AreaMarkup.slope` (plus built-in CSI 31 Grading and CSI 07 Pitched Roof assemblies).
  - **Room Finish & Door/Window Schedule-Driven Auto-Takeoff**: **Apply Finish Schedule** parses on-sheet Room Finish and Door/Window schedules, matches rooms to `Spaces`, deducts scheduled opening areas from wall paint/GWB height, and generates non-duplicate Floor, Ceiling, Baseboard, and Wall Finish markups.
  - **Typical-Floor & Repeating Unit-Type Multiplier Matrix**: **Detect Typical ×** auto-detects multi-storey headers (`LEVELS 4–18 TYPICAL`) and repeating unit `Spaces` (`UNIT B1 × 8`), applying editable multipliers directly into `rollupAssemblies` so Assembly BOM, AIA G702/G703 `.xlsx`, Bid Leveling, and Sequence SOV sync scale without duplicating markups on canvas.
  - **Color-Coded Estimator Takeoff Plan PDF**: **Takeoff Plan PDF** exports a field- and owner-ready PDF with color-coded takeoff overlays, non-overlapping per-sheet Quantity & Cost Legends (avoiding bottom-right title blocks), and clickable `/URI` deep links back into Redline.
- **Competitive Leapfrog v5 (6D Carbon, Structural Concrete/Steel, Set-Wide 5D, Precon Turnover & MCP Autonomy)**:
  - **5D/6D Conductor & MCP Autonomy**: Exposed `takeoff.autoTrace`, `takeoff.detectMepFittings`, `takeoff.analyzeEarthworkSlope`, `takeoff.analyzeStructural`, `takeoff.embodiedCarbon`, and `takeoff.syncSequenceBid` on `AppConductor` and granted deterministic takeoff tools to the **Takeoff Assistant** profile.
  - **6D Embodied Carbon (`kgCO2e` / `tCO2e`) & UNIFORMAT II Rollup**: Added A1–A3 cradle-to-gate GWP factors, Low-Carbon Alternate comparison, 2-tab UNIFORMAT II 6D `.xlsx` export, and Sequence `ENERGYAUDIT` `sheet.upsertGrid` sync.
  - **Structural Concrete Formwork (SFCA), Rebar Tonnage & `W`-Shape Steel Auto-Takeoff**: Parses slab thickness (`8" CONC SLAB`), ASTM `#3`–`#11` rebar grids (`#5 @ 12" EW`), and `W`-shape steel callouts (`W18x35`) into Concrete CY, Formwork SFCA, Rebar Tons, and Steel Tons.
  - **Set-Wide Multi-PDF Master 5D/6D Bid Workbook**: Rolls up takeoffs across all open discipline PDFs (skipping superseded sheets) into a 4-tab formula-driven Master AIA G702/G703 + Discipline Breakdown + UNIFORMAT II 6D Carbon `.xlsx`.
  - **1-Click Precon-to-Operations Turnover Package (`.zip`)**: Bundles annotated color-coded takeoff plans PDF, 5D SOV `.xlsx`, 6D Carbon `.xlsx`, Subcontractor Bid Leveling `.xlsx`, Turnover Brief Markdown, and locked assemblies/unit-rate JSON in one archive.
- **Competitive Leapfrog v6 (Workflow Stage UX, Native Cross-Panel 5D/6D, Draft Drift & Multi-Estimator Bid Day)**:
  - **AI Takeoff Workflow Stage Filter**: Added a compact stage filter bar (`All`, `1. Scale & QA`, `2. Auto-Takeoff`, `3. 5D/6D & BIM`, `4. Bids & Revs`) to the AI Takeoff tab so estimators focus on one stage at a time without scroll fatigue.
  - **Native Sets Panel 5D/6D Master & Atomic Sequence Upsert**: Added `Publish ▸ Export Set Master 5D/6D (.xlsx)…` directly to the Sets panel (aggregating active open & unopened Set PDFs) and upgraded `Push Set Bid to Sequence` to atomic `sheet.upsertGrid` with `amalgative-redline://` provenance links.
  - **Native Measurements & Markups List 5D/6D Inspector**: Added live **Typical Multiplier (`×`)**, **Field `% Complete`**, **6D Embodied Carbon (`kgCO2e`)**, and Structural/Earthwork readouts in `MeasurementsPanel` plus live `tCO2e` totals in the Markups List BOM header.
  - **Draft ↔ Redline `.amqty` BIM Drift Detector & 1-Click Re-Anchor**: Added synced/drifted/unlinked/orphaned reconciliation, 1-click undoable `draftLinkId` re-anchoring, and dual-key `DATALINK` Sequence upsert inside `QuantityLinkDialog`.
  - **Multi-Estimator Plan Room Bid-Day Division Board**: Added CSI division claiming (synced via Plan Room chat tags), live per-division subtotals, and a cross-author Double-Count Collision Guard inside `CollabPanel`.
- **Guided Auto-Takeoff & Real-Drawing Polish**: Added 1-click **Auto-Takeoff This Sheet** (auto-detecting sheet discipline from NCS numbers and plan text to run Scale Sanity + the matching takeoff pipeline) with an inline **Select (N) / Undo** receipt bar, Auto-Room **Gap-Close Sensitivity** (`Tight 2px`, `Std 4px`, `Wide 7px`) and `Named Only / All / None` filters, a collapsible **Specialty Trade Analyzers** drawer, horizontally scrollable AI tables with 1-click **CSV** and **Clear (`×`)** buttons, and promoted the **Bid-Day Division Board** to the top of the Collaboration **Plan Room** tab.
- **Callout-to-Vector Auto-Takeoff, Cross-Sheet Schedule Auto-Count, Base/Alternates & CSI Submittal Register**: Added discipline-filtered callout-to-vector tracing, automatic cross-sheet schedule equipment counting, Base Bid vs. Add/Deduct Alternates + a 4th **Room & Level Pivot** tab in the 5D Bid Workbook, and automatic CSI Submittal Register extraction.

### Changed

### Fixed

- **Rotated CAD Sheet Coordinates & Real-Drawing Alignment**: Fixed rotated PDF (`/Rotate 270`) text-run coordinates via canonical coordinate transforms, filtered Auto-Room titleblocks/notes boxes, added automatic cross-sheet Room Finish Schedule lookup, and upgraded CAD Vector Auto-Trace to exclude sheet borders/titleblocks and snap parallel double-line walls/ducts to their centerline.
- **Linux Release Packaging (`x86_64` & `aarch64`)**: Updated Flatpak builds to the supported GNOME 50 runtime with `appstream-compose: false` for Ubuntu 22.04 `flatpak-builder` compatibility, and fixed the Arch `.pkg.tar.zst` verification step to avoid `tar | grep -q` SIGPIPE failures under `pipefail`.

### Removed

---

## 0.9.49 R — 2026-12-30
### Added

- **Competitive Leapfrog v2 (Vector Auto-Trace, 2D↔3D Storey Mirror, Bid Leveling `.xlsx`, Field Progress Pay-App Loop, Submittal Cover Stamp)**:
  - **Vector-Native Auto-Trace Takeoff** (`src/engine/measure/vectorAutoTrace.ts`): Traces connected PDF CAD vector walls, pipes, ducts, and closed boundaries into calibrated `Polylength` or `Area` markups offline (filtering text/hatch noise and simplifying collinear vertices), with a **Vector Auto-Trace** card in AI Takeoff (`Auto` / `Polylength` / `Area` modes).
  - **Live 2D Floor-Plan ↔ 3D BIM Storey Sync** (`src/engine/model3d/storeySectionSync.ts`, `SpacesPanel.tsx`, `Model3DPanel.tsx`): Selecting a 2D Space automatically slices the 3D BIM model's 6-plane Section Box to that storey's floor-to-ceiling elevation and frames the room; right-clicking any 3D BIM element now offers **Drop Linked 2D+3D RFI Pin** to place a synchronized 2D Callout RFI + 3D Issue Pin pair.
  - **Subcontractor Bid Leveling Matrix (→ `.xlsx`)** (`src/engine/measure/bidLeveling.ts`): Import 1–5 subcontractor CSV quotes side-by-side against Redline's 5D CSI MasterFormat takeoff baseline, automatically flag scope gaps (auto-plugging baseline values for apples-to-apples totals) and >15% unit-price outliers, identify the apparent low qualified bidder, and export a 2-tab formula-driven **Bid Leveling `.xlsx`** spreadsheet workbook.
  - **Field Progress Walk & Pay-App `% Complete` Loop** (`src/engine/measure/fieldProgress.ts`, `src/engine/measure/bidWorkbook5d.ts`): Tag selected takeoff markups or drop directional **Field Progress Photo Pins** (`% Complete`, `Stored Materials $`, CSI division) that automatically roll up into live `Work Completed`, `Stored Materials`, `% Complete`, `Balance to Finish`, and `Retainage` formulas in the 3-tab AIA G702/G703 `.xlsx` and G703 CSV exports.
  - **Spec-Driven Submittal Review & Auto-Cover-Sheet Stamp** (`src/engine/ai/submittalStamp.ts`, `AiPanel.tsx`): In QA `Spec vs. Submittal` mode, 1-click **Stamp: Approved / As Noted / Revise & Resubmit** stamps an undoable cover-sheet review block with numbered deviation comments directly onto page 1, alongside 1-click **Push to Record** handoff.

### Changed

### Fixed

- **Linux CI Packaging (`x86_64` & `aarch64`)**:
  - Disabled Flatpak debuginfo extraction/stripping (`build-options: { strip: false, no-debuginfo: true }`) in `src-tauri/linux/com.amalgative.redline.yml` and installed `elfutils` in `.github/workflows/linux.yml` so Flatpak packaging no longer fails on missing `eu-strip` when repacking the pre-relocated AppImage.
  - Credited 6 Ubuntu 24.04 ARM64 OCR sidecar transitive libraries (`libgmp`, `libgnutls`, `libhogweed`, `libp11-kit`, `librtmp`, `libtasn1`) in `tools/vendored.json` and regenerated third-party notices so the `aarch64` OCR staging step passes licence checks.
- **Intel macOS CI (`macos-15-intel`)**: Cached the staged macOS OCR sidecar and built runtime-only Tesseract against Homebrew's prebuilt `leptonica` bottle on Intel macOS instead of compiling training-tool dependencies (`icu4c`/`cairo`/`pango`) from source.

### Removed

---

## 0.9.48 R — 2026-12-30
### Added

- **Full Cross-Platform Release Matrix (macOS Apple Silicon/Intel, Windows x64/ARM64, Linux x64/ARM64 incl. Flatpak & Arch) & Release Highlights**:
  - **Linux x64 & ARM64 (`AppImage`, `.deb`, `.rpm`, `Flatpak`, `Arch`) & APT/DNF Repo Builder**: Expanded `.github/workflows/linux.yml` to build and verify native `x86_64` and `aarch64` bundles, added `src-tauri/linux/com.amalgative.redline.yml`, `build-flatpak.sh`, `build-arch.sh`, and `build-repo-site.sh` (optionally GPG-signed APT & DNF repository generator across `amd64`/`arm64` and `x86_64`/`aarch64`), and taught `src-tauri/src/updater.rs` to classify Flatpak `/app/` installs as package-managed.
  - **Windows ARM64 (`aarch64-pc-windows-msvc`)**: Expanded `.github/workflows/windows.yml` to build, sign, and verify native Windows ARM64 NSIS `.exe` installers alongside Windows x64 `.exe` and `.msi`, with `windows-aarch64.json` and `linux-aarch64.json` Tauri updater feeds in `tools/publish.mjs`.
  - **Release-Agnostic Highlights & Docs Sync**: Added `tools/releaseHighlights.mjs` (`npm run release:highlights`) to extract concise top-level highlights from `CHANGELOG.md` into GitHub Release notes alongside direct documentation links while keeping the main product webpage release-agnostic.
- **5D CSV Unit-Rate Book UI, Bid Alternate Bulk-Tagging & Cross-Panel Alignment**:
  - Added **Export 5D Rates CSV** and `.csv`/`.amrates.json` unit-rate book import in **Settings ▸ Tools ▸ Assemblies** (`AssembliesSettings.tsx`) and an undoable **Bid Scope / Alternate** (`Base Bid`, `Alt 1–3`, `Deduct Alt 1`, `Option A`) selector in the AI Takeoff Bulk-Tag bar (`AiPanel.tsx`, `aiPanelStore.ts`, 20-locale i18n).
  - Swept button heights and inline style overrides across `Model3DPanel.tsx`, `CollabPanel.tsx`, `LinksPanel.tsx`, and `SetsPanel.tsx`, verified by `probe-cross-panel-alignment.mjs` across `1440×900` and `1024×720` in Dark & Light themes.
- **Competitive Leapfrog Polish & 5D/Suite Wave (Tracks 1–4 + UI Alignment)**:
  - **Track 1 — Startup Bundle Headroom, Lint Gates & 3-Zone UI Card Alignment**: Lazy-loaded `MenuBar` and `StatusBar` in `App.tsx` (trimming `index-*.js` from `399.94 kB` to `284.34 kB`), cleared all `inlineOverridesClass`, `classNames`, and `panelWiring` lint findings across `AiPanel.tsx`, `AiMarkdown.tsx`, `LinksPanel.tsx`, `SearchPanel.tsx`, and `DetailPeekOverlay.tsx`, and unified every AI Takeoff/QA card onto a crisp 3-zone layout (full-width `.pnl-subhead` header with right-aligned `×` dismiss, equal-column `.pnl-btnrow` grids with matched button heights, and horizontally scrollable tables).
  - **Track 2 — Interactive Auto-Room Canvas Preview, Implicit Callout Hover Peek & 2D/3D Isolate**: Painted live translucent Auto-Room preview polygons and hovered room badges on the canvas, added **Merge Checked** adjacent room polygon merging (`mergeAutoRoomProposals`), enabled zero-setup implicit Drawing Graph callout hover peeks with 2.2× regional `Place` zoom in `DetailPeekOverlay.tsx`, and wired clickable **Isolate** buttons on 2D/3D BIM Reconciliation categories.
  - **Track 3 — 5D Multi-Tab Formula-Driven AIA G702/G703 `.xlsx`, Alternates & CSV Rate Books**: Added 3-sheet formula-driven OOXML workbook export (`buildAiaG702G703Xlsx` — `G702 Summary`, `G703 Continuation`, `5D Cost Split` with live `=SUM(...)` and cross-sheet formulas, wired to **G702/G703 .xlsx** and `redline-cli sov --xlsx`), Base Bid vs. Add/Deduct Alternate breakouts (`computeAlternateBidBreakouts`), and CSV Labor/Material/Equipment/Sub unit-rate book import/export (`unitRates.ts`).
  - **Track 4 — Closed-Loop Suite Broadcast**: Added `addendumSuiteBroadcast.ts` and aligned **Plan Room**, **Record RFIs**, and **Sequence** 1-click broadcast buttons in the Revision & Addendum card to publish slip-sheeted addendum PDFs, push Record RFI promotions, and queue Sequence handoffs.
- **Competitive Leapfrog Wave (Tracks 1–6)**:
  - **Track 1 — Full-Floor Auto-Room, Auto-Wall & Auto-Crop Legend Symbols**: Added single-pass O(W×H) floor-plan room segmentation (`autoRoomSegment.ts` + Rust `dynamic_fill::measure_segment_rooms` with `std::thread::scope` parallel boundary tracing), room auto-naming + Spaces/Floor Area/Wall LF artifact builder with doorway opening deduction (`autoRoomRun.ts`), and 1-click **Auto-Crop Icons** for parsed Legend Auto-Count queues (`legendAutoCrop.ts`).
  - **Track 2 — One-Click Addendum Autopilot**: Added `addendumAutopilot.ts` chaining `/PageLabels` sheet matching, `slipSheetDocument` (`keepSuperseded`, `preserveMarkups`, `autoCloudDiffs`), `analyzeRevisionTakeoffImpact`, Change-Order CSV export, and Amalgative Record issue promotion, wired to **Ingest Addendum…** in `AiPanel.tsx`.
  - **Track 3 — 2D ↔ 3D BIM Quantity Reconciliation & 5D Estimator Bid Workbook**: Added `bimReconcile2d3d.ts` (matching 2D takeoffs against loaded 3D IFC/BIM trees with matched/variance/3D-only/2D-only reporting and `Model3DPanel.tsx` **Reconcile 2D** button) plus `bidWorkbook5d.ts` (5D CSI MasterFormat Labor/Material/Equipment/Sub **AIA G703 SOV CSV** export and grounded **Scope Clarifications & Exclusions** generator).
  - **Track 4 — Giant-Sheet Speed & Multi-Threaded Rust Batch**: Added bounded 64 MB LRU adjacent & linked-sheet idle base-raster prefetch cache (`sheetPrefetchCache.ts`) plus parallel Rust `visual_match::search_visual_match_batch` (shared coarse pyramid + `std::thread::scope` multi-template matching wired into `runMultiSymbolVisualSearch`).
  - **Track 5 — Live Drawing Knowledge Graph & Hover Detail Peek**: Added `drawingGraph.ts` (cross-sheet callout graph, inbound back-references, orphan detail sheets, and dead callout audit), lazy-loaded `DetailPeekOverlay.tsx` floating hover preview on `jumpPage` hyperlinks, **Referenced by** back-ref pills in `LinksPanel.tsx`, and **Drawing Knowledge Graph** QA card in `AiPanel.tsx`.
  - **Track 6 — Conductor/MCP VDC Actions & Headless CLI**: Registered `takeoff.autoRooms`, `takeoff.reconcileBim`, `takeoff.exportSov`, and `qa.drawingGraph` on the Conductor/MCP bridge (`vdcActions.ts`), added headless VDC pipeline engine (`vdcPipeline.ts`), and shipped `tools/redline-cli.ts` (`npm run cli -- qa|sov|slip-sheet|pipeline`).
- **Dual-Arch macOS CI (`arm64` + Intel `x86_64`)**:
  - Updated `.github/workflows/macos.yml` to build and verify native Apple Silicon (`macos-15`, `aarch64-apple-darwin`) and Intel (`macos-15-intel`, `x86_64-apple-darwin`) `.dmg` and signed `.app.tar.gz` updater bundles with relocated Tesseract OCR sidecars.
- **20-Locale `Model3DPanel` View Gizmo & Toolbar Strings (`WAVE_0955_MESSAGES`)**:
  - Localized the `Model3DPanel` View/Inspect headings, camera/projection/grid/measure/section/hide buttons, and view-gizmo tooltips across all 20 supported languages.
- **3-Way Draft ↔ Redline ↔ Sequence BCF 3.0 Drift Coverage**:
  - Added a direct Redline → Sequence BCF 3.0 JSON compatibility test to `src/engine/model3d/bcf.test.ts` alongside Draft round-trip checks.
- **20-Locale `SearchPanel`, `FlagsPanel` & `DigitalIds` Strings (`WAVE_0956_MESSAGES`)**:
  - Localized 45 primary placeholders, ARIA labels, and toolbar tooltips (15 each across Search, Flags/Punch, and Digital IDs) across all 20 supported languages.
- **20-Locale `FlagsPanel`, `DigitalIds` & `MarkupsListPanel` Completion (`WAVE_0957_MESSAGES`)**:
  - Localized 41 additional strings across all 20 supported languages (clearing all remaining hardcoded `title`/`aria-label`/`placeholder` attributes in `FlagsPanel.tsx` and `DigitalIds.tsx` down to `0`, plus the top 10 in `MarkupsListPanel.tsx`).
- **20-Locale `Model3DPanel`, `SearchPanel` & `MarkupsListPanel` Cleanup (`WAVE_0958_MESSAGES`)**:
  - Localized 77 remaining strings across all 20 supported languages, bringing `Model3DPanel.tsx`, `SearchPanel.tsx`, and `MarkupsListPanel.tsx` (alongside `FlagsPanel.tsx` and `DigitalIds.tsx`) down to `0` hardcoded `title`/`aria-label`/`placeholder` attributes.
- **20-Locale `BookmarksPanel`, `AiPanel`, `PagesPanel` & `CollabPanel` Cleanup (`WAVE_0959`)**:
  - Localized 72 remaining strings across all 20 supported languages (`BookmarksPanel` 21, `AiPanel` 18, `PagesPanel` 17, `CollabPanel` 16), bringing the top 9 UI panels down to `0` hardcoded `title`/`aria-label`/`placeholder` attributes.
- **20-Locale `ViewportOverlays`, `StatusBar`, Dialogs & Panels (`WAVE_0960` / `WAVE_0961`)**:
  - Localized 139 unique keys (142 attribute sites) across all 20 supported languages, clearing `ViewportOverlays.tsx` (42), `StatusBar.tsx` (33), `BatchDialog.tsx` (21), `CustomTakeoffToolDialog.tsx` (16), `MySignatures.tsx` (15), and `SpacesPanel.tsx` (15) down to `0` hardcoded `title`/`aria-label`/`placeholder` attributes (top **15** UI panels/chrome/dialogs now at `0`).
- **AI-Assisted Takeoff & AI Panel Wave 1**:
  - Added the `takeoffAssistant` agent profile (`measure.setScale`, `measure.setRegionScale`, `measure.draw`, `space.create`, `markup.draw`/`modify`, `layer.create`/`assign`, with every mutation gated behind `ApprovalDialog`).
  - Added offline **Schedule ↔ Takeoff Reconciliation** (`takeoffReconcile.ts`), **Scale Sanity Check** (`scaleSanityCheck.ts` comparing declared title-block scales against active calibration), **Clickable Sheet & `#markup:<id>` Citations** (`aiCitations.ts` + `AiMarkdown.tsx`), **Context Token / Image Meter** (`contextMeter.ts`), **Compact Tool-Call History Memory** (`aiHistory.ts`), and **Vision Crop Verify Prompt Builder** (`buildAutoCountVisionPrompt` in `autoCountProposal.ts`).
- **AI-Assisted Takeoff & AI Panel Wave 2**:
  - Added **Legend → Takeoff Tool Mapping** (`legendTakeoffMap.ts`), offline **Bid / Estimate Breakdown** (`bidQueryHelper.ts`, wired as **Bid Breakdown** in `AiPanel.tsx`), and **Markdown Table → CSV** export (`markdownTableCsv.ts`, with spreadsheet formula escaping).
  - Wired **Vision Crop Verify** (`autoCountCrop.ts` + `SearchPanel.tsx`) to attach reference and borderline candidate crop images from rendered canvases during auto-count review.
  - Added **AbortSignal** in-flight cancel in `runtime.ts` / `aiHostRegistry.ts` / `browserHost.ts` so clicking **Stop** aborts active browser HTTP streams immediately without retry delays.
  - Added one-click **CSV** export and **Pin to Room** (when connected to a Plan Room) actions on AI transcript entries.
- **AI-Assisted Takeoff & AI Panel Wave 3**:
  - Added cancellable **Multi-Sheet Batch Prompt Runner** (`batchSheetPrompt.ts`, wired as **Batch All Sheets** inside Saved Prompts in `AiPanel.tsx`).
  - Added **Dynamic Fill Space Auto-Naming** helper (`spaceAutoName.ts`, scoring room codes/labels inside closed polygons while ignoring dimensions).
  - Wired **Legend → Tools** chip in `AiPanel.tsx` to build a legend extraction prompt or parse JSON tool proposals from the latest reply.
- **AI-Assisted Takeoff Wave 4 & AI Panel Usability Overhaul**:
  - Wired **Dynamic Fill space auto-naming** (`spaceAutoName.ts` + `App.tsx`) using enclosed sheet room labels with case-insensitive collision deduplication and fallback numbering.
  - Added desktop Rust stream cancellation (`ai_cancel_request` in `src-tauri/src/ai/mod.rs` / `src-tauri/src/lib.rs`) wired to `AbortSignal` in `src/engine/ai/tauriHost.ts` so clicking **Stop** aborts in-flight desktop HTTP streams immediately.
  - Added interactive **Legend → My Tools** checklist card in `AiPanel.tsx` / `aiPanelStore.ts` to review and add extracted legend tools into a deduplicated `"Legend Takeoff"` My Tools section.
  - Overhauled AI Panel usability: separated Context vs. Takeoff action rows, added offline Bid Breakdown controls (Group By + Waste %), dismissible inline Scale Sanity warning, live citation feedback for both matched and missing sheet/markup targets, vertical-stacked transcript entries with wrapping actions, scrollable card layout preserving narrow-viewport composer visibility, 20-locale `WAVE_0962` localization (`0` hardcoded attributes in `AiPanel.tsx`), and Playwright usability probe (`tools/canvas-drive/probe-ai-takeoff-usability.mjs`).
- **AI Panel Part 1 UI Overhaul (`Chat | Takeoff | QA`)**:
  - Rendered GFM pipe tables in `AiMarkdown.tsx` as horizontally scrollable `.pnl-table` HTML `<table>` elements with alignment, right-aligned numeric cells, and clickable sheet/`#markup:` citations inside table cells (`markdownTableCsv.ts`).
  - Split the AI Assistant panel into 3 sub-tabs (**Chat** / **Takeoff** / **QA**), reclaiming vertical space in Chat while giving offline Takeoff tools (Sheet Scale, Schedule ↔ Takeoff Reconcile, Bid Breakdown, Legend → My Tools) and QA tools (Spec vs. Drawing Cross-Check, Saved Prompts, Batch All Sheets) dedicated workspaces.
  - Added 1-click **Apply Detected Scale** (`measure.setScale` through the conductor) on the Sheet Scale card, auto-cleared stale scale notices on doc/page switch, replaced the tall unconfigured wall with a compact **Offline** banner offering **Open Takeoff**, collapsed Context chips behind a toggle pill paired with **Attach Sheet**, and decluttered transcript entries with compact `status` receipts, table-only **CSV** export, and an expandable **Actions ▾** strip (`WAVE_0963` localized across all 20 languages).
- **AI-Assisted Takeoff Part 2 (Wave 5)**:
  - Added **Marquee Region Capture (`Crop Region → AI`)**: new `airegion` picker tool wired through `Viewport`, `bus` (`ai:regionPicked`), and `pageRegionSnapshotDataUrl` (`computeCropPixelRect` high-DPI white-backed crop) with compact single-line thumbnail preview and **Crop Detail** shortcut inside Assemblies.
  - Added **Set-Wide Multi-Sheet Scale Audit & Batch Auto-Calibrate** (`auditSheetScales`, `formatScaleAuditMarkdown`, **Audit All** / **Apply** / **Apply All** dispatching `measure.setScale` per sheet, green `OK` badges and clickable sheet jump).
  - Added **Wall-Type / Spec → Parametric Assembly Builder & Offline Auto-Assigner** (`assemblyProposal.ts` with tolerant JSON parsing, `validateAssemblyFormula` fallback sanitization, user-keyword priority matching, **Save to Library**, and conductor-routed `markup.modify` **Auto-Assign**).
  - Added **Pre-Bid Takeoff QA Checklist** (`preBidTakeoffQa.ts` — 100% offline checks for uncalibrated/mismatched/N.T.S. scales, duplicate counts/overlapping takeoffs, empty or partial Spaces, zero-depth volume/slab markups, unassigned assemblies, and schedule shortages with severity pills, real `<table>`, `#markup:` citations, and CSV export), localized across all 20 languages (`WAVE_0964`).
- **AI-Assisted Takeoff Part 2 (Wave 6 — Complete)**:
  - Added **Addendum / Revision Takeoff Impact & Change-Order Delta** (`revisionTakeoffImpact.ts` intersecting Compare/revision/addendum clouds against placed takeoff markups, computing live vs. saved-baseline or cross-doc quantity and direct-cost deltas, with **Save Baseline**, **Select Impacted**, **Draft CO**, real `<table>`, and CSV export).
  - Added **Legend → Batch Auto-Count → Vision Verify Loop** (`legendAutoCountLoop.ts`, queuing confirmed `count` legend tools for symbol sampling via `airegion` → `captureVisualTemplatePatch`, multi-sheet `runMultiSymbolVisualSearch`, optional Vision Verify filtering, and one-undo `AddMarkupsCommand` placement).
  - Added **Click-to-Select-All & Bulk-Tagging Bar** in the Takeoff tab (group select chips on Bid Breakdown and Pre-Bid QA findings, plus an inline **Selected (N)** bar assigning Assembly, Status, and/or Layer through the conductor), localized across all 20 languages (`WAVE_0965`).

### Changed

- **Per-Locale Lazy i18n Bundles (`engine-i18n-locales` `470.0 kB` → `24–40 kB` per locale)**:
  - Split the 19 non-English locale packs into `src/engine/i18n/bundles/<locale>.ts` so switching language downloads only the selected locale pack (`24–40 kB`, e.g., `de` **`26 kB`** — **`-94.5%`**) instead of all 19 together.
- **Hardened Top Fixed-Sleep Playwright Probes**:
  - Replaced fixed `waitForTimeout` sleeps in `probe-0942-chrome-field-rails.mjs`, `probe-palettes.mjs`, `probe-0945-v0929.mjs`, `probe-0941-phase-uw.mjs`, `probe-stitching.mjs`, `probe-precision.mjs`, `probe-continuous.mjs`, `probe-markupviews.mjs`, `probe-markupmenus.mjs`, `probe-tools.mjs`, `probe-registersurfaces.mjs`, `probe-spellcheck.mjs`, `probe-pageorigin.mjs`, `probe-0947-bim-collab-mklist.mjs`, `probe-startscreen.mjs`, `probe-pageorigin-rotated.mjs`, `probe-markuplabels.mjs`, `probe-editparagraph.mjs`, `probe-0928-wave.mjs`, `probe-0911-features.mjs`, `probe-0920-features.mjs`, `probe-0944-phase-yz-chrome.mjs`, and `probe-0919-features.mjs` with deterministic Playwright waits.
- **Settings & Plan Room Cold-Path Lazy Splits**:
  - Lazy-loaded `AssembliesSettings`, `AiSettingsTab`, `McpSettingsTab`, `DocusignSettings`, `ShortcutsSettings`, `ServerAccountSection`, and `StorageSettingsTab` inside `SettingsPanel.tsx` (`121.09 kB` → **`84.81 kB`**, **`-30.0%`**).
  - Lazy-loaded `PlanroomJoinDialogs`, `PlanroomFileDialogs`, `PlanroomShareDialog`, and `PlanroomHuddleDialog` inside `PlanroomView.tsx` (`93.39 kB` → **`48.14 kB`**, **`-48.5%`**).
- **Collab Cold-Path Splits & Audit/Offline Performance**:
  - Extracted `huddlesDialogStore.ts` and `planroomDialogStore.ts` so `CollabPanel.tsx` (`54.59 kB`) lazy-loads `HuddlesPanel` (`65.06 kB`) and `PlanroomView` (`93.39 kB`).
  - Added lazy dynamic-import wrappers (`editImageRunLazy.ts`, `editVectorRunLazy.ts`) in `Viewport.tsx` and `ViewportOverlays.tsx`.
  - Replaced full `PDFDocument.load()` page-count checks during offline folder packing and Jobsite Offline Pack (`PlanroomView.tsx`) with open-doc lookup and a lightweight `/Pages` `/Count` byte scan (`fastPdfPageCount`).
  - Paginated full server-side Huddle and Plan Room chat history (`before` cursor, up to 20 pages) when exporting the Organization Audit Log in `CollabPanel.tsx`.
- **Cold-Path Lazy Splits (`PromptedStampDialog` & `ServerAccountSection`)**:
  - Lazy-loaded `PromptedStampDialog` (`2.6K`) in `Viewport.tsx` (`ViewportPanel` `223.51 → 221.87 kB`) and `ServerAccountSection` (`12K`) in `CollabPanel.tsx`.
- **Multi-Server `My Spaces` & Deferred Blob Revoke**:
  - Added a server selector for `My Spaces` when signed into multiple Amalgative Servers so opening a space targets the server it came from; surfaced `.amproj` parse errors; deferred `URL.revokeObjectURL` in `CollabPanel.tsx` and `PlanroomView.tsx` web downloads so slow browsers finish reading exported blobs.
- **Collaboration Panel & Audit Export Hardening**:
  - Collapsed the Project Hub inbox section by default so the `Huddles | Plan Room | Review | Server` tabs stay immediately visible; switched `auditLogExport.ts` to canonical JSON SHA-256 hash chaining, CSV formula-injection escaping, wrapped PDF lines, and an honest "Hash-Chained" report label; added `role="log"` / `role="status"` `aria-live="polite"` regions to chat, audit export status, and offline sync indicator.
- **Startup Bundle Trim (`index-*.js` `446.08 kB` → `397.40 kB`, `-48.68 kB`)**:
  - Decoupled the `.amed` version-store cache into a zero-dependency leaf (`src/engine/version/storeCache.ts`) and lazy-loaded `ToolsPanel` and `ActivityBar` in `src/ui/shell/dockLayout.tsx`, bringing the main startup chunk below 400 kB (`122.54 kB` gzip, 0 circular warnings).

### Fixed

- **Duplicate `SanitizeDialog` Mounts in `App.tsx`**:
  - Removed 16 accidentally duplicated `<SanitizeDialog>` blocks so opening Sanitize mounts a single dialog instead of 17 simultaneously.
- **Unused `pnl-row` Class in `CollabPanel.tsx`**:
  - Replaced `pnl-row` with `pnl-field` in the multi-server My Spaces selector so `classNames.test.ts` passes cleanly.
- **Stale Page-Scale Selector in `probe-precision.mjs`**:
  - Updated the probe's scale-button check from `[title^="Page scale"]` to `[data-testid="sb-scale-btn"]` (matching `StatusBar.tsx`).
- **Collaboration Sync, Presence, Chat, Handoff & Record Bridge Fixes**:
  - Preserved scroll position when prepending older messages in `RoomChatSection.tsx`.
  - Matched autocomplete `@First_Last` mentions in `mentionInbox.ts` while ignoring short `< 3`-char split tokens.
  - Scoped `useCollabStore.peers` rendering to the active `docId` in `Viewport.tsx`, preserved peer selection on pointer moves while dropping stale cursors on page turns across Huddles and standalone rooms, and guarded deep-link opening against racing before downloads finish.
  - Opened Plan Room's control WebSocket on transient chat HTTP errors (skipping only on 404), cleared `flushFileRoom`'s timeout timer on early `pong`, chunked `collabSync.flush()` into 40-op batches, reused a singleton `IDBDatabase` with `MarkupOpSchema` validation and storage-error surfacing in `collabQueueStore.ts`, added a wall-clock `pong` watchdog + `try/catch` sends in `collabClient.ts`, and deferred browser `welcome` handling until IndexedDB hydration finishes.
  - Stripped `doc` in `consumeCollabHandoffFromWindow()`, validated `?server=` URL schemes, preserved `recordJobId`/`recordWorkspace` across all sign handoff URL shapes, generated unique per-client `deviceId` + ms clocks in `recordBridge.ts`, and percent-encoded `x-record-hint` headers.

### Removed

---

## 0.9.47 R — 2026-12-29
### Added

- **20-Locale `Model3DPanel` Empty-State & 4D Toolbar Strings (`WAVE_0954_MESSAGES`)**:
  - Localized the `Model3DPanel` empty-state guidance, loading text, **4D Schedule…**, and **Sync 4D Sequence** buttons across all 20 supported languages.
- **Model3D BCF 3.0 (Draft `.json`) Export & 20-Locale BCF Controls (`WAVE_0953_MESSAGES`)**:
  - Added **BCF 3.0 (Draft .json)** to `Model3DPanel`'s BCF export format selector (`m3d-bcf-version`) so 3D Issue Pins can round-trip directly back to Amalgative Draft as `.bcf.json` from the UI, alongside `.bcfzip` 2.1/3.0 exports.
  - Localized the Model3D BCF/coordination controls (`Export BCF`, `Import BCF…`, `BCF 3.0 (Draft .json)`, `Pins → Punch`, `Sync 2D→3D`, `Draft Qty`) across all 20 supported languages.
- **Draft Clash-to-BCF 3.0 JSON Interop (`Model3DPanel` / `bcf.ts`)**:
  - Added BCF 3.0 `.json` import/export (`importPinsFromBcf3Json`, `exportPinsToBcf3Json`, and auto-sniffing `importPinsFromBcfFile`) matching Amalgative Draft's clash-to-BCF 3.0 JSON export, converting BCF Z-up viewpoints, camera directions, FOV, priority, and IFC element GUIDs directly into Redline 3D Issue Pins (and back).
  - Updated `Model3DPanel` **Import BCF…** to accept `.json` alongside `.bcfzip`/`.bcf`.
- **20-Locale Portable Thumbnail, Settings Search & Drop-Overlay Strings (`WAVE_0952_MESSAGES`)**:
  - Localized the 7 `ChooserThumbnail` labels (`useThumbnailText()` in `src/ui/thumbnailText.ts`, keeping portable `ChooserThumbnail.tsx` untouched and byte-identical to Draft), the Settings search no-matches message, and the file drop-overlay hint across all 20 supported languages.

### Changed

- **Large-Sheet Pickup, Annotation & Markups List Performance**:
  - Indexed `previewDraftPickupReconcile` (`src/engine/interop/draftPickups.ts`) lazily per page with cached bounds/subject lookups (5,000 markups across 50 sheets reconcile in ~`50 ms`), replaced linear `indexOf` scanning in `importPdfAnnotations.ts` with a `Map`, and converted multi-select loops in `MarkupsListPanel.tsx` to `Set` lookups.
- Extracted `importPdfAnnotations` into its own lazy module (`src/ui/shell/importPdfAnnotations.ts`) and lazy-loaded `summarizeDegrades` / `summarizeFontFallbacks` in `App.tsx`, trimming `dist/assets/index-*.js` from `450.01 kB` down to **`446.08 kB`** (`436 KiB` binary, **`135.58 kB`** gzip; **0 circular chunk warnings**, `bundle-audit: clean - 311 files, 12.1 MB`).
- Hardened `probe-0949-theme-rtl-locale.mjs` and `probe-0950-dialogs-polish.mjs` with deterministic Playwright visibility/detachment waits instead of fixed sleeps so cold lazy-loaded dialogs and panels never race.

### Fixed

### Removed

---

## 0.9.46 R — 2026-12-29
### Added

- **20-Locale `<ColorField>` Popup Strings (`WAVE_0951_MESSAGES` & `useColorFieldText()`)**:
  - Localized `"None"`, `"Custom…"`, and `"Custom {label}"` across all 20 supported languages and wired `useColorFieldText()` into all 22 UI panels/dialogs using `<ColorField>` (including `LayersPanel`, `PropertiesBar`, `PropertiesPanel`, `MarkupsListPanel`, `markupsList/columns`, `SettingsPanel`, `ThemeSettings`, `ViewportOverlays`, and all color-picking dialogs) while keeping portable `src/ui/common/ColorField.tsx` untouched and byte-identical to Draft.
- **Themeable `<ColorField>` Migration (`34` → `1` Ratchet Floor) & Shared `pickColor` Helper**:
  - Migrated **33** native `<input type="color">` controls across **19** panels and dialogs (`FlagPropertiesDialog`, `HeaderFooterDialog`, `LayersPanel`, `SearchPanel`, `MarkupsListPanel`, `markupsList/columns`, `ManageStructuresDialog`, `WatermarkDialog`, `EditTextDialog`, `EditParagraphDialog`, `SettingsPanel`, `PropertiesBar`, `SignDocumentDialog`, `ViewportOverlays`, `ThemeSettings`, `CustomStampDialog`, `BatchDialog`, `CustomTakeoffToolDialog`, `InsertTextBlockDialog`) onto themeable `<ColorField>` (`src/ui/common/ColorField.tsx` untouched, byte-identical to Draft).
  - Added `src/ui/nativeColorRatchet.test.ts` capping remaining native `<input type="color">` controls in `src/ui/` at **1** (only the `+` swatch button in `PalettesPanel.tsx` that appends OS-picked colors to a palette).
  - Added shared `pickColor` helper to `tools/canvas-drive/drive.mjs` and updated `probe-bookmarkstructures.mjs` to drive the migrated `Leaf color` `<ColorField>`.
- **20-Locale Dialog Labels (`WAVE_0950_MESSAGES`) & RTL Sweep**:
  - Added 8 localized strings (`pdfa.archivalStd`, `ocr.language`, `ocr.resolution`, `scan.sheetSize`, `scan.filter`, `scan.compression`, `legend.totals`, `forms.editFields`) across all 20 locales and wired them into `PdfaDialog.tsx`, `OcrDialog.tsx`, `ScanDialog.tsx`, `LegendMarkupDialog.tsx`, and `FormsPanel.tsx`.
  - Extended `probe-0949-theme-rtl-locale.mjs` to verify `forms.editFields` and `<ColorField>` popup layout across Light (`de`) and Dark (`ar` RTL) with zero horizontal overflow.

### Changed

- **Cold-Boot Entry Chunk Headroom (`497.12 kB` → `449.23 kB` / `137.15 kB` gzip)**:
  - Lazy-loaded `PropertiesBar`, `SignatureBanner` (`App.tsx`, preloading `PropertiesBar` in parallel inside `openDocument` / `finishOpen`), `BottomSheet` (`App.tsx`), `StartScreen` (`dockLayout.tsx`), `alignedCompare` (`StatusBar.tsx` / `MenuBar.tsx`), and `speechController` (`MenuBar.tsx`), and split `NEVER_AUTO` out of `gate.ts` into `src/engine/ai/neverAuto.ts` — trimming `dist/assets/index-*.js` from **`497.12 kB`** (`151.12 kB` gzip) down to **`449.23 kB`** (`439 KiB`, `137.15 kB` gzip; **`-47.89 kB`** this wave, **`-297.45 kB` / `-39.8%`** since `v0.9.39`), with **0 Rollup circular chunk warnings** and `bundle-audit: clean - 308 files, 12.1 MB`.

### Fixed

- **Modal & Tooltip `<ColorField>` Popup Stacking (`.colorfield-pop` `z-index: 100` → `10000`)**:
  - Raised `.colorfield-pop` in `src/theme/tokens.css` to match `.uisel-popup` (`10000`) so portaled color pickers opened inside dialogs (`SettingsPanel`, `WatermarkDialog`, `HeaderFooterDialog`, `SignDocumentDialog`, `CustomStampDialog`, etc.) or beneath hover tooltips always paint above modal backdrops, inline text editors, `.tooltip` (`9000`), and the licence gate (`9999`), while staying under context menus (`10001`/`10002`).
  - Added `.colorfield-pop` stacking and inline-`zIndex` guards to `src/ui/uiselPopupZIndex.test.ts` and a live modal `elementFromPoint` hit-test + DE/AR/EN popup text assertions to `tools/canvas-drive/probe-0949-theme-rtl-locale.mjs`.
- Fixed `probe-pdfa.mjs` combobox locator to pass `exact: true` for `"Instead of Helvetica"` so it declines `Helvetica` rather than matching `"Instead of Helvetica-Bold"` first.

### Removed

---

## 0.9.45 R — 2026-12-28
### Added

- **Wave 3 Complete Themeable `<Select>` Migration (`53` → `3` Ratchet Floor) & Shared Playwright Helper**:
  - Migrated all **50** remaining migratable native `<select>` controls across **21** panels and dialogs (`ScanDialog`, `SearchPanel`, `FormFieldProperties`, `Model3DPanel`, `ViewportOverlays`, `PdfaDialog`, `FormsPanel`, `AiPanel`, `OcrDialog`, `AccessibilityDialog`, `SignDocumentDialog`, `LayoutAndBarsSettings`, `SendToSequenceDialog`, `TakeoffHangerPanel`, `StitchingPanel`, `SpacesPanel`, `PrintProductionPanel`, `MeasurementsPanel`, `MarkupsListPanel`, `FlagsPanel`, `LegendMarkupDialog`) onto themeable `<Select>` (`src/ui/common/Select.tsx` untouched, byte-identical to Draft).
  - Lowered `src/ui/nativeSelectRatchet.test.ts` ceiling from **53** down to the intentional floor of **3** (`FormFieldEditor.tsx` [2: `<select multiple>` + inline AcroForm widget] and `ShortcutsSettings.tsx` [1: `<optgroup>` tool selector]).
  - Added shared `pickSelect` / `readSelectOptions` helpers to `tools/canvas-drive/drive.mjs` and updated all **21** affected Playwright probes (`probe-0914` through `probe-0945`, `probe-legendmarkup`, `probe-ocrdialog`, `probe-pdfa`, `probe-scandialog`, `probe-signui`, `probe-stitching`, `probe-stitchout`) to drive themeable `<Select>` comboboxes.
- **20-Locale Wave 3 Search, 3D, AI & BOM Labels (`WAVE_0948_MESSAGES` & `WAVE_0949_MESSAGES`)**:
  - Added 13 localized strings across all 20 locales (`search.customCount`, `search.newTemplate`, `search.sortByPage`, `search.sortBestScore`, `m3d.storeyCut`, `m3d.allStoreys`, `ai.modeDrawing`, `ai.modeSubmittal`, `ai.modeQa`, `bom.groupAssembly`, `bom.groupSpace`, `bom.groupSubject`, `bom.groupCsi`) wired into `SearchPanel.tsx`, `Model3DPanel.tsx`, `AiPanel.tsx`, and `MarkupsListPanel.tsx`, verified in `probe-0949-theme-rtl-locale.mjs` across Light (`en`/`de`) and Dark (`ar` RTL) with zero horizontal overflow.

### Changed

- **Every App JS Chunk Under `500 kB` (`engine-pdf` `748.63 kB` → `447.48 kB`, `-40.2%`)**:
  - Split pure PDF form & signing modules into `engine-forms-sign` (`227.09 kB` / `69.76 kB` gzip), XFDF/XLSX/quantity-link export modules into `engine-export-data` (`62.66 kB` / `18.84 kB` gzip), and `@tauri-apps/api/*` into `vendor-tauri`, dropping `engine-pdf` from **`748.63 kB`** (`245.33 kB` gzip) down to **`447.48 kB`** (`151.95 kB` gzip) with **0 Rollup circular chunk warnings**, `index-*.js` at **`497.12 kB`** (`151.12 kB` gzip), and `bundle-audit: clean - 296 files, 12.0 MB`.

### Fixed

- Updated `probe-0923-wave.mjs` to match the renamed `"Import Draft / Record Pickups (.json)…"` menu item and fixed `probe-ocrdialog.mjs` / `probe-scandialog.mjs` for themeable `<Select>` popups.

### Removed

---

## 0.9.44 R — 2026-12-28
### Added

- **Wave 2 Themeable `<Select>` Migration & Ratchet (`80` → `53`)**:
  - Migrated **27** additional native `<select>` controls across 11 panels and dialogs (`MarkupsListPanel`, `markupsList/menus`, `SignDocumentDialog`, `FormsPanel`, `FolderPanel`, `BatchDialog`, `ViewportOverlays`, `ManageStructuresDialog`, `InsertTextBlockDialog`, `LayersPanel`, `LinksPanel`) onto the themeable `<Select>` component (`src/ui/common/Select.tsx` untouched, byte-identical to Draft).
  - Lowered `src/ui/nativeSelectRatchet.test.ts` ceiling from **80** down to **53** (`51` total controls migrated across Waves 1–2).
- **20-Locale `MarkupsListPanel` Batch & BOM Labels (`WAVE_0947_MESSAGES`)**:
  - Added localized strings (`mk.batchStatus`, `mk.batchLayer`, `mk.batchOpacity`, `bom.liveSnapshot`) across all 20 locales and wired them into `MarkupsListPanel.tsx`.
  - Tightened `probe-0949-theme-rtl-locale.mjs` to assert exact German Light (`"Alle Status (0)"`), Arabic Dark RTL (`"جميع الحالات (0)"`), English Light (`"All statuses (0)"`), and `Layers preset` `<Select>` popups with zero horizontal overflow.

### Changed

- **Cold-Boot Entry Chunk Under `500 kB` (`492.99 kB`, `-34.0%` since `v0.9.39`)**:
  - Extracted non-boot async action bodies from `useOcrActions`, `useDocumentActions`, `useTextEditAndMarkupsIo`, `usePrintActions`, and `usePageLabelActions` into lazily imported `src/ui/shell/shellActionRunners.ts` (`24.28 kB` lazy chunk).
  - Cold-boot entry chunk `index-*.js`: **`492.99 kB`** (`149.77 kB` gzip; `-29.63 kB` from `522.62 kB`, **`-253.69 kB` / `-34.0%`** since `v0.9.39`, 0 circular chunk warnings, `bundle-audit: clean - 293 files, 12.0 MB`).

### Fixed

### Removed

---

## 0.9.43 R — 2026-12-28
### Added

- **Record Inbound Deep-Link Parity (`5763997` / `3988fb7`)**:
  - Added cross-repo contract test in `recordBridge.test.ts` verifying `buildRecordJobDeepLink` (`appUrl`, `universalUrl`, `webOpenUrl`) parses cleanly through `Amalgative Record`'s `parseInboundDeepLink`.
- **Wave 1 Themeable `<Select>` Migration & Ratchet Test**:
  - Replaced **24** native `<select>` controls across 12 panels and dialogs (`FlagsPanel`, `FlagActionDialog`, `DigitalIds`, `MySignatures`, `CollabPanel`, `SetsPanel`, `LinksPanel`, `MeasurementsPanel`, `CloudConnectionsDialog`, `ReadAloudBar`, `StatusesAndColumnsSettings`, `SignatureRequestDialog`) with the themeable `<Select>` component (`src/ui/common/Select.tsx` untouched, byte-identical to Draft).
  - Added `src/ui/nativeSelectRatchet.test.ts` capping remaining native `<select>` elements in `src/ui/` at **80**.
- **20-Locale Punch List Labels (`WAVE_0946_MESSAGES`)**:
  - Localized punch filter and priority labels (`punch.allStatuses`, `punch.allTrades`, `punch.priorityLow`, `punch.priorityMedium`, `punch.priorityHigh`, `punch.priorityCritical`) across all 20 locales and wired them into `FlagsPanel.tsx` (verified in `probe-0949-theme-rtl-locale.mjs` across Light, `de`, and `ar` RTL with themed `<Select>` popups and zero overflow).

### Changed

- **Cold-Boot Entry Chunk Optimization (`522.62 kB`, `-30.0%` since `v0.9.39`)**:
  - Extracted `src/engine/ai/aiHostRegistry.ts`, `src/engine/symbols/symbolLookup.ts`, and `src/ui/shell/batchOperationRunners.ts`, and lazily loaded `decryptPdfBytes` (`PdfJsRenderer.ts`), `collabHandoff` (`App.tsx`), and `cadence` / `amedStore` (`App.tsx`).
  - Cold-boot entry chunk `index-*.js`: **`522.62 kB`** (`160.53 kB` gzip; `-27.24 kB` from `549.86 kB`, **`-224.06 kB` / `-30.0%`** since `v0.9.39`, 0 circular chunk warnings, `bundle-audit: clean - 287 files, 12.0 MB`); `engine-pdf` also dropped `760.06 kB` → `748.62 kB`.
- **Archived `Amalgative Build` Gate Cleanup**:
  - Excluded archived `Amalgative Build` (`amalgative build`, `amalgative_build`, `amalgative-build`, merged into Draft's BIM workspace) from `amalgativeSiblings` in `src/engine/testing/devDir.ts` so gates and releases stop emitting stale fetch warnings.

### Fixed

- Fixed dev-only `window.__AMED__.aiPanel` typo in `src/ui/App.tsx` → `window.__amed.aiPanel`.

### Removed

---

## 0.9.42 R — 2026-12-26
### Added

- **20-Locale `MeasurementsPanel` Labels (`WAVE_0945_MESSAGES`)**:
  - Localized **Place Dynamic Legend** (`meas-place-legend`) and tooltips for **Place Dynamic Legend** and **Export .amqty** (`meas-export-amqty`) across all 20 locales (`waveEnMessages.ts`, `waveMessages.ts`, `MeasurementsPanel.tsx`), and verified exact German (`de`) and Arabic (`ar` RTL) glyphs with zero overflow in `probe-0949-theme-rtl-locale.mjs`.

### Changed

- **Cold-Boot Entry Chunk Optimization (`549.86 kB`, `-26.4%` since `v0.9.39`)**:
  - Extracted zero-dependency `src/engine/cloud/cloudPath.ts` (`CLOUD_PREFIX`, `isCloudPath`, `formatCloudPath`, `parseCloudPath`; re-exported from `src/engine/cloud/registry.ts`) so `App.tsx` no longer pulls `cloud/registry.ts`, `oauthProviders.ts`, and `webdav.ts` into the cold-boot bundle.
  - Moved the dev-only `window.__amed.collab` assignment in `App.tsx` to a lazy `import("./useCollabSession")` inside `import.meta.env.DEV`, keeping `collabSync` / `collabProtocol` / `huddleClient` out of the entry chunk, and lazily imported non-boot handlers (`pageSubset`, `draftPdfMeta`, `dynamicFill`, `cutouts`, `cutoutDisabled`, `stitchDoc`, `flattenRecovery`, `crop`) inside `App.tsx`.
  - Cold-boot entry chunk `index-*.js`: **`549.86 kB`** (`169.78 kB` gzip; `-9.06 kB` from `558.92 kB`, **`-196.82 kB` / `-26.4%`** since `v0.9.39`, 0 circular chunk warnings, `bundle-audit: clean - 280 files, 12.0 MB`).

### Fixed

### Removed

---

## 0.9.41 R — 2026-12-26
### Added

- **CD Set & `.amqty` Quick-Open Notice Actions + Measurements Export**:
  - Extended `noticeAction` (`store.ts`, `MenuBar.tsx`) with `"openAi"` (**Cross-Check Spec in AI** after dropping a Draft `0.9.30` Full CD Set `.zip` containing `.amspec`), `"openMarkupsBom"` (**BOM** after dropping an `.amqty` file onto an active drawing), and `"openRecord"` (**Open in Record** after exporting `.amqty` when a `record-doc` asset is linked in `.amproj`).
  - Added **Export .amqty** (`meas-export-amqty`) to `MeasurementsPanel.tsx` right beside **Place Dynamic Legend**, reusing `buildTakeoffAmqtyDocument`.

### Changed

- **Cold-Boot Entry Chunk Optimization (`558.92 kB`, `-25.1%` since `v0.9.39`)**:
  - Extracted `MacroBatchHost` / `setMacroBatchHost` / `macroBatchHost` into `src/engine/batch/macroBatchHostRegistry.ts` (re-exported from `batchMacro.ts`), allowing `App.tsx` to register the host without pulling `batchMacro.ts` / `macro.ts` into the cold-boot bundle (`index-*.js`: `746.68 kB` → `570.81 kB`).
  - Removed static `@tauri-apps/api/window` imports from `src/ui/shell/popout.ts` (reading `window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label` directly) and `src/ui/App.tsx` (lazy dynamic `import("@tauri-apps/api/window")` for `onCloseRequested` and `onDragDropEvent`), trimming the cold-boot entry chunk further to **`558.92 kB`** (`173.03 kB` gzip; `-187.76 kB` / `-25.1%` since `v0.9.39`, 0 Rollup circular chunk warnings).
  - Recorded the explicit `MacroBatch` JS-identifier allowlist reason in `tools/bundle-audit.config.json` (`bundle-audit: clean - 278 files, 12.0 MB`).

### Fixed

### Removed

---

## 0.9.40 R — 2026-12-26
### Added

- **2D Sheet Takeoff → `.amqty` Export & Record (`7b85d5a`) Interop Parity**:
  - Added deterministic `buildTakeoffAmqtyDocument` (`src/engine/export/quantityLink.ts`) emitting byte-identical `.amqty` (`QuantityLinkDocument` v1, zero wall-clock timestamps, required `project.number` & `phase: null`) from 2D sheet takeoff markups or saved Quantity Link bindings, aligned with Amalgative Record (`draft-handoff.ts`) and Amalgative Draft (`quantityLink.ts`).
  - Added **Export .amqty (Record / Draft)…** (`qlink-export-amqty`) and `.amqty` file-picker support inside `QuantityLinkDialog.tsx`, plus cross-repo drift guard `src/engine/interop/amqty.drift.test.ts` validating against both sibling repositories.
- **Record & `.amqty` Conductor Actions & Command Palette Exposure**:
  - Registered `record.promoteSelection`, `record.pushSelection`, and `export.quantityLinksAmqty` in `documentAndExport.ts` (bringing the command census to **167 actions**, `40/40` tools, `27/27` panels, `8` menus / `348` items, `93` register operations `86 present / 7 partial / 0 signposted / 0 absent`) and exposed **Export Takeoff (.amqty)…** and **Promote to Record Issue (.json)…** in `CommandPaletteDialog.tsx`.
- **20-Locale Record & `.amqty` UI Translations (`WAVE_0943_MESSAGES` & `WAVE_0944_MESSAGES`)**:
  - Added 14 localized keys across all 20 locales (`waveEnMessages.ts`, `waveMessages.ts`) and wired `useT()` across `SignatureRequestDialog.tsx`, `CompareDocumentsDialog.tsx`, `PlanroomView.tsx`, `MarkupsListPanel.tsx`, `QuantityLinkDialog.tsx`, `SubmittalBuilderDialog.tsx`, and `CommandPaletteDialog.tsx`.
- **Amalgative Draft `0.9.30` Full CD Set ZIP Intake & BIM `.amqty` vs. 2D Variance**:
  - Extended `submittalPackage.ts` and `SubmittalBuilderDialog.tsx` to parse Draft `0.9.30` Full CD Set `.zip` bundles (`format: "amalgative-cd-set"`, `sheets-set.pdf`, `project-manual.pdf`, `schedules/{doors,windows,rooms,walls}.csv`, `spec-book.amspec.json`, `sheets-index.csv`), with live sibling drift verification against `Amalgative Draft` (`cdSetPackage.ts`) and `Amalgative Record` (`draft-handoff.ts`).
  - Added direct drag-and-drop & PWA open handling (`App.tsx`) for Draft CD Set / submittal `.zip` packages (auto-opening `sheets-set.pdf` + `project-manual.pdf`, applying `sheets-index.csv` labels, and loading `.amspec` into AI Spec Cross-Check) and `.amqty` files (loading directly as a BIM variance baseline on the active drawing).
  - Registered `document.importCdSet` in `documentAndExport.ts` (**168 actions**, `93` register ops `86 present / 7 partial / 0 signposted / 0 absent`, corpus `785`) and verified Record `6a01dc5`'s cross-repo Redline/Sequence drift guard (`5/5` passing).
  - Added `quantitySnapshotFromAmqty` (`quantityAudit.ts`) and **Load .amqty Baseline** (`bom-amqty-import`) / **Export .amqty** (`bom-amqty-export`) inside `MarkupsListPanel.tsx`'s BOM & Baselines drawer so estimators can diff Draft 3D BIM `.amqty` quantities directly against live 2D sheet takeoff.

### Changed

- **Cold-Boot Entry Chunk Trim (`-169.7 kB`, `< 600 kB`)**:
  - Dynamically loaded PDF annotation import helpers (`appDocumentHelpers.ts`), AI hosts (`App.tsx`), dev-only `aiPanelStore`, `CarryBackDialog` (`CarryOfferBar.tsx`), `CarryOfferBar` (`MenuBar.tsx`), `StatusBarOfflineIndicator` (`StatusBar.tsx`), and post-mount collaboration store subscriptions (`ActivityBar.tsx`), trimming `dist/assets/index-*.js` from **`746.68 kB` (`235.91 kB` gzip) → `576.98 kB` (`178.17 kB` gzip)** (`-22.7%`) with **0 Rollup circular chunk warnings** (`bundle-audit: clean - 274 files, 12.0 MB`).

- **Zero-Warning Rust `rsa 0.10.0` Cleanup & macOS CI Runner Choice**:
  - Replaced deprecated `rsa::RsaPrivateKey` / `rsa::RsaPublicKey` aliases with `rsa::PrivateKey` / `rsa::PublicKey` across `src-tauri/src/ids/signer.rs`, `store.rs`, and `pdf/verify.rs` (`cargo check --tests` and `cargo build` zero warnings; 398/398 Rust tests and 12/12 live desktop raw-IPC smoke checks passing).
  - Added `macos-14` alongside `macos-15` and `macos-latest` in `.github/workflows/macos.yml` `workflow_dispatch` runner choices for manual fallback when `macos-15` queues time out.
- **Expanded Multi-Theme E2E Coverage (`tools/canvas-drive/probe-0952-record-interop.mjs`)**:
  - Added browser `.amqty` determinism assertions and Dark/Light theme viewport & contrast checks for `QuantityLinkDialog` and `SignatureRequestDialog` (14/14 passing, 0 errors).

### Fixed

### Removed

---

## 0.9.39 R — 2026-12-26
### Added

- **Amalgative Record & Server `v0.2.19` Integration (`src/engine/interop/recordBridge.ts`)**:
  - **E-Signature Return Loop & Audit Certificate**: Propagated `signedSha256`, `recordJobId`, and `recordWorkspace` across `signatureRequest.ts`, `signatureRequestStore.ts`, `collabHandoff.ts`, `SignDocumentDialog.tsx`, `SignatureRequestDialog.tsx`, and `App.tsx`'s `sign:document` handler; added `signRequestCanDischarge` parity badge (`Ready to discharge`), `Signed SHA-256` / `Record Job` lines in the Signing Audit Certificate PDF, and **Open in Record** (`amalgative-record://open?kind=record_job&id=...`).
  - **Record `.pickups.json` Round-Trip**: Updated `draftPickups.ts` and `MarkupsListPanel.tsx` to normalize Amalgative Record `exportAnchorsToPickups` payloads (1-based `page` → 0-based, `[x, y, w, h]` → bounds), preserve `rec-anchor-*` IDs when creating markups, and reconcile status/text updates in place with zero duplicates.
  - **Plan Room ↔ Record PDF Sharing & Issue Promotion**: Added `promoteMarkupsToRecordBundle` (`MarkupsListPanel` row menu ▸ **Promote to Record Issue (.json)…**), `promoteDiffRegionsToRecordBundle` (`CompareDocumentsDialog` ▸ **Export Diff Regions for Record (.json)…**), `buildPlanroomRecordBlobRef` (**Copy Record Blob Ref (SHA-256)**), `syncPlanroomBlobToRecord` (**Sync PDF Blob to Record** via `PUT /record/workspaces/:ws/blobs/:sha256` with server-side deduplication), and `pushRecordPromotionToServer` (**Push to Record Server** via `POST /record/workspaces/:ws/events/sync` emitting strictly ordered `record.created` + `anchor.placed` envelopes).
- **Live Record Interop E2E Probe (`tools/canvas-drive/probe-0952-record-interop.mjs`)**:
  - Covers `SignatureRequestDialog` Record return-loop UI (`Signed SHA-256`, **Ready to discharge**, linked `Record Job`, **Open in Record**), idempotent `.pickups.json` `rec-anchor-*` create + update round-trip (0 duplicates), **Promote to Record Issue** menu door, and browser `recordBridge` payload builders.
- **Sibling Audits (`Amalgative Draft 0.9.29`, `Amalgative Record c7a8665`)**:
  - Audited `Draft 7cb0593f..4705a976` (walkthrough 2.0, worker DWG/DXF + pan blit, BIM detail/worksets, 0.9.29 release-gate fixes) and `Record 36a1fcd..c7a8665` (anchor relocation, signing doc hash, payment application slots, separation anchor, multi-sheet AMG-703, `docText appDocs/reveal`); zero breaking changes to Redline's `.amdr`/`.ambd`/`.pickups.json` or Server `v0.2.19` contracts.

### Changed

- **Rust Crypto Pin Upgrade (`src-tauri/Cargo.toml`, `crypto_pins.rs`, `NOTICE`)**:
  - Upgraded `rsa` from prerelease `=0.10.0-rc.18` to stable **`0.10.0`** (`features = ["std", "encoding", "pkcs1v15"]`) and bumped `spki` from `=0.8.0` to **`0.8.1`** (keeping `cms = "=0.3.0-pre.1"` pinned until its stable release); regenerated `NOTICE` / `src/generated/notices.ts` (**739 dependencies** in sync) and passed all **398/398** Rust tests including signing/verification. *(§H6.5 external Adobe Acrobat validation remains owner-verified.)*
- **Vite Manual Chunk Cleanup (`vite.config.ts`)**:
  - Split `draftBimInterop.ts` into `engine-model3d` and removed the artificial `engine-suite` / `engine-ai` manual chunk boundaries, eliminating **all Rollup circular chunk warnings** (`0` warnings; `index-*.js` `745.61 kB`, gzip `235.47 kB`; `bundle-audit: clean - 249 files, 11.9 MB`).

### Fixed

- **Parallel-Load Timing Flake (`src/engine/search/textSearchScale.test.ts`)**:
  - Added a warm-up call before timing `computeVirtualWindow` and raised its parallel CI-load budget from `< 10 ms` to `< 50 ms`, eliminating transient clean-room snapshot flakes.

### Removed

---

## 0.9.38 R — 2026-12-26
### Added

- **Native Rust Prepress Compute Engine (`src-tauri/src/prepress.rs`, `src/engine/print/prepressNative.ts`)**:
  - Added a zero-new-dependency native Rust prepress module (`prepress_analyze_ink`, `prepress_analyze_trap`, `prepress_render_plates`, `prepress_render_tac_heatmap`) mirroring `inkCoverage.ts` for exact numerical parity off the JS thread on desktop builds.
  - Added `prepressNative.ts` with seamless pure-TS fallback on `redline.amalgative.com`, wired into `PrintProductionPanel` and the `prepress.analyzeInk` / `prepress.analyzeTrap` conductor actions.
- **Wave D Dialog 20-Locale i18n (`waveMessages.ts`)**:
  - Added 22 `WAVE_0939_MESSAGES` keys across all 20 locales and wired `useT()` into 18 more high-traffic dialogs (`BatchDialog`, `DraftRevisionDialog`, `EditParagraphDialog`, `EditTextDialog`, `FormResponseExportDialog`, `LegendDialog`, `MacroRunnerDialog`, `ManageDigitalIdsDialog`, `OcrDialog`, `OptimizeDialog`, `OverlayPagesDialog`, `PageSetupDialog`, `PdfaDialog`, `PrintDialog`, `ReplacePagesDialog`, `ScanDialog`, `SplitDocumentDialog`, `WatermarkDialog`) — bringing total localized dialogs to **31**.
- **100% Dialog 20-Locale Coverage (`WAVE_0940_MESSAGES`)**:
  - Added 26 `WAVE_0940_MESSAGES` keys across all 20 locales and wired `useT()` into the final 25 dialogs — achieving **100% `useT()` coverage across every `src/ui/*Dialog.tsx`**.
- **Native Rust Sheet Compare Pixel-Diff Engine (`src-tauri/src/compare.rs`, `src/engine/compare/compareNative.ts`)**:
  - Added a zero-new-dependency native Rust mirror of `pixelDiff.ts` (`compare_diff_rasters`: `inkMask`, separable O(n) `dilate`, `estimateOffset`, affine `resampleInto`, 8-connected cell clustering, reading-order sort, and `maxRegions` cap).
  - Wired into `diffWorker.ts` for desktop rasters `<= 16 MP` while keeping giant >16 MP sheets on the zero-copy transferable Web Worker and web builds (`redline.amalgative.com`) on pure TS.
- **Amalgative Record Support (`Server v0.2.19` / `Cloud v0.2.5`)**:
  - Added `"record_job"` to `SuiteResourceKind`, `CloudProjectLink["kind"]`, `CloudMentionNotification["resourceKind"]`, `mapCloudLinkKind` (`"record-doc"`), and `CollabPanel` Cloud resource filter chips (ignored safely by Redline's handoff parser, matching `mail_thread`).
  - Added `"record"` (`Record`) to `ServerServicesSchema`, `ServerServiceKey`, and `disabledServerServices` for live `/info` service toggle reporting.
- **Native Rust Visual Search Matcher (`src-tauri/src/visual_match.rs`, `src/engine/search/visualMatchNative.ts`)**:
  - Added a zero-new-dependency native Rust ZNCC pyramid template matcher (`search_visual_match`) mirroring `visualMatch.ts` (integral images, 7-angle rotation, coarse-to-fine refinement, overlap NMS).
  - Wired into `matchWorker.ts` for desktop rasters `<= 16 MP` (encoding `Float32Array` as LE bytes → base64), keeping web builds and oversized >16 MP sheets on the transferable Web Worker.
- **Repeatable Rust `--release` vs JS Compute Benchmark (`tools/bench-rust-vs-js.mjs`, `src-tauri/src/lib.rs`)**:
  - Added `#[ignore] bench::bench_rust_compute` and `node --import tsx tools/bench-rust-vs-js.mjs` measuring identical workloads across all 10 kernels: `ocr_detect_skew` (**8.46x**, 202.416 ms → 23.937 ms), `dynamic_fill` (**5.55x**, 29.607 ms → 5.336 ms), `visual_match_template` (**4.75x**, 7.757 ms → 1.633 ms), `ocr_despeckle` (**4.46x**, 3.244 ms → 0.727 ms), `prepress_analyze_ink` (**2.80x**, 1.515 ms → 0.542 ms), `compare_diff_rasters` (**2.69x**, 69.046 ms → 25.699 ms), `prepress_analyze_trap` (**1.36x**, 151.728 ms → 111.770 ms), `prepress_render_tac_heatmap` (**1.16x**, 23.521 ms → 20.339 ms), `ocr_deskew` (**1.13x**, 14.884 ms → 13.138 ms), `prepress_render_plates` (**1.07x**, 45.241 ms → 42.441 ms).
- **Native Rust OCR Preprocessing Engine (`src-tauri/src/ocr_preprocess.rs`, `src/engine/ocr/ocrPreprocessNative.ts`)**:
  - Added zero-new-dep Sobel + Hough skew detection (`ocr_detect_skew`), inverse-mapped bilinear rotation (`ocr_deskew`), and 8-connected despeckle (`ocr_despeckle`, full-component flood safety), wired into `src/engine/ocr/worker.ts` for desktop scans `<= 16 MP` with transparent Worker/JS fallback.
- **Native Rust Dynamic Fill Raster Engine (`src-tauri/src/dynamic_fill.rs`, `src/engine/measure/dynamicFillNative.ts`)**:
  - Added zero-new-dep `measure_dynamic_fill` (1-byte/px ink mask, Chebyshev gap dilation, 4-connected iterative flood fill, Moore boundary trace, Douglas-Peucker simplification, bisector outset honoring `INK_EDGE_PX`), wired into `src/engine/measure/dynamicFillRun.ts` for desktop sheets `<= 32 MP` with transparent JS fallback.
- **Zero-Base64 Raw Binary Tauri v2 IPC (`src-tauri/src/raw_ipc.rs`)**:
  - Upgraded all 5 native Rust compute engines (`prepress`, `compare`, `visual_match`, `ocr_preprocess`, `dynamic_fill`) from base64 JSON strings to raw `InvokeBody::Raw` (`Uint8Array`) inputs and `tauri::ipc::Response` (`ArrayBuffer`) outputs, removing all base64 encode/decode overhead and raising the desktop fast-path guard from `16 MP` to `32 MP`.
- **Native Rust STEP & IFC 3D Geometry Tessellator (`src-tauri/src/step.rs`, `src-tauri/src/ifc_geometry.rs`, `src/engine/model3d/ifcGeometryNative.ts`)**:
  - Added zero-new-dep ISO 10303-21 STEP parser (`step.rs`) and full IFC geometry tessellator (`ifc_geometry.rs`: extrusions, swept disk solids, revolved solids, faceted B-reps, triangulated/polygonal face sets, mapped items, half-space clipping, opening voids, surface styles, `Pset_AmalgativeMep.System` colors) returning a single packed binary `tauri::ipc::Response`.
  - Wired into `ifcGeometryWorker.ts` (`extractIfcMeshesAsync`) with transparent Web Worker / pure-TS fallback on `redline.amalgative.com`. Verified **4.72x** speedup on `fixtures/model-building.ifc` (`0.562 ms` JS → `0.119 ms` Rust `--release`; 3/3 Rust tests passing).
- **Wave 8 Worker Audit (Kept in JS/Web Workers) & Live Tauri Raw-IPC Smoke Runner (`tools/tauri-ipc-smoke.mjs`)**:
  - Benchmarked the 3 remaining workers (`textSearchWorker.ts`, `scheduleWorker.ts`, `autoTagWorker.ts`) and kept all 3 in JS/Web Workers (zero new Cargo deps; preserves ECMAScript `RegExp` and `pdf-lib` PDF/UA semantics): `matchIndexedPage` across 100 pages / 16,000 hits **`48.75 ms`**, `extractSchedulesFromPage` (20×6 ruled grid) **`0.42 ms`**, `saveTaggedCopy` (`fixtures/sample.pdf`, `exposeTextRuns: true`) **`64.68 ms`**.
  - Added `tools/tauri-ipc-smoke.html` + `tools/tauri-ipc-smoke.mjs` to exercise all 10 native Rust compute commands live inside the real Tauri v2 WebKitGTK desktop binary over raw binary IPC (`InvokeBody::Raw` + `tauri::ipc::Response`).
- **Core Shell Chrome 20-Locale i18n (`WAVE_0941_MESSAGES`)**:
  - Added 37 keys across all 20 locales and wired `useT()` into `SignatureBanner.tsx` and `PropertiesBar.tsx`.
- **Final Shell-Chrome 20-Locale i18n (`WAVE_0942_MESSAGES`)**:
  - Added 93 keys across all 20 locales and wired `useT()` into the final 8 interactive top-level widgets in `src/ui/` (`ReadAloudBar`, `ThemeSelect`, `ProfileSelect`, `ProfileCreator`, `SheetDisplaySelect`, `FontPicker`, `MediaCaptureControls`, `SlipSheetVisualPreview`) — preserving `SHEET_DISPLAY_LABELS` for tests and non-React callers.
- **Zero-Dep Multi-Core Rust Compute (`std::thread::scope`)**:
  - Added shared `raw_ipc::thread_count` (capped at 8) and parallelized `ocr_preprocess.rs` (`calculate_skew_angle`, `rotate_bilinear`), `prepress.rs` (`analyze_trap_risks`, `render_plate_preview_rgba`, `render_tac_heatmap_rgba`), `compare.rs` (`dilate` horizontal/vertical sweeps), and `visual_match.rs` (7-angle rotation matching) with deterministic tie-breaking and zero new Cargo dependencies.
  - Updated `--release` benchmark across all **11/11** kernels (all faster in Rust, **1.96x–26.83x**): `ocr_detect_skew` **26.83x** (`119.650 → 4.459 ms`), `ifc_extract_meshes` **6.94x** (`0.444 → 0.064 ms`), `prepress_render_plates` **5.61x** (`36.818 → 6.562 ms`), `prepress_analyze_trap` **5.47x** (`96.816 → 17.710 ms`), `prepress_render_tac_heatmap` **4.78x** (`18.566 → 3.887 ms`), `visual_match_template` **3.89x** (`5.581 → 1.433 ms`), `ocr_deskew` **3.87x** (`8.211 → 2.122 ms`), `dynamic_fill` **2.90x** (`14.049 → 4.838 ms`), `compare_diff_rasters` **2.72x** (`40.720 → 14.964 ms`), `prepress_analyze_ink` **2.27x** (`0.847 → 0.373 ms`), `ocr_despeckle` **1.96x** (`2.197 → 1.121 ms`).
- **Sibling Interop & Crypto Pins Audit**:
  - Audited `Amalgative Draft` (`7cb0593f..7e94d67c`: FDM slicer/workers, AMDR bulk load, 2D/3D render speedups, lazy-split `-575 KB` cold boot; zero breaking changes to Redline's `.amdr`/`.ambd` importer) and `Amalgative Record` (`36a1fcd`: sign-to-discharge loop, pixelDiff, §8 portal links & Server v0.2.19 DAV feeds; Redline already ships `"record_job"` / `"record"`).
  - Checked Rust crypto pins: `rsa = "0.10.0"` is now stable published, while `cms = "0.3.0-rc.2"` remains prerelease. Deliberately keeping `=0.10.0-rc.18` pinned for `0.9.38 R` until a §H6.5 Adobe Acrobat external signature validation pass is scheduled post-`0.9.38`.

### Changed

- **Cold-Boot Entry Chunk Split (`App.tsx`, `dockLayout.tsx`)**:
  - Switched `SUBJECT` import in `App.tsx` from `../engine/tools/tools` to `../engine/tools/shared` and lazy-split `ViewportPanel` behind `lazyPanel(..., "Loading sheet…")` with a non-blocking preload in `openDocument`, trimming the main entry chunk from **`984.76 kB` → `678.09 kB`** (**`-306.67 kB` / `-31.1%`**, `ViewportPanel` split to `222.97 kB`).

### Fixed

- **Release-mode Rust test compilation (`src-tauri/src/ocr/mod.rs`)**:
  - Broadened `current_triple()` from `#[cfg(debug_assertions)]` to `#[cfg(any(debug_assertions, test))]` so `cargo test --release` compiles cleanly.

### Removed

---

## 0.9.37 R — 2026-12-24
### Added

- **Sequence `v0.9.42` Submittal `.zip` & `.amspec` Interop (`submittalPackage.ts`, `SubmittalBuilderDialog`)**:
  - Extended `parseSubmittalPackageZip` to extract `generator`, `finish-schedule.csv`, and bundled `.pdf` deliverables (`transmittal-cover.pdf`, `design-board-sheets.pdf`).
  - Importing a Draft or Sequence submittal `.zip` in `SubmittalBuilderDialog` now auto-queues any bundled PDFs directly into the binder item list and surfaces finish-schedule / PDF counts in the summary banner.
  - Added sibling drift checks for `Amalgative Sequence`'s `submittalPackageZip.ts` and `amspec.ts`.
- **High-Traffic Dialog 20-Locale i18n Wave (`waveMessages.ts`)**:
  - Added 37 `WAVE_0938_MESSAGES` keys across all 20 locales and wired `useT()` across 13 high-traffic dialogs (`CalibrationDialog`, `CombineDialog`, `CompareDocumentsDialog`, `CreatePageLabelsDialog`, `ExportFormatDialog`, `ExtractPagesDialog`, `FlattenDialog`, `HeaderFooterDialog`, `PreflightDialog`, `SanitizeDialog`, `SecurityDialog`, `SignDocumentDialog`, `TaggedCopyDialog`).
- **Context Menu Keyboard Navigation (`ContextMenu.tsx`, `contextMenuNav.ts`)**:
  - Added full `ArrowDown`, `ArrowUp`, `Home`, `End`, `Enter`, `Space`, RTL-aware `ArrowRight`/`ArrowLeft` submenu navigation, and `Escape` submenu-first dismissal with `.ctx-focused` visual highlight and `scrollIntoView`.
- **QR Code Vector Stamp Generator (`qrStamp.ts`, `CustomStampDialog.tsx`)**:
  - Added a zero-dependency pure-TS QR Code encoder (Byte mode, Versions 1–6, EC Level M) and a **QR Code** tab (`stamp-tab-qr`) in `CustomStampDialog` that previews and saves crisp vector SVG QR stamps with optional captions for title blocks and field sheets.
- **PDF/UA, Prepress & Revision Matrix Conductor Actions (`documentAndExport.ts`)**:
  - Registered `accessibility.audit`, `accessibility.saveTaggedCopy`, `prepress.setOverlays`, and `compare.revisionMatrix` conductor actions for automated accessibility checks, live TAC/trap overlay toggling, and set-vs-set revision matrices.

### Changed

- **100% Side-Panel 20-Locale Coverage (`waveMessages.ts`)**:
  - Added 24 `WAVE_0937_MESSAGES` keys across all 20 locales and wired `useT()` into the remaining 15 UI-text side panels (`AiPanel`, `ComparePanel`, `LinksPanel`, `RedactionPanel`, `SetsPanel`, `SpacesPanel`, `StitchingPanel`, `VersionPanel`, `AttachmentsPanel`, `FieldMediaPanel`, `FolderPanel`, `HistoryPanel`, `PalettesPanel`, `StampCollectionPanel`, `TakeoffHangerPanel`), reaching `26/26` localized panels (`ViewportPanel` is a pure canvas wrapper).
- **Lazy-Loaded Non-English i18n Locale Packs & MenuBar Dialogs (`runtime.ts`, `MenuBar.tsx`, `vite.config.ts`)**:
  - Extracted zero-duplication English-only dictionaries (`enMessages.ts`, `extraEnMessages.ts`, `waveEnMessages.ts`) into `engine-i18n-en` and moved the 19 non-English locale packs into an on-demand `engine-i18n-locales` chunk loaded automatically when `behavior.language !== "en"`.
  - Lazy-loaded `HelpDialog` and `ShortcutsCheatsheetDialog` inside `MenuBar.tsx` to trim the startup entry chunk.

### Fixed

### Removed

---

## 0.9.36 R — 2026-12-24
### Added

- **Live Main-Viewport Trap/Knockout Overlay & `prepress.analyzeTrap` Action (`PrintProductionPanel`, `Viewport`)**:
  - Extended `useAppStore` (`store.ts`) and `Viewport.tsx` so enabling **Highlight trap / knockout edges (cyan overlay)** (`pp-trap-heatmap-toggle`) composites the trap/knockout edge overlay live over the main PDF viewport alongside the TAC heatmap in a single downsample pass.
  - Registered the `prepress.analyzeTrap` conductor action (`documentAndExport.ts`) to inspect any open sheet for high-contrast CMYK plate transitions and suggested trap widths.
- **Draft Submittal `.zip` → Transmittal & AI Spec Cross-Check (`SubmittalBuilderDialog`, `aiSpecActions`)**:
  - Importing a Draft `amalgative-submittal-package` `.zip` now auto-populates blank transmittal comments (`formatSubmittalTransmittalNote`), accepts `.zip` packages directly inside AI Spec Cross-Check (`extractTextFromSpecFile`), and offers a one-click **Cross-Check Spec in AI** button (`submittal-draft-crosscheck-btn`) when `.amspec` data is bundled.
- **Prepress Trap Sensitivity, `prepress.analyzeInk`, `bookmark.auditAll` & Formula Presets**:
  - Added a **Trap Sensitivity** selector (`pp-trap-threshold`: `60% Strict` / `85% Standard` / `120% Relaxed`) in `PrintProductionPanel` synced live to the main viewport overlay.
  - Registered `prepress.analyzeInk` (`documentAndExport.ts`) and `bookmark.auditAll` (`navigation.ts`) conductor actions.
  - Added one-click AEC formula quick-presets (`+10% Waste`, `+5% Area`, `Vol (A×D)`, `Count × 100`) inside the Markups List formula column editor (`mk-formula-presets`).
- **Draft `1a65b18c` `.amdr`/`.ambd` `studios` Metadata Compatibility**:
  - Extended `ambd.ts` to expose sorted top-level `studios` keys (`studioKeys` + `root.properties.Studios`), and added `.amdr` regression coverage (`draftConvert.test.ts`).

### Changed

- **Light Mode Contrast & Theme Token Polish (`tokens.css`)**:
  - Replaced hardcoded dark-mode pastel badge colors on `.m3d-pin-badge.open`, `.m3d-pin-badge.resolved`, `.field-badge-offline`, and `.mk-pickup-badge--spatial` with WCAG-aware `var(--danger)`, `var(--selection)`, and `color-mix(...)` tokens for crisp legibility in Light, Dark, and OLED themes.
- **20-Locale Panel Chrome Catch-Up (`waveMessages.ts`)**:
  - Added 15 `WAVE_0935_MESSAGES` strings (`BookmarksPanel`, `PrintProductionPanel`, `SubmittalBuilderDialog`) plus 25 `WAVE_0936_MESSAGES` strings across all 20 locales for `PagesPanel`, `LayersPanel`, `SearchPanel`, `PropertiesPanel`, `MeasurementsPanel`, `SignaturesPanel`, and `PrintProductionPanel`.
- **Leaner `engine-pdf` Chunk (`vite.config.ts`)**:
  - Split heavy 3D/BIM parsers (`engine-model3d`), cold browser signing (`engine-web-sign`), and Office XML exporters (`engine-office`) out of `engine-pdf` (cycle-free).

### Fixed

### Removed

---

## 0.9.35 R — 2026-12-24
### Added

- **Draft `v0.9.25` Submittal Package Import & Record `.amspec` Drift Check (`SubmittalBuilderDialog`)**:
  - Added pure-TS `parseSubmittalManifest` / `parseSubmittalPackageZip` (`submittalPackage.ts`) for `amalgative-submittal-package` v1 ZIP bundles (manifest, `sheets-index.csv`, `elements-summary.csv`, `quantity-takeoff.csv`, `submittal-log.csv`, and `spec-book.amspec.json`), wired **Import Draft .zip** (`submittal-draft-zip-import`) into `SubmittalBuilderDialog`, and extended sibling drift guards to cover `Amalgative Draft` and `Amalgative Record`.
- **Bookmarks Audit One-Click Repair & Auto-TOC from Page Labels (`BookmarksPanel`)**:
  - Added `repairBookmarks` and `buildBookmarksFromPageLabels` (`bookmarkAudit.ts`), **Fix Issues** (`bmk-audit-repair-btn`) inside the Bookmark Audit card, **Generate from Page Labels** in the Export menu, and `bookmark.repair` / `bookmark.generateFromLabels` conductor actions.
- **Prepress `7A+` Trap & Knockout Edge Diagnostics (`PrintProductionPanel`)**:
  - Added `analyzeTrapAndKnockoutRisks` and `renderTrapOverlayRgba` (`inkCoverage.ts`), a **Highlight trap / knockout edges (cyan overlay)** toggle (`pp-trap-heatmap-toggle`), and a **Trap / knockout risk** readout (`pp-trap-summary`) inside Print Production.
- **20-Locale i18n Catch-Up for `Post-0.9.34` UI Strings**:
  - Translated 6 new strings (`submittal.importDraftZip`, `bmk.fixIssues`, `bmk.generateFromLabels`, `pp.trapOverlay`, `pp.trapRisk`, `pp.trapNone`) across all 20 locales (`waveMessages.ts`) and wired them into `SubmittalBuilderDialog`, `BookmarksPanel`, and `PrintProductionPanel`.

### Changed

- **Startup Entry Bundle Below `1 MB`**:
  - Lazy-loaded `FileChooser`, `ChooserThumbnail`, `ApprovalDialog`, `ConfirmDialog`, `PromptDialog`, and `PasswordDialog` in `App.tsx`, and split `engine-suite` (`src/engine/ai/`, `src/engine/interop/`) and `engine-pdf` (`pages`, `measure`) chunks in `vite.config.ts`, reducing `dist/assets/index-*.js` from `1,097.85 kB` (`346.68 kB` gzip) to under `1,000 kB`.

### Fixed

### Removed

---

## 0.9.34 R — 2026-12-24
### Added

- **BCF 3.0 Camera Direction & Pin Priority Controls (`Model3DPanel`)**:
  - Added `orbitFromCameraDirection` (`bcf.ts`) and extended `framePoint` in `Model3DPanel` to orient the 3D camera from imported BCF 3.0 `<CameraDirection>` and `<FieldOfView>` when focusing pins.
  - Added priority filter chips (`m3d-pin-priority-filter`), per-pin priority cycling (`Low` / `Normal` / `High` / `Critical`, `m3d-pin-priority-*`), and inline **Assign** editing (`m3d-pin-assign-*`) inside the 3D Issue Pins list.
- **Bookmarks Audit & Outline Export (`BookmarksPanel`)**:
  - Added `auditBookmarks`, `bookmarksToMarkdown`, and `bookmarksToCsv` (`bookmarkAudit.ts`), **Audit** (`bmk-audit-btn`) and **Export ▾** (`bmk-export-btn`) controls in `BookmarksPanel`, plus `bookmark.audit` and `bookmark.export` conductor actions.
- **20-Locale i18n Catch-Up for `Post-0.9.33` UI Strings**:
  - Translated 9 new 3D pin priority/assignee and disabled-service notice keys across all 20 locales (`waveMessages.ts`) and wired them into `Model3DPanel` and `CollabPanel`.

### Changed

- **Startup Entry Bundle Trim**:
  - Lazy-loaded `OnboardingTourDialog`, `FieldQuickBar`, `ReadAloudBar`, `printRun`, and deferred `registerConductorActions()` via dynamic `import()` (`App.tsx`, `useBatchOperations.ts`), reducing `dist/assets/index-*.js` from `1,343.95 kB` (`423.59 kB` gzip) to `1,097.85 kB` (`346.68 kB` gzip) (`-246.10 kB` / `-18.3%`).
- **Expanded `ServerWebhookEvent` Union**:
  - Synced `ServerWebhookEvent` (`cloudClient.ts`) with all Server `v0.2.17` outbound webhook events including `service.toggled`, `mailshare.revoked`, `auth.session.revoked`, `member.updated`, and `backup.downloaded`.

### Fixed

- **Fail-Fast `503 service disabled` Handling & `CollabPanel` Service Gating**:
  - Stopped `PlanroomSession.fetchPdf` and `HuddleSession.fetchDocument` from retrying deliberate Server `v0.2.17` `503 { error: "service disabled", service }` responses, normalized them to `reason: "service_disabled"` across `planroomClient.ts` and `huddleClient.ts`, marked them non-retryable in `classifyUploadFailure`, and gated `CollabPanel` Mail Share / Redline UI when `mailShares` or `redline` are disabled.

### Removed

---

## 0.9.33 R — 2026-12-24
### Added

- **Draft `v0.9.23` Wave 9 — IFC4 MEP Ports & System-Colored Meshes**:
  - Mapped `IFCDISTRIBUTIONPORT`, `IFCRELCONNECTSPORTTOELEMENT`, `IFCRELCONNECTSPORTS`, `SectionProfile`, and `NominalSizeMm` into flat **Identity** keys (`PortCount`, `ConnectedPorts`, `SectionProfile`, `NominalSizeMm`) in `ifc.ts` and `inspector.ts`.
  - Colored tessellated IFC4 MEP segments (`IFCDUCTSEGMENT`, `IFCPIPESEGMENT`, `IFCCABLECARRIERSEGMENT`) by `Pset_AmalgativeMep.System` in `ifcGeometry.ts`, matching `.ambd` system colors and the `Model3DPanel` **Legend**.
- **Takeoff Summary Upgrades & Markups List `Ctrl/Cmd+A`**:
  - Added **Cost Code** grouping and column across PDF, CSV, and `.xlsx` summary exports (`summaryTemplates.ts`, `summaryReport.ts`, `markupsExport.ts`, `exportXlsx.ts`, `settings/schema.ts`, `SummaryReportDialog.tsx`).
  - Added **Selected markups only** scope checkbox (`summary-selected-only`) in `SummaryReportDialog` when rows/markups are selected, filtering PDF, CSV, and `.xlsx` reports (`useDocumentActions.ts`, `App.tsx`).
  - Added `Ctrl/Cmd+A` inside `.mk-list` to select all currently filtered rows (`MarkupsListPanel.tsx`).
- **Status Bar Tablet `CAD (N) ▾` Badge & Calibration Notice**:
  - Displayed the active constraint count badge on the compact tablet `CAD ▾` button (`CAD (N) ▾` when Snap, `ORTHO`, `POLAR`, or `OTRACK` are enabled) and added a status notice when selecting **Calibrate (Measure Two Points)…** (`StatusBar.tsx`).
- **Inbound `?open=` Deep-Link Parity**:
  - Unwrapped single-level `?open=` wrapper URLs (`amalgative://`, `amalgative-redline://`, `https://`) with a depth guard of `1` in `collabHandoff.ts`, and stripped `open` in `consumeCollabHandoffFromWindow()`.
- **Amalgative Server `v0.2.17` & Cloud `v0.2.3` Service-Toggle Interop**:
  - Parsed the live `services` snapshot from `GET /info` (`serverAuthClient.ts`), added `isServerServiceEnabled` / `disabledServerServices` helpers, displayed disabled services in `ServerAccountSection`, gated DAV copy buttons and `SignatureRequestDialog` routing when `mailDav` or `redline` are disabled, and classified `503 { error: "service disabled", service }` across `serverAuthClient.ts`, `signRequestsClient.ts`, and `resumableUpload.ts`.
- **Batch Summary Grouping Parity & 20-Locale i18n Catch-Up**:
  - Added `Space`, `Layer`, and `Cost Code` to **Group by** in `BatchDialog` and passed embedded `spaceOf`/`layerOf` into `buildSummary` (`batch.ts`).
  - Translated `summary.costCode`, `summary.selectedOnly`, `status.calibrateTwoPoints`, and `status.calibrateNotice` across all 20 locales (`waveMessages.ts`) and wired them into `SummaryReportDialog` and `StatusBar`.
- **BCF 3.0 Metadata & Camera Round-Trip Parity**:
  - Preserved `<Priority>`, `<AssignedTo>`, `<CameraDirection>`, and `<FieldOfView>` on BCF 3.0 `.bcfzip` export/import and `Model3DPanel` pin cards (`bcf.ts`, `section.ts`, `Model3DPanel.tsx`). Note: COBie 7-sheet ZIP authoring stays in Amalgative Draft (`v0.9.23`), and `/projects/:id/bcf/topics` server pull awaits Amalgative Server support.

### Changed

### Fixed

- **Markups List Multi-Select Double-Click Shift**:
  - Moved the multi-select batch toolbar (`mk-batch-edit-bar`) below the scrolling table container (`MarkupsListPanel.tsx`) so collapsing from 2+ selected rows to 1 row never shifts rows upward mid-double-click.

### Removed

---

## 0.9.32 R — 2026-12-23
### Added

- **Draft `v0.9.22` Wave 8 — IFC4 MEP & `.amfam` Metadata Parity**:
  - Mapped `Pset_AmalgativeMep` (`System`, `Shape`, `WidthMm`/`HeightMm`/`DiameterMm`, `ElevationMm`, `SlopePct`) and `Pset_AmalgativeFamily` (`FamilyTypeId`, `FamilyTypeName`, `ConnectorCount`) into flat **Identity** keys in `ifc.ts` and `inspector.ts` while preserving original `<SetName>.<PropName>` entries — IFC4 exports from Draft now unlock the same `MEP Systems` filter chips and **MEP Only** clash preset as `.ambd` files.
- **3D MEP System Color Legend (`Model3DPanel`)**:
  - Added a compact **Legend** toggle (`m3d-mep-legend-toggle`) beside the `MEP Systems` chips displaying color swatches matching `.ambd` system colors.
- **Linux AppStream Metadata & macOS Runner Recovery**:
  - Added `src-tauri/linux/com.amalgative.redline.metainfo.xml` and bundled it across `.deb`, `.rpm`, and `.AppImage` in `tauri.conf.json`.
  - Restored `macos-15` default runner (with `macos-latest` dispatch option) in `.github/workflows/macos.yml` after GitHub retired `macos-14-arm64-us-default`.

### Changed

### Fixed

### Removed

---

## 0.9.31 R — 2026-12-23
### Added

- **Amalgative Server `v0.2.15` & Cloud `v0.2.1` Interop**:
  - Adopted the flat `/me/spaces` (`spaces[]`) response in `serverAuthClient.ts` (`normalizeMySpaces`) with legacy `planrooms`/`draftSpaces` fallback, displaying readable space kinds (`Plan Room`, `Draft Space`, `Huddle`, `Sequence`) and roles in `CollabPanel`.
  - Added `Quota exceeded:` error normalization in `resumableUpload.ts` for Cloud `v0.2.1` `402` seat quota and `413` storage quota responses.
- **3D BIM MEP System Filtering & Clash Preset (`Model3DPanel`)**:
  - Added collapsible `MEP Systems` filter chips (`m3d-mep-systems`) to isolate native MEP runs by `MepSystem`, plus a **MEP Only** / **All Pairs** clash rule preset (`m3d-clash-mep-preset`).
- **Responsive Compact `CAD ▾` Status Bar Control**:
  - Collapsed Snap, `ORTHO (F8)`, `POLAR (F10)`, and `OTRACK (F11)` into a single `CAD ▾` popover (`sb-cad-compact`) at `<= 1160px` so tablet and narrow viewports keep drafting precision controls accessible without horizontal overflow.
- **Office Export Fidelity (`.docx` & `.pptx`)**:
  - Merged text runs sharing a visual baseline (`|a.y - b.y| <= 3`) before heading detection, deduplicated standalone heading lines from DOCX body prose, applied Word hanging indents (`left="360"`, `hanging="180"`) to bullet/numbered list items, and surfaced the first detected sheet heading as `slideTitle` in PPTX slide headers.
- **Amalgative Draft `v0.9.21` / Wave 6 Interop (`.ambd` Custom Families & Back-Reference Callouts)**:
  - Rendered placed `.ambd` custom `.amfam` components (`customFamilies` `solids3D`: `box`, `cylinder`, `extrusion`) with `types[]` variant scaling, `rotationDeg`, `ifcClass`, `specCode`, and MEP `connectors` metadata in **Identity** (`ambd.ts`, `inspector.ts`).
  - Added `See {index}/{sheet}` back-reference callout matching to Auto-Hyperlink (`autoLink.ts`) and Callout Audit (`calloutAudit.ts`).
- **Markups List & Takeoff Productivity**:
  - Added a **This Page** quick-filter chip (`mk-chip-this-page`) beside the status chips in `MarkupsListPanel`.
  - Enabled inline double-click editing for the `Author` column and fixed undoable `costCode`/`author` change checks in `patch`.
  - Added **Copy TSV** (`mk-batch-copy-tsv` & `Ctrl/Cmd+Shift+C`) to copy visible columns of selected rows as tab-separated values.
- **3D Active-Filter Reset Badge & CI/E2E Hardening**:
  - Added active-filter count & one-click reset (`Show All (N)`) on `m3d-showall-btn` in `Model3DPanel`.
  - Switched default `macos bundles` CI runner in `.github/workflows/macos.yml` from `macos-15` to `macos-14` with a `runner` dispatch override to avoid queueing cancellations.
  - Added `probe-0947-bim-collab-mklist.mjs` covering `.ambd` MEP/custom families, filter chips, `Show All (N)`, 3D tree quick-search, `This Page`, inline `Author`, `Copy TSV`, and Collaboration `My Spaces`.
- **Draft Wave 7 Sheet Composer Round-Trip (`amalgative-redline-status` v1)**:
  - Extended `parseDraftPickupPackage` and `previewDraftPickupReconcile` (`draftPickups.ts`) plus `MarkupsListPanel`'s **Import Draft Pickups** flow to ingest Draft's Sheet Composer resolution report JSON (mapping `sheetNumber` via page labels, mm → pt centers, `resolved` → `Back-Checked` / `For Pickup`, and label fallback matching).
- **3D Tree Quick-Search & Forms Reset Toolbar**:
  - Expanded `Model3DPanel` tree filtering to match node labels, `ifcType`, and all BIM/MEP/spec properties (shown for `>= 2` nodes) with a live match counter (`m3d-tree-filter-count`) and clear button (`m3d-tree-filter-clear`).
  - Added a direct **Reset** button (`forms-reset-btn`) to the `FormsPanel` toolbar reusing the existing confirmed `resetForm` handler.
- **20-Locale i18n Catch-Up (`0.9.29`–`0.9.31` Wave)**:
  - Added 12 translated keys across all 20 locales in `waveMessages.ts` (`status.cadAids`, `markups.thisPage`, `markups.copyTsv`, `markups.editColumn`, `m3d.mepSystems`, `m3d.mepOnly`, `m3d.allPairs`, `m3d.showAll`, `m3d.filterTreePlaceholder`, `forms.sortByDeps`, `forms.reset`, `a11y.markMissingDecorative`) and wired them into `StatusBar`, `MarkupsListPanel`, `Model3DPanel`, `FormsPanel`, and `AccessibilityDialog`.

### Changed

### Fixed

### Removed

---

## 0.9.30 R — 2026-12-23
### Added

- **Amalgative Draft `v0.9.20` BIM / `.ambd` 3D Fidelity Parity**:
  - Rendered custom wall elevation profiles (`elevationProfile` — sloped clerestories, gable peaks, stepped parapets) with trapezoidal surface area math and matching `ExtFinish`/`IntFinish` veneer clipping.
  - Added full curtain wall grid rule parsing (`fixedDistance`, `fixedNumber`, `explicit`), instance-level `gridOverrides` (`move`/`remove`/`add`), and per-cell `panelTypes` swaps (`spandrel`/`solid`/`empty`/`glass` with dedicated `SpandrelPanels` meshes).
  - Added native MEP-in-BIM run hosting (`mepKind: "mepRun"`): mapped to `IfcDuctSegment` / `IfcPipeSegment` / `IfcCableCarrierSegment` with exact system colors, sloped Z endpoints, **Identity** inspector properties (`MepSystem`, `MepShape`, `MepSizeMm`, `MepElevationMm`, `MepSlopePct`, `MepSleeveFor`), and native MEP clash classification tokens.
- **Markups List Keyboard & Inline Editing**:
  - Enabled inline double-click editing for the `Cost Code` column.
  - Added keyboard row navigation inside `.mk-list` (`ArrowUp`/`ArrowDown`, `Shift+Arrow` range selection, `Home`/`End`, `Space` to toggle checkmarks, `Enter` to jump to markup, and `F2` to rename `Subject`).
- **Forms `/CO` Auto-Sort & Live AcroJS Canvas Styling**:
  - Added **Sort by Dependencies** (`forms-calc-autosort`) in `FormsPanel` `/CO` (guarded when circular references exist).
  - Added live `fieldUiPatches` state and canvas painting in `paintFormFields` so AcroJS `hidden`, `readonly`, `required`, and `fillColor` updates apply immediately without reloading.
- **Accessibility Tag Page-Jump & Bulk Decorative Remediation**:
  - Added clickable `/Pg` page badges (`p.N`) on structure tag rows in `AccessibilityDialog` to jump straight to the tag's sheet.
  - Added **Mark Missing-Alt Figures Decorative** (`a11y-mark-missing-artifacts`) to bulk-mark `Figure`/`Formula`/`Form` tags lacking `/Alt` text as `/Artifact`.
- **Automated Probes**: Added `probe-0945-v0929.mjs` (`v0.9.29` + Markups List/A11y/Forms E2E, 21/21) and `probe-0946-tablet-field.mjs` (`1024×768` Dark & `768×1024` Light tablet/field sweep, 9/9).

### Changed

### Fixed

### Removed

---

## 0.9.29 R — 2026-12-22
### Added

- **Amalgative Suite Interop (`.amspec`, `SpecManifest` & Draft `0.9.19` BIM Fidelity)**:
  - Added pure-TS `.amspec` (`SpecDocument`) and `SpecManifest` parsers/adapters with submittal extraction, AI Spec Cross-Check ingestion (`AiPanel` accepts `.amspec` / `.json`), `specManifestFindings` severity mapping, direct `.amspec` submittal checklist matching (`ai-submittal-checklist`), and `LinksPanel` **Load .amspec** target loading for callout audits.
  - Added live cross-repo `.amspec` drift guard (`amspec.drift.test.ts`) against `Amalgative Draft`, plus Sequence `0.9.40` `.ambrand.json` Brand Kit import in `SubmittalBuilderDialog` (`submittal-brand-import`).
  - Upgraded Draft `.ambd` 3D rendering for `flipHand` / `flipFacing` doors (3-sided frame, threshold, lever handles), windows (4-sided frame, protruding sill, mullion/transom), multi-layer wall finish veneers (`extSkin` / `intSkin`), elevation-sorted levels, embedded `.amspec` counts, `Draft Section Views` quick-cut buttons, and thermal/fire/spec property propagation (`uValue`, `rValue`, `fireRatingHours`, `SpecItemId`) in `Model3DPanel` & inspector.
  - Added `validateQrInviteUrl` credential/token refusal guard matching Sequence `0.9.40`.
- **Markups List vNext**:
  - Inline formula input with live syntax validation when creating `formula` columns from the column chooser, plus inline **Edit Column / Formula…** (`mk-col-editor`) on custom column header menus.
  - String/field variable resolution (`Status`, `Subject`, `CostCode`, `Author`, `Type`, and string custom columns) inside `evaluateCustomColumn` so `IF(...)` text conditions evaluate live.
  - Multi-select batch edit bar expanded with custom fields, stroke color, **Fill Color**, **Opacity**, and **Check / Uncheck** controls.
  - Portable `.amviews.json` saved-views export and import (including referenced custom columns), inline saved-view **Rename**, and column-width (`colWidths`) persistence in `ListArrangement`.
- **Clickable Status Bar Page Size & Mixed-Size Detection**: Clicking the center Page Size readout opens **Page Setup / Normalize**, flags mixed sheet sizes detected in loaded pages (`· mixed`), and clarifies when a sheet's scale is inherited from its Set default.
- **PDF/UA Tag Authoring & Heading Hierarchy Audit**: Added `auditHeadingHierarchy` (flags skipped levels like `H1 → H3` and empty headings) with a **Jump to heading** button (`a11y-heading-jump`), inline `/T` title editing, and active-page `/Pg` attachment when adding structure tag nodes in `AccessibilityDialog`.
- **AcroJS Calculation Order Diagnostics**: Added `recalculateFormFieldsWithResult` surfacing AcroJS `alerts` and `uiPatches` in `FormsPanel`, plus `detectCalcOrderCycles` flagging self-references and circular calculation dependencies inside the `/CO` Calculation Order panel.

### Changed

- Moved `OfflineSyncIndicator` and `UpdateIndicator` into the left Status Bar zone so conflict/update badges are never clipped at narrow desktop widths.

### Fixed

- Fixed Rules of Hooks ordering in `PageSetupDialog` (`normSize` `useMemo` hoisted above early return).
- Fixed filtered-index mismatch in `AccessibilityDialog` `moveTagSibling` when `missingOnly` is active, kept `treeTruncated` accurate after tag edits/syncs, and tightened `syncReadingOrderToTagTree` container `/Pg` handling and match scoring.
- Fixed `FormFieldProperties` dry-run script test (removed silent fallback to other triggers, added `pageNum`, distinguished `rc=false` rejection), removed stale field-appearance-color disclaimer, passed `valueToSet` for non-text fields in `formValues.ts`, and honored `recalculateRequested` during `/C` loops.
- Fixed `probe-markupviews.mjs` built-in preset selector collision and removed duplicate `d.report()` call in `probe-0944-phase-yz-chrome.mjs`.

### Removed

---

## 0.9.28 R — 2026-12-22
### Added

- **Six Additional Built-In Command Toolbars (10 Total)**: Added opt-in `Pages`, `Align & Arrange`, `Forms`, `Security & Sign`, `Takeoff & Scale`, and `Collaborate` command toolbar sets (`defaultVisible: false`, toggleable alongside `Edit`, `Document`, `View`, and `Review`).
- **Phase Y — Server `v0.2.14` / Cloud `v0.2.0` Mail & My Spaces Interop + Draft `0.9.18` `.ambd` CD/Worksets**:
  - Added `Copy CalDAV` / `Copy CardDAV` actions in `ServerAccountSection`, `Mail` thread inbox chip & `My Spaces` list in `CollabPanel`, and 14-day resumable PDF share links (`Share PDF Link (14d)`, `Share Link (14d)`, `Share RFI Link…`) across `CollabPanel`, `SubmittalBuilderDialog`, and `FlagsPanel`.
  - Added `amalgative-mail://` allowlist support in `openwith.rs`, `sign_request` deep-link handling in `collabHandoff.ts`, and `mail_thread` mapping in `.amproj` manifests.
  - Added Draft `0.9.18` `.ambd` Construction Document sheet (`m3d-cd-sheets`) and Workset (`m3d-worksets`) summaries and node metadata (`Workset`, `WorksetOwner`, `LockedBy`) in `Model3DPanel`.
- **Phase Z — Takeoff Subtotal, Discipline Chips, Quick Reply Popover & Unresolved Shortcuts**:
  - Added live running measurement subtotal pill (`Σ ...`) in the `StatusBar` for selected length, area, and count markups.
  - Added discipline filter chips (`All`, `A`, `S`, etc.) in `PagesPanel` (with drag-reorder guarded while filtered) and `SetsPanel`.
  - Added interactive on-canvas Quick Reply Popover (`vp-reply-popover`) when clicking a reply badge dot, with inline reply, quick status transition, and jump-to-list action.
  - Added status filter chips (`All`, `Open`, `For Pickup`, `Back-Checked`, `Approved`, `Unchecked`, `Takeoffs`) in `MarkupsListPanel`.
  - Added `Place Legend` button in `MeasurementsPanel` and keyboard shortcuts `Alt+]` / `Alt+[` to cycle forward/backward through unresolved markups.
  - Added live Playwright probe `probe-0944-phase-yz-chrome.mjs` and refreshed command census/register (`153` actions, `40/40` tools, `27/27` panels, `8` menus / `348` items, `86` present / `7` partial / `0` signposted / `0` absent).

### Changed

- **Status Bar Active Scale Highlight**: The Scale button now highlights red (`.active`) whenever the current page has a calibrated scale, with crisp contrast in both Dark and Light themes.
- **Status Bar Semantic Split**: Moved Page Size (`Letter — 8.5 × 11"`, etc.) into the center sheet cluster beside page navigation (with immediate load refresh), moved Scale into the right CAD cluster beside Zoom/Snap/`ORTHO`/`POLAR`/`OTRACK` with compact right-zone spacing, and moved the running takeoff subtotal (`Σ ...`) beside the Markups List toggle on the left.
- **Contextual Form Fill Bar Layout**: Action buttons (`← Prev`, `Next →`, `Done`, `Check`, `Next Req`) stay fixed on the left while the counter, field name, and required-field status display to the right so button positions never shift across field names.

### Fixed

- **Tooltip Backdrop Wrapping**: Raised `.tooltip` max-width/wrapping (`width: max-content; max-width: min(300px, calc(100vw - 16px)); white-space: normal`) and edge threshold (`120 → 165`) so `ORTHO`, `OTRACK`, and Scale tooltip descriptions never overflow their popup backdrop or viewport.
- **Dynamic Legend Solo Toggle Repaint**: Fixed `paintViewportAids` returning early when `showLegend` is the only active viewport aid, ensuring the Dynamic Legend renders and repaints live.
- **Markups List Responsive Layout & Column Resizing**: Clamped bottom-sheet height cleanly on desktop/narrow windows without drag jumps, widened `.mk-col-gutter` and added per-column defaults under fixed-table column resizing, prevented BOM/batch/pickup bars from shrinking to `0px` or crushing the table, kept status filter chips single-row with horizontal scroll, fixed sticky header borders and thin `.mk-scroll` scrollbars, and clamped `Columns`/`Views` popups inside the viewport at `z-index: 10000`.

### Removed

---

## 0.9.27 R — 2026-12-22
### Added

- **Contextual Form Fill Bar & Auto-Fit Rails**:
  - Contextual Form Fill bar now docks cleanly inside the properties strip directly beneath the File menu when filling a form field (with `Prev` / `Next` / `Check` / `Done` and required count).
  - Auto-fit toolbar and Activity Bar lanes (`auto` / `1` / `2` / `3`) adapt to viewport height with multi-column group wrapping and scroll-overflow fade cues; Activity Bar settings now group panels with visual cluster dividers and a **Reset to Grouped Default** action.
  - Added live E2E Playwright probes `probe-0941-phase-uw.mjs`, `probe-0942-chrome-field-rails.mjs`, and `probe-0943-phase-x.mjs`.
- **Phase X — BIM/3D Deep Sync, Smart Drawing Hyperlinking v2 & Cloud Folder Sync**:
  - **BIM/3D ↔ 2D Deep Sync**: Grouped IFC Property Inspector (`Identity`, `Property Sets`, `Quantities`, `Other`) with live filter, one-click section-plane presets (`Plan`, `N–S`, `E–W`, `Cutaway`, `Reset`) with flip (`⇄`) and cut-coordinate readouts, live 2D ↔ 3D selection sync, `Inspect in 3D` / `Link to 3D` actions in the canvas context menu and `PropertiesPanel`, and linked 2D markups list in `Model3DPanel`.
  - **Smart Drawing Hyperlinking v2**: Dotted sheet number support (`A4.01`), hyphenless/spaced normalization (`3/A401 ↔ A-401`), elevation/section/cardinal/modifier callout recognition (`ELEV 2/A201 SIM`, `A-A/A-301`, `N/A-201`), stacked two-line CAD callout bubble pairing, Set entry deduplication with `pageLabels` forwarding, existing PDF `/Link` stub preservation, one-click **Auto-Link Set Now**, and **Callout Audit** inline/batch **Repair All** & **Remove Broken** controls.
  - **Cloud Folder Sync & Unified Offline/Conflict Badge**: Collapsible **Amalgative Cloud & Plan Room Sync** card inside `Folder ▸ Cloud / CDE` with Cloud project loading, resumable active-PDF upload to the current Plan Room, and file version-history picker; unified `StatusBar` offline sync indicator aggregating queued edits, lost/conflict edits, and refused updates across Huddles and Plan Rooms.

### Changed

- **Chrome Polish**: Status Bar Scale dropdown now uses a split `.sb-btn` + `.sb-caret` menu button matching adjacent controls, MenuBar action buttons (`.mb-btn`) match dropdown height (`26px`), Field Quick Bar docks in-flow without overlapping the File menu, and redundant family flyouts were removed (keeping Stamp and Takeoff recents).

### Fixed

- Fixed moving the mouse from the PDF canvas to the Form Field bar clearing the active fill field via synthetic `pointerleave` → `pointerup` dispatch.

### Removed

---

## 0.9.26 R — 2026-12-22
### Added

- **Phase U — Cloud Workspace, QR Invite Cards & LAN Auto-Discovery**:
  - One-click **Invite Cards** with scannable QR codes (pure-TS SVG), join code, and universal Web/App handoff links across Huddles and Plan Rooms (room passwords are never included in links or QR codes).
  - Automatic startup **LAN Server Discovery** banner (`_amalgative._tcp.local` mDNS + local `:8788` probe) and auto-scan when creating or joining sessions with no server selected.
  - Cloud **Org Usage & Members** summary, per-project **Activity** feed, and a filterable **Cloud Resources & Files** browser inside the Collaboration panel.
- **Phase V — Custom Toolbars, Family Flyouts & Shareable Bundles**:
  - Create, toggle, reorder, and delete custom user toolbar strips combining any built-in tools or commands (`Settings ▸ Interface ▸ Toolbar`).
  - Quick-access dropdown carets on **Measure**, **Shape**, and **Markup** toolbar buttons for switching family tools and applying recent presets.
  - Portable **`.amkeys.json`** (keyboard shortcuts) and **`.amtoolbar.json`** (toolbar & Activity Bar layout) export and import.
- **Phase W — CAD Precision v2, Smart Form Fill & ARCH-E Tile Hardening**:
  - Extended `OTRACK` (`F11`) with **extension**, **perpendicular** (`⊥`), and **tangent** rays with matching snap glyphs; precision entry now accepts optional `°` / `deg` suffixes on polar angles (`@10<45°`, `<30deg`) and displays an inline syntax hint.
  - Smart Form Fill: `Enter` / `Shift+Enter` advances across pages in single-line fields, unfilled required fields highlight with dashed amber outlines and `*` badges, and `FormsPanel` / Fill Navigator add required counts and **Validate Form / Check** pulse actions.
  - Pre-sign required-field validation warning in `Sign Document` with **Review Missing Fields** and an explicit **Sign anyway** override.
  - ARCH-E (`48×36 in`) deep-zoom GPU surface clamping, abort handling for fallback retries, and live rolling render telemetry in `Settings ▸ Advanced ▸ Storage`.

### Changed

### Fixed

### Removed

---

## 0.9.25 R — 2026-12-22
### Added

- **Status Bar**: Live page size pill (`8.5 × 11"`, etc.) and quick-select Scale dropdown (architectural, engineering, metric ratios, Calibrate, Clear Override).
- **Ortho Track (`OTRACK`, `F11`)**: Aligns drawing and dragged markups with the edges and centers of adjacent objects with live guide lines.
- **Form Field Fill Navigator**: Floating `← Prev / Next → / Fill` bar when stepping through fillable form fields.
- **Command Toolbars & Recent Dropdowns**: Optional Edit, Document, View, and Review command toolbars; Stamp and Takeoff buttons now offer dropdown carets for recent tools/stamps; toolbar sets and Activity Bar buttons support drag-reordering.
- **Extra Large & Jumbo button sizes**: Added `Extra Large` and `Jumbo` sizes for both the toolbar and Activity Bar.
- **File menu**: Added `Close Current Document` (`Ctrl+W` / `Cmd+W`) and `Close All Documents` (`Ctrl+Shift+W` / `Cmd+Shift+W`), plus `Edit ▸ Deselect` (`Ctrl+Shift+A` / `Cmd+Shift+A`).
- **Default tool shortcuts**: Added `G` (Capture), `Shift+G` (Polygon), `Shift+V` (Lasso), `W` (Loupe), `X` (Eraser), `C` (Callout), `O` (Note), `Shift+X` (Redaction), `I` (Image), `Shift+S` (Signature), `Shift+R` (Arc), `D` (Dimension), `Shift+M` (Multi-Length), `Shift+E` (Polygon Cutout), and `F` (Dynamic Fill).
- **LAN server discovery & Cloud actions**: Added `Scan Network` (`_amalgative._tcp.local` mDNS + local `:8788` probe) to Collaboration Server/Create/Join screens, plus Cloud member invites, quick `Upload Current PDF`, `Start Huddle`, `Request Signatures…`, and Open/Download link actions.

### Changed

- **Activity Bar**: Reorganized default panel order into Navigation, Markup & Takeoff, Field/Review/BIM, Forms/Signing/Prepress, and Collaboration & History clusters.
- **Collaboration setup**: Removed server version strings from Collaboration UI; simplified Start Huddle and Create Plan Room dialogs by moving mode/role/password/retention controls under `Advanced options`, adding a password `Generate` button, remembering admin `hostCode` per server, and clarifying that room join codes are generated by the server.
- **CI**: Upgraded `veraPDF Conformance` workflow actions to `@v5` using `.nvmrc` (Node 26.8.1).

### Fixed

- Clicking a fillable form field, signature field, or hyperlink no longer starts a marquee cross-select box.
- Pressing `Esc` or `Ctrl+Shift+A` (`Ctrl+D` fallback) cleanly deselects items and active form fields.
- Light-theme text and warning contrast on the About, License, and Acknowledgements pages.
- Forms panel now uses consistent thin scrollbars, a draggable horizontal splitter between the field list and properties, and vertically stacked Script (`/AA`) options.
- Status Bar defaults now omit redundant cursor mode tools and the open filename.

### Removed

---

## 0.9.24 R — 2026-12-19
### Added

- **Phase F — Deep Amalgative Suite & Cloud Project Hub**:
  - Shared `.amproj` project workspace (`amalgative.project.v1`) linking Redline Sets, PDFs, Draft `.ambd`/`.amdr`, Sequence `.amsq`, Record/Build packages, and Cloud Plan Room / Huddle links with cross-app jump URLs and drag-and-drop import.
  - Automated **Draft Revision Round-Trip** dialog with Swipe visual diff preview, Draft plot metadata inspection, resize-aware markup migration, conflict flagging, and idempotent Back-Check pickup queueing.
  - Configurable **Submittal Review** composite stamps, **Transmittal Cover Sheet** (with review action checkboxes & clickable item links), and **O&M Turnover Binder** mode (category-grouped TOC, nested outline bookmarks, and Return-to-TOC links).
  - **Cloud Enterprise Hardening**: Resumable upload transfer diagnostics (chunks, MB/s, retries, S3/R2 offload hint), shared OIDC Group→Role lock policy across Plan Rooms & Huddles, and SHA-256 hash-chained **Organization Audit Log** exports (`JSON`, `CSV`, `PDF`).
- **Phase G — Pro PDF Authoring, Forms, Security & AI Copilot v3**:
  - **PDF Vector Editor v4** anchor node listing/editing, De Casteljau segment splitting, and grid/guide snapping (`Nodes` / `Snap` controls in the vector bar).
  - Live WYSIWYG **Headers & Footers** `<canvas>` preview with quick token chips, page range, margin guides, and page stepper.
  - **Visual Form Designer** alignment/distribution/size-matching/snapping/tab-order engine, `/Annots`-order tab badges, reusable **PE Seal Templates**, and desktop **PKCS#11 / Smart-Card** token discovery bridge (`pkcs11-tool` probe).
  - **Prepress Pro & Batch Preflight Dashboard**: per-plate C/M/Y/K mean/peak ink breakdown bars, `PDF/X-4` preflight & export (preserving live transparency), Custom Preflight Rules builder, and multi-document **Batch Dashboard** with CSV & `.xlsx` exports.
  - **AI Copilot v3**: CSI MasterFormat & sheet-reference RFI enrichment, **Submittal Compliance Matrix** `.xlsx`/`.pdf` exports, and offline **Ollama / LM Studio** health/backoff/discovery (`Detect Local Models`).
- **Phase H — Field & Tablet Experience v2 + Next-Gen Performance**:
  - **Field Mode Gestures v2**: Quick 2-finger tap Undo, 3-finger tap Redo, and side-dockable Field Quick Bar (`bottom` / `left` / `right`).
  - **Offline Photo Markup Annotator**: Draw arrows, boxes, circles, freehand ink, and text callouts directly onto site photos (from **Field Media** or **Flags ▸ Punch List** Before/After thumbnails) and save offline back onto the markup/flag with full Undo/Redo.
  - **Voice-to-Punch Capture**: Dictate (via Web Speech API) or type field notes with live parsing of Trade, Priority, Room/Grid Location, and Assignee into an undoable Punch Pin.
  - **Background Set Pre-Indexing**: Idle-sliced `Pre-Index` button and live status badge in **Sets** and **Search** backed by an expanded 4,096-sheet search worker cache for instant repeat search across 1,000+ sheet sets.
  - **OffscreenCanvas / WebGPU Tile Rendering**: Runtime capability pills (`OffscreenCanvas`, `WebGL2`, `WebGPU`), ARCH-D center-first tile planner, and opt-in `OffscreenCanvas` deep-zoom region rendering with seamless `HTMLCanvasElement` fallback in **Settings ▸ Storage**.
  - **Visual Regression & Screen-Reader Audit**: Multi-theme Playwright visual probe (`probe-0934-phase-h-visual.mjs`), expanded live-region guard tests, and repeatable NVDA/VoiceOver/Orca script (`docs/SCREEN_READER_AUDIT.md`).
- **Phase I — Authoring Craft, Prepress & UI Polish**:
  - **Starter AEC Line Style & Hatch Pattern Sets**: One-click `Load AEC Starters` buttons in **Palettes** for standard utility/property line styles (`--G--`, `--W--`, `--SAN--`, `--E--`, `--X--`) and architectural hatch patterns (Concrete, Earth, CMU, Steel, Insulation, Gravel).
  - **Floating Viewport Overlay Stacking**: Floating punch-card and reply-preview popovers automatically hide while any modal dialog is open, and punch cards clamp cleanly inside viewport bounds.
  - **Booklet Imposition, Tile Scale % & CMYK Prepress**: Added 2-up saddle-stitch booklet imposition and tile scale `%` in **Print**, plus GCR/UCR TAC-clamped RGB→CMYK and `/Separation`→`/DeviceCMYK` conversion in **Print Production**.
  - **Interactive Role Tour**: Guided role-based onboarding dialog (`Help ▸ Interactive Role Tour…`) covering *Takeoff*, *Field Walk*, *QA/QC & Prepress*, and *General Review*.
- **Phase J — Automated Revision & Estimating Intelligence**:
  - **ASI/Addendum Revision Tagging & Change Logs**: Optional revision tags (`ASI-01`, `Add. 2`) and sequential delta IDs (`Δ1`, `Δ2`, …) on Compare revision clouds in both **Compare Documents** and **Compare** panel, with `Log CSV`, `Log MD`, and `Log PDF` exports.
  - **Batch Title-Block Auto-Tagging**: One-click `Auto-Tag Sheets` inside **Sets** extracting sheet number, title, discipline, revision, and issue date across open sheets.
  - **Visual Auto-Count v2 & Bid Formulas v2**: Negative-example patch rejection (`Mark Not This`) in **Search ▸ Visual** to suppress recurring false-positive lookalikes, expanded custom column formulas (`ROUNDUP`, `ROUNDDOWN`, `CLAMP`, `MOD`, `AND`, `OR`, `NOT`, `IFERROR`, `RATE()`, string literals & equality), and **By CSI Division** grouping in **Markups List ▸ BOM**.
- **Phase K — Field Daily Reports, Offline Conflict Merge & Desktop Scanner**:
  - **Field Daily Log / Inspection Report PDF**: Added `Daily Log PDF` export in **Flags ▸ Punch List** and **Field Media**, compiling status summaries, punch findings, embedded site photos, audio/video counts, and sign-off signature lines into a dated PDF.
  - **Offline Conflict Resolution Drawer**: Extended **Offline Queue** with a conflict resolution section displaying local vs. remote diffs, Plan Room refusal banners, and `Restore Mine`, `Keep Both`, and `Keep Remote` actions across Huddles and Plan Rooms.
  - **Desktop Scanner Bridge v2**: Added `Flatbed` / `ADF` / `ADF Duplex` source selection with multi-page batch scanning, macOS `scanimage` / USB discovery fallback, and post-scan deskew/filter processing on hardware-acquired pages.
- **Phase L — Pro Forms Canvas & Visual Accessibility Editor**:
  - **Live On-Canvas Form Designer**: Added Shift+click multi-selection, live alignment snap guides, a floating on-canvas Form Designer bar (`Align`, `Distribute`, `Match Size`, `Snap`, `Done`), atomic batch widget geometry (`moveResizeFormFields`), and real `/Annots` tab-order reordering (`reorderPageFormTabOrder`). Fixed **Forms** panel design actions using object IDs instead of field names.
  - **Expanded AcroJS & `/TU` Tooltips**: Added regex literal support (`/pattern/flags`), `FieldProxy` metadata (`userName`, `type`, `page`, `rect`), `String.replaceAll`, `Array.isArray`, `Object.values`/`entries`, `AFNumber_Format` black text reset on non-negative values, `event.change` handling in inline editing, and a **Tooltip (`/TU`)** input in **Form Field Properties**.
  - **Interactive Accessibility Alt-Text & `/TU` Editor**: **Accessibility** dialog now pre-fills existing `/Lang` and Title (with XMP fallback), falls back to `/Parent` `/TU`, reports truncated tag trees, adds a **Missing `/Alt` & `/TU` only** filter with **Jump** links, and unifies tag edits into footer **Apply**.
- **Zoom Tool Modifier-Key Zoom-Out & Polish**: Hold `Alt`, `Ctrl`/`Cmd`, or `Shift` in the **Zoom (`Z`)** tool to zoom out on click or box-drag with live `zoom-out` cursor and red marquee feedback. Onboarding tour workspace layout toggle now defaults unchecked, and disabled `.tool` button contrast is raised for Light theme.
- **Phase T — Narrow-Sidebar & OCR Dialog Polish**: Refined `.pnl-disclosure`, `.pp-mode-grid`, `.pnl-sig-grid`, and `.pnl-sig-actions .btn` wrapping for narrow sidebars; shortened Print Production preview mode labels (`Normal`, `Grayscale`, `CMYK Proof`, `High Contrast`) and My Signatures button label (`Save & Place`); added `"Unavailable"` fallback inside the OCR language `<select>` when no engine is detected; standardized **Document ▸ Recognize Text (OCR)…** spelling.
- **Phase S — Cross-App Jump Buttons, Standalone Sign-Off Matrix, Batch `@assign` & Jobsite Offline Pack**: Added compact Draft/Sequence jump buttons across `FlagsPanel`, `SpacesPanel`, and `MarkupsListPanel`; added a standalone per-document **Discipline Sign-Off Matrix** (with `Approval Cover PDF` export) in `Collaboration ▸ Plan Room` and batch `@Assignee` editing in `Markups List`; added one-click **Jobsite Offline Pack** bundling PDFs, markups, and optional 3D models inside `Field Media` and `Plan Room`.
- **Phase R — Interactive Crop & Normalize, Prompted Dynamic Stamps & Live Ortho/Polar CAD Tracking**: Added rotation-safe `inverseRotateCropRect` and interactive `vp-crop-bar` confirmation (with matched sheet size, All-pages toggle, and Remove Crop), `normalizePdfSheets` (`pdf-lib` enlarge/shrink/pad with blank-page safety) and **Normalize & Scale (pdf-lib)** mode in `PageSetupDialog`; fixed `buildSubmittalReviewStampTool` to produce valid `RectangleMarkup` + `TextMarkup` markups, added `promptFields` + `{field:<id>}`/`{prompt:<Label>}` tokens, `PromptedStampDialog`, and prompt presets/editor in `CustomStampDialog`; added `snapPolarOrOrtho`, live `F8` Ortho / `F10` Polar tracking rays in `Viewport`, and Status Bar `ORTHO` / `POLAR` controls with `15°`/`30°`/`45°`/`90°` increments.
- **Phase Q — Deep Takeoff, Estimating & Schedule Intelligence**: Applied declared slope multipliers to `polylength` per-segment labels, added inline slope validation, roof-pitch preset chips (`Flat`/`4:12`/`6:12`/`8:12`/`12:12`), and Area Cutouts breakdown/removal in `MeasurementsPanel`, and displayed declared `formatSlope` in Markups List; fixed proportional `perMarkup` quantity/cost allocation in `assemblies.ts`/`bidRollup.ts` and added **Takeoff by Space** + CSV export in `SpacesPanel`; added Schedule Extractor v2 transforms (`+ Column`, `Strip Empty Cols`, `Promote Row 1 → Header`, `Merge Checked Rows`, column delete), live numeric sum row, and `.xlsx` `includeTotals` `=SUM(...)` footer rows.
- **Amalgative Server `v0.2.13` & Cloud `v0.1.0` Adoption**: Added `deepLinks` parsing on `GET /info` (`Cross-App Deep Links` capability badge), `buildServerResourceOpenUrl` & `/open/resource` / `amalgative://open` / `amalgative-redline://open` parsing (`collabHandoff.ts`, `openwith.rs`), Project Hub `openUrl`/`webOpenUrl` clickable links, `Copy Deep Link` in `CollabPanel`, Cloud org-owner self-serve API (`updateCloudOrg`, `createCloudProject`, `deleteCloudProject`, `addCloudProjectLink`, `removeCloudProjectLink`, `openCloudBillingSession` for checkout/portal, `isCloudOrgOwner`), and typed `ServerWebhookEvent` union (`draft.push`, `draft.branch`, `signrequest.created/updated/completed/deleted`, `upload.aborted`).
- **Phase P — Security, Signatures & Prepress Polish**: Added post-burn redaction content-stream verification (`verifyRedaction.ts`, `RedactionPanel` verification badge) and post-sanitize re-analysis diff table (`buildSanitizeDiff`, `SanitizeDialog`); added certificate validity/expiry/chain diagnostics (`certDiagnostics.ts`, `DigitalId`/`CryptoFindings` `notBefore`/`notAfter`/`chain`, `SignaturesPanel`) and upgraded `SignDocumentDialog` PE Seal Studio (`circular`/`rectangular`, color, discipline, expiry, apply-as-graphic, delete); added live viewport TAC heatmap overlay (`renderTacHeatmapOverlayRgba`, `PrintProductionPanel` toggle synced to `useAppStore.tacOverlay`) and N-up grid + built-in/saved imposition presets in `PrintDialog` (preserving 1:1 `Actual size` default).
- **Phase O — Set-to-Set Revision Comparison & Review Workflows**: Added sheet-label-matched Set-vs-Set Revision Matrix (`setRevisionMatrix.ts`, `ComparePanel` **Matrix** tab with CSV & combined Change Log PDF export); added unified filterable Review & `@mention` stream (`reviewStream.ts`, `CollabPanel` **Review** tab with `All` / `@Me` / `Unresolved`, search, jump-to-pin, inline quick-reply & 1-click status toggle); added optional `isolate` flag on `model3d:focusPin` / `model3d:focusElement` and combined 2D+3D Coordination Issue Report PDF export (`coordinationReport.ts`, `Model3DPanel` `Coord Report PDF`).
- **Phase N — Batch Sheet Automation & OCR Pipeline**: Added discipline-grouped title-block auto-bookmarking (`buildDisciplineBookmarkTree` + `editOutline`), `BookmarksPanel` `Auto…` launcher, and `SplitDocumentDialog` Sheet/Discipline named splitting (`splitByNamedGroups`, filename sanitization/deduplication, live preview); added incremental chunked OCR queue (`ocrQueue.ts`, `ocrQueueStore.ts`) with Pause/Resume/Stop-keeping-completed `StatusBar` pill, `TXT` page badges in `PagesPanel`, and optional PDF/A-2b export copy in `OcrDialog`; upgraded `ScriptManagerDialog` & `MacroRunnerDialog` with `+ New Blank Script`, starter templates, step enable/disable (`disabled?`), drag-and-drop reorder, `Export .json`, and dry-run batch preview (`dryRunMacroBatch`).
- **Phase M — Everyday Viewport, Takeoff & Markups Ergonomics**:
  - **Markups List Power Tools**: Added built-in view presets (*Open Issues*, *Takeoff Quantities*, *Unchecked*, *By Page*, *By Author*), optional `Cost Code` column, multi-selection batch inline edit bar (`Subject`, `Cost Code`, `Status`, `Layer`), and quick-status hotkeys (`1`–`5`).
  - **Vector Intersection Snap & Live Measure HUD**: Added computed CAD `×` segment intersection snapping (above guides/grid) and a 60fps cursor-adjacent measurement HUD pill while drawing or measuring.
  - **Multi-Select Pages & Inline Sync Offset Pill**: Added inline batch actions (`Rotate`, `Renumber`, `Extract`, `Delete`) on multi-selected page thumbnails, pre-filled **Number Pages** / **Extract Pages** ranges, and an inline cover-page offset pill (`−` / `±N` / `+` / `Match`) on the Status Bar during Document Sync.

### Changed

### Fixed

- **UI Polish Tweaks**: Widened **Batch Print** (`.modal--batch`) and **Preflight** (`.modal--preflight`) dialogs so option labels and profile toolbar buttons fit cleanly without clipping; replaced native `<select>` controls in **Settings ▸ Tools ▸ Assemblies** with custom `<Select>` and balanced component row widths; improved disabled `.pnl-btn:disabled` legibility and collapsed **Pull Live Sequence Schedule (MCP)** by default in **Collaboration ▸ Server**.
- Fixed **Print Production** cursor ink inspector multiplying `rgbToCmyk` percentage outputs by `100` a second time.
- Fixed **Submittal / O&M Turnover Binder** dialog keeping the `"Build Submittal Package"` heading in O&M mode, syncing `initialMode` on reopen, and strengthening active tab contrast.

### Removed

---

## 0.9.23 R — 2026-12-19
### Added

- **Visual Auto-Count Trade Packs (`.amvc.json`)**: Added 4 built-in trade starter packs (**Electrical Fixtures**, **Fire Alarm & Life Safety**, **Plumbing Fixtures**, **Doors & Hardware**) with `.amvc.json` import/export and Assembly linking inside **Search ▸ Visual** (auto-attaching `assemblyId` so counted symbols flow directly into BOM rollups and Dynamic Legends).
- **Multi-Revision Estimating Variance & `.amrates.json` Unit-Rate Libraries**: Extended Quantity Baselines with revision phases (`Bid`, `Addendum 1`, `Addendum 2`, `IFC`) and captured cost summaries; added a **Compare From → To** variance bar in **Markups List** with `$` / `%` deltas and CSV / `.xlsx` exports, plus shareable `.amrates.json` unit-rate libraries and built-in rate presets in **Settings ▸ Tools ▸ Assemblies**.
- **Spec-Book Auto-Cross-Linking & Broken Callout Audit**: Added CSI 6-digit specification indexing and one-click cross-linking (`jumpPage` or `openFile`), plus a deterministic **Callout Audit** report in **Links** flagging missing sheets, missing spec sections, and broken hyperlink targets with click-to-jump and CSV export.
- **Saved OCG Layer Presets (`.amlayers.json`) & Batch Plot Set Builder**: Added discipline starter presets (*All Layers On*, *Architectural Base*, *MEP Coordination*, *Clean Background*) and save/export/import `.amlayers.json` presets in **Layers**, plus paper-size-aware **Paper routing** (`Auto-detect`, `Half-size check set`, `Fit all to Letter`) and **Issue stamp** watermarks (`FOR CONSTRUCTION`, `BID SET`, `PRELIMINARY`, `RECORD SET`) in **Automate ▸ Print…**.
- **Amalgative Server `v0.2.12` & Cloud Client API**: Added self-hosted `/sign-requests` multi-signer envelopes (server publish, SMTP `sendInvites`, live fetch/refresh, `POST /events` with sequential-turn and monotonicity conflict handling, `DELETE` via `X-Manage-Key`, and `/open/sign` signer token links), resumable chunked `/uploads` (`X-Upload-Offset`, `409 expectedOffset` recovery, SHA-256 commit, automatic fallback on older servers, and `413 AMED_MAX_STORAGE_MB` quota guidance), `amalgative://connect?url=...` pairing (`connectUri` copy & capability badges), and live Cloud `/cloud/me` projects/links with fetch-SSE `/cloud/notifications/stream` pushing `@mention` notifications straight into the Activity Bar badge and Collaboration inbox.
- **Screen-Reader ARIA Landmarks & Live Regions**: Added workspace landmarks (`main.stage`, `footer.statusbar`), a quiet polite live region in the Status Bar announcing document/page/zoom/tool changes (without cursor coordinate spam), live announcements on MenuBar notices/errors (`role="status"` / `role="alert"`), Preflight progress/results/notices, Print Production Batch PDF/A summaries/notes, and Search hit counts.
- **1,000-Page & 1,000-Markup Scale Regression Verification**: Extended the scale benchmark suite (`textSearchScale.test.ts`) to cover repeat 1,000-page worker-cached search queries, 1,000-page `PageRasterCache` scroll sweeps with pinned pages, and 2,000-markup virtual window bounds, plus a live Playwright stabilization probe (`probe-0931-phase-d.mjs`).

### Changed

### Fixed

- **Browser Usability & UI Polish**: Fixed Collaboration **Check** button overflowing narrow `280px` sidebars in `ServerAccountSection`, replaced native `<select>` controls with custom `<Select>` in **Automate ▸ Print…** (`Paper routing`, `Issue stamp`) and **Document ▸ Preflight…** (removing double dropdown arrows and wrapped-text clipping), improved **Preflight** checkbox spacing, fixed **Markups List ▸ BOM** drawer scrolling/labels and dimmed unchanged delta rows, stabilized **Search ▸ Visual** `Assembly` dropdown width, synced open **Assemblies** inline editors after applying `.amrates.json` / rate presets, and aligned disabled `.btn:disabled` styling to neutral muted contrast.
- Demoted **Run Batch PDF/A** in **Print Production** to a secondary control (`.pnl-btn2`) to preserve the single primary action hierarchy enforced by the panel UI audit.

### Removed

---

## 0.9.22 R — 2026-12-19
### Added

- **Preflight Profiles & Batch PDF/A Summary Reports**: Added built-in and custom shareable `.ampreflight.json` Preflight profiles (`Press Ready PDF/X-1a`, `Archival PDF/A-1b`, `Engineering PDF/E-1`, `Accessible PDF/UA-1`) with TrimBox/BleedBox/Overprint toggles and CSV report export in **Document ▸ Preflight…**. Added **Batch PDF/A Conversion** (`PDF/A-2b` / `PDF/A-3b`) with per-file status and PDF/CSV compliance summary reports plus a live cursor `C/M/Y/K/TAC%` ink inspector in **Print Production**.
- **20-Locale, Tablet & Keyboard Accessibility Polish**: Added 10 new UI strings across all 20 locales with automated placeholder and coverage checks, expanded `MenuBar` keyboard navigation (`ArrowLeft`/`ArrowRight`/`ArrowDown`, `aria-haspopup`/`aria-expanded`), added Tab focus trapping to all remaining dialogs (`ConfirmDialog`, `PromptDialog`, `ApprovalDialog`, `OcrDialog`, `SettingsPanel`, `FileChooser`), added global `:focus-visible` focus rings, 40px touch targets for coarse pointers, and narrow/tablet responsive layout rules (`≤ 900 px`).
- **Self-Hosted Multi-Signer Links**: Signature request envelopes now embed Amalgative Server Plan Room codes, file IDs, and optional share links; signers can import `.amsigreq.json` packages, open `#sigpkt=` zero-server links, sign directly (`Sign Field Now…`), decline, and merge concurrent signer updates safely via Plan Room chat.
- **Deep Draft & Sequence Round-Trip**: Added **Watch .ambd** live file reload (desktop & Chromium) with automatic revision diff counts, one-click **Push Pickups to Draft** from Plan Room, and bi-directional **Sync % to Sequence** / **Sync 4D Sequence** tying Field Punch statuses directly into Sequence schedules and 4D BIM playback.
- **Cloud / Server `v0.2.5+` Readiness**: Added an **Amalgative Cloud** capability banner in Collaboration when connected to Cloud-enabled servers, a shared `@mention` read-state store with a distinct `@N` badge on the Activity Bar, and `doc` naming support on `/open/sign` and `/open/planroom` universal links.
- **1,000-Page Search & Offline 3D Model Cache**: Search now keeps indexed pages cached inside the Web Worker across repeat queries and tiles oversized sheets (`> 2048 px`) during visual search. Added **Save Offline** for 3D `.ambd`/`.glb`/`.ifc` models, per-item cache removal, and **Evict Oldest (Keep 50%)** LRU management in **Settings ▸ Advanced ▸ Storage**.
- **Forms & AcroJS Authoring Studio**: Added an on-sheet **Tab #** order overlay toggle in Forms panel, once-per-document `OpenAction` script execution on load, `/AA` script authoring across all fillable field types (dropdown, listbox, checkbox, radio, text), and an upgraded AcroJS **Dry-Run Tester** surfacing return value, `rc`, alerts, warnings, and UI patches.
- **PDF Vector Editor v3 & Pure-TS `.pptx` Intake**: `Edit Vectors` now supports Shift/Ctrl multi-select, marquee box selection, group drag/nudge/duplicate/delete, 6 **Align** actions, and 2 **Distribute** actions. `Create PDF from Files…` now converts `.pptx` decks directly in TypeScript (no LibreOffice required) with one slide per page across web and desktop.
- **3D BIM Coordination Polish**: Added configurable discipline-pair clash rules (`MEP × Structural`, `MEP × Architectural`, `Structural × Architectural`) and signed clearance tolerance (`Tol (mm)`). Added multi-comment BCF 2.1/3.0 round-trip import/export with status & comment merging on re-import, X/Z-axis section cut projection aligned to the full model box (replacing prior projected cuts cleanly), and comment count badges on 3D Issue Pins.
- **AI Construction QA v2**: Added **Spec vs. Submittal** comparison (detecting missing certifications and conflicting numeric ratings) and **Set Sheet QA** auditing up to 40 sheets for blank/unscanned pages, duplicate sheet labels, missing scale notes, and unreferenced cross-sheet callouts. Added a persistent **Saved Prompts** drawer inside the AI panel.

### Changed

### Fixed

- Fixed `.m3d-pin-badge` stylesheet collision between 3D viewport pin markers and sidebar pin status pills, and prevented horizontal overflow on 3D Issue Pin cards and BIM diff filter rows.
- Fixed nested BCF `<Comment>` XML parsing leaking raw `<Date>`/`<Author>`/`<Comment>` tags into pin notes.
- Fixed `Ctrl/Cmd+D` duplicate shortcut returning early before reaching `Edit Vectors`.

### Removed

---

## 0.9.21 R — 2026-12-19
### Added

- **Create PDF from Files Expansion**: Added pure-TS `.docx` and `.xlsx` conversion (web & desktop without requiring LibreOffice), multi-page `.tif`/`.tiff` decoding (uncompressed & PackBits), and optional **Cover Sheet** (table of contents) plus per-file **PDF Bookmarks**.
- **Form Response Tracker & AcroJS Depth**: `Collect Form Data…` now ingests `.pdf`, `.xfdf`, and `.fdf` responses, displays live completion summary pills, and exports two-sheet Excel `.xlsx` workbooks (Responses + Summary). `Forms ▸ Import Data (FDF / XFDF)…` now imports XFDF directly. Expanded sandboxed AcroJS with `Field` list/dropdown APIs (`setItems`/`clearItems`/`insertItemAt`/`deleteItemAt`/`getItemAt`/`numItems`/`currentValueIndices`/`setFocus`), `AFSpecial_Format` validation, `do..while`, `for..in`/`for..of`, `Math` trig/log helpers, `Object.keys`, `isFinite`, and safe `String`/`Array` helpers.
- **PDF Vector Editor v2**: `Edit Vectors` now descends into Form XObjects (with shared-form read-only safety), supports corner resize handles (Shift aspect lock), Arrow nudge (`1pt` / `Shift 10pt`), `Ctrl/Cmd+D` duplicate, opacity (`/ExtGState`), and dash patterns (`Solid`/`Dashed`/`Dotted`).
- **AI Multi-Sheet Spec Audit & Visual Auto-Count Disambiguation**: `Spec vs. Drawing Cross-Check` supports `Active Sheet`, `All Open Docs`, and `Current Set` scopes with clickable pass/warn/fail compliance chips and bulk **Create All RFIs** / **Add All Punches** actions. Visual Auto-Count adds High/Med/Low confidence tier counts, **AI Verify Borderline** (with offline `≥75%` fallback), and a **High Only** filter in the floating review bar.
- **Two-Way 2D Spaces ↔ 3D Rooms, Clash Groups & BOM Room Badges**: Picking a 3D room/space or clicking **Show 2D Space** highlights and fits the linked 2D Space. 3D Clash Check now renders collapsible discipline-pair clash groups with persisted `Open`/`Approved`/`Resolved` status filters synced to 3D pins. Markups List BOM rows show clickable 3D room area/volume badges to jump directly to the linked 3D room.

### Changed

- **Native-First Office Conversion**: `Create PDF from Files…` prefers built-in `.docx`/`.xlsx`/`.tif` conversion across both web and desktop, falling back to the desktop Office CLI bridge if needed.

### Fixed

### Removed

---

## 0.9.20 R — 2026-12-18
### Added

- **Click-to-Place Text Block & PDF Vector Editing**: `Edit ▸ PDF Content ▸ Insert Text Block…` now includes **Pick on Sheet…** to click exact placement coordinates directly on the PDF canvas; `Edit Text` and `Edit Paragraph` expose inline **Size (pt)** and **Override color** controls (valid inside PDF `BT..ET` streams). Added **Edit Vectors** (`Edit ▸ PDF Content ▸ Edit Vectors`) to select, drag-move, restyle stroke/fill/line width, or delete existing top-level PDF vector paths with byte-recovery undo (`Undo Edit Vector`).
- **On-Canvas Visual Auto-Count Preview & AI Spec Cross-Check**: Visual Auto-Count candidate boxes now draw directly on the sheet as clickable green (`✓ %`) / grey (`× %`) overlays with a floating review bar (`All`, `Clear`, `Commit Counts`, `Dismiss`). Added a collapsible **Spec vs. Drawing Cross-Check** workflow inside the AI panel (attach a spec PDF/TXT or paste a section) returning structured CSI/standard/rating findings — including offline local pre-check — with 1-click **Create RFI** and **Add Punch** actions.
- **Local Batch Slip-Sheet Visual Swipe Preview & Conflict Review Queue**: Extracted a shared Overlay / Side-by-Side / Swipe diff preview canvas used in both Plan Room Check-In and local `Automate ▸ Slip Sheet…`. Added a `[Slip-sheet conflict]` quick-resolve queue bar in Markups List with `Filter`, `Prev`, `Next`, `Accept`, `Reviewed`, and `Delete`.
- **2D Spaces ↔ 3D BIM Room Link & 3D Clash-to-2D Punch Report**: Linked 2D Spaces to loaded 3D BIM rooms (`IfcSpace` / `.ambd` rooms / storeys) with clickable `3D` focus badges, inline room linking, and room area/volume columns carried into the Bid Rollup CSV. Added **Project to 2D Punch** and **Clash/Punch PDF** export directly from 3D Clash Check.
- **Workspace Profiles, Smart Auto-Detect, Discipline Packs & Bid Rollup**: Added 5 starter workspace presets (`Review`, `Takeoff`, `Field`, `BIM`, `QA/QC`) with Tauri pop-out window bounds persistence, Smart Open-Sheet Scale & Title-Block Auto-Detection banner, 6 built-in AEC Discipline Tool Chest packs (`.amtc` export), live Bid/Cost Rollup (`OH%`, `Profit%`, `Tax%`, CSV export), BCF 2.1/3.0 + Punch bridge, expanded AEC spell-check dictionary with `Change All`, inline SVG Line-Style & Hatch swatches, and live Plan Room presence strip + `@mention` chat message highlighting and `#markup:<id>` deep-jump.

### Changed

- **Shared `SlipSheetVisualPreview` Caching**: Rasterized grayscale page pairs are cached per sheet pair so switching diff modes or dragging the swipe curtain repaints synchronously without lag.
- **Unified Presence & Deep-Jump Navigation**: Clicking a `@mention` in the Collaboration inbox now opens the target document/page, jumps to any referenced `#markup:<id>`, and scrolls/highlights the exact chat message.

### Fixed

- Fixed Plan Room Check-In visual diff swipe slider not repainting when dragged.
- Fixed missing `usePlanroomStore` subscription in the viewport ghost layer so incoming Plan Room peer cursors and selections repaint immediately.
- Fixed Plan Room pointer moves overwriting active selection presence and ensured tab/page switches push updated Plan Room page presence.
- Fixed Visual Auto-Count review summary excluding hits by raw `id` instead of composite `visualHitKey`.

### Removed

---

## 0.9.19 R — 2026-12-18
### Added

- **Draft `0.9.10` `.ambd` BIM Parity & 3D ViewCube**: Expanded the `.ambd` BIM reader to support `HostRef` wall cutouts, grid-intersection columns, pitched hip/gable roofs, curtain wall mullions, pipe/duct extrusions, and resolved materials/opacity; added an interactive top-right ViewCube triad with Home reset, smooth camera transitions, multi-part selection grouping, and clickable projected 2D HTML pin badges.
- **Sequence `0.9.25` Snapshots & Kanban/Mood Board Push**: `Send to Sequence…` now supports sheet snapshots (`media.attach`) and pushing markups into Kanban or Mood Board views.
- **Draft `.pickups.json` Inline Diff Preview**: Preview incoming Draft pickup reconciliations inline in the Markups List and selectively apply matches as a single undoable step.
- **Plan Room Upload Progress & Failure Diagnostics**: Added byte-level upload progress bars, `Retry All Failed`, and clearer quota (`413`), conflict, and network failure classifications.

### Changed

- **Full Dialogs, Panels & Settings UI Polish**: Unified native dropdown chevrons, compact `14×14` checkboxes, modal width tiers, and consistent primary/secondary button hierarchy across dialogs, workspace panels, and Settings tabs; redesigned `Markups & Takeoff Summary` and `Quantity Link` layouts for cleaner alignment across Dark and Light themes.
- **Keyboard Accessibility & Contrast Guards**: Added Tab/Shift+Tab focus trapping and focus restoration in modals, roving Arrow/Home/End keyboard navigation in the Activity Bar and Drawing Toolbar, improved danger-button/punch-card contrast, and automated accent contrast verification.
- **Large Bid-Set Performance**: Eliminated scroll-frame recalculation and $O(N^2)$ hit-test/sort bottlenecks across Markups List, Forms, and Bookmarks for smooth interaction on 500–2,000+ markups.

### Fixed

- Fixed `Quantity Link` input wrapping and `Waste %` placeholder clipping in the Add Cell Binding card.
- Prevented `AI Assistant` from auto-scrolling past the `"AI not configured"` guidance heading on initial open.
- Fixed `Markups & Takeoff Summary` column-chip selection styling across WebKit and Chromium webviews.

### Removed

---

## 0.9.18 R — 2026-12-18
### Added

- **3D BIM Viewport Wireframe & Ground Grid**: Added an interactive crimson Section Box wireframe gizmo, toggleable ground reference grid (`Grid`), tighter auto-framing for IFC and Draft `.ambd` BIM models, balanced fill lighting, and a cleanly grouped 3D toolbar (`View`, `Inspect`, `BIM & Sheet`).

### Changed

- **Dialog & Panel Polish**: Unified themed range sliders and `3px` focused field styling across panels and dialogs, widened the Export dialog so format labels and page hints display in full, moved `Reset scale` directly under Measurement Scale above Takeoff Assembly/BOM, left-aligned Huddle presence links, softened unverified guest pills, and demoted secondary preview pagers and footer `Done` buttons to neutral controls.

### Fixed

- Fixed area measurement selection grips covering measurement captions (now rendered as an underline bracket below text) and restructured narrow-sidebar Punch & RFI cards so Trade/Assignee inputs never clip and RFI remove (`×`) buttons stay inline.

### Removed

---

## 0.9.17 R — 2026-12-18
### Added

### Changed

- **Consistent Panel Controls & Button Hierarchy**: Unified corner radii, focus styling, native dropdown styling, and clear primary vs. secondary/destructive button hierarchy across Print Production, Compare & Overlay, Signatures, Palettes, Field Media, Spaces, Collaboration, Plan Room, and Huddles panels.

### Fixed

- Fixed narrow-sidebar horizontal clipping and overflow in Collaboration inbox filter chips, Print Production Bleed/Trim inputs, Properties metadata rows, and My Signatures action buttons; removed internal specification section numbers from the View Sync status bar tooltip.

### Removed

---

## 0.9.16 R — 2026-12-17
### Added

- **Enriched Office Exports & Conductor Actions**: Added PPTX cover slide, executive summary slide, optional speaker notes, and `16:9`/`4:3` aspect ratio; DOCX heading hierarchy and optional markups appendix; XLSX frozen headers, auto-filters, styled borders, workbook properties, and auto-detected PDF schedule sheets; plus `export.docx`, `export.pptx`, and `export.xlsx` conductor actions.
- **AcroJS Validation & `/CO` Fidelity**: Expanded `AF*` format, keystroke, range, and validation helpers, `util.printd`, `this.calculateNow()`, `/JS` stream decoding, `/CO` calculation-order preservation, and live field validation warning summaries in the Forms panel.
- **PDF/UA Tag Tree Remediation & Live Pre-Check**: Added interactive `/StructTreeRoot` Tag Tree node creation, `/Artifact` marking, node deletion, reading-order sync (`Sync Reading Order → Tag Tree`), and live PDF/UA Pre-Check findings in the Accessibility dialog.
- **Field Tablet Ergonomics & Universal Handoff**: Added `redline.amalgative.com/open/:kind/:code` universal links, `apple-app-site-association`, `Copy Universal Link` in the Collaboration banner, `Fit Page` and PWA update-ready actions in the Field Quick Bar, improved multi-touch pinch/pan and stylus-lock handling, and `44px` coarse-pointer touch targets.
- **RFI Closeout Package Merge & Multi-Document Action Wizard**: Added in-memory Field RFI attachment PDF/image merge and closeout response notes (`Export Closeout…`), plus Folder and Open Set sources, cooperative cancellation, and CSV/JSON audit report exports in the multi-document Action Wizard runner.

### Changed

- **UI Polish Across Core Panels**: Refined button hierarchy across 3D Model and Collaboration/Huddles panels (neutral secondary controls with accent active states), tightened Forms panel list spacing and removed internal spec tags, improved AI Assistant chip legibility and quick-prompt labels, and enabled measurement `labelGap` by default so dimension lines break cleanly behind measurement text.

### Fixed

- Fixed Markups List `BOM` and `3D` header badge overlap with the Search icon, fixed horizontal clipping of Punch List and RFI Log cards inside narrow sidebars, fixed Collaboration panel top flex-scroll clipping and local page-count fallback, and fixed sequential PDF/UA Tag Tree edits reading stale document bytes in the Accessibility dialog.

### Removed

---

## 0.9.15 R — 2026-12-17
### Added

- **Estimating & Set Bid Rollups**: Added CSI MasterFormat takeoff assembly packs (`Settings ▸ Tools ▸ Assemblies`), Set Bid Summary (`.xlsx`/`.pdf`), and **Push Set Bid to Sequence…** from the Sets panel.
- **Field RFI Builder, Persisted RFI Log & Punch CSV Round-Trip**: Added single-click Field RFI PDF generation from Punch items, a persistent RFI Log (`Open` / `Sent` / `Answered` / `Closed`) with CSV/PDF register export, Punch List CSV export/import, and selective Plan Room offline folder sync.
- **3D→2D Section Cut, `.ambd` BIM Diff & Unified Project Hub Inbox**: Added horizontal 3D→2D section-cut projection onto the active sheet, color-coded `.ambd` BIM revision diff with `All`/`Added`/`Modified`/`Removed` filters, and a filterable Project Hub Inbox for `@mentions`, punch items, and signature envelopes.
- **Action Wizard Step Editor & Tag Tree Inspector**: Added a visual step add/reorder/edit parameter editor in Script Manager and an interactive `/StructTreeRoot` Tag Tree inspector supporting `/S` role renaming, `/Alt` text editing, and sibling `↑`/`↓` reordering.
- **Redaction Pre-Burn Review & Expanded AEC Presets**: Added a Pre-Burn Review Checklist showing per-page mark counts and selective checkboxes before applying redactions, plus AEC regex presets (`Sheet / Drawing #`, `PE / License #`, `Currency / Bid Cost`, `Street Address`) and saved custom presets.

### Changed

- **Web Startup Bundle Optimization**: Lazy-loaded CalibrationDialog and split acyclic engine chunks, reducing the main web entry bundle by ~653 kB.
- **20-Locale UI Polish**: Completed remaining translations across Settings sub-tabs and Batch comparison dialogs.

### Fixed

- Fixed a Collaboration panel scene-selector fallback (`EMPTY_SCENE.markups`) and updated regression coverage across `probe-0918` and `probe-0919`.

### Removed

---

## 0.9.14 R — 2026-12-17
### Added

### Changed

- Anonymized synthetic test fixture author handles for clean open-source snapshot verification.

### Fixed

### Removed

---

## 0.9.13 R — 2026-12-17
### Added

- **Custom Takeoff Assemblies & Cost Library**: Parametric takeoff assemblies (`Settings ▸ Tools ▸ Assemblies`) with live formula validation, CSV/JSON cost-catalog import/export, Markups List BOM rollup & Quantity Revision Baseline/Delta drawer, XLSX export formulas, and Quantity Link assembly component links.
- **Field Punch List, Viewport Quick-Card & Offline Field Packs**: Interactive punch pins on the canvas, floating **Punch Quick-Card** (`status`, `priority`, Before/After photos), hyperlinked Punch List PDF exports with clickable `/URI` deep links, inline priority/due-date/sync-status controls in **Flags**, IndexedDB offline field packs with markup snapshots, automatic sync-queue flush on reconnect, Offline Storage Manager, and collapsible tablet/mobile **Field Quick Bar**.
- **3D BIM / Draft `.ambd` / 4D `.amsts` / Section Box / BCF 2.1**: Native Draft `.ambd` viewer, MEP IFC swept/revolved geometry, 6-plane interactive **3D Section Box**, point-to-point 3D measurement, saved viewpoints, cross-discipline Clash Check, 4D `.amsts` schedule scrubber, rich BCF 2.1 export/import (viewpoints, clipping planes, comments, snapshots), Draft QuantityLink export, and 2D↔3D markup linkage (`Focus 3D`).
- **Smart Sheet Comparison & Slip-Sheet Automation**: Sheet matching by normalized PDF `/PageLabels` (`Match sheets by page label`), automatic offset alignment in visual diff previews and Compare, one-click **Cloud All Differences** in **Compare & Overlay**, proportional markup rescaling on sheet size changes, and post-slip-sheet **Quantity Delta** reporting.
- **Title-Block Naming Wizard, Schedule Extractor & Submittal Package Builder**: Title-Block Auto-OCR Sheet Naming Wizard, AEC Schedule/Table Extractor (region picker, wrapped row merge, CSV/XLSX export, takeoff/AI/Sequence links), Submittal Package Builder with clickable TOC and cover sheets, and camera photo import/enhance filters in Scan.
- **Multi-Signer E-Signature Requests, Universal Links & Collaboration**: Multi-signer Signature Request workflow with PDF Audit Certificate, `/open/:kind/:code` & `/redline/open/:kind/:code` Universal Links (including `planroom`, `huddle`, `sign`, and `punch`) with macOS entitlements and web fallback banners, Plan Room Discipline Sign-Off Matrix, Huddle thumbnail presence, and AI Assistant Visual/BIM/Schedules context scopes.
- **Forms, Accessibility, Redaction, PDF/A-2b & Encrypted Markup Round-Trip**: Heuristic PDF auto-tagging & Reading Order shortcut, PDF/A-2b archival export, AcroJS Round 2–3 (`util.scand`, `/CO` calculation order, `/Tabs` editor, UI patches), Bézier/rect/inline-image redaction clipping, enriched DOCX/PPTX export, 20-locale i18n wave coverage, and in-memory recovery of embedded Redline markups when re-opening AES-256 encrypted PDFs.

### Changed

- Offloaded IFC geometry tessellation, schedule extraction, and auto-tagging to Web Workers; optimized large bid-set search, pixel diff, and configurable LRU cache budgets in **Settings ▸ Advanced ▸ Storage**.

### Fixed

- Fixed Plan Room cloud handshake/activity author attribution, `@mention` formatting, `assemblyId` updates in `markup.modify`, and Schedule Extractor button styling.

### Removed

---

## 0.9.12 R — 2026-12-17
### Added

- **Estimating Custom Columns & Takeoff Rollups**: Added `POW`/`SQRT` formula functions, a one-click **+ Add Estimating Columns (7)** preset (`Area`, `Length`, `Count`, `Depth`, `Slope %`, `Unit Cost`, `Ext Cost`), custom takeoff default properties on custom tools, **Wall Area** & **Custom Quantity** links in **Quantity Link**, live spreadsheet formulas and Overhead/Profit/Tax rollups in **Spreadsheet (.xlsx)** export, and configurable Overhead/Profit/Tax inputs in **Markups & Takeoff Summary**.
- **Batch Compare, Overlay & Slip Presets**: Added reusable saved presets (`compare` / `overlay` / `slip`), compare sensitivity/auto-align/suffix options, overlay output filename configuration, and matched page-pair previews in **Batch**.
- **Box & ProjectWise CDE Connectors**: Added `Box` and `ProjectWise` (`WSG` / `iTwin`) connector options to **Cloud Storage & CDE Connections**.
- **IFC 3D Mesh Rendering, Isolation & 2D Sheet Links**: Added pure TypeScript IFC geometry tessellation (extruded profiles, faceted breps, triangulated/polygonal face sets, void openings, boolean clipping, styled colors), **Hide / Isolate / Show All / X-Ray** visibility controls, **Storey Quick-Cut**, and **3D→2D Sheet Links** in **3D Model**.
- **Toolbar Options & Expanded Layout Controls**: Added **Window ▸ Toolbars ▸ Toolbar Options…** and expanded **Settings ▸ Interface ▸ Toolbar** with dock position, column/row count, button size, show-all toggle, group ordering, and per-tool visibility toggles.
- **Collaboration Progress, Project Hub Activity & Identity Badges**: Added live streaming download progress for Huddle and Plan Room PDFs, persistent `@mention` inbox state, collapsible **Project Hub Activity** feed in **Collaboration**, and **OIDC Verified** / **OIDC Group Role** participant badges.
- **Scanned-Sheet Pixel Masking & `/PieceInfo` Purge**: Added pixel-level raster masking for full-page scanned sheets (`>= 50%` page area, supporting raw/`/FlateDecode` RGB & Grayscale plus browser-decoded `/DCTDecode`, cloning shared scans across pages) and automatic page/catalog `/PieceInfo` stripping during **Apply Redactions**.

### Changed

- Forwarded signed-in server bearer tokens on Huddle and Plan Room join/rejoin requests and dynamically displayed server Cloud capabilities inside join/create banners.
- Aligned inline `@mention` detection across chat and inbox notifications (full handle, email prefix, and display name tokens) and refreshed the Command & Gap Register (`93 operations · 86 present · 7 partial · 0 signposted · 0 absent`) and menu census (`331 items · 0 signposted-unbuilt`).

### Fixed

- Preserved **3D Model** tree container layout height (`flex-shrink: 0`) when element controls are open, fixed 3D→2D sheet-link highlight bounds conversion, and eliminated false-positive menu-census matches on source comments.

### Removed

---

## 0.9.11 R — 2026-12-17
### Added

- **AEC Takeoff & Summary Report Templates**: **Markups & Takeoff Summary** now supports preset and custom user templates (`Standard Markup Summary`, `AEC Quantity Takeoff`, `Punch List / Review Log`), toggleable and ordered report columns, cover-page summary totals, material **Waste %** multipliers, and direct **Spreadsheet (.xlsx)** export.
- **Smarter Auto-Hyperlink & Plan Room Slip-Sheet Visual Diff**: **Auto-Link** now detects detail/section callouts (`3/A-501`) and title-block sheet targets with an interactive **Preview** step before applying; Plan Room **Check In (Slip-Sheet)** shows visual sheet diffs prior to replacing revisions.
- **Interactive Reading-Order Reordering & Bulk Accessibility Helpers**: **Read Out Loud** (`Reading Order` overlay) now supports direct canvas badge drag-to-reorder and keyboard **↑ / ↓ / Reset** buttons; **Save a Tagged Copy…** and **Accessibility…** add explicit opt-in **Fill Empty** label helpers plus sheet filtering and pagination (`25` per page) for large sets.
- **Folder & Recents Multi-Document Search + Visual Search**: Added **Folder** (with **Include Sub-Folders** and cached text indexing) and **Recents** multi-document search scopes in **Search**, alongside multi-symbol **Visual Search** template matching with **Apply Count** and **Mark for Redaction** actions.
- **Custom Line Styles, Custom Hatch Patterns, Paragraph Reflow & Image Replace**: Applied authored **Line Styles** and imported `.pat` **Hatch Patterns** directly to markups; added multi-line **Edit Paragraph** reflow and in-place **Edit Images** replace/extract under **Edit ▸ PDF Content**.
- **Live Feature Probes & Refreshed Command Register**: Modernized all `152` runnable live browser probes (`152/152` passing) and regenerated the Command & Gap Register (`COMMAND_REGISTER.html`).

### Changed

- **Streamlined Collaboration & Suite Sync**: Preserved guest role hints and saved display names on web join flows, auto-opened pinned Huddle documents, upgraded **Amalgative Draft** `.pickups.json` round-trip matching & deduplicated Plan Room back-checking, expanded **Amalgative Sequence** multi-sheet row syncing, and surfaced a Cloud `@mention` inbox in **Collaboration**.
- **E-Size (`36" × 48"`) & 500+ Page Performance Hardening**: Bounded raster memory by pixel bytes (`256 MiB`) in addition to page count, bounded cached vector/text extractions (`64` pages LRU), refcounted thumbnail rendering, cancelled stale single-page and zoomed region renders, released offscreen bitmaps immediately, sampled title-block previews to `3` sheets, and made **Preflight** cooperatively yield with live progress and cancellation.

### Fixed

- Preserved active document pane focus (`Ctrl+Z` / `Ctrl+Y` undo/redo and page navigation) while side panels hold Dockview focus.
- Prevented split-pane shared raster cache invalidation from detaching a sibling pane's live bitmap on wheel pan or load.
- Kept the **3D Model** viewport fixed-height instead of shrinking when node properties appear on selection.
- Restored the Plan Room copyable invite text fallback when server email or a public server URL is not configured.

### Removed

---

## 0.9.10 R — 2026-12-16
### Added

- **View Sync Smart Sheet-Label Alignment & Aligned Diffs**: Split views synchronized with **Sync: Doc** can now match pages across revisions automatically by sheet label (for example `A-101 ↔ A-101`), persist per-document-pair sync offsets, and launch **Compare Aligned Pages…** or **Overlay Aligned Pages** directly from **View ▸ Split View** and the Status Bar Sync menu.
- **Universal `amalgative.com` Deep-Link Handoff**: Added HTTPS universal-link intake and sharing for `/open/planroom`, `/open/huddle`, and `/redline/open/...` alongside `.well-known` discovery files (`apple-app-site-association`, `assetlinks.json`), clickable/copyable **Web Link** and **App Link** controls in Collaboration panels and invite dialogs, a web-app **Open in Desktop** handoff banner, and Rust desktop deep-link normalization.
- **3D / BIM Camera, Measure & Persistence Depth**: Added **Orthographic / Perspective** projection toggle and **Measure Point-to-Point** distance tool in the **Model** panel, plus full serialization of saved viewpoints, active X/Y/Z section cuts, and projection mode inside `.amed` / `amalgative-markups.json`.
- **Field Offline Conflict-Preview Modal**: Replacing automatic blind retry on collaboration conflicts, queued Plan Room and Huddle sync conflicts now open a dedicated review modal where users can choose **Keep Mine**, **Use Server**, or **Discard** per item (or resolve all remaining conflicts together).
- **Large Bid-Set Ergonomics & Quick Sheet Jump (`Mod+J`)**: Added a unified non-blocking progress and cancellation banner across Batch and OCR jobs, persisted draggable column-width resizers (`Reset Column Widths`) in **Markups List**, and a `Mod+J` (**Go ▸ Jump to Sheet…**) quick filter bar matching sheet labels, titles, and page numbers.

### Changed

- **Deep Interface Localization & Full RTL Layout Polish**: Extended translation coverage across all 20 supported languages (`en`, `es`, `fr`, `de`, `ja`, `pt`, `zh-CN`, `zh-TW`, `ko`, `it`, `nl`, `pl`, `ar`, `sv`, `no`, `da`, `tr`, `vi`, `hi`, `he`) to side panel headers, menus, submenus, context menus, dialogs, status bar, and command palette, paired with logical CSS spacing/alignment rules and `[dir="rtl"]` overrides for Dockview split containers, toggles, and submenu flyouts.

### Fixed

- Fixed RTL menu-bar/context-menu submenu positioning, status-bar overflow calculation under RTL layout, and RTL caret/arrow mirroring.

### Removed

---

## 0.9.9 R — 2026-12-16
### Added

- **View Sync Cover-Page Offsets**: Synchronized split views (`Sync: Doc`) now support per-document page offsets (`+1`, `-1`, and one-click **Align from Current Pages** in the Status Bar Sync menu and **View ▸ Split View**) so documents that differ by a cover page or inserted sheet track page-for-page bidirectionally.
- **20 Interface Languages & Full RTL Support**: Expanded the UI language catalog from 6 to **20 languages** (`en`, `es`, `fr`, `de`, `ja`, `pt`, `zh-CN`, `zh-TW`, `ko`, `it`, `nl`, `pl`, `sv`, `no`, `da`, `tr`, `vi`, `hi`, `ar`, and `he`) with automatic right-to-left layout (`dir="rtl"`) for Arabic and Hebrew.
- **3D Model Section Cuts, Viewpoints & Snapshot to Sheet**: Added interactive **X / Y / Z section-cut** planes, whole-model and selected-part `W × H × D` dimension readouts, **Saved Camera Viewpoints**, and **Snapshot** to place a rendered 3D view onto the active PDF page.
- **Built-in Sample Drawing**: Added **Open Sample Drawing…** on the start screen to open a calibrated 2-sheet commercial renovation drawing (`A-101`, `M-101`) with spaces, bookmarks, and starter markups.
- **Rebindable App & Navigation Shortcuts**: Core commands (**New PDF**, **Open PDF**, **Save Document**, **Save As**, **Print**, **Find Text**, **Command Palette**, and **Settings**) can now be rebound and reset individually in **Settings ▸ General ▸ Shortcuts**.
- **OS Protocol & `.amtc` Associations + Cloud Readiness**: Desktop bundles now register `amalgative-redline://` and `.amtc` tool libraries across macOS, Windows, and Linux; **Collaboration** adds an `@Me` mention filter in chat, **Cloud** extension capability reporting from `GET /info`, HTTP 302/307 presigned download handling, and unified offline queue badges with one-click **Sync** triggers in **Plan Room**, **Field Quick Bar**, and the **Status Bar**.

### Changed

- **Large Bid-Set Performance**: Added row virtualization in the **Markups List** for large markup counts, plus bounded LRU eviction and off-screen queue pruning in the **Pages** thumbnail cache.

### Fixed

### Removed

---

## 0.9.8 R — 2026-12-16
### Added

- **Desktop Deep-Links & Reverse Draft Handoff**: desktop builds now route `amalgative-redline://` launch links directly into the **Collaboration** panel, and **Open in Draft…** launches Amalgative Draft (`amalgative-draft://` or `draft.amalgative.com`) from any markup or Plan Room file, alongside **Post Pickup Summary to Chat**.
- **Persistent Sequence Quantity Link Bindings**: **Quantity Link (Live Sequence)** remembers per-binding Sequence row and column selections across sessions for one-click updates.
- **Plan Room Revision Slip-Sheeting**: **Check In** now includes **Slip-Sheet Mode** (plus a **Slip-Sheet Revision…** file menu shortcut) to replace matching sheets by page label or index, preserve existing markups and unaffected pages, and optionally keep replaced sheets marked `SUPERSEDED`.
- **Shareable `.amtc` Tool Chest & Stamp Libraries**: export and import combined multi-section `.amtc` libraries of custom Takeoff Hanger tools and Stamps directly from the **Takeoff Hanger** and **Stamps** panels (alongside `.redlinetoolset.json` and `.btx`).
- **Print Production Depth**: added interactive **C/M/Y/K plate separation** toggles, **Overprint black-ink simulation**, **TAC warning heatmap** preview canvas, `/Separation` & `/DeviceN` **Spot Ink Inspector**, `/OP`/`/op` overprint inspection and **Strip Overprint Flags** fixup, and custom single- or all-page **BleedBox & TrimBox** insets.
- **Shortcuts Filter & Split-View Sync Polish**: added live shortcut search, OS key glyphs (`⌘`/`Ctrl`), one-click conflict reset, and an App & Navigation reference list in **Settings ▸ Shortcuts**; upgraded the Status Bar **View Sync** button (`Sync: Doc` / `Sync: Page`) to auto-split when only one pane is open, immediately align panes when enabled, and mirror a synchronized ghost crosshair across split views.

### Changed

### Fixed

### Removed

---

## 0.9.7 R — 2026-12-16
### Added

- **Amalgative Draft Auto-Calibration & Sheet Labels**: opening a PDF plotted by Amalgative Draft automatically reads embedded per-sheet scales and sheet names (`amalgative:draft-meta=v1`) and calibrates each page unless already calibrated in an `.amed` sidecar.
- **Collaboration Handoff Links**: launch URLs from Amalgative Draft or the web (`amalgative-redline://planroom|huddle` or `/?collab=planroom|huddle&...`) open the **Collaboration** panel, prefill the Join dialog, strip query parameters cleanly, and open pinned files once joined.
- **Draft Pickup Round-Trip & Revision Back-Check**: mark items **For Pickup** or **Back-Checked** from the Markups List context menu, export open pickups for Amalgative Draft (`.pickups.json`) from Markups List or Plan Room, and run **Back-Check Pickups vs Previous Version** in Plan Room to carry unresolved pickups onto new revisions.
- **Amalgative Sequence Live MCP Integrations**: added **Amalgative Sequence (Live)** mode in **Quantity Link** to push live takeoff totals directly into Sequence cells, **Send to Sequence…** from markups, flags, and the Command Palette, **Pull Live Sequence Schedule to PDF** in **Collaboration ▸ Server**, and **4D Sync** in **Spaces** to colour-code zones by schedule task status with one-click colour restore.

### Changed

### Fixed

- **macOS Desktop Build**: removed Windows-only scanner symbols (`temp_scan_png`, `FileCleanupGuard`) from the macOS compilation branch in `scanner.rs` so macOS `.dmg` and updater archives compile cleanly.
- **Stylesheet Cleanup**: removed a stray extra closing brace in the theme stylesheet.

### Removed

---

## 0.9.6 R — 2026-12-16
### Added

- **Activity Bar Right-Click Menu & Layout Options**: right-click the Activity Bar to switch between 1–3 columns/rows, adjust button size (`Compact` / `Standard` / `Large`), move dock position (`Left` / `Right` / `Top` / `Bottom`), toggle individual panel buttons on or off, show all panels, or reset the Activity Bar layout (persisted in **Settings** and workspace profiles).
- **Amalgative Draft File Format Conversion**: convert `.amdr`, `.amdt`, and `.amsys` drawings (including `.amsys` parameter summary sheets via desktop SQLite extraction or JSON on web), ASCII `.dxf`, `.svg`, PDF-compatible `.ai`, and 3D/BIM model summary & projection sheets (`.stl`, `.obj`, `.ply`, `.ifc`, `.step`/`.stp`, `.igs`/`.iges`, `.3dm`, `.glb`/`.gltf`, `.3mf`) directly into PDF via **File ▸ Create PDF from Files…** or workspace drag-and-drop, plus desktop CLI conversion for `.dwg`, `.dwt`, `.dwf`, and `.dwfx`.
- **Amalgative Sequence & Schedule File Format Conversion**: convert `.amsq` schedules (SQLite on desktop, JSON on web/desktop), `.xer` schedules, Schedule `.xml`, and `.ics` iCalendar files into multi-page landscape schedule and Gantt timeline PDFs via **File ▸ Create PDF from Files…** or workspace drag-and-drop.

### Changed

### Fixed

### Removed

---

## 0.9.5 R — 2026-12-16
### Added

- **Installable Web App (Chrome PWA)**: install the web edition as a standalone app via the **Install App** button in the menu bar, **Settings**, **Help ▸ Install Web App…**, or the Command Palette; ships an opaque maskable app icon, full build-manifest offline precaching, system file-handler registration for PDF and image files, and launch shortcuts (**New PDF**, **Combine PDFs**, **Create PDF from Files**).
- **Pages Drag-and-Drop Insertion**: drop external PDFs, images, or text files directly onto the **Pages** panel to insert pages into the open document at the chosen drop position.
- **Four New Side Panels**: dockable **Attachments**, **Print Production / Output Preview** (live CMYK separations, Total Area Coverage inspection, and page box overlays), **Field Media Gallery**, and **Compare & Overlay** panels.
- **Office & CAD Conversion Bridges**: **File ▸ Create PDF from Files…** now detects local LibreOffice, QCAD/`dwg2pdf`, and ODA File Converter tools on desktop builds to convert Office and CAD documents to PDF alongside built-in raster and text formats.
- **Native Hardware Scanner Bridge**: **Document ▸ Insert ▸ From Scanner/Camera…** adds a **Hardware Scanner** mode backed by SANE (`scanimage`) on Linux, Image Capture on macOS, and WIA on Windows with DPI and colour mode controls.
- **Extended Form Scripting**: expanded form JavaScript support (`Array`/`Date` constructors, closures, `util.printf`/`util.printd`, `AFSpecial_KeystrokeEx`, `this.resetForm`), `/Names /JavaScript` **Document Scripts** in **Forms**, mouse-up button actions, cross-field `getField` writes, and a multi-line script editor with **Test Script**.
- **Multi-Language Interface & Shortcuts Cheatsheet**: translated UI strings across 6 locales (English, Spanish, French, German, Japanese, Portuguese, plus auto-detect), status bar cursor mode and zoom presets, `.cer`/`.crt`/`.der`/`.p7b` certificate import support, configurable selection grab-box size, and **Help ▸ Keyboard Shortcuts…**.

### Changed

- **AI Assistant Panel Upgrade**: added streaming output with cancel, context scope chips, effort selector, AEC quick prompts, and Markdown response rendering.
- **Selection Contrast & Command Palette**: switched default selection and grip handles to emerald green (`#10b981`) for clearer contrast against redline markups, and added open-tab switching in the Command Palette.

### Fixed

### Removed

- **Standalone Plan Room Rail Panel**: removed the separate standalone Plan Room panel; all Plan Room project browsing, check-in/out, and review tools live in the unified **Collaboration** panel.

---

## 0.9.4 R — 2026-12-16
### Added

- **Custom Takeoff Hanger Tool Maker**: create and edit reusable drawing and measurement/takeoff tools (`+ New Tool…` / `Edit…`) in **Takeoff Hanger** with live preview, Subject/Label/Depth tagging, hatch patterns, line styles, and typography.
- **New PDF Live Preview with Rulers**: live scaled page preview with calibrated `in` / `mm` / `pt` rulers, unit selector, orientation flip, and stacked page indicator in **File ▸ New PDF…**.
- **Preflight Auto-Fixups & Output Preview**: inspect Print Production page boxes and colour spaces, run safe inline fixups, and preview colour proofs via **View ▸ Output Preview**.
- **Create PDF from Non-PDF Files & Drag-and-Drop**: convert images, Markdown, plain text, HTML, and CSV files into PDFs from **File ▸ Create PDF from Files…** or by dropping files onto the workspace.
- **Sandboxed AcroJS Subset & Batch Form Response Export**: execute safe keystroke/format/validate/calculate form scripts with dependency ordering and export single or multi-document form responses to **CSV**, **XML**, **XFDF**, and **JSON** (**Automate ▸ Collect Form Data…**).
- **Video Clip Attachments on Markups & Flags**: capture or attach field video clips alongside photos and voice notes on markups and flags.
- **Huddle & Plan Room `@mention` Autocomplete & Desktop Auth Loopback**: mention active participants in Huddle/Plan Room chat and complete browser `/login` handoffs automatically via desktop loopback in native builds.
- **Drawing Toolbar Right-Click Menu & Expanded Pages Context Menu**: configure toolbar lanes (`1`–`3` Columns/Rows), button size (`Compact` / `Standard` / `Large`), dock edge, tool groups, and individual tools by right-clicking the toolbar; access full page setup, scale, stamps, batch page ops, label reset, export formats, repair, flatten, and markup summary directly from **Pages** thumbnail right-click menus.

### Changed

- **Unified Collaboration Panel (Web & Desktop)**: consolidated **Huddles**, **Plan Room**, and **Server** account management into a single tabbed **Collaboration** panel visible on both desktop and web builds.
- **Folder Panel Icon & Startup Layout**: updated the **Folder** rail glyph to a folder outline and minimized the **Markups List** bottom drawer by default on startup.

### Fixed

- **Live Byte Replacement Canvas Guard**: guarded evicted zero-sized page/region bitmaps when replacing document bytes in-place.

### Removed

- Standalone **Plan Room** activity-bar panel entry (moved into the **Plan Room** tab of the unified **Collaboration** panel; legacy profiles referencing it migrate automatically).

---

## 0.9.3 R — 2026-12-16
### Added

- **Office format exports & Quantity Link (`.xlsx`)**: zero-dependency export to **Spreadsheet (`.xlsx`)**, **Document (`.docx`)**, and **Presentation (`.pptx`)** from **File ▸ Export**, plus live workbook cell binding and formula-preserving takeoff updates via **File ▸ Markup List ▸ Quantity Link (`.xlsx)…**.
- **Typed & formula custom columns**: configure **Number** (with prefix/suffix), **Date**, and **Formula** (referencing measurements, counts, and other columns like `Area * [Unit Cost]`) custom columns in **Settings ▸ Tools ▸ Columns**, with live formula validation, **Markups List** inline editing, **mk-subtotals** footer aggregation, and spreadsheet formula export.
- **PDF embedded image editing**: select, move, resize, replace, delete, or insert raster images directly in page content streams via **Edit ▸ PDF Content ▸ Edit Images** and **Insert Image…** with single-step undo recovery.
- **Field camera capture & voice notes**: attach camera photos and audio voice recordings directly to markups and flags from the **Field Quick Bar**, **Properties** panel, **Flags** panel, and **Flag Properties** dialog, with playback controls and inclusion in summary reports.
- **Read Out Loud & visual Reading Order**: listen to extracted document text per page or forward from the cursor with voice/rate controls via **View ▸ Read Out Loud**, and inspect detected block reading sequence directly on sheets with **View ▸ Reading Order Overlay** (and shortcut actions in **Document ▸ Accessibility…**).
- **Multi-document Visual Search**: search symbol templates across **Open Docs** and the **Current Set** in addition to the active document or current page.

### Changed

- **Scrollbars & color-scheme synchronization**: unified dropdown menu, submenu, and side-panel scrollbars across **Light**, **Dark**, and **OLED** themes and synced document `color-scheme` metadata cleanly.

### Fixed

- **Field Quick Bar & Read Out Loud overlap**: automatically lift the floating **Field Quick Bar** above the docked **Read Out Loud** playback bar when both are open simultaneously.

### Removed

---

## 0.9.2 R — 2026-12-16
### Added

- **Amalgative Server v0.2.1–v0.2.4 collaboration & identity**: per-product WebSocket handshake, `GET /info` capability discovery with automatic/one-click Web PKI CORS relay routing (`/pki/{ocsp,crl,aia,tsa}`), Huddle presenter viewport follow (`zoom`, `x`, `y`, `fit`), live Plan Room `planroomState` updates and join-code email invites, optional verified Server Account sign-in (**Email 6-digit OTP**, **OIDC / SSO**, **Sign in in Browser…** `/login` handoff, and **Devices** / **Sign out other devices**), and graceful server-restart reconnection (`1001 server_shutdown`).
- **Edit Paragraph fallback font reflow**: when a PDF's embedded subset font lacks a newly typed glyph in **Edit Paragraph**, Redline now offers a fallback font picker to re-embed and reflow the paragraph cleanly.
- **Visual Search multi-symbol count templates & Dynamic Legend**: save and reuse multi-symbol count template groups in **Visual Search**, run single-pass multi-symbol counts, and auto-link results into a **Dynamic Legend**.

### Changed

- **DocuSign OS keychain status**: **Settings ▸ Tools ▸ Signature** now surfaces whether your DocuSign credentials are remembered in the OS keychain across restarts.
- **Web startup bundle trimming**: deferred additional conductor, form, signature, and link modules via dynamic imports to further shrink the initial web bundle.

### Fixed

### Removed

---

## 0.9.1 R — 2026-12-15
### Added

- **Live Huddle & Plan Room chat**: collaborators can exchange real-time messages inside Huddles and Plan Rooms with scrollable chronological history, **Load older messages** pagination, inline **Reply** quoting (`replyTo`), optional **Tag page** links that jump straight to a document/page, sidebar unread count badges when the panel is closed, and graceful fallback on older servers.
- **Batch Slip-Sheeting enhancements**: **Automate ▸ Slip Sheet…** now supports matching sheets by **Page label / Sheet #** as well as file name, keeping replaced revisions as `SUPERSEDED`-stamped archival sheets (with markups, links, payloads, and calibrations remapped), optionally preserving or clearing existing markups, and auto-clouding visual differences on replaced pages.
- **PWA update notification & Reload**: web builds now detect waiting service worker updates automatically and let you reload cleanly into the new version from the menu bar.
- **View ▸ Field Quick Bar**: added a **Field Quick Bar** toggle to the **View** menu and Command Palette (`Toggle Field Quick Bar`).

### Changed

- **Web startup bundle splitting**: separated `vendor-zod` and deferred heavy cloud, batch, XFDF, signature, and measurement modules to shrink the main web bundle and remove mixed static/dynamic chunking warnings.

### Fixed

- **Canvas-to-PDF bake & `/AP` appearance parity**: fixed dashed outlines and multiply blend mode on flattened notes and flags, rotated count glyphs around marker centers, `/AP` appearance rendering and bounding-box expansion for styled measurement labels (when units are supplied), and `/Rect` padding on open paths with `noStroke`.
- **Dark-theme dialog inputs & modal widths**: styled password, email, url, and search inputs inside dialog form rows to match the active theme (Cloud Connections, Batch Security, Sign/Encrypt, Digital IDs), and widened Start/Join Huddle dialogs and Batch Slip Sheet dropdown labels to prevent placeholder and option truncation.

### Removed

---

## 0.9.0 R — 2026-12-15
### Added

- **Toolset export/import & Bluebeam `.btx` import (Takeoff Hanger)**: export any tool set as portable `.redlinetoolset.json` from its set menu and import `.redlinetoolset.json` or Bluebeam `.btx` tool chests directly into a new undoable **Takeoff Hanger** section.
- **Custom line styles on arrows and measurements**: palette custom line styles now render and appear in Style pickers for `arrow`, `length`, `polylength`, `area`, and `lengthdim` markups (preserving arrowheads, end ticks, witness lines, cutouts, and labels) across canvas and PDF exports.
- **PDF Remove Security & Batch Security**: **Automate ▸ Security…** now lets you remove password/permission restrictions using the owner password (pure-TS decryption across V1–V6 AES-256, AES-128, and RC4 PDFs) and choose whether to include current markups when encrypting; added **Automate ▸ Batch Security…** (and Command Palette / dialog shortcut) to encrypt multiple PDFs in one pass on desktop and web.
- **Script Manager & Hot Folders UI**: added **Automate ▸ Script Manager…** (record conductor macros, manage/persist a saved script library across restarts, reorder or remove steps, import/export `.json`, replay on the active PDF, or launch **Automate ▸ Script…** preloaded with any saved script) and **Automate ▸ Hot Folders…** (configure desktop watch/output/processed/error folders, pre-flight validate with `hotFolderConfigProblem`, start/stop background daemons cleanly on quit, sweep once, and inspect JSONL audit logs).
- **Auto-Count & Visual Search enhancements**: added live viewport overlays for picked symbol templates and visual matches (active, checked, and unchecked), an expandable **Auto-Count** bar with **Takeoff Hanger** count presets, custom Subject/Label/Colour/glyph style/group batching, **Save to My Tools**, score threshold filtering + **Check ≥ X%**, per-page grouped visual results, and a direct **Apply Count** action.
- **Accessibility Tagging Phases 2 & 3 (`Save a Tagged Copy`)**: optional content-stream-order paragraph tagging (`/P`) for text objects alongside multi-MCID `/Figure` graphics and separated top-level `/Artifact` blocks, plus a sheet **Pick on Sheet…** title-block region picker that promotes title-block text to `/Sect /T` and leading `/P` elements while stating plainly that stream order is not visual reading order.
- **Huddles & Plan Room GA polish**: durable IndexedDB offline markup queue (`collabQueueStore`) that survives browser restarts and reconciles on reconnect, `online` event fast-reconnect + **Sync now** status banner, smoother presenter cursor follow + **Snap / Stop** controls (auto-breaking on manual pan/zoom), Plan Room canvas peer cursors & selection highlights, host **Revoke / Rotate** controls for Huddle download links, and **Rotate** for Plan Room share links.
- **Field / Tablet & PWA Mode**: installable Progressive Web App (`manifest.webmanifest`, app icons, and offline app-shell service worker in web builds), multi-touch pinch-zoom & two-finger pan, palm rejection and **Stylus-only drawing (finger pans)** mode, stationary tablet long-press context menu, `onPointerCancel` gesture recovery, enlarged touch targets (`[data-field="true"]` / `@media (pointer: coarse)`), a **Field / Tablet** role preset, and a floating **Field Quick Bar**.
- **Cloud Storage & CDE Connectors**: added `cloud:` virtual URI routing across desktop and web plus a new **Cloud / CDE** tab in the Folder panel and **Manage…** connection dialog supporting WebDAV / Nextcloud / SharePoint DAV, S3-compatible buckets (AWS / Cloudflare R2 / MinIO / B2 with WebCrypto SigV4), Google Drive, OneDrive / SharePoint Graph, Dropbox, Procore, and Autodesk ACC (non-secret metadata in settings, session-only secrets never written to `settings.json`, ETag conflict guard on save-back).
- **Web PKI CORS Relay, Browser Revocation & Web LTV (`/DSS`)**: added X.509 AIA/CRLDP/EKU extraction, browser-native RFC 6960 OCSP + CRL fallback (only on `unknown`/unreachable) + AIA `caIssuers` fetching, incremental `/DSS` + `/VRI` Long-Term Validation (**Add LTV…**) and **Check revocation** support in the web build, a zero-dependency stateless PKI CORS relay (`tools/pki-relay/worker.mjs` & `server.mjs`, documented in `docs/PKI_RELAY.md`), and a **PKI CORS relay URL (web)** setting.
- **DocuSign UI polish & local Sent Envelopes history**: added **Send** / **Sent Envelopes** tabs in **Send for signature** persisted locally (`amalgative-docusign-envelopes`) for status checks, captive signing, and downloading signed PDFs + Certificates of Completion, plus a copyable `http://127.0.0.1:53682/callback` Redirect URI and 3-step Integration Key guide in Settings.

### Changed

### Fixed

- **Page-aligned built-in hatches in `/AP` annotation streams**: exported `/AP` annotation appearances now phase-align built-in tiling hatches to page coordinates so adjacent markups match flattened PDF exports.
- **Recursive PDF encryption & `encryptMetadata: false`**: `encryptDocument` now encrypts strings inside nested dictionaries, arrays, and indirect string objects while keeping `/Type /Metadata` streams unencrypted when `encryptMetadata` is disabled.

### Removed

---

## 0.8.1 R — 2026-12-15
### Added

- **Virtualized continuous scrolling & interactive scrollbar**: continuous scroll mode now uses a bounded LRU page raster cache (`24` sheets, pinned to visible panes), a priority concurrency-limited raster queue that cancels off-screen renders, parallel page-size fetching, rAF-coalesced wheel/drag updates, `WheelEvent.deltaMode` line/page normalization, and a draggable vertical virtual scrollbar.
- **Status bar & Command Palette toggles for Side-by-Side and View Sync**: added quick buttons in the status bar and commands in the Command Palette for Single Page, Continuous, Side-by-Side, Continuous Side-by-Side, Synchronize Document, and Synchronize Page.
- **Persisted PDF Flatten / Unflatten recovery**: flattening markups with **Allow markup recovery** now tags flattened streams (`/AmalgativeFlattened`) and embeds recovery metadata (`amalgative-flatten-recovery.json`) inside the PDF so **Document ▸ Unflatten** works even after saving, closing, and reopening.
- **Conductor / MCP wrappers for Batch Automate**: registered `batch.flatten`, `batch.reduce`, and `batch.ocr` actions behind `NEVER_AUTO` confirmation, and added an **Allow markup recovery** toggle to **Batch Flatten Markups**.
- **Custom line styles & hatch defaults in Settings**: Drawing and Measurement default tabs now expose palette custom line styles (`lineStyleSets`) and built-in or `.pat` custom hatch patterns (`hatchPatternSets`) with hatch scale sliders.
- **Desktop multi-window pop-out tabs**: added **Pop Out Tab to New Window** and **Move Tab to Main Window** (tab right-click menu, **Window** menu, and Command Palette) so open documents can be detached to separate OS windows for dual-monitor plan review and cleanly reattached, with close-guard confirmation for open detached windows.
- **Automate batch tools & Script runner enabled in web**: enabled 17 Automate batch operations and **Automate ▸ Script…** in the browser via File System Access folder handles (`showDirectoryPicker`) in Chromium browsers and per-file download fallback elsewhere (**Batch OCR** remains desktop-only for the native Tesseract sidecar).
- **Combine PDFs preview, per-file rotation, and File menu shortcut**: clicking any PDF in **File ▸ Combine PDFs…** now renders a live page-by-page preview pane, each queued PDF can be rotated in 90° steps before combining, and `Ctrl+Shift+M` / `⌘+Shift+M` opens the Combine PDFs dialog directly from anywhere or the **File** menu.

### Changed

- Split view panes now track focus and active page independently per pane so splitting a single multi-page document preserves each pane's own sheet, zoom, and shortcuts.

### Fixed

- Fixed tool live previews, Side-by-Side spread right-page targeting, context menus, gap clicks, precision anchor popups, `Ctrl+0`, Snapshot View capture, multi-sheet deep-zoom sharpening, and **Synchronize Document / Page** view-sync alignment across continuous and side-by-side layouts.
- Fixed Batch Flatten leaving flattened markups in the editable `amalgative-markups.json` payload (preventing double-drawn markups on reopen), freed in-memory flatten recovery buffers on document close, and surfaced undrawable-markup warnings from **Flatten Markups**.
- Fixed Format Painter and Takeoff Hanger presets dropping or leaving stale `customLine`, `dashArray`, `hatch`, `hatchScale`, and `customHatch` properties, hid the irrelevant dash-scale slider in `PropertiesBar` when a custom line style is active, and aligned canvas and PDF export hatch rendering for same-winding area cutouts, `strokeOpacity`, and rotated custom `.pat` hatches (including fixing double-rotated ellipse hatch boundaries).

### Removed

---

## 0.8.0 R — 2026-12-15
### Added

- **Web PKCS#12 (`.p12` / `.pfx`) import & backup export**: browser Digital IDs now support importing PBES2 AES-encrypted `.p12`/`.pfx` credentials (with intermediate certificate chains) as well as exporting any browser-stored identity via **Backup .p12…** with a passphrase-protected archive.
- **Bulk trusted CA bundle import & multi-hop chain verification**: **Manage IDs → Trusted Certs → Import PEM bundle…** (and pasting multiple certificates) imports every certificate in a `.pem`/`.crt`/`.cer` bundle; signature verification now walks multi-hop issuer chains up to 6 hops including intermediate certificates embedded in CMS `SignedData` or `/Root /DSS /Certs`.
- **Web RFC 3161 trusted timestamping & offline `/DSS` inspection**: both signing and **Timestamp document…** now support RFC 3161 Timestamp Authorities in the browser (when the TSA permits CORS or via a CORS-enabled relay), embedding `id-aa-timeStampToken` or `/ETSI.RFC3161` `/DocTimeStamp` revisions; the Signatures panel also displays offline `/DSS` Long-Term Validation certificate, OCSP, CRL, and VRI counts.

### Changed

- Enabled **Include trusted timestamp** in the Sign Document dialog and **Timestamp document…** in Manage IDs in browser builds whenever a TSA URL is configured.

### Fixed

### Removed

---

## 0.7.19 R — 2026-12-15
### Added

- **Full Digital ID X.509 certificate fields & DN display**: generating a Digital ID now supports optional **Email (`E`)**, **Organization (`O`)**, **Organizational Unit (`OU`)**, and **Country (`C`)** fields alongside **Common Name (`CN`)**; visible signature blocks and previews display the wrapped `DN:` line with a **Distinguished Name** toggle and `YYYY.MM.DD HH:MM:SS±HH'MM'` timestamps.

### Changed

### Fixed

### Removed

---

## 0.7.18 R — 2026-12-15
### Added

- **"All" workspace profile**: added a built-in **All** role workspace at the top of the profile picker that shows every side panel, every tool group, and all status bar controls without overwriting your signature, custom tools, or docked edges.

### Changed

### Fixed

### Removed

---

## 0.7.17 R — 2026-12-15
### Added

- **Side-by-side Digital ID & Date/Time signature layout**: visible digital signature blocks and live previews now display the Digital ID prominently on the left beside `Digitally signed by`, local date/time (with timezone), reason, and location on the right, and **Sign Document** shows the current date and time alongside the selected Digital ID; Fill & Sign default dates now include local time (`HH:MM`).
- **Custom Stamp shapes & background colors**: expanded **Create Custom Stamp** (**Stamp Collection**) with 9 outline shapes (**Rectangle**, **Square**, **Circle**, **Oval**, **Triangle**, **Diamond**, **Hexagon**, **Octagon**, and **Pill / Capsule**) plus selectable background fill color (**None**, **Tint**, presets, or custom color picker) and opacity (**12%**–**100%**).

### Changed

### Fixed

- **Signed PDF compatibility with Bluebeam Revu & Acrobat**: fixed an incremental XRef/object-ID collision in browser PDF signing (`webPdfSign`) where appended signature objects could overwrite compressed `/ObjStm` or `/XRef` object numbers (which caused Bluebeam and strict readers to fail opening signed PDFs); hardened object-ID allocation against `/Size` in both browser and desktop signers, added `/Data` on `/DocMDP`, synthetic trailer `/ID`, locked widget flags (`/F 132`), `/AcroForm` `/SigFlags` when signing existing fields, and page rotation `/Matrix` transforms.
- **Delete Digital ID confirmation modal**: fixed confirmation prompts (`Delete ID`) rendering behind the **Manage Digital IDs & Trust** dialog backdrop so deleting Digital IDs and trusted certificates works cleanly.
- **Keep signed PDF open after signing**: preserved native browser File System Access handles when reopening newly signed PDFs and emitted signature refresh notifications against the newly opened document tab.

### Removed

---

## 0.7.16 R — 2026-12-15
### Added

- **Custom Stamp Builder & Image/PDF Stamp Import**: added **+ Create Stamp…** in **Stamp Collection** to build custom text/dynamic stamps (headers, colors, single/double/none borders, light fill, and clickable `{date}`, `{user}`, `{initials}`, `{sheet}`, `{count}`, `{alpha}`, `{bates}`, `{rev}` tokens) or import PNG, SVG, JPEG, or single-page PDF seals as reusable stamps.
- **Site Photo Pins (Markups & Summary Appendix)**: added **Site Photos** in **Properties** (file upload or live camera snapshot, inline captions, lightbox viewer, full undo/redo), photo count badges in the **Markups List**, and an **Include attached site photos** appendix in **Markups Summary** PDFs.
- **Sanitize Document**: added **Document ▸ Sanitize Document…** (and Command Palette entry) to scan and purge metadata/XMP, `/PieceInfo`, page thumbnails, embedded attachments, JavaScript, hidden OCG layers, and optional comments/links/form values into a new clean PDF copy.
- **Auto-Detect Form Fields**: added **Auto-Detect** in the **Forms** panel to scan vector boxes, fill-in lines, underscore lines, and checkboxes on the current page, infer adjacent labels and signature lines, and batch-create selected fields cleanly.
- **Full Workspace Profiles**: saved profiles now capture and restore your complete workspace — open side panels, drawer width, **Markups List** collapse/height/columns/sort/grouping, and **Pages** thumbnail size alongside all settings — and **Save current workspace…** in the menu bar Profile switcher now prompts for a profile name.

### Changed

### Fixed

### Removed

---

## 0.7.15 R — 2026-12-15
### Added

- **Browser-side cryptographic PDF signing & verification**: users on `redline.amalgative.com` can now generate self-signed RSA Digital IDs, import PEM certificates/keys, manage browser-local trusted certificates, cryptographically sign, certify (`/DocMDP`), and countersign PDFs with visible `/AP` appearance streams (including the Amalgative Redline emblem watermark), and verify local PDF signatures directly in the browser via WebCrypto.
- **Fill & Sign menu & Command Palette entry**: added **Fill & Sign (E-Signature)…** under **Tools ▸ Signatures** and in the Command Palette (`Ctrl/Cmd+K`), and unlocked **Sign Document…**, **Certify Document…**, and **Manage Digital IDs…** in browser builds.
- **Auto-Hyperlink PDF (Links panel)**: added one-click **Auto-Link…** scanning across the open document to automatically create undoable hyperlinks from sheet numbers (page labels and bookmarks), `Page N` / `Sheet N` references, Named Places, and web URLs while skipping self-links and duplicates; added **Delete All Links…** with confirmation.
- **Browser Folder Explorer**: unlocked the **Folder** panel's Explorer mode in web browsers via Chromium's native `showDirectoryPicker()` (with read/write `fsa:` file handles) and a directory-input fallback on Firefox/Safari, plus a **Current** folder shortcut on desktop and an `Open` badge on already-open tabs.
- **Pre-placement stamp editing & sequential auto-increment**: armed labeled stamps in **Stamp Collection** now show a live preview bar with an editable label field before placing on the canvas, hover ghost previews, automatic sequential incrementing (`1 → 2`, `A → B`, `W1 → W2`, `RTU-1 → RTU-2`, `OFFICE / 101 → OFFICE / 102`, `1 / A-101 → 2 / A-101`), editable sheet reference on **Detail Callout**, and new **Approved (By & Date)**, **Numbered Counter** (`{count}`), and **Letter Counter** (`{alpha}`) Dynamic Stamps.

### Changed

- **Improved Flags panel & placement**: added live hover ghost previews and a pre-placement label/color bar when **Place Flag** is active, `‹`/`›` circular navigation across flags, an always-available **This page** filter, and `F2` / `Delete` row keyboard shortcuts.

### Fixed

- **Flag & Hyperlink actions**: fixed hyperlink-action flags failing in `FlagsPanel` due to missing `openExternal`, fixed `LinksPanel` `Open File` actions passing a no-op opener, made `Edit Action` in `LinksPanel` undoable via `LinksCommand`, and updated default link preview highlight color to Redline red.

### Removed

---

## 0.7.14 R — 2026-12-15
### Added

### Changed

- **Redline icon red default accent theme**: switched default `accent`, `selection`, and `grip` colors across Dark (`#ef4a4a`), OLED (`#ef4444`), and Light (`#c23737`) presets to the Amalgative Redline emblem red hue while preserving WCAG AA contrast.
- **Intuitive E-Signature (Fill & Sign) workflow**: redesigned the **Signatures** panel to open **E-Signature (Fill & Sign)** directly at the top in browser sessions (and with a clear summary on desktop), added direct inputs for **Full Name** (synced with signer identity settings and Digital ID generation), **Title / Role**, **Reason**, **Location**, **Date**, **Type / Draw / Import** tabs with style and ink controls, an optional Amalgative Redline **AR** watermark behind the signature (on by default), a live preview of the composed signature block, and one-click **Save & Place on Sheet** with an active canvas placement banner.

### Fixed

- **Start Screen button wrapping**: prevented `.btn` and `.tool` action buttons on the Start Screen (`New PDF…`, `Open…`, `Combine PDFs…`, `Reopen Last Session`, `Commands`) from wrapping onto multiple lines and overflowing vertically by enforcing `white-space: nowrap`, `display: inline-flex`, and `flex-wrap: wrap` on `.start-actions`.

### Removed

---

## 0.7.13 R — 2026-12-15
### Added

- **Safe scan straightening & despeckle**: **Document ▸ Straighten Scanned Pages…** automatically deskews and lightly despeckles scanned raster pages while refusing to rasterize pages with vector drawings, visible text, or digital signatures (preserving invisible OCR text, `/CropBox`, `/Rotate`, and existing markups).
- **Form field display formatting & built-in calculations**: configure number, currency, percentage, and date display formats plus `Sum`, `Average`, `Product`, `Minimum`, and `Maximum` calculations in the **Forms** panel; values format and recalculate automatically on fill and export standard Adobe `/AA` actions and `/AcroForm /CO` order.
- **Scan JPEG compression & single-page OCR preview**: choose PNG (lossless) or JPEG (with adjustable quality) in **Scan to PDF**, and run a non-destructive single-page OCR preview inside **Recognise Text (OCR)** before committing text across the document.
- **Revision Copy unflatten & flatten**: enable **Unflatten before copy** (when the source revision has unflatten metadata) and **Flatten after copy** directly in **Sets ▸ Copy Markups to New Revision**.
- **Plan Room check-in compare & slip-sheet**: **Check In** now optionally compares the new revision against the checked-out version, flags markups touching changed regions for review, places revision clouds around changed zones, and slip-sheets the open document in place.
- **3D Model, Huddles, and Plan Room panels graduated**: promoted **3D Model**, **Huddles** (desktop), and **Plan Room** (desktop) out of preview into release builds.
- **Command Palette (`Ctrl/Cmd+K` / `Ctrl/Cmd+Shift+P`)**: press `Ctrl/Cmd+K`, `Ctrl/Cmd+Shift+P`, click **Commands** on the menu bar or Start Screen, or open **View ▸ Command Palette…** to search and run tools, panels, view toggles, document commands, recent files, bookmarks, open documents, and `:page` / `:label` jumps (with MRU pinning).
- **Arrow-key markup nudging**: nudge selected unlocked markups cleanly by `1 pt` with arrow keys or `10 pt` with `Shift+Arrow` in screen directions across rotated pages (single undoable step).
- **Zoom to Selection**: frame selected markups on the page from **View ▸ Zoom to Selection**, the canvas markup context menu, or the Command Palette.

### Changed

- **Side panels usability, peer-parity & copy pass**:
  - **Navigation & lists**: added drag-and-drop reordering and multi-select shortcuts (`Ctrl/Cmd+A`, `Delete`, `F2`, `Esc`) in **Pages** and **Bookmarks** (with inline rename and bookmark filter); added `Ctrl/Cmd` and `Shift` range selection plus measurement subtotals in **Markups List**; added layer filter, undoable **Show All / Hide All**, and cleaner rows in **Layers**; removed the legacy File Exchange placeholder in **Folder** and added Quick filter and Refresh.
  - **Properties, Tools & Palettes**: added **Set as Default**, Text/Font controls (`FontPicker`, size, bold/italic/underline/align, text color), and human-readable tool/type labels in **Properties**; added visible **Attach / Open / Save / Delete** action buttons and structured key-value metadata in **File Properties & Attachments**; added **History** header `Undo`/`Redo` buttons, rollback range preview, and a clickable redo timeline; split **Palettes** and **Links** into segmented tabs with undoable link edits and `Capture`/`.pat` actions; added filtering and section controls across **Takeoff Hanger**, **Stamp Collection**, **Flags**, **Spaces**, and **Sets**; docked **Form Field Properties** into a bottom split pane with a compact 2×2 geometry grid and fixed the **Measurements** `Slope` input refresh.
  - **Security, 3D & Collaboration**: improved **Signatures** status badges, ink color/undo in Draw Pad, and safer delete confirmations; added Case, Whole-Word, Regex, PII presets, and a checkable hit list in **Search & Redact**; moved **AI Assistant** `Stop` into the composer bar with collapsible tool parameters, `Copy`, and a direct Settings link; added `Fit / Iso / Top / Front / Side` camera presets, tree filtering, and non-error status banners in **3D Model**; replaced `window.prompt()` with inline forms and per-commit mismatch tracking in **Version Control**; and added **Plan Room** collapsible folders, file filtering, quick Check Out / Check In buttons, folder `<Select>` pickers for Move File/Folder, and cleaner **Huddles** row actions across condensed UI copy.
- Extracted `FormFieldProperties` out of `FormsPanel.tsx` and canvas context-menu builders out of `Viewport.tsx` into dedicated modules (`src/ui/panels/FormFieldProperties.tsx`, `src/ui/viewport/viewportContextMenu.ts`) with unit tests.
- **Themed input prompts**: replaced all remaining native `window.prompt()` calls (Bookmarks, Links, Spaces, Layered Pages, and Flag labels) with a themed, keyboard-accessible `PromptDialog`.
- **Settings & modal dialogs polish**: added `Escape`-to-close, match counts, a clear-search button, confirmed profile deletion, and **Reset all shortcuts** in **Settings**; standardized `Escape` handling (respecting nested overlays and running tasks), ARIA dialog roles, input autofocus, disabled-button explanations, live customized tool shortcuts in toolbar tooltips and the `Tools` menu, **Combine PDFs / Reopen Last Session / Commands** quick actions on the Start Screen, and consistent US English copy across modal dialogs, `PropertiesBar`, `PalettesPanel`, `MarkupsList`, and `StatusBar` (including click-to-calibrate on the status bar scale readout).

### Fixed

- **Active-tab zoom readout sync**: switching between open documents via tabs or the Command Palette now syncs the footer zoom readout and **Fit page** state immediately to the newly active sheet.
- **Print & Settings modal accessibility and Escape handling**: **Print** now focuses on open, uses capture-phase `Escape` handling, and carries proper ARIA dialog semantics alongside **Settings**, while open modal backdrops prevent keyboard shortcuts (`Delete`, `Escape`, bare tool keys) from firing on the canvas behind them.
- **Menu bar overflow at narrow window widths**: compacting menu/action spacing at narrow widths prevents top-right bar controls from clipping past the right edge.
- **Browser `<input type="file">` fallback cleanup**: mounted fallback file inputs clean themselves up on selection or cancel without leaving stale DOM nodes.
- **Signatures panel & Fill & Sign fixes**: prevented **Draw…** from widening the left sidebar past panel bounds, added a **Script / Serif / Print** font style selector to **Type…**, removed active-looking blue highlights on disabled signing buttons, added `aria-disabled` on disabled menu items, and closed field action menus before confirmation prompts.
- **Forms panel fixes**: displayed each radio widget's option label (`· Option 1`, `· Option 2`) to distinguish multi-option radio groups cleanly and closed field context menus immediately before delete confirmations.
- **Links & Flags usability, dialogs, and copy**: titled the hyperlink action modal **Link Action**, wired double-clicking a hyperlink in the Links list to follow its target action, added `role="dialog"` and capture-phase `Escape` handling to Flag/Link modals, and replaced internal spec/developer jargon in Link, Flag, and AI browser-host messages while opening Settings directly to **Connections ▸ AI** from **Open AI Settings…**.
- **Panel polish across Version Control, Pages, Bookmarks, Redaction, Properties, Sets, & Palettes**: disabled **Save Project…** with desktop guidance in web builds, stopped `Ctrl/Cmd+A` in **Pages** from leaking to canvas markups, updated **File Properties** `Pages` reactively on page insertion, reset **Set as Default** confirmation state across selection changes, focused newly created bookmarks immediately so **Rename/Delete/Target** enable, dismissed the **Redaction** confirmation banner when clearing all marks, kept `Add tag` in **Sets** on one line, muted **Takeoff Hanger** section `⋯` buttons, and wrapped **Palettes** headers cleanly without crushing titles.
- **Canvas multi-select, view modes, modals, & armed tool UX**: added `Shift+click` and `Ctrl/Cmd+click` additive/toggle markup selection on the canvas; synced **View ▸ Single Page** when leaving **Side-by-Side**; closed redundant duplicate document tabs on **View ▸ Layout ▸ Unsplit**; summed uncalibrated `pt` / `pt²` lengths and areas in the **Markups List** footer totals bar; synced **Sticky Note** content in the **Properties** `Comments` box; added an armed **Format Painter** status pill + **Cancel** button in Quick Properties and a **Crop Pages** drag notice; and added `role="dialog"`, initial focus, and capture-phase `Escape` across **New PDF**, **Check Spelling**, **Compare Documents**, **Page Setup**, **Create Page Labels**, **Number Pages**, **Split Document**, **Extract Pages**, and **Replace Pages**.
- **Live Headers/Footers, Watermarks, Loupe, Flatten, Crop, & dialog accessibility**:
  - **Live viewport overlays & Loupe**: rendered configured **Headers & Footers** and **Watermarks** (respecting behind/over order and page rotation) live on the viewport canvas, and updated **Loupe** to composite vector markups, highlights, and decorations (including blank sheets).
  - **Flatten, Crop, & Pages thumbnails**: preserved page rotations and custom `/PageLabels` across **Flatten** and **Unflatten**, cleared the armed **Crop Pages** banner immediately on crop completion or tool switch, dropped stale in-flight thumbnail generations cleanly in `ThumbnailCache`, painted opaque white thumbnail backgrounds before rendering, and stacked **Pages** panel sheet labels above sequential page numbers (`A-1` over `1`).
  - **Shortcuts, Status Bar, Profiles, Totals, & layout**: bound `Ctrl/Cmd+,` to **Settings**, showed custom sheet labels + label-based page jump in the **Status Bar**, removed the duplicate clear button in Settings Search, added **Delete** for custom views in **Profile Creator**, added `Volume` sums to the **Markups List** totals bar, prevented horizontal shell overflow and Calibration scrollbar clipping, kept **Page Setup** `Escape` scoped to open `<Select>` popups first, added `role="menu"`/`role="menuitem"` to **MenuBar**, replaced native `<select>` in **Preflight**, and added `role="dialog"`, initial focus, and capture-phase `Escape` across the remaining 11 dialog components (**Calibration**, **Multiply**, **Export**, **Manage Bookmark Structures**, **DocuSign Send**, **Password**, **Edit Text**, **Edit Paragraph**, **Plan Room File Dialogs**, **Sign Document**, and **Manage Digital IDs**).

### Removed

---

## 0.7.12 R — 2026-12-14
### Added

- **Interactive Forms on canvas**: highlight fillable fields (`Highlight` in the Forms panel), click checkboxes/radio buttons directly on the sheet, type inline into text fields and dropdown/listbox widgets with `Tab`/`Shift+Tab` navigation, and turn on `Edit Fields` to hover, select, drag-move, and resize widgets across zoomed/rotated pages.
- **Forms panel editing**: edit field values, rename fields (including hierarchical `Parent.Child` names), add radio options to existing groups, edit field properties (`multiline`, `password`, `comb`, `multiSelect`, `defaultValue`, `maxLength`, options), adjust `X/Y/W/H` geometry numerically, and import/export FDF/XFDF or reset/flatten via the `Data ▾` toolbar menu.
- **Document ▸ Signatures menu**: added top-level menu actions for **Sign Document…**, **Certify Document…**, **Add Signature Field**, **Send via DocuSign…**, and **Manage Digital IDs…**, plus **Get Rectangle…** support for Snapshot View actions in the **Links** panel and **File ▸ Export ▸ PDF/A…**.
- **Palettes panel promoted to release builds**: custom colour palettes, custom line styles (§725), and custom hatch patterns / `.pat` import (§796) are now enabled on release builds.
- **Automate batch operations**: wired **Flatten Markups…**, **Reduce File Size…**, **Repair PDF…**, **Summary Report…**, **OCR…**, and **Sign & Seal…** into the multi-file batch dialog.
- **File Attachments Open (desktop)**: open non-executable embedded PDF attachments in their OS default application with sanitized temporary staging and an executable/script safety denylist.
- **3D Model drag-to-place, Search Recents/Folder scopes & Layered Pages**: drag a rectangle on the sheet when adding a 3D model window (with a default-size fallback), search PDFs across **Recents** and **Folder** (including subfolders) on desktop, and overlay external PDFs onto named OCG layers via **Document ▸ Insert ▸ Layered Pages…**.

### Changed

- Decoupled markup payload parsing (`src/engine/export/pdf/payloadData.ts`) from the PDF export/baking pipeline and lazy-loaded `exportPdf.ts` on demand at save and export call sites to keep the startup bundle smaller.
- Decomposed inline viewport editors/overlays (`src/ui/viewport/useViewportEditors.ts`, `ViewportOverlays.tsx`) and document/markup shell handlers (`src/ui/shell/useTextEditAndMarkupsIo.ts`, `useDocumentActions.ts`) out of `Viewport.tsx` and `App.tsx`.

### Fixed

- **Digital signatures & DocuSign**: verified SHA-384 and SHA-512 CMS digests plus `ETSI.RFC3161` `/DocTimeStamp` tokens in Rust, prevented false `modified-after` warnings on countersigned/timestamped/LTV PDFs, preserved `/Certify` state across dialog reopens, warned before overwriting signed PDFs with Save/Save As, mapped rotated signature widgets in DocuSign envelopes, avoided blocking or hung local OAuth/signing listeners, added honest desktop-only gating for signing/DocuSign/Digital IDs on the web, and fixed high-DPI/zoom coordinate scaling in My Signatures `DrawPad`.
- **Forms & PDF round-trips**: tracked PDF byte changes so form edits prompt to save before closing, preserved page hidden state across reloads, preserved radio values through FDF export and merge, skipped push buttons when resetting forms, reattached AcroForm dictionaries when extracting/splitting pages, and disarmed conflicting canvas placement modes when switching tools.
- **Panels & properties**: fixed a React hooks order crash in the Layers panel, prevented preview/desktop-only panels from appearing in reordered Activity Bar lists, fixed Scan dialog camera reloads, added all four text-markup checks to the Search panel filter menu, improved Settings stamp/tool ownership and JSON import error reporting, and brought custom line styles and hatch patterns to the Properties panel.

### Removed

---

## 0.7.11 R — 2026-12-13
### Added

### Changed

- Extracted print, multi-file batch/macro, page-labeling, and OCR shell handlers from `src/ui/App.tsx` into dedicated `src/ui/shell/` hooks and lazy-loaded on-demand dialogs/engines (`DocusignSendDialog`, `eraseRun`, `batch`, `hotFolder`, `printRun`, `combine`, `preflight`, `optimize`, `formWrite`, `flattenRun`, `summaryReport`, OCR pipeline) to reduce the entry JavaScript bundle.

### Fixed

- Fixed macOS compilation of `src-tauri/src/relaunch.rs` (`use tauri::Manager;` under `#[cfg(target_os = "macos")]` for `app.env()`).

### Removed

---

## 0.7.10 R — 2026-12-13
### Added

- Web builds now support loading local font files (`.ttf`, `.otf`, `.ttc`, `.woff`, `.woff2`) from any browser via **Load font file…** in the font picker for both canvas rendering and PDF export.

### Changed

- Faster startup on the web and desktop: `@pdf-lib/fontkit`, toggleable drawer panels, and modal dialogs now load on demand, cutting the initial app script size in half.
- Unsigned macOS (Apple Silicon) builds (`.dmg` and in-app updater archives) are now built and published via GitHub Actions; signed macOS builds are distributed through the Mac App Store.

### Fixed

- **Active-tab zoom readout sync**: switching between open documents via tabs or the Command Palette now syncs the footer zoom readout and **Fit page** state immediately to the newly active sheet.
- **Print & Settings modal accessibility and Escape handling**: **Print** now focuses on open, uses capture-phase `Escape` handling, and carries proper ARIA dialog semantics alongside **Settings**, while open modal backdrops prevent keyboard shortcuts (`Delete`, `Escape`, bare tool keys) from firing on the canvas behind them.
- **Menu bar overflow at narrow window widths**: compacting menu/action spacing at narrow widths prevents top-right bar controls from clipping past the right edge.
- **Browser `<input type="file">` fallback cleanup**: mounted fallback file inputs clean themselves up on selection or cancel without leaving stale DOM nodes.
- **Signatures panel & Fill & Sign fixes**: prevented **Draw…** from widening the left sidebar past panel bounds, added a **Script / Serif / Print** font style selector to **Type…**, removed active-looking blue highlights on disabled signing buttons, added `aria-disabled` on disabled menu items, and closed field action menus before confirmation prompts.
- **Forms panel fixes**: displayed each radio widget's option label (`· Option 1`, `· Option 2`) to distinguish multi-option radio groups cleanly and closed field context menus immediately before delete confirmations.
- **Links & Flags usability, dialogs, and copy**: titled the hyperlink action modal **Link Action**, wired double-clicking a hyperlink in the Links list to follow its target action, added `role="dialog"` and capture-phase `Escape` handling to Flag/Link modals, and replaced internal spec/developer jargon in Link, Flag, and AI browser-host messages while opening Settings directly to **Connections ▸ AI** from **Open AI Settings…**.
- **Panel polish across Version Control, Pages, Bookmarks, Redaction, Properties, Sets, & Palettes**: disabled **Save Project…** with desktop guidance in web builds, stopped `Ctrl/Cmd+A` in **Pages** from leaking to canvas markups, updated **File Properties** `Pages` reactively on page insertion, reset **Set as Default** confirmation state across selection changes, focused newly created bookmarks immediately so **Rename/Delete/Target** enable, dismissed the **Redaction** confirmation banner when clearing all marks, kept `Add tag` in **Sets** on one line, muted **Takeoff Hanger** section `⋯` buttons, and wrapped **Palettes** headers cleanly without crushing titles.
- **Canvas multi-select, view modes, modals, & armed tool UX**: added `Shift+click` and `Ctrl/Cmd+click` additive/toggle markup selection on the canvas; synced **View ▸ Single Page** when leaving **Side-by-Side**; closed redundant duplicate document tabs on **View ▸ Layout ▸ Unsplit**; summed uncalibrated `pt` / `pt²` lengths and areas in the **Markups List** footer totals bar; synced **Sticky Note** content in the **Properties** `Comments` box; added an armed **Format Painter** status pill + **Cancel** button in Quick Properties and a **Crop Pages** drag notice; and added `role="dialog"`, initial focus, and capture-phase `Escape` across **New PDF**, **Check Spelling**, **Compare Documents**, **Page Setup**, **Create Page Labels**, **Number Pages**, **Split Document**, **Extract Pages**, and **Replace Pages**.
- **Live Headers/Footers, Watermarks, Loupe, Flatten, Crop, & dialog accessibility**:
  - **Live viewport overlays & Loupe**: rendered configured **Headers & Footers** and **Watermarks** (respecting behind/over order and page rotation) live on the viewport canvas, and updated **Loupe** to composite vector markups, highlights, and decorations (including blank sheets).
  - **Flatten, Crop, & Pages thumbnails**: preserved page rotations and custom `/PageLabels` across **Flatten** and **Unflatten**, cleared the armed **Crop Pages** banner immediately on crop completion or tool switch, dropped stale in-flight thumbnail generations cleanly in `ThumbnailCache`, painted opaque white thumbnail backgrounds before rendering, and stacked **Pages** panel sheet labels above sequential page numbers (`A-1` over `1`).
  - **Shortcuts, Status Bar, Profiles, Totals, & layout**: bound `Ctrl/Cmd+,` to **Settings**, showed custom sheet labels + label-based page jump in the **Status Bar**, removed the duplicate clear button in Settings Search, added **Delete** for custom views in **Profile Creator**, added `Volume` sums to the **Markups List** totals bar, prevented horizontal shell overflow and Calibration scrollbar clipping, kept **Page Setup** `Escape` scoped to open `<Select>` popups first, added `role="menu"`/`role="menuitem"` to **MenuBar**, replaced native `<select>` in **Preflight**, and added `role="dialog"`, initial focus, and capture-phase `Escape` across the remaining 11 dialog components (**Calibration**, **Multiply**, **Export**, **Manage Bookmark Structures**, **DocuSign Send**, **Password**, **Edit Text**, **Edit Paragraph**, **Plan Room File Dialogs**, **Sign Document**, and **Manage Digital IDs**).

### Removed

---

## 0.7.9 R — 2026-12-13
### Added

- Web builds in Chromium-based browsers now load installed system fonts automatically when permission is already granted and offer an explicit **Load system fonts…** button in the font picker without prompting at launch or on dropdown open.

### Changed

### Fixed

- macOS in-app updates now relaunch the replaced `.app` bundle through LaunchServices after the exiting process finishes and serve webview assets with `Cache-Control: no-store`, preventing a blank white window after updating.
- Added a root boot error boundary and startup failure fallback screen so unexpected boot or render errors display a recovery view with a **Reload** button instead of a blank page.

### Removed

---

## 0.7.8 R — 2026-12-13
### Added

### Changed

### Fixed

- Visible digital signatures on rotated sheets (90°/180°/270°) now orient upright and horizontal instead of sideways.
- Watermark (`background`) signature graphics now bake into the signed PDF at translucent watermark opacity matching the live preview.
- Signature appearance text fitting now uses consistent Helvetica glyph-width estimates so Date and Reason lines are no longer prematurely truncated inside standard signature boxes.
- The **Sign Document** dialog now sizes its live appearance preview proportionally to the dragged box or target field, applies dragged placements and clicked fields reliably on open, and stays open with error feedback and passphrase focus if signing fails.

### Removed

---

## 0.7.7 R — 2026-12-13
### Added

- **Visible digital signatures & click-to-sign.** Click any unsigned signature box on the sheet, press **Sign…** on an awaiting field in the Signatures panel, or drag a signature box directly on the page to open the **Sign Document** dialog with a live appearance preview, saved appearance templates, reusable wet-ink/seal graphics, Reason presets, Location, Sign vs. Certify (DocMDP), and optional RFC 3161 timestamping.
- **Document signature status bar.** A slim bar above the viewport reports whether the open PDF is verified, signed with an untrusted certificate, modified after signing, or awaiting signatures, with one-click **Sign Next Field…** and **Signatures** shortcuts.

### Changed

- **Document-first Signatures panel.** Document signatures and awaiting fields now appear first; Digital IDs, Trusted Certificates, Appearance templates, and Timestamp settings live in **Manage IDs…**, and visual wet-ink stamps sit in a collapsible **Fill & Sign (Visual Stamp)** section at the bottom.

### Fixed

- Countersigning an already-signed PDF now appends incrementally without rewriting and invalidating prior signatures, assigns unique field names (`Signature1`, `Signature2`, …), binds cleanly into existing unsigned signature fields, and opens the newly signed PDF automatically.

### Removed

---

## 0.7.6 R — 2026-12-13
### Added

### Changed

### Fixed

- Publish self-update manifests to `updates-<channel>` GitHub Release feeds.

### Removed

- Preview-stage panels (3D Model, Collaboration, Color Palettes, Planroom) are hidden on the release channel (they remain available on preview/dev builds).

---

## 0.7.5 R — 2026-12-12
### Added

- **A legend can be placed on the sheet as a markup.** View ▸ **Place Legend on This Sheet**
  puts a live summary of the markups — a colour swatch, the count and the total for each
  subject — in the middle of the sheet, selected. Drag it anywhere, drag a corner to resize it
  (its text scales to fit), and place as many as you like. Right-click ▸ **Legend Settings…**
  sets its title, whether it totals this sheet or every sheet, takeoffs only, and how many
  rows it shows. Its numbers are never typed or stored: they are counted from the drawing every
  time it is shown or saved, with each sheet measured at its own scale. It is drawn into saved
  and flattened PDFs, so it shows in other PDF programs. Not carried by XFDF.
- **A tool set can make its own legend.** Right-click a tool set in the Takeoff Hanger ▸
  **Legend** places a legend that counts the markups made with that set's takeoff tools, on
  every sheet. Tool sets whose tools do not tag their markups (ordinary shapes) offer it greyed
  out, with the reason.

- **Document ▸ Save a Tagged Copy… writes a copy of a drawing set that a screen reader can
  navigate.** Each sheet becomes a figure titled by its sheet number, with a description you
  write (a sheet you leave empty says only "Drawing sheet" and its number — nothing looks at
  the drawing to describe it). Markups, links and form fields join the reading structure, a
  markup announced by its comment or subject. You choose the language; the title starts as
  the document's own, or the file name — and says which. The open document is not changed.
  The copy is marked as PDF/UA only when every rule this app can check passes; otherwise the
  report says which rule stands in the way (most often a font that is not embedded, or a
  form field with no label — label those in Document ▸ Accessibility…). Text drawn on a
  sheet is inside its figure, so a screen reader reads the description, not the notes and
  dimensions; that is said in the dialog. A document that is already tagged, encrypted or
  signed is refused, with the reason.
- **Your own line styles can be used on markups.** Styles you create in the Palettes panel —
  rails at an offset, repeated text such as "GAS", repeated symbols — now appear in the
  **Style** list of lines, polylines, polygons, rectangles and ellipses, after the built-in
  styles. Choosing one copies it into that markup, so it looks the same to anyone who opens the
  file, and editing or deleting the style later does not change markups already drawn (the
  list then shows it as "kept in this markup"). A style is drawn as designed at a line width of
  1 pt and grows with the markup's line width. It is drawn on screen, in an exported PDF (as
  annotations or flattened) and survives XFDF. Measurements and arrows keep the built-in
  styles. In an exported PDF, repeated text uses Helvetica, so characters it cannot show are
  replaced in the drawing.
- **Your own hatch patterns can be used on markups.** Patterns you create or import (`.pat`)
  in the Palettes panel now appear in the **Hatch** list of any filled shape or area, after
  the six built-in ones. Choosing one copies the pattern into that markup, so it looks the
  same to anyone who opens the file — and editing or deleting the pattern in your palette
  later does not change markups already drawn (the list then shows it as "kept in this
  markup"). The pattern is drawn on screen, in an exported PDF (as annotations or flattened)
  and survives XFDF. A pattern too fine to draw over a very large shape is not drawn at all,
  rather than partly.

- **Edit a whole paragraph of the drawing's own text.** Edit ▸ PDF Content ▸ **Edit
  Paragraph**: click a line and Redline highlights the paragraph it belongs to (shift-click
  adds or removes a line), click it again, and retype it. The text is re-wrapped in the
  paragraph's own font, in the file itself, and one **Undo Edit Text** puts it back. Redline
  refuses — and says why — when the font has no character you typed, when the new text needs
  more lines than the empty space below the paragraph, or when the text is drawn at an angle.
  Lines that do not share a left edge are re-wrapped left-aligned, and you are told before
  anything is written.

- **Create one drawing from stitched sheets.** Stitching panel ▸ **Create Stitched Drawing**
  builds a single page holding every placed sheet, each cut to its region, and opens it as a
  new document, "<name> (stitched).pdf" — so you can pan, zoom and measure across the seam,
  then save, export or print it like any other PDF. The sheets stay vector; markups are baked
  in when **Include markups** is on (hidden ones are left out). The scale carries over only
  when every sheet agrees; otherwise the new drawing is left uncalibrated and the panel says
  so. A layout larger than 200 inches is reported rather than tiled.

- **Stitching regions and matchlines are drawn on the drawing.** Before, they showed only
  in the Stitching panel. Each one has an **Appearance** (the colour chip on its row, or
  right-click ▸ Appearance…): line colour, width and style, opacity, and for a region a
  fill, fill opacity, Highlight and a hatch. **Show on sheet** in the panel hides them
  without changing the stitched result. They are not printed or exported.

- **My Huddles shows who hosts each Huddle.** The name appears once your copy has joined a
  Huddle on a server that sends it (server 0.1.0 with Huddle schema 1.2.0 or later); on an
  older server it appears after you have been in the Huddle at the same time as the host.

- **A new version is offered as a button on the start screen.** With no document open, a
  blue **Update to …** button appears beside New PDF… and Open… whenever a newer version is
  available. It opens the same update window as the small notice at the bottom right, which
  stays for when a document is open. Nothing downloads or installs until you say so there.

- **Search in Settings.** A search box at the top of Settings finds a setting by any words in
  its name or its explanation — "zoom speed", "snap", "reply" — across every tab at once.
  Results are listed under the tab they live on, the controls work right there, and clicking
  a tab's name in the results opens that tab. Escape clears the search.

- **A Snap button on the status bar, beside zoom.** One click turns snapping on or off. Off,
  it remembers which kinds were on — grid, markups, PDF content — and brings those back; the
  first time, it turns on snapping to markups and to the drawing's own lines. The small arrow
  beside it ticks the three kinds individually. View ▸ Grid & Snap and Settings still work
  and always show the same ticks. The button can be hidden in Settings ▸ Interface ▸ Status
  Bar.

- **Label your markups, and group the Markups List by anything.** Every markup has a
  **Label** — a short name of your own, typed in the list's new Label column or in
  Properties. A new **Group by** button in the list's header gathers the rows under a heading
  per label (or per page, author, status, layer, date, or any column of your own), with a
  count on each heading; click a heading to fold it. Unlabelled markups are the last group.
  For a flag and a symbol, the label is the caption they already show on the sheet.

- **Saved views of the Markups List.** Arrange the list — which columns show and in what
  order, the sort, the grouping, the search — and save it under a name from the new **Saved
  views** button in the list's header. Click a view to switch to it; the menu ticks the view
  the list is in, and marks it with a dot once you have changed something, with **Update** to
  keep the change. Add as many as you like, and remove one with its ×.

- **The Markups List reopens as you left it.** Its columns, their order, the sort and the
  grouping now come back when Redline starts, whether or not you saved them as a view — until
  now the list forgot its arrangement every time Redline closed. The search box always starts
  empty, so nothing is hidden without a reason on screen.

- **Add a column from the Markups List itself.** The column menu now ends with **Add
  column…** — type a name and the column is there, ready to fill in and to group by. Before,
  a column of your own could only be made in Settings ▸ General ▸ Columns.
- **More on a right-click in the Markups List.** A row's menu now also has **Properties**,
  **Rename** (type a new Subject in the row), **Edit Label**, **Set Status**, **Copy**,
  **Duplicate**, **Move to Layer**, **Group** / **Ungroup**, **Order** (front, forward,
  backward, back) and **Select All Like This** — every markup with the same subject, label,
  type or page, with the count shown before you choose. With several rows selected the menu
  says how many it will act on, and a label typed after **Edit Label** goes on all of them as
  one undo step; Rename is always the one row. A locked markup shows the editing items greyed,
  with the reason. Subject can also be typed in place by double-clicking it, like Label.
- **A right-click on a Markups List column heading** sorts by it ascending or descending in
  one step, clears the sort, groups by that column, or hides it. A column you added can be
  renamed there and deleted; deleting one that holds values in the open document asks first,
  and says how many markups have one.

### Changed

- **Redline is open source.** It is released under the Apache License 2.0. There is no
  agreement to accept when it starts, and builds no longer stop working after a date. Help ▸
  **License…** shows the license and can save a copy; Help ▸ About and Settings ▸ License name
  it. To report a problem you can still email us (Help ▸ Report an Issue… or Request a
  Feature…); Help ▸ **Open an Issue on GitHub…** is the public route — issues there are public
  and need a GitHub account, so keep project names and drawings to email.
- **"License", not "Licence".** Help ▸ **License…**, Settings ▸ **License**,
  and the messages that say a font's license does not allow it to be embedded, now use the
  spelling the other Amalgative apps use.

- **Opening a Huddle document does not download it when you already have it.** If the
  same drawing is open in Redline, or you opened or uploaded it earlier in the session,
  your copy is used — after the server confirms it is the document the Huddle holds now.
  The document's row says so. Copies are kept across restarts too, up to 1 GB, in both
  the desktop app and the browser; **Settings ▸ Connections ▸ Collaboration** shows how much
  is kept and clears it.

- **Help dialogs behave as proper dialogs.** Help ▸ **License…**, Help ▸ **About** and
  Help ▸ **Acknowledgements** now keep the Tab key inside the dialog and put the keyboard
  back where it was when you close them; before, closing one left the keyboard nowhere. A
  screen reader is also told the dialog's name.

- **The app's icon is the "AR" monogram at every size.** On Linux the window, dock and
  task-switcher icon was a bare red "A"; small Windows icons (title bar, taskbar, file
  lists) were too. The browser-tab icon of the web version is the same mark.

### Fixed

- **Help ▸ Acknowledgements now credits the text-recognition engine and the libraries packed
  with it.** Every installer has carried Tesseract, its English language data, Leptonica and
  the libraries they load — and the list of open-source components named none of them. Each
  is now listed with its license, and the list carries a written offer of source code for the
  ones under the GNU licenses. They are separate files beside a separate program; none is
  built into Redline itself. The build now refuses to pack a library the list does not
  credit, so this cannot quietly come back.
- **The Linux AppImage carries the licenses of the system libraries inside it.** An AppImage
  brings its own copies of graphics, text, network and other libraries from the system it was
  built on, and carried none of their license texts. It now does, with a list of which package
  each library came from and how to get its source code.
- **Single Page view shows the page you are on.** In Single Page view — the default — every
  page after the first showed page 1's drawing, and page 1's markups, while the page number,
  the tools and text selection all followed the real page. So a markup drawn on page 5 was
  saved on page 5 but could not be seen there. This has been wrong since 0.7.1. Continuous
  view was not affected.

- **Go to markup works from another page.** In the Markups List, **Go to markup** did nothing
  when the markup was on a page other than the one showing. The same was true of clicking a
  field in the Forms panel, a hit in Search & Redact, and a file attachment pinned to a page.
  All four now go to the page first, and the view lands on the markup itself — including when
  the two pages are different sizes, where it could stop beside it.

- **Settings ▸ Defaults: all nine tabs are in view.** The row of tabs ran off the side of the
  window, so the last one could only be reached by scrolling the whole page sideways. The row
  now wraps onto a second line.

- **The Markups List's column menu can be scrolled.** With more columns than fit, turning the
  wheel over the menu closed it instead of scrolling it.

- **A hatch chosen with nothing selected is remembered.** Picking a hatch pattern (or its
  scale) for a tool with no markup selected — so new shapes get it — was forgotten the next
  time Redline started.

- **Text you type survives in the saved PDF.** A comment, author name, subject, reply,
  bookmark title, sheet number (page label), form field name or option, form field label
  or 3D model name was written to the PDF damaged whenever it contained an em dash, curly
  quotes, a symbol such as Ω or →, or any non-Latin script — another PDF program then
  showed different characters. Worse, a comment with an unmatched parenthesis, such as
  *"a) check this"*, made that markup unreadable to other programs, and a backslash was
  dropped. Plain English text was always written correctly, which is why this went unseen.
  All of it is now written correctly. A PDF saved by an earlier version keeps the damaged
  text; if you still have its Redline project (`.amed`), saving again from there repairs it.
- **A link to a web address containing accents or other non-English characters** is
  written in the standard encoded form, so it opens the same page in every program.
- **Password-protecting a PDF no longer alters its text.** In a PDF made by another
  program, text containing a parenthesis, a backslash or an accented letter could come
  out changed after a password was added.

- **A Callout's leader keeps its own colour and thickness when a marked-up PDF is saved
  with its markups as annotations and opened again** — for example after a consultant
  sends it back. The leader used to return in the box's colour, and at a default thickness
  when the box outline was switched off.
- **A shape with its outline switched off stays that way through the same trip.** A
  fill-only rectangle, ellipse or polygon used to come back with a hairline outline.
- **Polygon Cutout and Ellipse Cutout cut the Area you selected.** Choosing either tool
  used to drop the selection, so the cut always went to whichever Area was on top under
  your first click — with one Area inside another, the outer one could not be cut there.
- **A long menu can be scrolled.** The Markups List's **Group by** menu lists every column
  and ran off the bottom of the window, with no way to reach the rest. Menus are now kept
  inside the window and scroll, and stay open while they do.
- **The Markups List's four header buttons say what they are.** Choose columns, Saved views,
  Group by and Search markups showed no hint when the pointer rested on them in the desktop
  app. They now show the app's own.

### Removed

- **The beta license agreement and the beta's expiry date.** Redline no longer asks you to
  agree to anything when it starts, and no build expires. Help ▸ **End User License
  Agreement…** is now Help ▸ **License…** and shows the open-source license.

---

## 0.7.4 B — 2026-10-01
### Added

### Changed

- **The licence agreement's subtitle now says which date is which**: "Amalgative Redline
  0.7.3 B (released 2026-09-27) · Beta license agreement, text revised 2026-09-14". The
  old "revised …" date read as the app's own release date.

### Fixed

- **Linux with an NVIDIA graphics card: the app no longer opens to a blank window.** The
  title bar appeared and nothing else drew. Until this release reaches you, start the app
  from a terminal with `WEBKIT_DISABLE_DMABUF_RENDERER=1` in front of its command.
- **Highlighting text marks the text you dragged over.** On some drawings (for example
  plotted title-block sheets), a drag just below a line of text could highlight a
  different part of the sheet, such as the title block.
- **A Callout with a border width of 0 draws no border and no leader.** Before, width 0
  still drew a hairline. A PDF whose callout says `/W 0` now opens with its outline off.
- **The font list on a Mac no longer shows fonts whose names start with "."** — about 90
  of macOS's own system fonts that no other app lists, and most of which did nothing when
  picked. The Mac's system font no longer appears as "System Font" either.

### Removed

---

## 0.7.3 B — 2026-09-27
### Added

> **New: working together.** Huddles and the Plan Room need an **Amalgative server that your
> firm runs on its own network** — download it from amalgative.com/software/server/. During
> the beta it is free and needs no licence key, and anyone with the server's host code can
> start a Huddle. Both are in the **desktop app** only. Amalgative-hosted (cloud) Huddles
> are not available yet: they need Amalgative accounts, which do not exist yet.

- **Plan Room (preview): a shared document store on your firm's server.** Folders, files
  and their versions — history newest first, with superseded versions unmistakable and
  opening read-only. **Check out** a file to work on it: drawing-only (markups stay open)
  or the whole document (everyone else is read-only, and the banner says who holds it);
  check in, undo, or break a stale lock after a warning that names the holder. **Share
  links** to one version, with expiry, password and "no download" (which the dialog says is
  a request, not a lock). **Start a Huddle** from Plan Room files; when it finishes, its
  markups come back as a set beside the version they reviewed ("reviewed at v2; current is
  v3"). **People and settings**: invite people with a role, change or remove them, and
  choose whether anyone with the code may join (switching to invitation-only first names
  who would lose access). The host sets the title, the default lock mode, how long old
  versions are kept and a password, and can delete the Plan Room.
- **Huddles: live review of several PDFs at once.** Start a Huddle on your firm's server
  with any number of open documents or files. Each document uploads with its own
  progress, and one that fails can be retried by itself. You get a join code and a
  host key. The host key is saved on your computer and is what makes you the host.
- **Join a Huddle** with the server address, the code, the password if there is one,
  and your name. A refusal says exactly what was wrong and is never retried behind your
  back. A wrong code and a Huddle that does not exist read the same.
- **Roles**: View, Markup, Manage and Host. A role change reaches people who are
  already connected straight away.
- **Invite people by email** with a role, or let **anyone with the code** in with a role
  you choose. Switching to invite-only first names who it would disconnect. Where the
  server cannot send mail, you get the invitation as text to copy.
- **Confirmed email addresses**: where the server has email set up, an invitee can
  confirm their address with a 6-digit emailed code, and the host can require it.
  Beside every name, Redline says whether it is **verified** or **unverified — name as
  typed**. On a self-hosted server, a name is otherwise only what someone typed.
- **Document manager** for the host and Manage attendees: add documents to a running
  Huddle, rename, reorder, and set each to Open for markup, Locked or Removed. Removed
  can be undone, and the markups are kept.
- **Read-only documents say why.** A banner names the reason (your role, a lock, a
  removal, or the Huddle being finished), and the drawing tools are disabled with that
  reason as their tooltip, rather than failing when used.
- **Finish the Huddle**: every document freezes at once, then your computer builds the
  archive. That archive holds each document with editable markups, optional flattened
  copies, and a markup report covering every document as CSV and PDF. If finishing is
  interrupted, the Huddle stays frozen and can be resumed or cancelled back to Open.
  Choose how long it is kept (default 30 days, or until you delete it). The delete date
  is shown on the panel and the dialogs.
- **Downloads for everyone who attended**: each document with editable markups or
  flattened, plus the report, produced on your own computer from the final markups.
- **Emails to invitees** when a Huddle finishes (each person gets their own download
  links) or reopens. People who walked into an open Huddle are never emailed.
- **Presenter mode.** The host or a Manage attendee chooses who presents. Everyone else can
  **Follow** them with one switch: Redline opens the document they are on and turns the
  page when they do. Turning a page yourself stops following, and says so; one click
  resumes. The presenter sees how many people are following. Nobody can move anyone
  else's screen.
- **See each other's cursors** in a Huddle document: everyone on the same page sees where
  the others are pointing, with their name. Cursors are never part of the drawing or any
  export.
- **Who is where, in the Huddles panel.** Each document shows its page count, how many
  markups it has, and who is looking at it; each person shows what they are looking at
  ("on A-101, page 3"). My Huddles says how many others were there when you last looked.
  A document added from a file on disk shows "— pages" until you open it.
- **An honest report after a disconnection.** When a Huddle document reconnects, Redline
  says how long you were away, how many of your changes were merged, and which were lost to
  a later change by someone else (and by whom) — each with **Restore mine**. Edits made
  while disconnected are no longer lost or left showing differently on your screen.
- **Reopen for another round.** Markups become editable again, and the previous round's
  archive stays exactly as it was.
- **The Huddles panel** (Window ▸ Panels ▸ Huddles) lists every Huddle this computer has
  joined or hosted, with its server and state. It says where a Huddle is stored, and
  it says when the connection drops. The host of a finished Huddle can **change its
  delete date**. A host can take over from another computer by entering the **host key**
  in Join; a wrong key is said, not silently ignored.
- **Check my Huddles in the background** (off by default) lets Redline ask whether a
  Huddle has finished, so a copy you open can be offered its final markups. It starts off
  after the update even if you had turned on "Enable collaboration" before — the switch has
  a new job.
- **Huddles and the Plan Room are in the desktop app.** The web version at
  redline.amalgative.com does not show them: a web page cannot reach a server on your
  firm's network.
- In a Huddle, **each markup's author is the name you joined with**, so the report
  says who drew what.
- **Bring the final markups into my copy.** When a Huddle has finished, your own copy of
  a drawing is recognised by its content, not its name. It is offered the final markups
  on the document, each time you open it, and from the Huddles panel. Nothing of yours
  is overwritten. Markups changed on both sides are listed with one click to take the
  Huddle's version, and markups the Huddle deleted are listed rather than removed. The
  whole import is one undo step.

### Changed

### Fixed

- **Active-tab zoom readout sync**: switching between open documents via tabs or the Command Palette now syncs the footer zoom readout and **Fit page** state immediately to the newly active sheet.
- **Print & Settings modal accessibility and Escape handling**: **Print** now focuses on open, uses capture-phase `Escape` handling, and carries proper ARIA dialog semantics alongside **Settings**, while open modal backdrops prevent keyboard shortcuts (`Delete`, `Escape`, bare tool keys) from firing on the canvas behind them.
- **Menu bar overflow at narrow window widths**: compacting menu/action spacing at narrow widths prevents top-right bar controls from clipping past the right edge.
- **Browser `<input type="file">` fallback cleanup**: mounted fallback file inputs clean themselves up on selection or cancel without leaving stale DOM nodes.
- **Signatures panel & Fill & Sign fixes**: prevented **Draw…** from widening the left sidebar past panel bounds, added a **Script / Serif / Print** font style selector to **Type…**, removed active-looking blue highlights on disabled signing buttons, added `aria-disabled` on disabled menu items, and closed field action menus before confirmation prompts.
- **Forms panel fixes**: displayed each radio widget's option label (`· Option 1`, `· Option 2`) to distinguish multi-option radio groups cleanly and closed field context menus immediately before delete confirmations.
- **Links & Flags usability, dialogs, and copy**: titled the hyperlink action modal **Link Action**, wired double-clicking a hyperlink in the Links list to follow its target action, added `role="dialog"` and capture-phase `Escape` handling to Flag/Link modals, and replaced internal spec/developer jargon in Link, Flag, and AI browser-host messages while opening Settings directly to **Connections ▸ AI** from **Open AI Settings…**.
- **Panel polish across Version Control, Pages, Bookmarks, Redaction, Properties, Sets, & Palettes**: disabled **Save Project…** with desktop guidance in web builds, stopped `Ctrl/Cmd+A` in **Pages** from leaking to canvas markups, updated **File Properties** `Pages` reactively on page insertion, reset **Set as Default** confirmation state across selection changes, focused newly created bookmarks immediately so **Rename/Delete/Target** enable, dismissed the **Redaction** confirmation banner when clearing all marks, kept `Add tag` in **Sets** on one line, muted **Takeoff Hanger** section `⋯` buttons, and wrapped **Palettes** headers cleanly without crushing titles.
- **Canvas multi-select, view modes, modals, & armed tool UX**: added `Shift+click` and `Ctrl/Cmd+click` additive/toggle markup selection on the canvas; synced **View ▸ Single Page** when leaving **Side-by-Side**; closed redundant duplicate document tabs on **View ▸ Layout ▸ Unsplit**; summed uncalibrated `pt` / `pt²` lengths and areas in the **Markups List** footer totals bar; synced **Sticky Note** content in the **Properties** `Comments` box; added an armed **Format Painter** status pill + **Cancel** button in Quick Properties and a **Crop Pages** drag notice; and added `role="dialog"`, initial focus, and capture-phase `Escape` across **New PDF**, **Check Spelling**, **Compare Documents**, **Page Setup**, **Create Page Labels**, **Number Pages**, **Split Document**, **Extract Pages**, and **Replace Pages**.
- **Live Headers/Footers, Watermarks, Loupe, Flatten, Crop, & dialog accessibility**:
  - **Live viewport overlays & Loupe**: rendered configured **Headers & Footers** and **Watermarks** (respecting behind/over order and page rotation) live on the viewport canvas, and updated **Loupe** to composite vector markups, highlights, and decorations (including blank sheets).
  - **Flatten, Crop, & Pages thumbnails**: preserved page rotations and custom `/PageLabels` across **Flatten** and **Unflatten**, cleared the armed **Crop Pages** banner immediately on crop completion or tool switch, dropped stale in-flight thumbnail generations cleanly in `ThumbnailCache`, painted opaque white thumbnail backgrounds before rendering, and stacked **Pages** panel sheet labels above sequential page numbers (`A-1` over `1`).
  - **Shortcuts, Status Bar, Profiles, Totals, & layout**: bound `Ctrl/Cmd+,` to **Settings**, showed custom sheet labels + label-based page jump in the **Status Bar**, removed the duplicate clear button in Settings Search, added **Delete** for custom views in **Profile Creator**, added `Volume` sums to the **Markups List** totals bar, prevented horizontal shell overflow and Calibration scrollbar clipping, kept **Page Setup** `Escape` scoped to open `<Select>` popups first, added `role="menu"`/`role="menuitem"` to **MenuBar**, replaced native `<select>` in **Preflight**, and added `role="dialog"`, initial focus, and capture-phase `Escape` across the remaining 11 dialog components (**Calibration**, **Multiply**, **Export**, **Manage Bookmark Structures**, **DocuSign Send**, **Password**, **Edit Text**, **Edit Paragraph**, **Plan Room File Dialogs**, **Sign Document**, and **Manage Digital IDs**).

### Removed

---

## 0.7.2 B — 2026-09-22
> Every release is simply the next number — fixes and new features alike — so a patch
> number does not mean "fixes only".

### Added

- **Edit the drawing's own text** — Edit ▸ PDF Content ▸ Edit Text changes text that
  is part of the PDF, in the drawing's own font. When that font has no glyph for a
  character you type, you can pick an embedded font to redraw the text in instead.
  Text Redline cannot safely change is refused with the reason, not altered.
- **Fonts installed on your computer** — pick any installed font for a text markup
  from a searchable list; bold and italic follow the family. Saved files embed the
  fonts they use. A character the font lacks is borrowed from an installed fallback
  font, and the save tells you when that happened.
- **Styled text inside one markup** — bold, italic, size and colour can change
  within a single text box, and the saved PDF matches what is on screen.
- **Save a Copy as PDF/A** (File menu) — asks what to do about fonts that are not
  installed, reports what it changed, and keeps your markups.
- **Accessibility** — Document ▸ Accessibility… lets you set the title, language and
  figure descriptions. Preflight gains a PDF/UA-1 report that says what it checked
  and what a person still has to judge. Redline never claims conformance for you.
- **3D Model panel** (preview) — view glTF/GLB models, orbit them, pick a part on
  the canvas to find it in the tree, and move or resize a model's window on the
  page. IFC files show their building data as a tree. U3D can be written into a
  PDF; PRC/U3D models inside PDFs are still not displayed.
- **Palettes panel** (preview) — colour palettes for stroke and fill, plus a
  line-style editor and a hatch-pattern editor with `.pat` pattern-file import, all kept
  in sets. Custom line styles and hatch patterns cannot yet be applied to a markup.
- **Page origin and typed coordinates** — set an origin per page or per scale
  region (default: the lower-left corner of the sheet), type coordinates from it
  for the first and later points of any drawing tool, and read them in the status
  bar. Clear resets it.
- **Hot folders** — watch a folder and run an action on files dropped into it;
  a deny list keeps it from running anything unsafe.
- **Macros across several documents** at once.
- **Profiles and role presets** — five starting presets for common roles.

### Changed

- The light theme now meets WCAG AA contrast, and borders that are a control's
  only edge meet the 3:1 non-text contrast rule.

### Fixed

- Redaction no longer drops certain escaped characters from a drawing's text.
- A redaction bar is marked as an artifact in tagged PDFs, and a redacted figure no
  longer keeps a description of what was removed.
- A document calibrated only through a Viewport region keeps its scale on reopen.
- Three picks along a straight line are refused again for a three-point tool.
- A split view's divider no longer covers the menus (View ▸ Unsplit is clickable).
- Dragging to select text works at any zoom, with a markup selected, and when the
  pointer leaves the canvas.

### Removed

---

## 0.7.1 B — 2026-09-14
### Changed

- **Version names are shorter** — this build is `0.7.1 B`, and each new beta is the
  next number (`0.7.2 B`, …), which is what lets the app offer it to you as an update.
- **The licence agreement is dated, not numbered** — it now reads *Beta license
  agreement · revised 2026-09-14*. Its wording changed, so the first time this build
  starts you will be asked to accept it again. Later updates will not ask.
- **Help ▸ About shows when the build was made** as well as when it was released,
  when the two differ. Dates are Pacific time.

### Fixed

- **Escape closes Help ▸ About and the licence agreement.** Before, only clicking
  outside the window closed them.

---

## 0.7.0 B1 — 2026-09-14
The **first public beta** of Amalgative Redline, a PDF editor for architecture,
engineering and construction drawings. Nothing before this build was distributed,
so everything below is new to you.

### Added

- **Markups** — revision clouds, text boxes and callouts, highlight / underline /
  strikeout / squiggly, pen and eraser, stamps, hatch and fill patterns, legends,
  snapshots, and file attachments on a markup. Tool chests and tool sets.
- **Works with files from other markup applications** — markups are written as real
  PDF annotations, and markups made elsewhere open as editable markups: groups,
  callouts, flags, stamps and highlights included.
- **Review** — a status on every markup, replies (reply, reply to a reply, edit and
  delete your own, with reply indicators on the sheet), flags and punch items, a
  Markups List with custom columns and export, a PDF summary report, and spell check.
- **Takeoff and measurement** — calibrate a scale; measure length, area, perimeter,
  count, angle, radius and diameter; volume from an area and a depth; rise and drop
  on a linear run; cutouts in an area; Dynamic Fill; **Sketch to Scale** (type a
  length while you draw); Spaces.
- **Pages and documents** — insert, extract, replace, crop and rotate pages; split
  and combine; page labels; headers and footers; Bates numbering; watermarks; slip
  sheets; compare and overlay two revisions; bookmarks; links and auto-linking;
  layers; document properties; reduce file size; repair a damaged PDF; flatten and
  unflatten markups.
- **Sheet sets** — multi-file sets, stitching, and side-by-side views that pan
  together.
- **Redaction** — mark content, then **apply** to remove it from the file itself, not
  just cover it. See the limits below.
- **Digital signatures** — import a digital ID (`.p12` / `.pfx`) or create a self-signed
  one, sign a PDF, verify the signatures in a document, check whether a certificate has
  been revoked, add a trusted timestamp, and add long-term validation.
- **Forms and security** — form fields and signature fields, reading and setting a
  document's security, preflight checks against PDF/A-1b, PDF/X-1a and PDF/E-1, and
  PDF portfolios.
- **And** — OCR to make a scanned sheet searchable, print and batch print with a live
  preview and tiling, recorded batch actions, XFDF / FDF export, version history,
  grid and snap, rulers, a loupe, and saved workspace profiles.
- **AI assistant** — use your own API key for Anthropic, OpenAI or Google Gemini, run a
  local model with Ollama or LM Studio, or point it at any OpenAI-compatible server. Your
  key is kept out of the app's web view. See the limits below.
- **Updates inside the app** — Redline checks for a new build when it starts and every
  four hours (turn that off in *Settings ▸ Updates*), and installs one only when you
  choose. The AppImage, the Windows installer and the macOS app update themselves;
  the `.deb` and `.rpm` are updated through your package manager.

### Changed

- Nothing — this is the first public build.

### Fixed

- Nothing — this is the first public build.

### Removed

- Nothing — this is the first public build.

### Known limits of this beta

- **The Windows installer is not code-signed.** Windows Defender SmartScreen may block
  it — choose *More info*, then *Run anyway* — then right-click the installer and choose
  *Run as administrator*.
- **It expires 120 days after its release date.**
- **Windows and Linux only.** macOS follows.
- **No live collaboration** in 1.0 — it is planned for 1.1.
- **Scanning uses a camera, not a scanner.** To bring in a scanned sheet, scan it to a
  PDF with your system's scanning app and use *Document ▸ Insert ▸ Pages from PDF*.
- **Redaction refuses a page it cannot prove it redacted** — some fonts, for example —
  and names that page, rather than removing part of it and saying it succeeded. That
  page is left untouched.
- **Printing to scale** is exact in the file sent to the printer; it has not yet been
  measured on paper.
- **The AI assistant has been tried live with LM Studio only.** Google Gemini's
  request format was corrected after a live check, but a full answer has not yet been
  confirmed; Anthropic, OpenAI and Ollama have not been connected to their real
  services. Please report what happens when you connect one.
- **Batch Sign & Seal** is not in this beta — sign documents one at a time.
- **Not in this beta**: converting a file *to* PDF/A (checking one is), scripting,
  viewing 3D models (3D content is detected and explained, not shown), audio and video
  annotations, a live quantity link to a spreadsheet, export to office document formats, editing a
  page's text and images, and accessibility tagging.
