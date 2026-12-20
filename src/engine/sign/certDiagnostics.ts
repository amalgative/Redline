export type CertDiagnosticStatus =
  | "valid"
  | "expiringSoon"
  | "expired"
  | "notYetValid"
  | "selfSigned"
  | "unknown";

export interface CertDiagnosticInput {
  notBefore?: number;
  notAfter?: number;
  chain?: readonly string[];
  selfSigned?: boolean;
  issuer?: string;
  subject?: string;
}

export interface CertDiagnosticReport {
  status: CertDiagnosticStatus;
  daysRemaining: number | null;
  chainLength: number;
  summary: string;
}

const MS_PER_DAY = 86_400_000;
const EXPIRING_SOON_DAYS = 30;

/**
 * Evaluate certificate validity dates, self-signed status, and trust chain length
 * into a concise human-readable diagnostic report.
 */
export function diagnoseCertificate(
  info: CertDiagnosticInput,
  nowMs: number = Date.now(),
): CertDiagnosticReport {
  const chainLength = info.chain?.length ?? 0;
  const selfSigned =
    info.selfSigned === true ||
    Boolean(info.issuer && info.subject && info.issuer.trim() === info.subject.trim());

  if (typeof info.notBefore === "number" && Number.isFinite(info.notBefore) && nowMs < info.notBefore) {
    return {
      status: "notYetValid",
      daysRemaining: null,
      chainLength,
      summary: `Certificate is not valid until ${new Date(info.notBefore).toISOString().slice(0, 10)}.`,
    };
  }

  if (typeof info.notAfter === "number" && Number.isFinite(info.notAfter)) {
    const days = Math.floor((info.notAfter - nowMs) / MS_PER_DAY);
    if (nowMs > info.notAfter) {
      return {
        status: "expired",
        daysRemaining: days,
        chainLength,
        summary: `Certificate expired on ${new Date(info.notAfter).toISOString().slice(0, 10)}.`,
      };
    }
    if (days <= EXPIRING_SOON_DAYS) {
      return {
        status: "expiringSoon",
        daysRemaining: days,
        chainLength,
        summary: `Expires in ${Math.max(0, days)} day${days === 1 ? "" : "s"}${selfSigned ? " (self-signed)" : ""}.`,
      };
    }
    if (selfSigned) {
      return {
        status: "selfSigned",
        daysRemaining: days,
        chainLength,
        summary: `Self-signed certificate (${days} days remaining).`,
      };
    }
    return {
      status: "valid",
      daysRemaining: days,
      chainLength,
      summary: `Valid (${days} days remaining${chainLength > 0 ? `, chain length ${chainLength}` : ""}).`,
    };
  }

  if (selfSigned) {
    return {
      status: "selfSigned",
      daysRemaining: null,
      chainLength,
      summary: "Self-signed certificate (expiry date unavailable).",
    };
  }

  return {
    status: "unknown",
    daysRemaining: null,
    chainLength,
    summary: chainLength > 0 ? `Validity dates unavailable (chain length ${chainLength}).` : "Validity dates unavailable.",
  };
}
