import { FLAG_DEFAULT_COLOR } from "./flags";
import { PUNCH_TRADES } from "./punchList";
import { newId, type FlagMarkup, type PunchPriority } from "../scene/markup";

export interface VoicePunchDraft {
  title: string;
  trade: string;
  priority: PunchPriority;
  location: string;
  assignee: string;
  comments: string;
  rawTranscript: string;
}

const TRADE_RULES: readonly { trade: (typeof PUNCH_TRADES)[number]; pattern: RegExp }[] = [
  { trade: "Electrical", pattern: /\b(electrical|electric|gfci|outlet|receptacle|panel|breaker|conduit|wiring|lighting|light fixture|switch|junction box)\b/i },
  { trade: "Mechanical", pattern: /\b(mechanical|hvac|duct|diffuser|damper|thermostat|vav|ahu|fan|exhaust|grille|refrigerant)\b/i },
  { trade: "Plumbing", pattern: /\b(plumbing|pipe|drain|valve|faucet|sink|toilet|lavatory|leak|water|trap|cleanout|fixture)\b/i },
  { trade: "Fire Protection", pattern: /\b(fire\s*protection|sprinkler|firestop|fire\s*stop|smoke|strobe|horn|alarm|pull station|standpipe|extinguisher)\b/i },
  { trade: "Structural", pattern: /\b(structural|beam|column|slab|rebar|concrete|anchor|bolt|weld|steel|footing|crack|joist)\b/i },
  { trade: "Finishes", pattern: /\b(finishes|paint|drywall|sheetrock|tile|grout|carpet|ceiling|act|caulk|sealant|trim|baseboard|patch|scuff)\b/i },
  { trade: "Architectural", pattern: /\b(architectural|door|hardware|closer|window|mullion|glazing|handrail|guardrail|signage|millwork|cabinet)\b/i },
];

export function isSpeechRecognitionSupported(): boolean {
  if (typeof window === "undefined") return false;
  return "SpeechRecognition" in window || "webkitSpeechRecognition" in window;
}

function detectTrade(text: string, fallbackTrade: string): string {
  for (const rule of TRADE_RULES) {
    if (rule.pattern.test(text)) return rule.trade;
  }
  return PUNCH_TRADES.includes(fallbackTrade) ? fallbackTrade : "General";
}

function detectPriority(text: string): PunchPriority {
  if (/\b(critical|urgent|life[\s-]?safety|safety\s+hazard|emergency|immediate)\b/i.test(text)) return "critical";
  if (/\b(high|major|leak|missing|blocked|non[\s-]?compliant|fail(?:ed|ing)?)\b/i.test(text)) return "high";
  if (/\b(low|minor|cosmetic|touch[\s-]?up|scuff)\b/i.test(text)) return "low";
  return "medium";
}

function detectLocation(text: string): string {
  const m = /\b((?:Room|Rm\.?|Level|Floor|Grid|Corridor|Sheet|Area|Suite|Stair)\s+[A-Z0-9][A-Z0-9.-]*)\b/i.exec(text);
  return m ? m[1]!.replace(/\s+/g, " ").trim() : "";
}

function detectAssignee(text: string): string {
  const m = /\b(?:assign(?:ed)?\s+to|for)\s+([A-Z][a-zA-Z0-9 .&-]{1,32}?)(?=[,.;]|$|\s+(?:in|on|at|by|due|priority)\b)/i.exec(text);
  return m ? m[1]!.trim() : "";
}

function synthesizeTitle(raw: string): string {
  const cleaned = raw
    .replace(/\b(?:assign(?:ed)?\s+to|for)\s+[A-Z][a-zA-Z0-9 .&-]{1,32}$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "Field Punch";
  const capped = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  return capped.length <= 64 ? capped : `${capped.slice(0, 61).trimEnd()}…`;
}

/** Deterministically parse spoken/typed field punch dictation into structured metadata. */
export function parseVoicePunchTranscript(transcript: string, fallbackTrade = "General"): VoicePunchDraft {
  const raw = transcript.replace(/\s+/g, " ").trim();
  const trade = detectTrade(raw, fallbackTrade);
  const priority = detectPriority(raw);
  const location = detectLocation(raw);
  const assignee = detectAssignee(raw);
  const title = synthesizeTitle(raw);
  const comments = location && !raw.toLowerCase().includes(location.toLowerCase())
    ? `[${location}] ${raw}`
    : raw;
  return {
    title,
    trade,
    priority,
    location,
    assignee,
    comments,
    rawTranscript: raw,
  };
}

/** Construct a scene `FlagMarkup` punch pin from a parsed voice-punch draft. */
export function buildPunchFlagFromVoiceDraft(
  draft: VoicePunchDraft,
  ctx: {
    page: number;
    x: number;
    y: number;
    layerId: string | null;
    author: string;
    nextNumber: string;
    color?: string | null;
  },
): FlagMarkup {
  const color = ctx.color || FLAG_DEFAULT_COLOR;
  const cleanTitle = draft.title.trim() || "Field Punch";
  const comments = [
    draft.location ? `Location: ${draft.location}` : "",
    draft.comments.trim(),
  ]
    .filter(Boolean)
    .join(" · ");

  return {
    id: newId(),
    type: "flag",
    page: ctx.page,
    layerId: ctx.layerId,
    author: ctx.author,
    createdAt: Date.now(),
    subject: "Punch Item",
    strokeColor: color,
    fillColor: color,
    strokeWidth: 1.5,
    strokeOpacity: 1,
    fillOpacity: 1,
    lineStyle: "solid",
    x: ctx.x,
    y: ctx.y,
    width: 22,
    height: 14,
    label: `${ctx.nextNumber} ${cleanTitle}`,
    ...(comments ? { comments } : {}),
    punch: {
      number: ctx.nextNumber,
      trade: draft.trade || "General",
      priority: draft.priority,
      punchStatus: "open",
      ...(draft.assignee.trim() ? { assignee: draft.assignee.trim() } : {}),
    },
  };
}
