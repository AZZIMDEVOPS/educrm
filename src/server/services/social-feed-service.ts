import crypto from "node:crypto";
import { Client } from "pg";
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applications,
  channelSlaTargets,
  children,
  documents,
  documentTypes,
  emailOptOuts,
  families,
  grades,
  guardians,
  inAppAlerts,
  intakes,
  sections,
  socialConnections,
  socialItems,
  stageChanges,
  tasks,
  touches,
  users,
} from "@/db/schema";
import { normaliseKenyanPhone } from "@/lib/format";
import {
  isSocialPlatform,
  SOCIAL_PLATFORM_LABELS,
  type SocialDetected,
  type SocialKind,
  type SocialPlatform,
  type SocialRules,
  socialSourceLabel,
  type SocialStatus,
} from "@/lib/social";
import { evaluateSocialItem, type GradeOption } from "@/lib/social-evaluation";
import {
  type FetchLike,
  getSocialParts,
  type SocialRawItem,
} from "@/server/adapters/social-providers";
import type { SessionUser } from "@/server/auth/session";
import { resolveOwnerForEnquiry } from "./assign-service";
import { logAudit } from "./audit-service";
import {
  ensureApplicationHasNextStep,
  recordHumanActivityAndMaybeStopClock,
} from "./clock-and-jobs-service";
import { findPossibleMatches } from "./dedup-service";
import { evaluateFamilyAccess, ForbiddenError, NotFoundError } from "./family-service";
import { DuplicateMatchError } from "./inbound-email-service";
import { generateApplicationReference } from "./reference-service";
import { stopFamilySequences } from "./sequence-service";
import {
  getSocialRules,
  listSocialConnections,
  loadSocialCredentials,
  type SocialConnectionRow,
} from "./social-connection-service";
import { computeChannelResponseDue, loadWorkingCalendarFromDb } from "./working-time";

/**
 * Social media feed. Every comment, private message and lead form from the school's pages is
 * evaluated first. Clear leads go into the pipeline at "New" with an owner, a response clock and
 * a task; unclear ones wait for a person; the rest are kept out and their text is deleted after
 * 30 days. Nothing is ever posted or sent to a parent from here.
 */

type SocialItemRow = typeof socialItems.$inferSelect;
type FamilyRow = typeof families.$inferSelect;
type GuardianRow = typeof guardians.$inferSelect;

const SOCIAL_LOCK_KEY = 61003;
const MAX_NEW_LEADS_PER_RUN = 50;
/** How far back the first read of a newly connected page goes */
const FIRST_READ_DAYS = 7;
/** Each read overlaps the last one, for items that show up late. Repeats are ignored. */
const READ_OVERLAP_MS = 60 * 60_000;
const PURGE_DAYS = 30;
/** People split one question over several messages, so recent ones are read together */
const MESSAGE_CONTEXT_MS = 48 * 60 * 60_000;
const FAILURES_BEFORE_ALERT = 3;
const CLOSED_STAGES = new Set(["lost", "enrolled", "closed_duplicate"]);

const platformLabel = (platform: string) =>
  SOCIAL_PLATFORM_LABELS[platform as SocialPlatform] ?? platform;
const sourceLabel = (item: Pick<SocialItemRow, "platform" | "kind">) =>
  socialSourceLabel(item.platform as SocialPlatform, item.kind as SocialKind);
const authorLabel = (item: Pick<SocialItemRow, "platform" | "authorName">) =>
  item.authorName?.trim() || `${platformLabel(item.platform)} user`;

function assertCanSort(actor: SessionUser) {
  if (actor.role !== "super_admin" && actor.role !== "head_of_admissions") {
    throw new ForbiddenError("Only Super Admin and Head of Admissions can open the social feed.");
  }
}

/** Links are shown to staff, so only ordinary web addresses are kept. */
function safeLink(raw: string | null | undefined): string | null {
  if (!raw?.trim()) return null;
  try {
    const url = new URL(raw.trim());
    return url.protocol === "https:" ? url.href.slice(0, 1000) : null;
  } catch {
    return null;
  }
}

async function loadGradeOptions(): Promise<GradeOption[]> {
  return db
    .select({ id: grades.id, name: grades.name })
    .from(grades)
    .innerJoin(sections, eq(sections.id, grades.sectionId))
    .where(eq(grades.isActive, true));
}

async function findHeadOfAdmissionsId(): Promise<string | null> {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(eq(users.status, "active"), inArray(users.role, ["head_of_admissions", "super_admin"]))
    )
    .orderBy(sql`${users.role} = 'head_of_admissions' DESC`)
    .limit(1);
  return row?.id ?? null;
}

/**
 * The response clock runs from when the parent wrote. Items from before the page was connected
 * could not have been answered here, so theirs runs from the connection.
 */
async function clockStartFor(item: SocialItemRow): Promise<Date> {
  let start = item.occurredAt.getTime();
  if (!item.enteredBy) {
    const [conn] = await db
      .select({ connectedAt: socialConnections.connectedAt })
      .from(socialConnections)
      .where(eq(socialConnections.platform, item.platform))
      .limit(1);
    if (conn?.connectedAt) start = Math.max(start, conn.connectedAt.getTime());
  }
  return new Date(Math.min(start, Date.now()));
}

