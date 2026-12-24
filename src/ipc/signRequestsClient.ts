/**
 * Self-hosted Amalgative Server v0.2.12+ `/sign-requests` client.
 * Uses `HttpTransport` from `huddleClient.ts` so unit tests stay deterministic.
 */

import { defaultTransport, serverBase, type HttpTransport } from "./huddleClient";
import type {
  RoutingOrder,
  SigReqFieldAssignment,
  SignatureRequestEnvelope,
  SignerAction,
} from "../engine/sign/signatureRequest";

export interface CreateSignRequestInput {
  server: string;
  title: string;
  documentName: string;
  documentSha256?: string;
  createdBy: string;
  routingOrder: RoutingOrder;
  signers: Array<{ id?: string; name: string; email: string; role?: string }>;
  fieldAssignments?: SigReqFieldAssignment[];
  planroomCode?: string;
  fileId?: string;
  sendInvites?: boolean;
  hostCode?: string;
  bearerToken?: string;
}

export interface CreateSignRequestReply {
  envelope: SignatureRequestEnvelope;
  manageKey: string;
  shareUrl: string;
  signerTokens: Record<string, string>;
  signerUrls: Record<string, string>;
  mailResults?: unknown;
}

export interface SignRequestFetchReply {
  envelope: SignatureRequestEnvelope;
  nextEligibleSignerIds: string[];
}

export type SignRequestResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      status: number;
      code: "not_current_signer" | "status_regression" | "service_disabled" | "forbidden" | "not_found" | "network" | "error";
      message: string;
      nextEligibleSignerIds?: string[];
      currentStatus?: string;
    };

function authHeaders(opts?: { bearerToken?: string; manageKey?: string; signerToken?: string; hostCode?: string }): Record<string, string> {
  const h: Record<string, string> = {};
  if (opts?.bearerToken) h.authorization = `Bearer ${opts.bearerToken}`;
  if (opts?.manageKey) h["x-manage-key"] = opts.manageKey;
  if (opts?.signerToken) h["x-signer-token"] = opts.signerToken;
  if (opts?.hostCode) h["x-host-code"] = opts.hostCode;
  return h;
}

function classifyError(status: number, json: unknown): SignRequestResult<never> {
  const body = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
  const errCode = typeof body.error === "string" ? body.error : "";
  const reason = typeof body.reason === "string" ? body.reason : errCode || `HTTP ${status}`;
  if (status === 409 && errCode === "not_current_signer") {
    const nextEligibleSignerIds = Array.isArray(body.nextEligibleSignerIds)
      ? body.nextEligibleSignerIds.filter((s): s is string => typeof s === "string")
      : [];
    return {
      ok: false,
      status,
      code: "not_current_signer",
      message: "Another signer must complete their turn first (sequential routing).",
      nextEligibleSignerIds,
    };
  }
  if (status === 409 && errCode === "status_regression") {
    const currentStatus = typeof body.currentStatus === "string" ? body.currentStatus : undefined;
    return {
      ok: false,
      status,
      code: "status_regression",
      message: currentStatus
        ? `Status already progressed to "${currentStatus}" and cannot move backwards.`
        : "Signer status cannot move backwards.",
      currentStatus,
    };
  }
  if (status === 503 && errCode === "service disabled") {
    const svc = typeof body.service === "string" && body.service.trim() ? body.service.trim() : "";
    return {
      ok: false,
      status,
      code: "service_disabled",
      message: svc ? `Service disabled on server (${svc}).` : "Service disabled on server.",
    };
  }
  if (status === 403 || status === 401) {
    return { ok: false, status, code: "forbidden", message: reason };
  }
  if (status === 404) {
    return { ok: false, status, code: "not_found", message: reason };
  }
  return { ok: false, status, code: "error", message: reason };
}

