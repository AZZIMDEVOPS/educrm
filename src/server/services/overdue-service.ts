import { and, asc, eq, inArray, isNull, lt, ne, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { applications, children, families, guardians, tasks, users } from "@/db/schema";

type DbOrTx = Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db;

export interface OverdueScope {
  /** Filter by intakeId: UUID, "not_chosen" (NULL), or omitted/"all" for all intakes */
  intakeId?: string;
  /** Filter by sectionId: UUID, or omitted/"all" for all sections */
  sectionId?: string;
  /** Filter by task ownerId: UUID, "unassigned", or omitted/"all" for whole team */
  ownerId?: string;
  /** Reference time (defaults to now) */
  now?: Date;
}

/**
 * Shared SQL predicate for overdue open follow-up tasks.
 * Used by BOTH `my-day-service.ts` and `dashboard-service.ts` so overdue counts
 * always match identically across My day and Dashboard.
 */
export function buildOverdueTaskConditions(scope: OverdueScope = {}): SQL[] {
  const now = scope.now ?? new Date();
  const conds: SQL[] = [
    eq(tasks.status, "open"),
    eq(families.status, "active"),
    ne(applications.stage, "closed_duplicate"),
    lt(tasks.dueAt, now),
  ];

  if (scope.intakeId && scope.intakeId !== "all") {
    if (scope.intakeId === "not_chosen") {
      conds.push(isNull(applications.intakeId));
    } else {
      conds.push(eq(applications.intakeId, scope.intakeId));
    }
  }

  if (scope.sectionId && scope.sectionId !== "all") {
    conds.push(eq(applications.sectionId, scope.sectionId));
  }

  if (scope.ownerId && scope.ownerId !== "all") {
    if (scope.ownerId === "unassigned") {
      conds.push(isNull(applications.ownerId));
    } else {
      conds.push(eq(tasks.ownerId, scope.ownerId));
    }
  }

  return conds;
}

/**
 * Returns total overdue follow-up tasks and per-owner breakdown using the single shared rule.
 */
export async function getOverdueFollowUpCounts(
  scope: OverdueScope = {},
  tx: DbOrTx = db
): Promise<{
  total: number;
  byOwner: Map<string, number>;
}> {
  const conds = buildOverdueTaskConditions(scope);
  const rows = await tx
    .select({
      ownerId: tasks.ownerId,
      cnt: sql<number>`count(*)::int`,
    })
    .from(tasks)
    .innerJoin(applications, eq(applications.id, tasks.applicationId))
    .innerJoin(families, eq(families.id, tasks.familyId))
    .where(and(...conds))
    .groupBy(tasks.ownerId);

  let total = 0;
  const byOwner = new Map<string, number>();
  for (const r of rows) {
    const c = Number(r.cnt ?? 0);
    total += c;
    if (r.ownerId) {
      byOwner.set(r.ownerId, (byOwner.get(r.ownerId) ?? 0) + c);
    }
  }

  return { total, byOwner };
}

export interface OverdueFollowUpTaskRow {
  taskId: string;
  title: string;
  dueAt: string;
  familyId: string;
  applicationId: string;
  reference: string;
  childName: string;
  guardianName: string;
  ownerName: string;
}

/**
 * Lists the exact overdue open follow-up tasks (oldest first) for the Dashboard overdue drill-down.
 */
export async function listOverdueFollowUpTasks(
  scope: OverdueScope = {},
  tx: DbOrTx = db
): Promise<{ tasks: OverdueFollowUpTaskRow[]; childCount: number }> {
  const conds = buildOverdueTaskConditions(scope);
  const rows = await tx
    .select({
      taskId: tasks.id,
      title: tasks.title,
      dueAt: tasks.dueAt,
      familyId: tasks.familyId,
      applicationId: tasks.applicationId,
      reference: applications.reference,
      childName: children.name,
      familyDisplayName: families.displayName,
      familyPrimaryGuardianId: families.primaryGuardianId,
      ownerName: users.name,
    })
    .from(tasks)
    .innerJoin(applications, eq(applications.id, tasks.applicationId))
    .innerJoin(families, eq(families.id, tasks.familyId))
    .innerJoin(children, eq(children.id, applications.childId))
    .leftJoin(users, eq(users.id, tasks.ownerId))
    .where(and(...conds))
    .orderBy(asc(tasks.dueAt))
    .limit(200);

  const famIds = Array.from(new Set(rows.map((r) => r.familyId)));
  const guardMap = new Map<string, string>();
  if (famIds.length > 0) {
    const gRows = await tx
      .select({ id: guardians.id, familyId: guardians.familyId, name: guardians.name })
      .from(guardians)
      .where(and(inArray(guardians.familyId, famIds), isNull(guardians.mergedIntoGuardianId)));
    const primaryIds = new Set(
      rows.map((r) => r.familyPrimaryGuardianId).filter(Boolean) as string[]
    );
    for (const g of gRows) {
      if (!guardMap.has(g.familyId) || primaryIds.has(g.id)) {
        guardMap.set(g.familyId, g.name);
      }
    }
  }

  const distinctApps = new Set(rows.map((r) => r.applicationId));
  return {
    tasks: rows.map((r) => ({
      taskId: r.taskId,
      title: r.title,
      dueAt: r.dueAt.toISOString(),
      familyId: r.familyId,
      applicationId: r.applicationId,
      reference: r.reference,
      childName: r.childName,
      guardianName: guardMap.get(r.familyId) ?? r.familyDisplayName,
      ownerName: r.ownerName ?? "Unassigned",
    })),
    childCount: distinctApps.size,
  };
}
