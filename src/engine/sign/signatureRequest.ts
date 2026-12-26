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
  server?: string;
  planroomCode?: string;
  fileId?: string;
  shareUrl?: string;
  signedSha256?: string;
  recordJobId?: string;
  recordWorkspace?: string;
}

const SHA256_RE = /^[0-9a-f]{64}$/i;

/**
 * Matches Amalgative Record `signRequestCanDischarge`: only a completed envelope
 * where EVERY signer signed (none pending/declined) may discharge a `sign` obligation.
 */
export function signRequestCanDischarge(env: SignatureRequestEnvelope | null): boolean {
  if (!env) return false;
  if (env.status !== "completed") return false;
  if (env.signers.length === 0) return false;
  return env.signers.every((s) => s.status === "signed");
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
  server?: string;
  planroomCode?: string;
  fileId?: string;
  shareUrl?: string;
  recordJobId?: string;
  recordWorkspace?: string;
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
    ...(opts.server ? { server: opts.server } : {}),
    ...(opts.planroomCode ? { planroomCode: opts.planroomCode } : {}),
    ...(opts.fileId ? { fileId: opts.fileId } : {}),
    ...(opts.shareUrl ? { shareUrl: opts.shareUrl } : {}),
    ...(opts.recordJobId?.trim() ? { recordJobId: opts.recordJobId.trim() } : {}),
    ...(opts.recordWorkspace?.trim() ? { recordWorkspace: opts.recordWorkspace.trim() } : {}),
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
  signedSha256?: string,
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
  const cleanSignedSha =
    signedSha256 && SHA256_RE.test(signedSha256.trim()) ? signedSha256.trim().toLowerCase() : env.signedSha256;
  return {
    ...env,
    signers,
    events,
    status: allSigned ? "completed" : "sent",
    ...(cleanSignedSha ? { signedSha256: cleanSignedSha } : {}),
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
      const parsed = parseSignatureRequestJson(body.slice(SIGREQ_CHAT_PREFIX.length).trim());
      if (parsed) {
        const prev = byId.get(parsed.id);
        byId.set(parsed.id, prev ? mergeSignatureRequestEnvelopes(prev, parsed) : parsed);
      }
    } catch {
      /* ignore malformed chat record */
    }
  }
  return [...byId.values()];
}

const STATUS_RANK: Record<SignerStatus, number> = {
  pending: 0,
  viewed: 1,
  signed: 2,
  declined: 2,
};

/** Validate and parse a JSON string (e.g. `.amsigreq.json`) into a `SignatureRequestEnvelope`. */
export function parseSignatureRequestJson(raw: string): SignatureRequestEnvelope | null {
  try {
    const obj = JSON.parse(raw) as Partial<SignatureRequestEnvelope>;
    if (!obj || typeof obj !== "object") return null;
    if (obj.schemaVersion !== 1) return null;
    if (typeof obj.id !== "string" || !obj.id.trim()) return null;
    if (typeof obj.title !== "string") return null;
    if (typeof obj.documentName !== "string") return null;
    if (typeof obj.documentSha256 !== "string") return null;
    if (obj.routingOrder !== "sequential" && obj.routingOrder !== "parallel") return null;
    if (!Array.isArray(obj.signers) || !Array.isArray(obj.events)) return null;
    return obj as SignatureRequestEnvelope;
  } catch {
    return null;
  }
}

/**
 * Conflict-safe monotonic merge of two versions of the same signature request envelope.
 * Unions audit events, advances signer statuses forward, preserves transport metadata,
 * and recomputes completion state.
 */