async function responseDueAt(start: Date): Promise<Date> {
  const [cal, [sla]] = await Promise.all([
    loadWorkingCalendarFromDb(db),
    db
      .select({ minutes: channelSlaTargets.targetWorkingMinutes })
      .from(channelSlaTargets)
      .where(eq(channelSlaTargets.channel, "social_media"))
      .limit(1),
  ]);
  return computeChannelResponseDue(start, "social_media", sla?.minutes ?? 240, cal);
}

/** Earlier messages from the same person that are not on a family yet, oldest first. */
async function earlierMessages(item: {
  platform: string;
  kind: string;
  authorExternalId: string | null;
  occurredAt: Date;
  id?: string;
}): Promise<SocialItemRow[]> {
  if (item.kind !== "message" || !item.authorExternalId) return [];
  return db
    .select()
    .from(socialItems)
    .where(
      and(
        eq(socialItems.platform, item.platform),
        eq(socialItems.kind, "message"),
        eq(socialItems.authorExternalId, item.authorExternalId),
        isNull(socialItems.familyId),
        inArray(socialItems.status, ["needs_review", "not_lead"]),
        isNotNull(socialItems.bodyText),
        gt(socialItems.occurredAt, new Date(item.occurredAt.getTime() - MESSAGE_CONTEXT_MS)),
        lt(socialItems.occurredAt, item.occurredAt),
        ...(item.id ? [ne(socialItems.id, item.id)] : [])
      )
    )
    .orderBy(asc(socialItems.occurredAt))
    .limit(10);
}

/** The active family this same account already belongs to, if it has written before. */
async function findKnownFamilyId(
  platform: string,
  authorExternalId: string | null
): Promise<string | null> {
  if (!authorExternalId) return null;
  const [row] = await db
    .select({ familyId: socialItems.familyId })
    .from(socialItems)
    .innerJoin(families, eq(families.id, socialItems.familyId))
    .where(
      and(
        eq(socialItems.platform, platform),
        eq(socialItems.authorExternalId, authorExternalId),
        eq(families.status, "active")
      )
    )
    .orderBy(desc(socialItems.occurredAt))
    .limit(1);
  return row?.familyId ?? null;
}

/** Families already on record under this account name on the same platform. */
async function findFamiliesByAuthorName(platform: string, name: string | null): Promise<string[]> {
  if (!name?.trim()) return [];
  const rows = await db
    .selectDistinct({ familyId: socialItems.familyId })
    .from(socialItems)
    .innerJoin(families, eq(families.id, socialItems.familyId))
    .where(
      and(
        eq(socialItems.platform, platform),
        sql`lower(${socialItems.authorName}) = ${name.trim().toLowerCase()}`,
        eq(families.status, "active")
      )
    )
    .limit(5);
  return rows.map((r) => r.familyId).filter((id): id is string => Boolean(id));
}

interface LeadDetails {
  parentName?: string | null;
  phone?: string | null;
  email?: string | null;
  childName?: string | null;
  gradeId?: string | null;
}