export async function createServerSignRequest(
  input: CreateSignRequestInput,
  transport: HttpTransport = defaultTransport,
): Promise<SignRequestResult<CreateSignRequestReply>> {
  const base = serverBase(input.server);
  if (!base) return { ok: false, status: 0, code: "error", message: "Invalid server URL" };
  try {
    const payload = {
      title: input.title,
      documentName: input.documentName,
      ...(input.documentSha256 ? { documentSha256: input.documentSha256 } : {}),
      createdBy: input.createdBy,
      routingOrder: input.routingOrder,
      signers: input.signers,
      ...(input.fieldAssignments ? { fieldAssignments: input.fieldAssignments } : {}),
      ...(input.planroomCode ? { planroomCode: input.planroomCode } : {}),
      ...(input.fileId ? { fileId: input.fileId } : {}),
      ...(input.sendInvites !== undefined ? { sendInvites: input.sendInvites } : {}),
      ...(input.hostCode ? { hostCode: input.hostCode } : {}),
    };
    const reply = await transport.send({
      method: "POST",
      url: `${base}/sign-requests`,
      headers: {
        "content-type": "application/json",
        ...authHeaders({ bearerToken: input.bearerToken, hostCode: input.hostCode }),
      },
      body: JSON.stringify(payload),
    });
    if (reply.status >= 200 && reply.status < 300 && reply.json && typeof reply.json === "object") {
      return { ok: true, value: reply.json as CreateSignRequestReply };
    }
    return classifyError(reply.status, reply.json);
  } catch (e) {
    return { ok: false, status: 0, code: "network", message: e instanceof Error ? e.message : "network" };
  }
}

export async function fetchServerSignRequest(
  server: string,
  reqId: string,
  transport: HttpTransport = defaultTransport,
): Promise<SignRequestResult<SignRequestFetchReply>> {
  const base = serverBase(server);
  if (!base) return { ok: false, status: 0, code: "error", message: "Invalid server URL" };
  try {
    const reply = await transport.send({
      method: "GET",
      url: `${base}/sign-requests/${encodeURIComponent(reqId)}`,
    });
    if (reply.status >= 200 && reply.status < 300 && reply.json && typeof reply.json === "object") {
      return { ok: true, value: reply.json as SignRequestFetchReply };
    }
    return classifyError(reply.status, reply.json);
  } catch (e) {
    return { ok: false, status: 0, code: "network", message: e instanceof Error ? e.message : "network" };
  }
}

export async function postServerSignRequestEvent(
  opts: {
    server: string;
    reqId: string;
    signerId: string;
    action: SignerAction;
    note?: string;
    signedSha256?: string;
    token?: string;
    manageKey?: string;
    bearerToken?: string;
  },
  transport: HttpTransport = defaultTransport,
): Promise<SignRequestResult<SignRequestFetchReply>> {
  const base = serverBase(opts.server);
  if (!base) return { ok: false, status: 0, code: "error", message: "Invalid server URL" };
  try {
    const reply = await transport.send({
      method: "POST",
      url: `${base}/sign-requests/${encodeURIComponent(opts.reqId)}/events`,
      headers: {
        "content-type": "application/json",
        ...authHeaders({
          bearerToken: opts.bearerToken,
          manageKey: opts.manageKey,
          signerToken: opts.token,
        }),
      },
      body: JSON.stringify({
        signerId: opts.signerId,
        action: opts.action,
        ...(opts.note ? { note: opts.note } : {}),
        ...(opts.signedSha256 ? { signedSha256: opts.signedSha256 } : {}),
        ...(opts.token ? { token: opts.token } : {}),
        ...(opts.manageKey ? { manageKey: opts.manageKey } : {}),
      }),
    });
    if (reply.status >= 200 && reply.status < 300 && reply.json && typeof reply.json === "object") {
      return { ok: true, value: reply.json as SignRequestFetchReply };
    }
    return classifyError(reply.status, reply.json);
  } catch (e) {
    return { ok: false, status: 0, code: "network", message: e instanceof Error ? e.message : "network" };
  }
}

export async function deleteServerSignRequest(
  opts: { server: string; reqId: string; manageKey?: string; bearerToken?: string },
  transport: HttpTransport = defaultTransport,
): Promise<SignRequestResult<{ ok: true }>> {
  const base = serverBase(opts.server);
  if (!base) return { ok: false, status: 0, code: "error", message: "Invalid server URL" };
  try {
    const reply = await transport.send({
      method: "DELETE",
      url: `${base}/sign-requests/${encodeURIComponent(opts.reqId)}`,
      headers: authHeaders({ bearerToken: opts.bearerToken, manageKey: opts.manageKey }),
    });
    if (reply.status >= 200 && reply.status < 300) {
      return { ok: true, value: { ok: true } };
    }
    return classifyError(reply.status, reply.json);
  } catch (e) {
    return { ok: false, status: 0, code: "network", message: e instanceof Error ? e.message : "network" };
  }
}
