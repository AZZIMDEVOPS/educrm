import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  applications,
  auditLogs,
  children,
  dataRequests,
  families,
  familyMerges,
  guardians,
  users,
} from "@/db/schema";
import {
  DATA_REQUEST_DUE_DAYS,
  type DataRequestStatus,
  type DataRequestType,
  dataRequestType,
  isOpenRequest,
  type ReceivedVia,
} from "@/lib/data-requests";
import { normaliseKenyanPhone } from "@/lib/format";
import { hasCapability } from "@/server/auth/rbac";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import { ForbiddenError, NotFoundError } from "./family-service";
import { getNairobiParts } from "./working-time";

/** A message that is safe and useful to show to the person handling the request. */
export class DataRequestError extends Error {}

const DAY_MS = 24 * 60 * 60 * 1000;
const LIST_LIMIT = 200;
const OPEN_STATUSES: DataRequestStatus[] = ["open", "in_progress"];

function assertCanView(actor: SessionUser) {
  if (!hasCapability(actor.role, "dpa.view")) {
    throw new ForbiddenError("You do not have permission to see data requests.");
  }
}

export function assertCanManageDataRequests(actor: SessionUser) {
  if (!hasCapability(actor.role, "dpa.manage")) {
    throw new ForbiddenError("Only a Super Admin can handle data requests.");
  }
}

/** Whole Nairobi calendar days from today to the due date. Negative when overdue. */
function daysLeft(dueAt: Date, now = new Date()): number {
  const day = (d: Date) => Date.parse(`${getNairobiParts(d).ymd}T00:00:00Z`);
  return Math.round((day(dueAt) - day(now)) / DAY_MS);
}