/** Creates the family, child and application for an item and marks it as in the pipeline. */
async function createLead(params: {
  item: SocialItemRow;
  details: LeadDetails;
  sortedBy?: SessionUser | null;
  possibleDuplicateFamilyId?: string | null;
  /** A family with no application yet, such as an imported current parent */
  existing?: { family: FamilyRow; guardian: GuardianRow };
}): Promise<SocialItemRow> {
  const { item, details, sortedBy, existing } = params;
  const now = new Date();
  const label = sourceLabel(item);
  const platform = platformLabel(item.platform);
  const name = existing?.guardian.name ?? (details.parentName?.trim() || authorLabel(item));
  const phone = existing ? existing.guardian.phonePrimary : (details.phone ?? null);
  const email = existing ? existing.guardian.email : (details.email ?? null);

  const [clockStart, earlier, resolvedOwner, [grade], [intake], [optOut], docTypes] =
    await Promise.all([
      clockStartFor(item),
      earlierMessages(item),
      resolveOwnerForEnquiry({
        existingFamilyId: existing?.family.id,
        gradeId: details.gradeId ?? null,
      }),
      details.gradeId
        ? db
            .select({ id: grades.id, sectionId: grades.sectionId })
            .from(grades)
            .where(eq(grades.id, details.gradeId))
            .limit(1)
        : Promise.resolve([]),
      db
        .select({ id: intakes.id, year: intakes.year })
        .from(intakes)
        .where(eq(intakes.isDefault, true))
        .limit(1),
      email
        ? db.select().from(emailOptOuts).where(eq(emailOptOuts.emailNormalised, email)).limit(1)
        : Promise.resolve([]),
      db
        .select({ id: documentTypes.id })
        .from(documentTypes)
        .where(eq(documentTypes.isActive, true)),
    ]);
  const ownerId = resolvedOwner?.userId ?? (await findHeadOfAdmissionsId());
  const dueAt = await responseDueAt(clockStart);
  const body = [...earlier, item]
    .map((i) => i.bodyText?.trim())
    .filter(Boolean)
    .join("\n");

  const saved = await db.transaction(async (tx) => {
    // Two people sorting the same item must not make two leads
    const [locked] = await tx
      .select({ status: socialItems.status })
      .from(socialItems)
      .where(eq(socialItems.id, item.id))
      .for("update");
    if (!locked || locked.status === "in_pipeline") {
      throw new Error("This is already in the pipeline.");
    }

    const reference = await generateApplicationReference(tx, intake?.year ?? now.getFullYear());
    let familyId = existing?.family.id;
    if (!familyId) {
      const surname = name.split(/\s+/).pop() || name;
      const [fam] = await tx
        .insert(families)
        .values({ displayName: `${surname} family`, ownerId, createdBy: sortedBy?.id ?? null })
        .returning({ id: families.id });
      familyId = fam.id;
      const [guardian] = await tx
        .insert(guardians)
        .values({
          familyId,
          name,
          phonePrimary: phone,
          email,
          preferredChannel: phone ? "telephone" : email ? "email" : "social_media",
          // They wrote to us, which allows a reply. It is not a ticked consent.
          contactBasis: "contacted_by_social_media",
          contactBasisAt: item.occurredAt,
          ...(optOut ? { optedOutAll: true, optedOutAt: optOut.optedOutAt } : {}),
        })
        .returning({ id: guardians.id });
      await tx
        .update(families)
        .set({ primaryGuardianId: guardian.id })
        .where(eq(families.id, familyId));
    }

    const [child] = await tx
      .insert(children)
      .values({ familyId, name: details.childName?.trim() || "Child (to confirm)" })
      .returning({ id: children.id });
    const [app] = await tx
      .insert(applications)
      .values({
        reference,
        familyId,
        childId: child.id,
        sectionId: grade?.sectionId ?? null,
        gradeId: grade?.id ?? null,
        intakeId: intake?.id ?? null,
        stage: "new",
        ownerId,
        firstChannel: "social_media",
        firstSourceLabel: label,
        possibleDuplicateFamilyId: params.possibleDuplicateFamilyId ?? null,
        firstResponseDueAt: dueAt,
        lastActivityAt: clockStart,
        createdBy: sortedBy?.id ?? null,
        createdAt: clockStart,
      })
      .returning({ id: applications.id });
    if (docTypes.length > 0) {
      await tx.insert(documents).values(
        docTypes.map((d) => ({
          applicationId: app.id,
          documentTypeId: d.id,
          status: "missing" as const,
        }))
      );
    }
    await tx.insert(touches).values({
      applicationId: app.id,
      channel: "social_media",
      sourceLabel: label,
      isFirstTouch: true,
      referrerUrl: item.permalink,
      createdAt: item.occurredAt,
    });
    await tx.insert(stageChanges).values({
      applicationId: app.id,
      fromStage: null,
      toStage: "new",
      changedBy: sortedBy?.id ?? null,
      reason: `Enquiry captured via ${label}`,
    });
    const [activity] = await tx
      .insert(activities)
      .values({
        familyId,
        applicationId: app.id,
        type: "hand_logged_message",
        direction: "inbound",
        summary: `${label} from ${authorLabel(item)}`,
        body: body || null,
        metadata: { socialItemId: item.id, platform: item.platform, permalink: item.permalink },
        createdBy: item.enteredBy,
        createdAt: item.occurredAt,
      })
      .returning({ id: activities.id });
    if (ownerId) {
      await tx.insert(tasks).values({
        familyId,
        applicationId: app.id,
        type: phone ? "call" : email ? "email" : "other",
        title: (phone
          ? `Call ${name} about their ${label}`
          : `Reply to ${name} on ${platform} (ask for a phone number)`
        ).slice(0, 200),
        dueAt,
        ownerId,
        taskKind: "social_reply",
        templateKey: `social_reply:${item.id}`,
      });
    }

    const linked = {
      status: "in_pipeline",
      familyId,
      applicationId: app.id,
      activityId: activity.id,
      candidateFamilyIds: [],
      reviewNote: null,
      sortedBy: sortedBy?.id ?? null,
      sortedAt: sortedBy ? now : null,
      updatedAt: now,
    };
    if (earlier.length > 0) {
      await tx
        .update(socialItems)
        .set(linked)
        .where(inArray(socialItems.id, earlier.map((e) => e.id)));
    }
    const [row] = await tx
      .update(socialItems)
      .set(linked)
      .where(eq(socialItems.id, item.id))
      .returning();
    return { row, reference };
  });

  await logAudit({
    userId: sortedBy?.id,
    userEmail: sortedBy?.email,
    userRole: sortedBy?.role,
    action: "social.lead_created",
    entityType: "application",
    entityId: saved.row.applicationId,
    afterJson: {
      familyId: saved.row.familyId,
      reference: saved.reference,
      socialItemId: item.id,
      source: label,
      score: item.score,
    },
  });
  return saved.row;
}

