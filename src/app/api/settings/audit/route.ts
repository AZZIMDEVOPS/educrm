import { NextResponse } from "next/server";
import { and, desc, eq, ilike, or } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";
import { requireApiPermission } from "@/server/auth/session";
import { hasCapability } from "@/server/auth/rbac";
import { logAudit } from "@/server/services/audit-service";
import { safeCsvCell } from "@/lib/validation";
import { checkPublicRateLimit, getRealClientIp } from "@/server/security/rate-limit";

export async function GET(request: Request) {
  try {
    const actor = await requireApiPermission("audit.read");
    const { searchParams } = new URL(request.url);
    const q = searchParams.get("q")?.trim();
    const action = searchParams.get("action")?.trim();
    const isExport = searchParams.get("export") === "csv";

    if (isExport && !hasCapability(actor.role, "audit.export")) {
      return NextResponse.json(
        { error: "Only Super Admin can export the audit log." },
        { status: 403 }
      );
    }
    if (isExport) {
      const rl = checkPublicRateLimit("api_export", getRealClientIp(request));
      if (!rl.allowed) {
        return NextResponse.json(
          { error: "Export rate limit reached. Please try again in a few minutes." },
          { status: 429 }
        );
      }
    }

    const conditions = [];
    if (action) {
      conditions.push(eq(auditLogs.action, action));
    }
    if (q) {
      const pattern = `%${q}%`;
      conditions.push(
        or(
          ilike(auditLogs.userEmail, pattern),
          ilike(auditLogs.action, pattern),
          ilike(auditLogs.entityType, pattern),
          ilike(auditLogs.entityId, pattern)
        )
      );
    }

    const rows = await db
      .select()
      .from(auditLogs)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(auditLogs.createdAt))
      .limit(isExport ? 2000 : 100);

    if (isExport) {
      await logAudit({
        userId: actor.id,
        userEmail: actor.email,
        userRole: actor.role,
        action: "audit.export",
        entityType: "audit_log",
        afterJson: { rowCount: rows.length, query: q ?? null, actionFilter: action ?? null },
      });

      const header = "timestamp,user_email,user_role,action,entity_type,entity_id,ip_address\n";
      const csvBody = rows
        .map((r) =>
          [
            r.createdAt.toISOString(),
            r.userEmail ?? "",
            r.userRole ?? "",
            r.action,
            r.entityType,
            r.entityId ?? "",
            r.ipAddress ?? "",
          ]
            .map((v) => safeCsvCell(v))
            .join(",")
        )
        .join("\n");

      return new Response(header + csvBody, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="mec-one-audit-${new Date().toISOString().slice(0, 10)}.csv"`,
        },
      });
    }

    return NextResponse.json({ entries: rows });
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("GET /api/settings/audit error:", err);
    return NextResponse.json({ error: "Failed to load audit log." }, { status: 500 });
  }
}
