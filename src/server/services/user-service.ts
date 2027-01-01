import { and, eq, inArray, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { applications, families, sessions, tasks, users } from "@/db/schema";
import { logAudit } from "./audit-service";
import { syncInboundEmailsOwner } from "./inbound-email-service";
import { syncWaitingMessagesOwner } from "./message-service";
import { syncSequencesOwner } from "./sequence-service";
import type { SessionUser } from "@/server/auth/session";

export interface UserOwnershipCounts {
  ownedFamiliesCount: number;
  openApplicationsCount: number;
}

export async function getUserOwnershipCounts(
  userId: string
): Promise<UserOwnershipCounts> {
  const [famRes, appRes] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(families)
      .where(and(eq(families.ownerId, userId), eq(families.status, "active"))),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(applications)
      .where(
        and(
          eq(applications.ownerId, userId),
          notInArray(applications.stage, ["enrolled", "lost", "waitlisted"])
        )
      ),
  ]);

  return {
    ownedFamiliesCount: famRes[0]?.count ?? 0,
    openApplicationsCount: appRes[0]?.count ?? 0,
  };
}

/**
 * Reassigns all active families, open applications, and open tasks owned by `fromUserId`
 * to `toUserId` (must be active and different), and logs the reassignment in `audit_logs`.
 * Optionally deactivates `fromUserId` and ends their sessions in the same transaction.
 */
export async function reassignAndOptionallyDeactivateUser(params: {
  targetUserId: string;
  deactivate: boolean;
  reassignToUserId?: string | null;
  actor: Pick<SessionUser, "id" | "email" | "role">;
}): Promise<{
  reassignedFamilies: number;
  reassignedApplications: number;
  reassignedTasks: number;
}> {
  const { targetUserId, deactivate, reassignToUserId, actor } = params;

  if (deactivate && targetUserId === actor.id) {
    throw new Error("You cannot deactivate your own account.");
  }

  const [targetUser] = await db
    .select()
    .from(users)
    .where(eq(users.id, targetUserId))
    .limit(1);

  if (!targetUser) {
    throw new Error("User not found.");
  }

  const counts = await getUserOwnershipCounts(targetUserId);
  const hasRecords =
    counts.ownedFamiliesCount > 0 || counts.openApplicationsCount > 0;

  let newOwner: typeof targetUser | null = null;

  if (hasRecords || reassignToUserId) {
    if (!reassignToUserId) {
      throw new Error(
        `Choose who takes over ${targetUser.name}'s records (${counts.ownedFamiliesCount} famil${counts.ownedFamiliesCount === 1 ? "y" : "ies"}, ${counts.openApplicationsCount} open application${counts.openApplicationsCount === 1 ? "" : "s"}) before deactivating.`
      );
    }
    if (reassignToUserId === targetUserId) {
      throw new Error("Choose a different active staff member to take over these records.");
    }
    const [candidate] = await db
      .select()
      .from(users)
      .where(and(eq(users.id, reassignToUserId), eq(users.status, "active")))
      .limit(1);
    if (!candidate) {
      throw new Error("The selected replacement owner must be an active staff member.");
    }
    newOwner = candidate;
  }

  const result = await db.transaction(async (tx) => {
    let reassignedFamilies = 0;
    let reassignedApplications = 0;
    let reassignedTasks = 0;
    let familyIds: string[] = [];

    if (newOwner) {
      const updatedFams = await tx
        .update(families)
        .set({ ownerId: newOwner.id, updatedAt: new Date() })
        .where(and(eq(families.ownerId, targetUserId), eq(families.status, "active")))
        .returning({ id: families.id });
      reassignedFamilies = updatedFams.length;
      familyIds = updatedFams.map((f) => f.id);

      const updatedApps = await tx
        .update(applications)
        .set({ ownerId: newOwner.id, updatedAt: new Date() })
        .where(
          familyIds.length > 0
            ? or(
                inArray(applications.familyId, familyIds),
                eq(applications.ownerId, targetUserId)
              )
            : eq(applications.ownerId, targetUserId)
        )
        .returning({ id: applications.id });
      reassignedApplications = updatedApps.length;

      const updatedTasks = await tx
        .update(tasks)
        .set({ ownerId: newOwner.id })
        .where(and(eq(tasks.ownerId, targetUserId), eq(tasks.status, "open")))
        .returning({ id: tasks.id });
      reassignedTasks = updatedTasks.length;
    }

    if (deactivate) {
      await tx
        .update(users)
        .set({ status: "deactivated", updatedAt: new Date() })
        .where(eq(users.id, targetUserId));
      await tx.delete(sessions).where(eq(sessions.userId, targetUserId));
    }

    return { reassignedFamilies, reassignedApplications, reassignedTasks, familyIds };
  });

  if (newOwner && result.familyIds.length > 0) {
    await syncWaitingMessagesOwner(result.familyIds, newOwner.id);
    await syncInboundEmailsOwner(result.familyIds, newOwner.id);
    await syncSequencesOwner(result.familyIds, newOwner.id);
  }

  if (newOwner && (result.reassignedFamilies > 0 || result.reassignedApplications > 0 || result.reassignedTasks > 0)) {
    await logAudit({
      userId: actor.id,
      userEmail: actor.email,
      userRole: actor.role,
      action: "user.records_reassigned",
      entityType: "user",
      entityId: targetUserId,
      beforeJson: {
        ownerId: targetUserId,
        ownerEmail: targetUser.email,
      },
      afterJson: {
        newOwnerId: newOwner.id,
        newOwnerEmail: newOwner.email,
        reassignedFamilies: result.reassignedFamilies,
        reassignedApplications: result.reassignedApplications,
        reassignedTasks: result.reassignedTasks,
        familyIds: result.familyIds,
      },
    });
  }

  if (deactivate) {
    await logAudit({
      userId: actor.id,
      userEmail: actor.email,
      userRole: actor.role,
      action: "user.update",
      entityType: "user",
      entityId: targetUserId,
      beforeJson: { status: targetUser.status },
      afterJson: {
        status: "deactivated",
        reassignedToUserId: newOwner?.id ?? null,
      },
    });
  }

  return {
    reassignedFamilies: result.reassignedFamilies,
    reassignedApplications: result.reassignedApplications,
    reassignedTasks: result.reassignedTasks,
  };
}