/** The deadline is the end of the seventh day after the request arrived. */
export function dataRequestDates(receivedOn: string, now = new Date()) {
  const midnight = new Date(`${receivedOn}T00:00:00+03:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(receivedOn) || Number.isNaN(midnight.getTime())) {
    throw new DataRequestError("Choose the date the request arrived.");
  }
  if (getNairobiParts(midnight).ymd !== receivedOn) {
    throw new DataRequestError("Choose the date the request arrived.");
  }
  if (midnight > now) throw new DataRequestError("The request cannot have arrived in the future.");
  if (now.getTime() - midnight.getTime() > 366 * DAY_MS) {
    throw new DataRequestError("That date is more than a year ago. Check the year.");
  }
  return {
    receivedAt: getNairobiParts(now).ymd === receivedOn ? now : midnight,
    dueAt: new Date(midnight.getTime() + (DATA_REQUEST_DUE_DAYS + 1) * DAY_MS - 1000),
  };
}

/** Follows merges to the record that is in use now. Null when the family no longer exists. */
async function currentFamily(familyId: string | null) {
  let id = familyId;
  for (let hops = 0; id && hops < 10; hops++) {
    const [family] = await db
      .select({ id: families.id, displayName: families.displayName, status: families.status })
      .from(families)
      .where(eq(families.id, id))
      .limit(1);
    if (!family) return null;
    if (family.status !== "merged") return family;
    const [merge] = await db
      .select({ into: familyMerges.survivingFamilyId })
      .from(familyMerges)
      .where(and(eq(familyMerges.mergedFamilyId, id), isNull(familyMerges.reversedAt)))
      .orderBy(desc(familyMerges.mergedAt))
      .limit(1);
    id = merge?.into ?? null;
  }
  return null;
}

/** The family and every record that was merged into it, because sent emails stay on the old one. */
export async function familyIdsWithMerged(familyId: string): Promise<string[]> {
  const ids = new Set([familyId]);
  let next = [familyId];
  while (next.length > 0) {
    const rows = await db
      .select({ id: familyMerges.mergedFamilyId })
      .from(familyMerges)
      .where(and(inArray(familyMerges.survivingFamilyId, next), isNull(familyMerges.reversedAt)));
    next = rows.map((r) => r.id).filter((id) => !ids.has(id));
    next.forEach((id) => ids.add(id));
  }
  return [...ids];
}

export interface DataRequestRow {
  id: string;
  type: DataRequestType;
  status: DataRequestStatus;
  requesterName: string;
  receivedAt: string;
  dueAt: string;
  daysLeft: number;
  ownerName: string | null;
  completedAt: string | null;
}

const rowColumns = {
  id: dataRequests.id,
  type: dataRequests.type,
  status: dataRequests.status,
  requesterName: dataRequests.requesterName,
  receivedAt: dataRequests.receivedAt,
  dueAt: dataRequests.dueAt,
  ownerName: users.name,
  completedAt: dataRequests.completedAt,
};

function toRow(r: {
  [K in keyof typeof rowColumns]: (typeof rowColumns)[K]["_"]["data"] | null;
}): DataRequestRow {
  return {
    id: r.id!,
    type: r.type!,
    status: r.status!,
    requesterName: r.requesterName!,
    receivedAt: r.receivedAt!.toISOString(),
    dueAt: r.dueAt!.toISOString(),
    daysLeft: daysLeft(r.dueAt!),
    ownerName: r.ownerName,
    completedAt: r.completedAt?.toISOString() ?? null,
  };
}

export async function listDataRequests(show: "open" | "closed", actor: SessionUser) {
  assertCanView(actor);
  const [rows, totals] = await Promise.all([
    db
      .select(rowColumns)
      .from(dataRequests)
      .leftJoin(users, eq(users.id, dataRequests.ownerId))
      .where(
        inArray(dataRequests.status, show === "open" ? OPEN_STATUSES : ["completed", "rejected"])
      )
      .orderBy(show === "open" ? asc(dataRequests.dueAt) : desc(dataRequests.completedAt))
      .limit(LIST_LIMIT),
    db
      .select({ status: dataRequests.status, n: count() })
      .from(dataRequests)
      .groupBy(dataRequests.status),
  ]);
  const total = (open: boolean) =>
    totals.filter((t) => isOpenRequest(t.status) === open).reduce((sum, t) => sum + t.n, 0);
  return { rows: rows.map(toRow), openCount: total(true), closedCount: total(false) };
}

/** Requests about one family, for the card on its record. Null for roles that may not see them. */
export async function listFamilyDataRequests(
  familyId: string,
  actor: Pick<SessionUser, "role">
): Promise<{ rows: DataRequestRow[]; canRecord: boolean } | null> {
  if (!hasCapability(actor.role, "dpa.view")) return null;
  const rows = await db
    .select(rowColumns)
    .from(dataRequests)
    .leftJoin(users, eq(users.id, dataRequests.ownerId))
    .where(inArray(dataRequests.familyId, await familyIdsWithMerged(familyId)))
    .orderBy(desc(dataRequests.receivedAt))
    .limit(10);
  return { rows: rows.map(toRow), canRecord: hasCapability(actor.role, "dpa.manage") };
}

export interface RequestFamilyOption {
  familyId: string;
  displayName: string;
  children: string[];
  guardians: Array<{ id: string; name: string; phone: string | null; email: string | null }>;
}

async function familyOptions(familyIds: string[]): Promise<RequestFamilyOption[]> {
  if (familyIds.length === 0) return [];
  const [fams, guards, kids] = await Promise.all([
    db
      .select({ id: families.id, displayName: families.displayName })
      .from(families)
      .where(inArray(families.id, familyIds))
      .orderBy(asc(families.displayName)),
    db
      .select()
      .from(guardians)
      .where(and(inArray(guardians.familyId, familyIds), isNull(guardians.mergedIntoGuardianId)))
      .orderBy(asc(guardians.createdAt)),
    db
      .select({ familyId: children.familyId, name: children.name })
      .from(children)
      .where(and(inArray(children.familyId, familyIds), isNull(children.mergedIntoChildId)))
      .orderBy(asc(children.createdAt)),
  ]);
  return fams.map((f) => ({
    familyId: f.id,
    displayName: f.displayName,
    children: kids.filter((k) => k.familyId === f.id).map((k) => k.name),
    guardians: guards
      .filter((g) => g.familyId === f.id)
      .map((g) => ({ id: g.id, name: g.name, phone: g.phonePrimary, email: g.email })),
  }));
}

/** Unlike the Families list, this also finds imported parents who have never enquired. */
export async function searchRequestFamilies(q: string, actor: SessionUser) {
  assertCanManageDataRequests(actor);
  const text = q.trim().slice(0, 120);
  if (text.length < 2) return [];
  const like = `%${text.replace(/[\\%_]/g, "\\$&")}%`;
  const phone = normaliseKenyanPhone(text);
  const matches = await db
    .select({ id: families.id })
    .from(families)
    .where(
      and(
        eq(families.status, "active"),
        or(
          ilike(families.displayName, like),
          sql`EXISTS (SELECT 1 FROM ${guardians} WHERE ${guardians.familyId} = ${families.id} AND (
            ${guardians.name} ILIKE ${like} OR ${guardians.email} ILIKE ${like}
            OR ${guardians.phonePrimary} = ${phone} OR ${guardians.phoneSecondary} = ${phone}))`,
          sql`EXISTS (SELECT 1 FROM ${children} WHERE ${children.familyId} = ${families.id}
            AND ${children.name} ILIKE ${like})`,
          sql`EXISTS (SELECT 1 FROM ${applications} WHERE ${applications.familyId} = ${families.id}
            AND ${applications.reference} ILIKE ${like})`
        )
      )
    )
    .orderBy(desc(families.updatedAt))
    .limit(8);
  return familyOptions(matches.map((m) => m.id));
}

export async function getRequestFamily(familyId: string, actor: SessionUser) {
  assertCanManageDataRequests(actor);
  const family = await currentFamily(familyId);
  return family ? ((await familyOptions([family.id]))[0] ?? null) : null;
}

async function checkLink(familyId: string | null, guardianId: string | null) {
  if (!familyId) return { familyId: null, guardianId: null };
  const [family] = await db
    .select({ id: families.id })
    .from(families)
    .where(and(eq(families.id, familyId), eq(families.status, "active")))
    .limit(1);
  if (!family) throw new DataRequestError("That family could not be found.");
  if (guardianId) {
    const [guardian] = await db
      .select({ id: guardians.id })
      .from(guardians)
      .where(and(eq(guardians.id, guardianId), eq(guardians.familyId, familyId)))
      .limit(1);
    if (!guardian) throw new DataRequestError("That parent is not on the chosen family.");
  }
  return { familyId, guardianId };
}

async function audit(actor: SessionUser, action: string, id: string, afterJson?: unknown) {
  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: `data_request.${action}`,
    entityType: "data_request",
    entityId: id,
    afterJson,
  });
}

export async function createDataRequest(
  input: {
    type: DataRequestType;
    requesterName: string;
    requesterContact: string;
    receivedVia: ReceivedVia;
    receivedOn: string;
    details?: string;
    familyId?: string | null;
    guardianId?: string | null;
  },
  actor: SessionUser
): Promise<{ id: string }> {
  assertCanManageDataRequests(actor);
  const link = await checkLink(input.familyId ?? null, input.guardianId ?? null);
  const [row] = await db
    .insert(dataRequests)
    .values({
      ...link,
      ...dataRequestDates(input.receivedOn),
      type: input.type,
      requesterName: input.requesterName.trim(),
      requesterContact: input.requesterContact.trim(),
      receivedVia: input.receivedVia,
      details: input.details?.trim() || null,
      ownerId: actor.id,
      createdBy: actor.id,
    })
    .returning({ id: dataRequests.id });
  await audit(actor, "create", row.id, { type: input.type, familyId: link.familyId });
  return row;
}

async function loadRequest(id: string) {
  const [request] = await db.select().from(dataRequests).where(eq(dataRequests.id, id)).limit(1);
  if (!request) throw new NotFoundError("Data request not found.");
  return request;
}

export type DataRequestAction =
  | { action: "confirm_identity"; note: string }
  | { action: "link_family"; familyId: string; guardianId?: string | null }
  | { action: "assign"; ownerId: string }
  | { action: "close"; status: "completed" | "rejected"; outcome: string }
  | { action: "reopen" };

export async function updateDataRequest(id: string, input: DataRequestAction, actor: SessionUser) {
  assertCanManageDataRequests(actor);
  const request = await loadRequest(id);
  const now = new Date();
  const isOpen = isOpenRequest(request.status);
  let changes: Partial<typeof dataRequests.$inferInsert>;
  let logged: Record<string, unknown> = {};

  if (input.action === "reopen") {
    if (isOpen) throw new DataRequestError("This request is already open.");
    changes = { status: "in_progress", completedAt: null, closedBy: null };
    logged = { previousStatus: request.status, previousOutcome: request.outcome };
  } else {
    if (!isOpen) throw new DataRequestError("This request is closed. Reopen it to make changes.");
    switch (input.action) {
      case "confirm_identity":
        changes = {
          status: "in_progress",
          identityCheckedAt: now,
          identityCheckedBy: actor.id,
          identityNote: input.note.trim(),
        };
        logged = { note: input.note.trim() };
        break;
      case "link_family": {
        const link = await checkLink(input.familyId, input.guardianId ?? null);
        // Being the parent of one family says nothing about another one.
        changes = { ...link, identityCheckedAt: null, identityCheckedBy: null, identityNote: null };
        logged = { from: request.familyId, to: link.familyId };
        break;
      }
      case "assign": {
        const owner = (await listDataRequestOwners()).find((o) => o.id === input.ownerId);
        if (!owner) throw new DataRequestError("Choose an active Super Admin.");
        changes = { ownerId: owner.id };
        logged = { ownerName: owner.name };
        break;
      }
      case "close":
        if (
          input.status === "completed" &&
          dataRequestType(request.type).needsIdentityCheck &&
          !request.identityCheckedAt
        ) {
          throw new DataRequestError("Record how you checked who is asking before you complete it.");
        }
        changes = {
          status: input.status,
          outcome: input.outcome.trim(),
          completedAt: now,
          closedBy: actor.id,
        };
        logged = { status: input.status, outcome: input.outcome.trim() };
        break;
    }
  }

  // The status check stops two people from acting on different versions of the request.
  const updated = await db
    .update(dataRequests)
    .set({ ...changes, updatedAt: now })
    .where(and(eq(dataRequests.id, id), eq(dataRequests.status, request.status)))
    .returning({ id: dataRequests.id });
  if (updated.length === 0) {
    throw new DataRequestError("Someone else has just changed this request. Reload the page.");
  }
  await audit(actor, input.action, id, logged);
}

export async function listDataRequestOwners() {
  return db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.role, "super_admin"), eq(users.status, "active")))
    .orderBy(asc(users.name));
}

const HISTORY_LABELS: Record<string, string> = {
  "data_request.create": "Request recorded",
  "data_request.confirm_identity": "Identity checked",
  "data_request.link_family": "Family chosen",
  "data_request.assign": "Handed over",
  "data_request.close": "Request closed",
  "data_request.reopen": "Request reopened",
  "family.data_export": "Family data downloaded",
};

export async function getDataRequest(id: string, actor: SessionUser) {
  assertCanView(actor);
  const request = await loadRequest(id);
  await audit(actor, "read", id);

  const [family, staff, history, owners] = await Promise.all([
    currentFamily(request.familyId),
    db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(
        inArray(
          users.id,
          [request.ownerId, request.identityCheckedBy, request.closedBy, request.createdBy].filter(
            (x): x is string => Boolean(x)
          )
        )
      ),
    db
      .select({
        id: auditLogs.id,
        action: auditLogs.action,
        after: auditLogs.afterJson,
        at: auditLogs.createdAt,
        by: users.name,
      })
      .from(auditLogs)
      .leftJoin(users, eq(users.id, auditLogs.userId))
      .where(
        and(
          inArray(auditLogs.action, Object.keys(HISTORY_LABELS)),
          or(
            and(eq(auditLogs.entityType, "data_request"), eq(auditLogs.entityId, id)),
            sql`${auditLogs.afterJson} ->> 'requestId' = ${id}`
          )
        )
      )
      .orderBy(asc(auditLogs.createdAt)),
    listDataRequestOwners(),
  ]);
  const nameOf = (userId: string | null) => staff.find((s) => s.id === userId)?.name ?? null;
  const familyDetails = family ? (await familyOptions([family.id]))[0] : null;

  return {
    id: request.id,
    type: request.type,
    status: request.status,
    requesterName: request.requesterName,
    requesterContact: request.requesterContact,
    receivedVia: request.receivedVia,
    details: request.details,
    receivedAt: request.receivedAt.toISOString(),
    dueAt: request.dueAt.toISOString(),
    daysLeft: daysLeft(request.dueAt),
    ownerId: request.ownerId,
    ownerName: nameOf(request.ownerId),
    identityCheckedAt: request.identityCheckedAt?.toISOString() ?? null,
    identityCheckedBy: nameOf(request.identityCheckedBy),
    identityNote: request.identityNote,
    outcome: request.outcome,
    completedAt: request.completedAt?.toISOString() ?? null,
    closedBy: nameOf(request.closedBy),
    family: familyDetails,
    guardianId: request.guardianId,
    owners,
    canManage: hasCapability(actor.role, "dpa.manage"),
    history: history.map((h) => {
      const after = (h.after ?? {}) as Record<string, string | undefined>;
      return {
        id: h.id,
        label: HISTORY_LABELS[h.action],
        detail: after.format?.toUpperCase() ?? after.note ?? after.ownerName ?? after.outcome ?? null,
        at: h.at.toISOString(),
        by: h.by ?? "A former member of staff",
      };
    }),
  };
}

export type DataRequestDetail = Awaited<ReturnType<typeof getDataRequest>>;

/** The family to export, once everything that must happen first has happened. */
export async function assertExportAllowed(id: string, actor: SessionUser) {
  assertCanManageDataRequests(actor);
  const request = await loadRequest(id);
  if (!dataRequestType(request.type).includesExport) {
    throw new DataRequestError("This kind of request does not include a copy of the data.");
  }
  if (!isOpenRequest(request.status)) {
    throw new DataRequestError("This request is closed. Reopen it to download the data again.");
  }
  if (!request.identityCheckedAt) {
    throw new DataRequestError("Record how you checked who is asking before downloading.");
  }
  const family = await currentFamily(request.familyId);
  if (!family) throw new DataRequestError("Choose the family this request is about first.");
  return { request, familyId: family.id };
}
