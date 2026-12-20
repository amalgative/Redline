export interface OnboardingStep {
  title: string;
  body: string;
  panelId?: string;
  tip: string;
}

export interface OnboardingTrack {
  id: string;
  rolePresetId: string;
  title: string;
  subtitle: string;
  steps: readonly OnboardingStep[];
}

export const ONBOARDING_TRACKS: readonly OnboardingTrack[] = [
  {
    id: "aec-takeoff",
    rolePresetId: "role-aec-coordination",
    title: "Estimating & Quantity Takeoff",
    subtitle: "Calibrate sheets, run Visual Auto-Count, and roll quantities into bid totals.",
    steps: [
      {
        title: "Scale & Smart Sheet Detection",
        body: "Open any drawing set to auto-detect title blocks and drawing scales, or calibrate manually with two known points.",
        panelId: "measurements",
        tip: "Use Region Scale when a single sheet mixes plan and detail scales.",
      },
      {
        title: "Dynamic Fill & Parametric Assemblies",
        body: "Flood enclosed rooms with Dynamic Fill, apply custom AEC hatch patterns, and bind labor/material Assemblies directly to measurements.",
        panelId: "palettes",
        tip: "Click 'Load AEC Starters' in Palettes for Gas, Water, Sanitary, Concrete, and CMU presets.",
      },
      {
        title: "Visual Auto-Count & Bid Rollup",
        body: "Pick any symbol in Search ▸ Visual to count occurrences across your Set, link counts to a Dynamic Legend, and export .xlsx bid rollups.",
        panelId: "search",
        tip: "Group the Markups List Bid Rollup by Assembly, Space, Subject, or CSI Division.",
      },
    ],
  },
  {
    id: "field-walk",
    rolePresetId: "role-aec-coordination",
    title: "Field Inspection & Punch Walk",
    subtitle: "Touch-ready tablet tools, Voice-to-Punch, offline photo markup, and resilient sync.",
    steps: [
      {
        title: "Field Mode & Multi-Touch Gestures",
        body: "Toggle Field Mode in Settings for 40px+ touch targets, a side-dockable quick bar, 2-finger tap Undo, and 3-finger tap Redo.",
        panelId: "flags",
        tip: "Turn on Stylus Lock so a resting palm or finger pans while your stylus inks.",
      },
      {
        title: "Voice-to-Punch & Photo Markup",
        body: "Dictate or type a punch item to auto-extract Trade, Priority, Location, and Assignee. Annotate site photos offline with arrows and callouts.",
        panelId: "field-media",
        tip: "All annotated site photos save offline back to the markup with full Undo/Redo.",
      },
      {
        title: "Offline Field Packs & Sync Queue",
        body: "Pin drawing sets to IndexedDB before heading underground; queued Huddle and Plan Room edits sync cleanly when back online.",
        panelId: "collab",
        tip: "Use Save Offline on the Field Quick Bar to cache the active sheet set locally.",
      },
    ],
  },
  {
    id: "qaqc-prepress",
    rolePresetId: "role-legal-compliance",
    title: "QA/QC, Preflight & Prepress",
    subtitle: "Compare revisions, enforce Preflight profiles, and prepare press-ready output.",
    steps: [
      {
        title: "Compare & Auto-Revision Clouds",
        body: "Run Document ▸ Compare Documents to auto-align Rev A vs Rev B, stamp ASI/Addendum tags, and export structured change logs.",
        panelId: "compare",
        tip: "Use Slip Sheet Visual Preview to swipe between revisions before migrating markups.",
      },
      {
        title: "Preflight, CMYK & PDF/X-4",
        body: "Check files against shared Preflight profiles, inspect ink plates and TAC%, convert RGB→CMYK, and export PDF/X-4 or Batch PDF/A.",
        panelId: "print-production",
        tip: "Enable 'Remap Spot Inks → Process CMYK' to eliminate unexpected press plates.",
      },
      {
        title: "Redaction & Digital Signatures",
        body: "Search-and-redact sensitive fields permanently, verify PDF/UA readiness, and apply PFX/smart-card or multi-signer envelopes.",
        panelId: "signatures",
        tip: "Redacted pages purge thumbnails and metadata and report any refused page explicitly.",
      },
    ],
  },
  {
    id: "general-review",
    rolePresetId: "role-general-review",
    title: "PDF Review & Collaboration",
    subtitle: "Fast navigation, pre-indexed Set search, markups, and live Plan Room review.",
    steps: [
      {
        title: "Sets & Background Pre-Indexing",
        body: "Organize multi-file drawing collections in Sets without merging them, then click Pre-Index for instant repeat search across 1,000+ sheets.",
        panelId: "sets",
        tip: "Sets keep signed or encrypted PDFs separate while letting you navigate them as one.",
      },
      {
        title: "Markups, Comments & Statuses",
        body: "Track review discussions, custom statuses, and formula columns in the Markups List with PDF/CSV/XLSX/XFDF exports.",
        panelId: "pages",
        tip: "Right-click any panel toolbar or tab bar to customize which tools stay visible.",
      },
      {
        title: "Live Huddles & Plan Rooms",
        body: "Collaborate in real time with self-hosted Amalgative Huddles, Plan Room check-in/out, and @mention notifications.",
        panelId: "collab",
        tip: "Your markups stay local-first and work seamlessly with or without a server.",
      },
    ],
  },
];

export function getOnboardingTrack(id: string | null | undefined): OnboardingTrack {
  return ONBOARDING_TRACKS.find((t) => t.id === id) ?? ONBOARDING_TRACKS[0]!;
}
