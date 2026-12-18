import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { ChatMessage } from "../../ipc/huddleProtocol";
import { sha256Hex } from "./webAsn1";

export type SignerAction = "viewed" | "signed" | "declined";
export type SignerStatus = "pending" | SignerAction;
export type RoutingOrder = "sequential" | "parallel";

export interface SigReqSigner {
  id: string;
  order: number;
  name: string;
  email: string;
  role: string;
  status: SignerStatus;
  updatedAt?: number;
}

export interface SigReqFieldAssignment {
  fieldName: string;
  signerId: string;
}

export interface SigReqAuditEvent {
  at: number;
  signerId: string;
  signerName: string;
  action: "created" | SignerAction;
  note?: string;
}

export interface SignatureRequestEnvelope {
  schemaVersion: 1;
  id: string;
  title: string;
  documentName: string;
  documentSha256: string;
  createdAt: number;
  createdBy: string;
  routingOrder: RoutingOrder;
  signers: SigReqSigner[];
  fieldAssignments: SigReqFieldAssignment[];
  events: SigReqAuditEvent[];
  status: "draft" | "sent" | "completed";
}

const SIGREQ_CHAT_PREFIX = "[SIGREQ:v1]";

/** Compute a short SHA-256 document hash and create a multi-signer signature request envelope. */
export async function createSignatureRequest(opts: {
  title: string;
  documentName: string;
  pdfBytes: Uint8Array;
  createdBy: string;
  routingOrder: RoutingOrder;
  signers: readonly { name: string; email: string; role?: string }[];
  fieldAssignments?: readonly SigReqFieldAssignment[];
  createdAt?: number;
}): Promise<SignatureRequestEnvelope> {
  const now = opts.createdAt ?? Date.now();
  const digest = await sha256Hex(opts.pdfBytes);
  const id = `sr-${now.toString(36)}-${digest.slice(0, 8)}`;
  const signers: SigReqSigner[] = opts.signers
    .map((s, idx) => ({
      id: `sig-${idx + 1}-${digest.slice(idx, idx + 4)}`,
      order: idx + 1,
      name: s.name.trim() || `Signer ${idx + 1}`,
      email: s.email.trim(),
      role: (s.role ?? "Signer").trim() || "Signer",
      status: "pending" as const,
    }));
  const cleanTitle = opts.title.trim() || `Signature Request — ${opts.documentName}`;
  return {
    schemaVersion: 1,
    id,
    title: cleanTitle,
    documentName: opts.documentName || "document.pdf",
    documentSha256: digest,
    createdAt: now,
    createdBy: opts.createdBy.trim() || "Sender",
    routingOrder: opts.routingOrder,
    signers,
    fieldAssignments: [...(opts.fieldAssignments ?? [])],
    events: [
      {
        at: now,
        signerId: "sender",
        signerName: opts.createdBy.trim() || "Sender",
        action: "created",
        note: `${signers.length} signer${signers.length === 1 ? "" : "s"} (${opts.routingOrder})`,
      },
    ],
    status: signers.length > 0 ? "sent" : "draft",
  };
}

/** Return signers who are currently eligible to act based on sequential vs parallel routing order. */
export function nextEligibleSigners(env: SignatureRequestEnvelope): SigReqSigner[] {
  const ordered = [...env.signers].sort((a, b) => a.order - b.order);
  if (env.routingOrder === "parallel") {
    return ordered.filter((s) => s.status !== "signed" && s.status !== "declined");
  }
  const firstPending = ordered.find((s) => s.status !== "signed" && s.status !== "declined");
  return firstPending ? [firstPending] : [];
}

/** Record a signer audit event and recompute envelope completion state. */
export function recordSignerEvent(
  env: SignatureRequestEnvelope,
  signerId: string,
  action: SignerAction,
  note?: string,
  at = Date.now(),
): SignatureRequestEnvelope {
  const target = env.signers.find((s) => s.id === signerId);
  if (!target) return env;
  const signers = env.signers.map((s) =>
    s.id === signerId
      ? {
          ...s,
          status: action,
          updatedAt: at,
        }
      : s,
  );
  const events: SigReqAuditEvent[] = [
    ...env.events,
    {
      at,
      signerId: target.id,
      signerName: target.name,
      action,
      ...(note?.trim() ? { note: note.trim() } : {}),
    },
  ];
  const allSigned = signers.length > 0 && signers.every((s) => s.status === "signed");
  return {
    ...env,
    signers,
    events,
    status: allSigned ? "completed" : "sent",
  };
}

/** Serialize an envelope for Plan Room chat distribution (`[SIGREQ:v1] {...}`). */
export function formatSigReqChatRecord(env: SignatureRequestEnvelope): string {
  return `${SIGREQ_CHAT_PREFIX} ${JSON.stringify(env)}`;
}