/** Puts an item on a family's history, with a task to answer it. Closed applications stay closed. */
async function addToFamily(
  item: SocialItemRow,
  familyId: string,
  sortedBy: SessionUser | null
): Promise<SocialItemRow> {
  const [family] = await db
    .select()
    .from(families)
    .where(and(eq(families.id, familyId), eq(families.status, "active")))
    .limit(1);
  if (!family) throw new NotFoundError("The selected family could not be found.");

  const [guardianRows, appRows] = await Promise.all([
    db
      .select()
      .from(guardians)
      .where(and(eq(guardians.familyId, familyId), isNull(guardians.mergedIntoGuardianId))),
    db
      .select({
        id: applications.id,
        stage: applications.stage,
        ownerId: applications.ownerId,
        childName: children.name,
      })
      .from(applications)
      .innerJoin(children, eq(children.id, applications.childId))
      .where(and(eq(applications.familyId, familyId), ne(applications.stage, "closed_duplicate")))
      .orderBy(desc(applications.createdAt)),
  ]);
  const guardian =
    guardianRows.find((g) => g.id === family.primaryGuardianId) ?? guardianRows[0] ?? null;
  if (appRows.length === 0) {
    if (!guardian) throw new Error("This family has no parent on record yet. Add one first.");
    return createLead({
      item,
      details: { gradeId: item.detected.gradeId, childName: item.detected.childName },
      sortedBy,
      existing: { family, guardian },
    });
  }

  const app = appRows.find((a) => !CLOSED_STAGES.has(a.stage)) ?? appRows[0];
  const isClosed = CLOSED_STAGES.has(app.stage);
  const ownerId = family.ownerId ?? app.ownerId ?? (await findHeadOfAdmissionsId());
  const dueAt = await responseDueAt(new Date());
  const label = sourceLabel(item);
  const now = new Date();

  // A number they have now given us, unless another family already has it
  const phone = item.detected.phone ?? null;
  const addPhone =
    phone && guardian && !guardian.phonePrimary && !guardian.phoneSecondary
      ? (await findPossibleMatches({ phone, viewerRole: "super_admin" })).length === 0
      : false;

  const saved = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ status: socialItems.status })
      .from(socialItems)
      .where(eq(socialItems.id, item.id))
      .for("update");
    if (!locked || locked.status === "in_pipeline") {
      throw new Error("This is already in the pipeline.");
    }
    const [activity] = await tx
      .insert(activities)
      .values({
        familyId,
        applicationId: app.id,
        type: "hand_logged_message",
        direction: "inbound",
        summary: `${label} from ${authorLabel(item)}`,
        body: item.bodyText,
        metadata: { socialItemId: item.id, platform: item.platform, permalink: item.permalink },
        createdBy: item.enteredBy,
        createdAt: item.occurredAt,
      })
      .returning({ id: activities.id });
    if (addPhone && guardian) {
      await tx
        .update(guardians)
        .set({ phonePrimary: phone, updatedAt: now })
        .where(eq(guardians.id, guardian.id));
    }
    if (!isClosed) {
      await tx
        .update(applications)
        .set({ lastActivityAt: now, stalledFlaggedAt: null, updatedAt: now })
        .where(eq(applications.id, app.id));
    }
    if (ownerId) {
      const who = guardian?.name ?? authorLabel(item);
      await tx.insert(tasks).values({
        familyId,
        applicationId: app.id,
        type: "other",
        title: (isClosed
          ? `${who} wrote on ${platformLabel(item.platform)} about a closed application (${app.childName})`
          : `Reply to ${who} on ${platformLabel(item.platform)}`
        ).slice(0, 200),
        dueAt,
        ownerId,
        taskKind: "social_reply",
        templateKey: `social_reply:${item.id}`,
      });
    }
    const [row] = await tx
      .update(socialItems)
      .set({
        status: "in_pipeline",
        familyId,
        applicationId: app.id,
        activityId: activity.id,
        candidateFamilyIds: [],
        reviewNote: null,
        sortedBy: sortedBy?.id ?? null,
        sortedAt: sortedBy ? now : null,
        updatedAt: now,
      })
      .where(eq(socialItems.id, item.id))
      .returning();
    return row;
  });

  await logAudit({
    userId: sortedBy?.id,
    userEmail: sortedBy?.email,
    userRole: sortedBy?.role,
    action: "social.added_to_family",
    entityType: "family",
    entityId: familyId,
    afterJson: { socialItemId: item.id, source: label, phoneAdded: addPhone },
  });
  await stopFamilySequences(familyId, {
    reason: `Parent wrote on ${platformLabel(item.platform)}.`,
  });
  return saved;
}

export type SocialOutcome = "in_pipeline" | "needs_review" | "not_lead" | "duplicate" | "deferred";

/**
 * Evaluates one item and sends it where it belongs. The item is saved as waiting for a person
 * before a lead is made from it, so if that fails it is still in the feed.
 */
