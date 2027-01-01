import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { applications, families, tasks } from "@/db/schema";
import { logAudit } from "./audit-service";

export interface OwnerSyncResult {
  applicationsUpdated: number;
  openTasksUpdated: number;
  changedApplicationIds: string[];
}

/**
 * Safe, repeatable correction (Milestone 5 review item 1):
 * Aligns every application's `owner_id` to its family's `owner_id`, moves open tasks on
 * that application to the family's owner (when non-null), and writes an `audit_logs` entry
 * for each changed application. Safe to run repeatedly (idempotent).
 */
export async function syncApplicationOwnersToFamily(actor?: {
  id: string;
  email: string;
  role: string;
}): Promise<OwnerSyncResult> {
  const drifted = await db
    .select({
      applicationId: applications.id,
      reference: applications.reference,
      familyId: applications.familyId,
      appOwnerId: applications.ownerId,
      familyOwnerId: families.ownerId,
    })
    .from(applications)
    .innerJoin(families, eq(families.id, applications.familyId))
    .where(sql`${applications.ownerId} IS DISTINCT FROM ${families.ownerId}`);

  if (drifted.length === 0) {
    return {
      applicationsUpdated: 0,
      openTasksUpdated: 0,
      changedApplicationIds: [],
    };
  }

  let openTasksUpdated = 0;
  const now = new Date();

  await db.transaction(async (tx) => {
    for (const row of drifted) {
      await tx
        .update(applications)
        .set({ ownerId: row.familyOwnerId, updatedAt: now })
        .where(eq(applications.id, row.applicationId));

      if (row.familyOwnerId) {
        const movedTasks = await tx
          .update(tasks)
          .set({ ownerId: row.familyOwnerId })
          .where(
            and(
              eq(tasks.applicationId, row.applicationId),
              eq(tasks.status, "open"),
              sql`${tasks.ownerId} IS DISTINCT FROM ${row.familyOwnerId}`
            )
          )
          .returning({ id: tasks.id });
        openTasksUpdated += movedTasks.length;
      }
    }
  });

  for (const row of drifted) {
    await logAudit({
      userId: actor?.id ?? null,
      userEmail: actor?.email ?? "system@mec-one.local",
      userRole: actor?.role ?? "super_admin",
      action: "application.owner_synced",
      entityType: "application",
      entityId: row.applicationId,
      beforeJson: { ownerId: row.appOwnerId, familyId: row.familyId, reference: row.reference },
      afterJson: { ownerId: row.familyOwnerId, familyId: row.familyId, reference: row.reference },
    });
  }

  return {
    applicationsUpdated: drifted.length,
    openTasksUpdated,
    changedApplicationIds: drifted.map((r) => r.applicationId),
  };
}
