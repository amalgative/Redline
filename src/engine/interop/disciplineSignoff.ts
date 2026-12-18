import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { ChatMessage } from "../../ipc/huddleProtocol";

export const DISCIPLINES = [
  "Architectural",
  "Structural",
  "Mechanical",
  "Electrical",
  "Plumbing",
  "Civil",
  "Fire Protection",
] as const;

export type SignoffDiscipline = (typeof DISCIPLINES)[number];
export type SignoffStatus = "pending" | "approved" | "revise";

export interface DisciplineSignoffRecord {
  discipline: SignoffDiscipline;
  status: SignoffStatus;
  by: string;
  at: number;
  note?: string;
}

const SIGNOFF_PREFIX = "[SIGNOFF:v1]";

/** Encode a Plan Room discipline sign-off update as a structured chat record. */
export function formatSignoffChatRecord(rec: DisciplineSignoffRecord): string {
  return `${SIGNOFF_PREFIX} ${JSON.stringify({
    discipline: rec.discipline,
    status: rec.status,
    by: rec.by,
    at: rec.at,
    ...(rec.note?.trim() ? { note: rec.note.trim() } : {}),
  })}`;
}

/**
 * Reconstruct the latest sign-off state per discipline from Plan Room chat messages.
 * Defaults any discipline with no recorded updates to `"pending"`.
 */
export function parseSignoffFromChatMessages(
  messages: readonly Pick<ChatMessage, "body" | "sender" | "senderName" | "at">[],
): Record<SignoffDiscipline, DisciplineSignoffRecord> {
  const state = {} as Record<SignoffDiscipline, DisciplineSignoffRecord>;
  for (const d of DISCIPLINES) {
    state[d] = { discipline: d, status: "pending", by: "", at: 0 };
  }
  const ordered = [...messages].sort((a, b) => a.at - b.at);
  for (const msg of ordered) {
    const body = msg.body?.trim() ?? "";
    if (!body.startsWith(SIGNOFF_PREFIX)) continue;
    const jsonPart = body.slice(SIGNOFF_PREFIX.length).trim();
    try {
      const parsed = JSON.parse(jsonPart) as Partial<DisciplineSignoffRecord>;
      const disc = parsed.discipline;
      if (!disc || !(DISCIPLINES as readonly string[]).includes(disc)) continue;
      const status =
        parsed.status === "approved" || parsed.status === "revise" || parsed.status === "pending"
          ? parsed.status
          : "pending";
      const d = disc as SignoffDiscipline;
      const at = typeof parsed.at === "number" && Number.isFinite(parsed.at) ? parsed.at : msg.at;
      if (at >= state[d].at) {
        state[d] = {
          discipline: d,
          status,
          by: String(parsed.by || msg.senderName || msg.sender || "Reviewer"),
          at,
          ...(typeof parsed.note === "string" && parsed.note.trim() ? { note: parsed.note.trim() } : {}),
        };
      }
    } catch {
      /* ignore malformed signoff chat payload */
    }
  }
  return state;
}

/** Generate a single-page PDF Approval Cover Sheet summarizing the Discipline Sign-Off Matrix. */
export async function buildSignoffCoverPdf(opts: {
  projectTitle: string;
  fileName?: string;
  records: Readonly<Record<SignoffDiscipline, DisciplineSignoffRecord>>;
  generatedAt?: number;
}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const when = new Date(opts.generatedAt ?? Date.now()).toISOString().replace("T", " ").slice(0, 16) + " UTC";
  let y = 736;

  page.drawText("DISCIPLINE SIGN-OFF APPROVAL COVER SHEET", {
    x: 48,
    y,
    size: 15,
    font: bold,
    color: rgb(0.11, 0.14, 0.19),
  });
  y -= 24;
  page.drawText(`Project: ${opts.projectTitle || "Plan Room Review Set"}`, {
    x: 48,
    y,
    size: 11,
    font: bold,
    color: rgb(0.18, 0.22, 0.28),
  });
  y -= 16;
  if (opts.fileName) {
    page.drawText(`Package / Sheet: ${opts.fileName}`, { x: 48, y, size: 10, font, color: rgb(0.3, 0.34, 0.4) });
    y -= 15;
  }
  page.drawText(`Generated: ${when}`, { x: 48, y, size: 9, font, color: rgb(0.4, 0.45, 0.52) });
  y -= 26;

  // Table header
  page.drawRectangle({ x: 48, y: y - 4, width: 516, height: 22, color: rgb(0.93, 0.95, 0.97) });
  page.drawText("Discipline", { x: 56, y: y + 3, size: 10, font: bold, color: rgb(0.15, 0.18, 0.24) });
  page.drawText("Status", { x: 205, y: y + 3, size: 10, font: bold, color: rgb(0.15, 0.18, 0.24) });
  page.drawText("Reviewer", { x: 300, y: y + 3, size: 10, font: bold, color: rgb(0.15, 0.18, 0.24) });
  page.drawText("Timestamp", { x: 430, y: y + 3, size: 10, font: bold, color: rgb(0.15, 0.18, 0.24) });
  y -= 28;

  for (const d of DISCIPLINES) {
    const rec = opts.records[d];
    const label = rec.status === "approved" ? "APPROVED" : rec.status === "revise" ? "REVISE & RESUBMIT" : "PENDING";
    const statusColor =
      rec.status === "approved"
        ? rgb(0.06, 0.52, 0.24)
        : rec.status === "revise"
          ? rgb(0.75, 0.12, 0.12)
          : rgb(0.45, 0.48, 0.54);
    page.drawText(d, { x: 56, y, size: 10, font: bold, color: rgb(0.15, 0.18, 0.24) });
    page.drawText(label, { x: 205, y, size: 9, font: bold, color: statusColor });
    page.drawText((rec.by || "—").slice(0, 22), { x: 300, y, size: 9, font, color: rgb(0.25, 0.28, 0.34) });
    page.drawText(rec.at ? new Date(rec.at).toISOString().slice(0, 16).replace("T", " ") : "—", {
      x: 430,
      y,
      size: 9,
      font,
      color: rgb(0.35, 0.38, 0.44),
    });
    y -= 24;
  }

  return await doc.save();
}