async function processSocialItem(
  raw: Omit<SocialRawItem, "platform"> & { platform: SocialPlatform },
  ctx: {
    rules: SocialRules;
    gradeOptions: GradeOption[];
    canCreateLead: boolean;
    enteredBy?: SessionUser;
  }
): Promise<{ outcome: SocialOutcome; item: SocialItemRow | null }> {
  const [seen] = await db
    .select({ id: socialItems.id })
    .from(socialItems)
    .where(and(eq(socialItems.platform, raw.platform), eq(socialItems.externalId, raw.externalId)))
    .limit(1);
  if (seen) return { outcome: "duplicate", item: null };

  const text = raw.text.slice(0, 5000);
  const earlier = await earlierMessages(raw);
  const evaluation = evaluateSocialItem({
    text: [...earlier.map((e) => e.bodyText ?? ""), text].join("\n"),
    kind: raw.kind,
    grades: ctx.gradeOptions,
    leadScore: ctx.rules.leadScore,
  });
  const formPhone = raw.form?.phone ? normaliseKenyanPhone(raw.form.phone) : null;
  const detected: SocialDetected = {
    ...evaluation.detected,
    ...(formPhone ? { phone: formPhone } : {}),
    ...(raw.form?.email ? { email: raw.form.email.trim().toLowerCase() } : {}),
    ...(raw.form?.childName ? { childName: raw.form.childName.trim().slice(0, 120) } : {}),
  };

  const knownFamilyId = await findKnownFamilyId(raw.platform, raw.authorExternalId);
  // A known family's private message always reaches them; a "well done" comment does not
  const forKnownFamily =
    Boolean(knownFamilyId) && (evaluation.decision !== "not_lead" || raw.kind === "message");

  let reviewNote: string | null = null;
  let candidateFamilyIds: string[] = [];
  let next: "lead" | "family" | "wait" | "leave" = "leave";
  if (forKnownFamily) {
    next = "family";
  } else if (evaluation.decision !== "not_lead") {
    const matches =
      detected.phone || detected.email
        ? await findPossibleMatches({
            phone: detected.phone,
            email: detected.email,
            viewerRole: "super_admin",
          })
        : [];
    candidateFamilyIds = matches.map((m) => m.familyId);
    // An account name is a fair hint. The name typed into a lead form is not: many people share it.
    if (candidateFamilyIds.length === 0 && !raw.authorExternalId && raw.kind !== "lead_form") {
      candidateFamilyIds = await findFamiliesByAuthorName(raw.platform, raw.authorName);
    }
    const reachable = Boolean(raw.authorName || detected.phone || detected.email);
    next = "wait";
    if (candidateFamilyIds.length > 0) {
      reviewNote = "This may be a family you already know.";
    } else if (evaluation.decision === "review") {
      reviewNote = "Not clear enough to add automatically.";
    } else if (!reachable) {
      reviewNote = `${platformLabel(raw.platform)} did not say who wrote this. Open it there to find out.`;
    } else if (!ctx.rules.autoAdd) {
      reviewNote = "Adding leads automatically is switched off.";
    } else if (!ctx.canCreateLead) {
      return { outcome: "deferred", item: null };
    } else {
      next = "lead";
    }
  }

  const [item] = await db
    .insert(socialItems)
    .values({
      platform: raw.platform,
      kind: raw.kind,
      externalId: raw.externalId,
      authorExternalId: raw.authorExternalId,
      authorName: raw.authorName?.trim().slice(0, 120) || null,
      bodyText: text,
      permalink: safeLink(raw.permalink),
      postText: raw.postText,
      occurredAt: raw.occurredAt,
      score: evaluation.score,
      decision: evaluation.decision,
      reasons: evaluation.reasons,
      detected,
      status: next === "leave" ? "not_lead" : "needs_review",
      reviewNote: reviewNote ?? (next === "leave" ? null : "This could not be added automatically."),
      candidateFamilyIds,
      enteredBy: ctx.enteredBy?.id ?? null,
    })
    .onConflictDoNothing({ target: [socialItems.platform, socialItems.externalId] })
    .returning();
  if (!item) return { outcome: "duplicate", item: null };

  if (next === "leave") return { outcome: "not_lead", item };
  if (next === "wait") return { outcome: "needs_review", item };
  try {
    const row =
      next === "family"
        ? await addToFamily(item, knownFamilyId!, null)
        : await createLead({ item, details: { parentName: raw.form?.name, ...detected } });
    return { outcome: "in_pipeline", item: row };
  } catch (err) {
    console.error("Social feed: could not add an item to the pipeline:", err);
    return { outcome: "needs_review", item };
  }
}

export interface SocialSyncResult {
  skipped?: boolean;
  pagesRead: number;
  newItems: number;
  addedToPipeline: number;
  needsReview: number;
  notLeads: number;
  limitReached: boolean;
  textsDeleted: number;
  problems: string[];
}