export function mergeSignatureRequestEnvelopes(
  local: SignatureRequestEnvelope,
  incoming: SignatureRequestEnvelope,
): SignatureRequestEnvelope {
  if (local.id !== incoming.id) return local;
  const eventMap = new Map<string, SigReqAuditEvent>();
  for (const ev of [...local.events, ...incoming.events]) {
    const key = `${ev.signerId}|${ev.action}|${ev.at}`;
    if (!eventMap.has(key)) eventMap.set(key, ev);
  }
  const events = [...eventMap.values()].sort((a, b) => a.at - b.at);

  const signerMap = new Map<string, SigReqSigner>();
  for (const s of local.signers) signerMap.set(s.id, { ...s });
  for (const s of incoming.signers) {
    const cur = signerMap.get(s.id);
    if (!cur) {
      signerMap.set(s.id, { ...s });
      continue;
    }
    const curRank = STATUS_RANK[cur.status] ?? 0;
    const incRank = STATUS_RANK[s.status] ?? 0;
    if (incRank > curRank || (incRank === curRank && (s.updatedAt ?? 0) > (cur.updatedAt ?? 0))) {
      signerMap.set(s.id, { ...cur, ...s });
    }
  }
  const signers = [...signerMap.values()].sort((a, b) => a.order - b.order);
  const allSigned = signers.length > 0 && signers.every((s) => s.status === "signed");
  const server = local.server || incoming.server;
  const planroomCode = local.planroomCode || incoming.planroomCode;
  const fileId = local.fileId || incoming.fileId;
  const shareUrl = local.shareUrl || incoming.shareUrl;
  const signedSha256 = incoming.signedSha256 || local.signedSha256;
  const recordJobId = incoming.recordJobId || local.recordJobId;
  const recordWorkspace = incoming.recordWorkspace || local.recordWorkspace;

  return {
    ...local,
    ...incoming,
    signers,
    events,
    fieldAssignments: local.fieldAssignments.length >= incoming.fieldAssignments.length ? local.fieldAssignments : incoming.fieldAssignments,
    status: allSigned ? "completed" : signers.length > 0 ? "sent" : "draft",
    ...(server ? { server } : {}),
    ...(planroomCode ? { planroomCode } : {}),
    ...(fileId ? { fileId } : {}),
    ...(shareUrl ? { shareUrl } : {}),
    ...(signedSha256 ? { signedSha256 } : {}),
    ...(recordJobId ? { recordJobId } : {}),
    ...(recordWorkspace ? { recordWorkspace } : {}),
  };
}

/** Encode a compact envelope into a URL-safe base64url fragment for zero-server link sharing. */
export function encodeSigningPacketFragment(env: SignatureRequestEnvelope): string {
  const json = JSON.stringify(env);
  const bytes = new TextEncoder().encode(json);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  const b64 = typeof btoa === "function" ? btoa(bin) : Buffer.from(bytes).toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Decode a URL-safe base64url `#sigpkt=...` fragment back into a validated envelope. */
export function decodeSigningPacketFragment(fragment: string): SignatureRequestEnvelope | null {
  try {
    const clean = fragment.trim().replace(/^#?sigpkt=/, "");
    if (!clean) return null;
    const pad = clean.length % 4 === 0 ? "" : "=".repeat(4 - (clean.length % 4));
    const b64 = clean.replace(/-/g, "+").replace(/_/g, "/") + pad;
    const bytes =
      typeof atob === "function"
        ? Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
        : new Uint8Array(Buffer.from(b64, "base64"));
    const json = new TextDecoder().decode(bytes);
    return parseSignatureRequestJson(json);
  } catch {
    return null;
  }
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
  if (env.signedSha256) {
    y -= 13;
    page.drawText(`Signed SHA-256: ${env.signedSha256}`, { x: 48, y, size: 8.5, font, color: rgb(0.06, 0.45, 0.22) });
  }
  if (env.recordJobId) {
    y -= 13;
    page.drawText(
      `Record Job: ${env.recordJobId}${env.recordWorkspace ? ` (${env.recordWorkspace})` : ""}`,
      { x: 48, y, size: 8.5, font, color: rgb(0.28, 0.32, 0.38) },
    );
  }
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
