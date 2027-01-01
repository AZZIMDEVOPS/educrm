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

/**
 * Append-only audit log writer (AUD-01, AUD-02, DPA-09).
 * Must be called for every login, family record read, document view, mutation, export, and settings change.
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
    beforeJson: entry.beforeJson ?? null,
    afterJson: entry.afterJson ?? null,
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
  });
}