async function readConnection(
  conn: SocialConnectionRow,
  ctx: { rules: SocialRules; gradeOptions: GradeOption[]; maxNewLeads: number },
  result: SocialSyncResult,
  now: Date,
  fetchImpl: FetchLike
) {
  const label = platformLabel(conn.platform);
  const problems: string[] = [];
  const readUntil = { ...conn.readUntil };
  let anyPartWorked = false;
  try {
    const cred = await loadSocialCredentials(conn, fetchImpl);
    const firstRead = new Date((conn.connectedAt ?? now).getTime() - FIRST_READ_DAYS * 86_400_000);
    for (const part of getSocialParts(cred, fetchImpl)) {
      const last = readUntil[part.key];
      const since = last ? new Date(new Date(last).getTime() - READ_OVERLAP_MS) : firstRead;
      let raws: SocialRawItem[];
      try {
        raws = await part.read(since);
        anyPartWorked = true;
      } catch (err) {
        problems.push(`${part.label}: ${err instanceof Error ? err.message : "could not be read"}`);
        continue;
      }
      let complete = true;
      // Oldest first, so someone's first message makes the lead and later ones join it
      raws.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
      for (const raw of raws) {
        try {
          const { outcome } = await processSocialItem(raw, {
            ...ctx,
            canCreateLead: result.addedToPipeline < ctx.maxNewLeads,
          });
          if (outcome === "deferred") {
            result.limitReached = true;
            complete = false;
          } else if (outcome !== "duplicate") {
            result.newItems++;
            if (outcome === "in_pipeline") result.addedToPipeline++;
            else if (outcome === "needs_review") result.needsReview++;
            else result.notLeads++;
          }
        } catch (err) {
          complete = false;
          console.error(`Social feed: could not save a ${label} item:`, err);
          problems.push(`${part.label}: one could not be saved and will be tried again`);
        }
      }
      // Anything left over is read again next time
      if (complete) readUntil[part.key] = now.toISOString();
    }
  } catch (err) {
    problems.push(err instanceof Error ? err.message : "could not be read");
  }

  const failures = anyPartWorked ? 0 : conn.consecutiveFailures + 1;
  await db
    .update(socialConnections)
    .set({
      readUntil,
      lastAttemptAt: now,
      ...(anyPartWorked ? { lastSuccessAt: now } : {}),
      consecutiveFailures: failures,
      lastError: problems.length > 0 ? [...new Set(problems)].join(". ").slice(0, 600) : null,
    })
    .where(eq(socialConnections.platform, conn.platform));
  if (anyPartWorked) result.pagesRead++;
  result.problems.push(...new Set(problems.map((p) => `${label}: ${p}`)));

  if (failures >= FAILURES_BEFORE_ALERT) {
    await db
      .insert(inAppAlerts)
      .values({
        recipientRole: "head_of_admissions",
        recipientUserId: null,
        kind: "social_feed_failing",
        message: `${label} cannot be read, so new enquiries there are not coming in. Ask the Super Admin to check Settings, Social media.`,
        dedupeKey: `social_failing:${conn.platform}:${now.toISOString().slice(0, 10)}`,
      })
      .onConflictDoNothing();
  }
}

/** Deletes the text and name on items that did not become a lead, after 30 days. */
async function purgeOldItems(now: Date): Promise<number> {
  const purged = await db
    .update(socialItems)
    .set({
      bodyText: null,
      authorName: null,
      authorExternalId: null,
      permalink: null,
      detected: {},
      contentPurgedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        isNull(socialItems.contentPurgedAt),
        lt(socialItems.createdAt, new Date(now.getTime() - PURGE_DAYS * 86_400_000)),
        or(
          inArray(socialItems.status, ["not_lead", "dismissed"]),
          // Its family has since been deleted
          and(eq(socialItems.status, "in_pipeline"), isNull(socialItems.familyId))
        )
      )
    )
    .returning({ id: socialItems.id });
  return purged.length;
}

/** Reads every connected page once. Safe to start twice: the second one stops at once. */
export async function syncSocialFeeds(opts?: {
  fetchImpl?: FetchLike;
  now?: Date;
  maxNewLeads?: number;
}): Promise<SocialSyncResult> {
  const now = opts?.now ?? new Date();
  const result: SocialSyncResult = {
    pagesRead: 0,
    newItems: 0,
    addedToPipeline: 0,
    needsReview: 0,
    notLeads: 0,
    limitReached: false,
    textsDeleted: 0,
    problems: [],
  };
  const lockClient = new Client({ connectionString: process.env.DATABASE_URL });
  await lockClient.connect();
  try {
    const lock = await lockClient.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock($1) AS locked",
      [SOCIAL_LOCK_KEY]
    );
    if (!lock.rows[0]?.locked) return { ...result, skipped: true };

    const [connections, rules, gradeOptions] = await Promise.all([
      db.select().from(socialConnections).where(eq(socialConnections.enabled, true)),
      getSocialRules(),
      loadGradeOptions(),
    ]);
    const ctx = { rules, gradeOptions, maxNewLeads: opts?.maxNewLeads ?? MAX_NEW_LEADS_PER_RUN };
    for (const conn of connections) {
      await readConnection(conn, ctx, result, now, opts?.fetchImpl ?? fetch);
    }
    result.textsDeleted = await purgeOldItems(now);
    return result;
  } finally {
    // Closing the connection also releases the lock
    await lockClient.end().catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// What staff do in the feed
// ---------------------------------------------------------------------------

/** For pages that are not connected, and for LinkedIn. Goes through the same evaluation. */
export async function addSocialItemByHand(
  input: {
    platform: string;
    kind: string;
    authorName: string;
    text: string;
    link?: string | null;
  },
  actor: SessionUser
): Promise<{ outcome: SocialOutcome; item: SocialItemRow }> {
  assertCanSort(actor);
  if (!isSocialPlatform(input.platform)) throw new Error("Choose which page it came from.");
  if (input.kind !== "comment" && input.kind !== "message") {
    throw new Error("Choose comment or private message.");
  }
  const authorName = input.authorName.trim();
  const text = input.text.trim();
  if (!authorName) throw new Error("Enter the name shown on the comment or message.");
  if (!text) throw new Error("Paste what they wrote.");
  if (text.length > 5000) throw new Error("That is too long. Paste only what this person wrote.");
  if (input.link?.trim() && !safeLink(input.link)) {
    throw new Error("The link must start with https://");
  }
  const [rules, gradeOptions] = await Promise.all([getSocialRules(), loadGradeOptions()]);
  const { outcome, item } = await processSocialItem(
    {
      platform: input.platform,
      kind: input.kind,
      externalId: `by-hand:${crypto.randomUUID()}`,
      authorExternalId: null,
      authorName,
      text,
      permalink: input.link ?? null,
      postText: null,
      occurredAt: new Date(),
    },
    { rules, gradeOptions, canCreateLead: true, enteredBy: actor }
  );
  if (!item) throw new Error("Could not add this. Try again.");
  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "social.added_by_hand",
    entityType: "social_item",
    entityId: item.id,
    afterJson: { platform: input.platform, outcome, score: item.score },
  });
  return { outcome, item };
}