/** Extract latest signature request envelopes per ID from Plan Room chat history. */
export function parseSigReqFromChatMessages(
  messages: readonly Pick<ChatMessage, "body" | "at">[],
): SignatureRequestEnvelope[] {
  const byId = new Map<string, SignatureRequestEnvelope>();
  const sorted = [...messages].sort((a, b) => a.at - b.at);
  for (const m of sorted) {
    const body = m.body?.trim() ?? "";
    if (!body.startsWith(SIGREQ_CHAT_PREFIX)) continue;
    try {
      const parsed = JSON.parse(body.slice(SIGREQ_CHAT_PREFIX.length).trim()) as Partial<SignatureRequestEnvelope>;
      if (parsed && parsed.schemaVersion === 1 && typeof parsed.id === "string" && Array.isArray(parsed.signers)) {
        byId.set(parsed.id, parsed as SignatureRequestEnvelope);
      }
    } catch {
      /* ignore malformed chat record */
    }
  }
  return [...byId.values()];
}

/** Build a tamper-evident Completion & Signing Audit Certificate page (appending to `basePdfBytes` when supplied). */
export async function buildSigningAuditCertificatePdf(
  env: SignatureRequestEnvelope,
  basePdfBytes?: Uint8Array | null,
): Promise<Uint8Array> {
  const doc = basePdfBytes
    ? await PDFDocument.load(basePdfBytes, { updateMetadata: false, ignoreEncryption: true })
    : await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  let y = 738;
  page.drawText("AMALGATIVE REDLINE — SIGNING AUDIT CERTIFICATE", {
    x: 48,
    y,
    size: 14,
    font: bold,
    color: rgb(0.11, 0.14, 0.19),
  });
  y -= 24;
  page.drawText(`Envelope: ${env.title} (${env.id})`, { x: 48, y, size: 10.5, font: bold, color: rgb(0.18, 0.22, 0.28) });
  y -= 15;
  page.drawText(`Document: ${env.documentName} · Status: ${env.status.toUpperCase()} · Routing: ${env.routingOrder}`, {
    x: 48,
    y,
    size: 9.5,
    font,
    color: rgb(0.28, 0.32, 0.38),
  });
  y -= 14;
  page.drawText(`SHA-256: ${env.documentSha256}`, { x: 48, y, size: 8.5, font, color: rgb(0.38, 0.42, 0.48) });
  y -= 24;

  // Signers table
  page.drawRectangle({ x: 48, y: y - 4, width: 516, height: 20, color: rgb(0.93, 0.95, 0.97) });
  page.drawText("#", { x: 54, y: y + 2, size: 9, font: bold, color: rgb(0.15, 0.18, 0.24) });
  page.drawText("Signer", { x: 76, y: y + 2, size: 9, font: bold, color: rgb(0.15, 0.18, 0.24) });
  page.drawText("Email / Role", { x: 220, y: y + 2, size: 9, font: bold, color: rgb(0.15, 0.18, 0.24) });
  page.drawText("Status", { x: 400, y: y + 2, size: 9, font: bold, color: rgb(0.15, 0.18, 0.24) });
  page.drawText("Updated", { x: 472, y: y + 2, size: 9, font: bold, color: rgb(0.15, 0.18, 0.24) });
  y -= 24;

  for (const s of [...env.signers].sort((a, b) => a.order - b.order)) {
    const stColor =
      s.status === "signed"
        ? rgb(0.06, 0.52, 0.24)
        : s.status === "declined"
          ? rgb(0.75, 0.12, 0.12)
          : rgb(0.35, 0.39, 0.45);
    page.drawText(String(s.order), { x: 54, y, size: 9, font, color: rgb(0.2, 0.24, 0.3) });
    page.drawText(s.name.slice(0, 24), { x: 76, y, size: 9, font: bold, color: rgb(0.15, 0.18, 0.24) });
    page.drawText(`${s.email || "—"} (${s.role})`.slice(0, 34), { x: 220, y, size: 8.5, font, color: rgb(0.28, 0.32, 0.38) });
    page.drawText(s.status.toUpperCase(), { x: 400, y, size: 8.5, font: bold, color: stColor });
    page.drawText(s.updatedAt ? new Date(s.updatedAt).toISOString().slice(0, 16).replace("T", " ") : "—", {
      x: 472,
      y,
      size: 8.5,
      font,
      color: rgb(0.38, 0.42, 0.48),
    });
    y -= 20;
    if (y < 220) break;
  }

  y -= 12;
  page.drawText("Chronological Audit Log", { x: 48, y, size: 10.5, font: bold, color: rgb(0.15, 0.18, 0.24) });
  y -= 16;
  for (const ev of env.events.slice(-14)) {
    const ts = new Date(ev.at).toISOString().replace("T", " ").slice(0, 19) + "Z";
    const line = `${ts} · ${ev.signerName} — ${ev.action.toUpperCase()}${ev.note ? ` (${ev.note})` : ""}`;
    page.drawText(line.slice(0, 95), { x: 54, y, size: 8.5, font, color: rgb(0.25, 0.29, 0.35) });
    y -= 14;
    if (y < 54) break;
  }

  return await doc.save();
}
