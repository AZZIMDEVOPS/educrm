import { headers } from "next/headers";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";

export interface AuditEntryInput {
  userId?: string | null;
  userEmail?: string | null;
  userRole?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  beforeJson?: unknown;
  afterJson?: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export async function getRequestMeta(): Promise<{
  ipAddress: string | null;
  userAgent: string | null;
}> {
  try {
    const h = await headers();
    const forwarded = h.get("x-forwarded-for");
    const ipAddress = forwarded
      ? forwarded.split(",")[0].trim()
      : (h.get("x-real-ip") ?? null);
    const userAgent = h.get("user-agent") ?? null;
    return { ipAddress, userAgent };
  } catch {
    return { ipAddress: null, userAgent: null };
  }
}

const SENSITIVE_KEY_PATTERN =
  /password|passwd|secret|token|cookie|authorization|apikey|api_key|privatekey|private_key|totp|credential|sessionid/i;

function redactSensitiveData(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value.length > 1000 ? `${value.slice(0, 1000)}…` : value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactSensitiveData(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactSensitiveData(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

/**
 * Append-only audit log writer (AUD-01, AUD-02, DPA-09).
 * Automatically redacts sensitive credential/token keys before persistence.
 */
export async function logAudit(entry: AuditEntryInput): Promise<void> {
  const meta =
    entry.ipAddress !== undefined || entry.userAgent !== undefined
      ? { ipAddress: entry.ipAddress ?? null, userAgent: entry.userAgent ?? null }
      : await getRequestMeta();

  await db.insert(auditLogs).values({
    userId: entry.userId ?? null,
    userEmail: entry.userEmail ?? null,
    userRole: entry.userRole ?? null,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    beforeJson: redactSensitiveData(entry.beforeJson ?? null),
    afterJson: redactSensitiveData(entry.afterJson ?? null),
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent ? meta.userAgent.slice(0, 400) : null,
  });
}