async function loadSortableItem(id: string): Promise<SocialItemRow> {
  const [item] = await db.select().from(socialItems).where(eq(socialItems.id, id)).limit(1);
  if (!item) throw new NotFoundError("This is no longer in the feed.");
  if (item.status === "in_pipeline") throw new Error("This is already in the pipeline.");
  if (item.contentPurgedAt) throw new Error("The text was deleted after 30 days.");
  return item;
}

export async function addSocialItemToPipeline(
  id: string,
  input: LeadDetails & {
    duplicateResolution?: "attach" | "separate" | null;
    attachFamilyId?: string | null;
  },
  actor: SessionUser
): Promise<SocialItemRow> {
  assertCanSort(actor);
  const item = await loadSortableItem(id);

  const rawPhone = input.phone?.trim() ?? "";
  const phone = rawPhone ? normaliseKenyanPhone(rawPhone) : null;
  if (rawPhone && !phone) {
    throw new Error("Enter a valid phone number (for example 0712 345 678).");
  }
  const email = input.email?.trim().toLowerCase() || null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Enter a valid email address.");
  }

  const matches = await findPossibleMatches({
    phone: phone ?? undefined,
    email: email ?? undefined,
    viewerRole: actor.role,
  });
  if (matches.length > 0) {
    if (input.duplicateResolution === "attach") {
      return addToFamily(item, input.attachFamilyId?.trim() || matches[0].familyId, actor);
    }
    if (input.duplicateResolution !== "separate") {
      throw new DuplicateMatchError("We may already know this family.", matches);
    }
  }
  return createLead({
    item,
    details: { ...input, phone, email },
    sortedBy: actor,
    possibleDuplicateFamilyId: matches[0]?.familyId ?? null,
  });
}

export async function addSocialItemToFamily(
  id: string,
  familyId: string,
  actor: SessionUser
): Promise<SocialItemRow> {
  assertCanSort(actor);
  return addToFamily(await loadSortableItem(id), familyId, actor);
}

export async function dismissSocialItem(id: string, actor: SessionUser): Promise<SocialItemRow> {
  assertCanSort(actor);
  const item = await loadSortableItem(id);
  const now = new Date();
  const [updated] = await db
    .update(socialItems)
    .set({ status: "dismissed", sortedBy: actor.id, sortedAt: now, updatedAt: now })
    .where(and(eq(socialItems.id, id), ne(socialItems.status, "in_pipeline")))
    .returning();
  if (!updated) throw new Error("This is already in the pipeline.");
  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "social.dismissed",
    entityType: "social_item",
    entityId: id,
    beforeJson: { status: item.status },
  });
  return updated;
}

/**
 * Staff answer on the platform itself and record it here. That stops the response clock and
 * closes the reply tasks. Open to whoever looks after the family.
 */
export async function markSocialItemReplied(id: string, actor: SessionUser): Promise<SocialItemRow> {
  const [item] = await db.select().from(socialItems).where(eq(socialItems.id, id)).limit(1);
  if (!item?.familyId) throw new NotFoundError("This is not on a family record.");
  const { family, permissions } = await evaluateFamilyAccess(item.familyId, actor);
  if (!permissions.canLogActivity) {
    throw new ForbiddenError("You cannot log replies on this family.");
  }
  if (item.repliedAt) return item;

  const now = new Date();
  const updated = await db.transaction(async (tx) => {
    // One reply answers everything the family has written on that platform so far
    const answered = await tx
      .update(socialItems)
      .set({ repliedAt: now, repliedBy: actor.id, updatedAt: now })
      .where(
        and(
          eq(socialItems.familyId, family.id),
          eq(socialItems.platform, item.platform),
          isNull(socialItems.repliedAt)
        )
      )
      .returning();
    await tx.insert(activities).values({
      familyId: family.id,
      applicationId: item.applicationId,
      type: "hand_logged_message",
      direction: "outbound",
      summary: `Replied to ${authorLabel(item)} on ${platformLabel(item.platform)}`,
      metadata: { socialItemId: item.id, platform: item.platform },
      createdBy: actor.id,
      createdAt: now,
    });
    await tx
      .update(tasks)
      .set({
        status: "completed",
        completedAt: now,
        outcome: `Replied on ${platformLabel(item.platform)}`,
      })
      .where(
        and(
          eq(tasks.familyId, family.id),
          eq(tasks.status, "open"),
          inArray(tasks.templateKey, answered.map((a) => `social_reply:${a.id}`))
        )
      );
    await recordHumanActivityAndMaybeStopClock(tx, {
      familyId: family.id,
      applicationId: item.applicationId,
      activityType: "social_reply",
      now,
    });
    const apps = await tx
      .select({
        id: applications.id,
        stage: applications.stage,
        ownerId: applications.ownerId,
        childName: children.name,
      })
      .from(applications)
      .innerJoin(children, eq(children.id, applications.childId))
      .where(eq(applications.familyId, family.id));
    for (const a of apps) {
      await ensureApplicationHasNextStep(tx, {
        applicationId: a.id,
        familyId: family.id,
        childName: a.childName,
        stage: a.stage,
        ownerId: a.ownerId ?? family.ownerId,
        fallbackOwnerId: actor.id,
        now,
      });
    }
    return answered.find((a) => a.id === item.id) ?? item;
  });
  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "social.reply_recorded",
    entityType: "family",
    entityId: family.id,
    afterJson: { socialItemId: item.id, platform: item.platform },
  });
  return updated;
}

// ---------------------------------------------------------------------------
// Reading the feed
// ---------------------------------------------------------------------------

export type SocialFeedTab = "needs_review" | "in_pipeline" | "not_lead" | "all";

export async function countSocialItemsToReview(): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(socialItems)
    .where(eq(socialItems.status, "needs_review"));
  return row?.n ?? 0;
}

export async function getSocialFeed(
  params: { tab: SocialFeedTab; platform?: SocialPlatform | null; limit?: number },
  actor: SessionUser
) {
  assertCanSort(actor);
  const limit = Math.min(Math.max(params.limit ?? 30, 1), 300);
  const statuses: SocialStatus[] | null =
    params.tab === "all"
      ? null
      : params.tab === "not_lead"
        ? ["not_lead", "dismissed"]
        : [params.tab];
  const platformFilter = params.platform ? eq(socialItems.platform, params.platform) : undefined;

  const [rows, countRows, connections, rules] = await Promise.all([
    db
      .select({
        item: socialItems,
        familyName: families.displayName,
        reference: applications.reference,
        stage: applications.stage,
        ownerName: users.name,
      })
      .from(socialItems)
      .leftJoin(families, eq(families.id, socialItems.familyId))
      .leftJoin(applications, eq(applications.id, socialItems.applicationId))
      .leftJoin(users, eq(users.id, applications.ownerId))
      .where(and(statuses ? inArray(socialItems.status, statuses) : undefined, platformFilter))
      .orderBy(desc(socialItems.occurredAt))
      .limit(limit + 1),
    db
      .select({ status: socialItems.status, n: count() })
      .from(socialItems)
      .where(platformFilter)
      .groupBy(socialItems.status),
    listSocialConnections(),
    getSocialRules(),
  ]);

  const page = rows.slice(0, limit);
  const candidateIds = [...new Set(page.flatMap((r) => r.item.candidateFamilyIds))];
  const candidates =
    candidateIds.length > 0
      ? await db
          .select({ id: families.id, displayName: families.displayName })
          .from(families)
          .where(and(inArray(families.id, candidateIds), eq(families.status, "active")))
      : [];
  const n = (status: SocialStatus) => countRows.find((c) => c.status === status)?.n ?? 0;

  return {
    items: page.map(({ item, familyName, reference, stage, ownerName }) => ({
      id: item.id,
      platform: item.platform as SocialPlatform,
      kind: item.kind as SocialKind,
      authorName: item.authorName,
      text: item.bodyText,
      permalink: item.permalink,
      postText: item.postText,
      occurredAt: item.occurredAt.toISOString(),
      score: item.score,
      reasons: item.reasons,
      detected: item.detected,
      status: item.status as SocialStatus,
      reviewNote: item.reviewNote,
      enteredByHand: Boolean(item.enteredBy),
      addedAutomatically: item.status === "in_pipeline" && !item.sortedBy,
      repliedAt: item.repliedAt?.toISOString() ?? null,
      textDeleted: Boolean(item.contentPurgedAt),
      candidates: candidates.filter((c) => item.candidateFamilyIds.includes(c.id)),
      lead: item.familyId
        ? { familyId: item.familyId, familyName, reference, stage, ownerName }
        : null,
    })),
    hasMore: rows.length > limit,
    counts: {
      needs_review: n("needs_review"),
      in_pipeline: n("in_pipeline"),
      not_lead: n("not_lead") + n("dismissed"),
    },
    connections,
    rules,
  };
}

export type SocialFeedData = Awaited<ReturnType<typeof getSocialFeed>>;
export type SocialFeedItem = SocialFeedData["items"][number];
