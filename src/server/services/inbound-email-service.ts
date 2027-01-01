import crypto from "node:crypto";
import { Client } from "pg";
import { and, asc, desc, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applications,
  channelSlaTargets,
  children,
  documentTypes,
  documents,
  emailAddressBlocks,
  emailBounces,
  emailOptOuts,
  families,
  grades,
  guardians,
  inAppAlerts,
  inboundAttachments,
  inboundEmails,
  intakes,
  mailboxSyncState,
  outboundMessages,
  tasks,
  testInbox,
  touches,
  users,
} from "@/db/schema";
import type { SessionUser } from "@/server/auth/session";
import {
  getAppEnv,
  getConfiguredSender,
  getEmailDeliveryStatus,
} from "@/server/adapters/email-adapter";
import type { InboundRawMessage } from "@/server/adapters/inbound-mailbox-adapter";
import {
  getInboundSyncStatus,
  getPrimaryMailboxRow,
  resolveInboundMailboxProviderAsync,
} from "./mailbox-connection-service";
import { getTesterEmails } from "./tester-emails-service";
import { formatDateTimeNairobi, normaliseKenyanPhone } from "@/lib/format";
import { resolveOwnerForEnquiry } from "./assign-service";
import { logAudit } from "./audit-service";
import { findPossibleMatches, type PossibleFamilyMatch } from "./dedup-service";
import { evaluateFamilyAccess, ForbiddenError, NotFoundError } from "./family-service";
import {
  deleteAttachmentsForEmails,
  processAttachmentLifecycle,
  saveInboundAttachmentsForEmail,
} from "./inbound-attachment-service";
import { handleBounceInboundEmail, parseBounceNotice } from "./bounce-service";
import { isGuardianOrEmailOptedOut, normaliseEmail } from "./message-service";
import { stopFamilySequences, stopSequencesForEmailAddress } from "./sequence-service";
import { generateApplicationReference } from "./reference-service";
import {
  addWorkingMinutes,
  computeChannelResponseDue,
  getNextWorkingOpenTime,
  isWithinWorkingHours,
  loadWorkingCalendarFromDb,
  workingMinutesBetween,
} from "./working-time";

const INBOUND_ADVISORY_LOCK_KEY = 61001;
const DEFAULT_MAX_NEW_ENQUIRIES_PER_RUN = 50;
const FILTERED_PURGE_DAYS = 30;
const CLOSED_STAGES = new Set(["lost", "enrolled", "closed_duplicate"]);

export type FilterReason =
  | "own_message"
  | "out_of_office"
  | "auto_reply"
  | "newsletter_bulk"
  | "no_reply_sender"
  | "spam";

export function isNoReplyOrBulkOrOwnAddress(emailRaw: string | null | undefined): boolean {
  const norm = normaliseEmail(emailRaw);
  if (!norm) return false;
  const ownSender = normaliseEmail(getConfiguredSender().fromAddress);
  const mailboxUser = normaliseEmail(process.env.MAILBOX_USER);
  if ((ownSender && norm === ownSender) || (mailboxUser && norm === mailboxUser)) return true;
  const local = norm.split("@")[0] ?? "";
  return (
    /^(no-?reply|donotreply|do-not-reply|mailer-daemon|postmaster|bounces?|newsletter|notifications?|automated)$/i.test(
      local
    ) || /^(no-?reply|donotreply|do-not-reply|mailer-daemon|postmaster)[._+-]/i.test(local)
  );
}

const EXACT_STOP_WORDS = new Set([
  "stop",
  "stop all",
  "stop emails",
  "unsubscribe",
  "opt out",
  "remove me",
  "acha",
  "acha zote",
  "acha barua pepe",
  "jiondoe",
  "ondoa",
]);

/**
 * Strips quoted reply lines, "On ... wrote:" blocks, and common email signatures
 * so stop-word detection evaluates ONLY the parent's new text (Part 2B).
 */
export function extractNewReplyText(bodyText: string): string {
  const lines = (bodyText || "").split(/\r?\n/);
  const kept: string[] = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    // Standard signature delimiter or mobile footer
    if (
      rawLine === "-- " ||
      trimmed === "--" ||
      /^sent from my (iphone|ipad|android|samsung|mobile|phone)/i.test(trimmed) ||
      /^get outlook for /i.test(trimmed)
    ) {
      break;
    }
    // Quoted reply header
    if (
      /^on .+ wrote:$/i.test(trimmed) ||
      /^-{2,}\s*original message\s*-{2,}$/i.test(trimmed) ||
      /^from:\s+.+@/i.test(trimmed)
    ) {
      break;
    }
    // Quoted line
    if (trimmed.startsWith(">")) {
      continue;
    }
    kept.push(trimmed);
  }
  // Remove trailing sign-off lines if preceded by content
  return kept.join("\n").trim();
}

function normaliseStopCandidate(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function detectStopWord(subject: string, bodyText: string): {
  isExactStop: boolean;
  hasStopHint: boolean;
} {
  const newText = extractNewReplyText(bodyText);
  const normBody = normaliseStopCandidate(newText);

  if (normBody.length > 0 && EXACT_STOP_WORDS.has(normBody)) {
    return { isExactStop: true, hasStopHint: false };
  }

  // Also trigger when subject is ONLY a stop word (ignoring Re:/Fwd:) and body is empty
  if (normBody.length === 0) {
    const cleanSubj = subject.replace(/^(re|fwd|fw)\s*:\s*/gi, "").trim();
    const normSubj = normaliseStopCandidate(cleanSubj);
    if (normSubj.length > 0 && EXACT_STOP_WORDS.has(normSubj)) {
      return { isExactStop: true, hasStopHint: false };
    }
  }

  // Longer text containing "stop", "unsubscribe" or "acha" -> hint only, NEVER auto-stop
  const hasStopHint = /\b(stop|unsubscribe|acha)\b/i.test(newText);
  return { isExactStop: false, hasStopHint };
}

/**
 * Applies the exact same permanent email stop as the stop link for an exact stop word (Part 2B).
 */
async function applyPermanentEmailStopByWord(params: {
  normFrom: string;
  item: InboundRawMessage;
  senderFamilies: string[];
  existingRowId?: string | null;
}) {
  const now = new Date();
  const cal = await loadWorkingCalendarFromDb(db);
  const callDueAt = isWithinWorkingHours(now, cal)
    ? addWorkingMinutes(now, 60, cal)
    : addWorkingMinutes(getNextWorkingOpenTime(now, cal), 30, cal);

  const matchingGuardians = await db
    .select({
      id: guardians.id,
      familyId: guardians.familyId,
      name: guardians.name,
      phonePrimary: guardians.phonePrimary,
    })
    .from(guardians)
    .where(sql`LOWER(${guardians.email}) = ${params.normFrom}`);

  const primaryFamilyId = params.senderFamilies[0] ?? matchingGuardians[0]?.familyId ?? null;
  const primaryGuardianId = matchingGuardians[0]?.id ?? null;

  await db
    .insert(emailOptOuts)
    .values({
      emailNormalised: params.normFrom,
      guardianId: primaryGuardianId,
      familyId: primaryFamilyId,
      source: "stop_word",
      optedOutAt: now,
    })
    .onConflictDoUpdate({
      target: emailOptOuts.emailNormalised,
      set: { source: "stop_word" },
    });

  if (matchingGuardians.length > 0) {
    await db
      .update(guardians)
      .set({ optedOutAll: true, optedOutAt: now })
      .where(inArray(guardians.id, matchingGuardians.map((g) => g.id)));
  }

  // Cancel all waiting outbound emails to this address
  await db
    .update(outboundMessages)
    .set({
      status: "cancelled",
      cancelledAt: now,
      cancelReason: "Parent replied with a stop word.",
      nextRetryAt: null,
      updatedAt: now,
    })
    .where(
      and(
        sql`LOWER(${outboundMessages.toEmail}) = ${params.normFrom}`,
        inArray(outboundMessages.status, ["queued", "scheduled", "held_quiet_hours", "failed"])
      )
    );

  // Convert open email tasks on all affected families to call tasks (or HoA unreachable task if no phone — Fix 2a)
  const affectedFamilyIds = Array.from(
    new Set([...params.senderFamilies, ...matchingGuardians.map((g) => g.familyId)])
  );
  const hoaId = await findActiveHoAUserId();

  if (affectedFamilyIds.length > 0) {
    const famPhoneMap = new Map<string, boolean>();
    const allFamGuards = await db
      .select({ familyId: guardians.familyId, phonePrimary: guardians.phonePrimary })
      .from(guardians)
      .where(inArray(guardians.familyId, affectedFamilyIds));
    for (const fg of allFamGuards) {
      if (fg.phonePrimary?.trim()) famPhoneMap.set(fg.familyId, true);
    }

    const openEmailTasks = await db
      .select({ id: tasks.id, title: tasks.title, familyId: tasks.familyId, applicationId: tasks.applicationId })
      .from(tasks)
      .where(
        and(
          inArray(tasks.familyId, affectedFamilyIds),
          eq(tasks.status, "open"),
          eq(tasks.type, "email")
        )
      );
    for (const t of openEmailTasks) {
      if (famPhoneMap.get(t.familyId)) {
        await db
          .update(tasks)
          .set({
            type: "call",
            title: `Call parent (stopped emails) — ${t.title}`.slice(0, 200),
            dueAt: callDueAt,
          })
          .where(eq(tasks.id, t.id));
      } else {
        // Fix 2a: No phone number -> cancel email task and give HoA one deduped unreachable-parent task
        await db
          .update(tasks)
          .set({ status: "cancelled", completedAt: now, outcome: "Parent stopped emails with no phone number" })
          .where(eq(tasks.id, t.id));
        if (hoaId) {
          const [existingUnreach] = await db
            .select({ id: tasks.id })
            .from(tasks)
            .where(
              and(
                eq(tasks.familyId, t.familyId),
                eq(tasks.status, "open"),
                eq(tasks.templateKey, `unreachable_parent:${t.familyId}`)
              )
            )
            .limit(1);
          if (!existingUnreach) {
            await db.insert(tasks).values({
              familyId: t.familyId,
              applicationId: t.applicationId,
              type: "other",
              title: "No way to contact this parent: decide whether to keep or close",
              dueAt: callDueAt,
              ownerId: hoaId,
              status: "open",
              taskKind: "unreachable_parent",
              templateKey: `unreachable_parent:${t.familyId}`,
            });
          }
        }
      }
    }

    for (const fid of affectedFamilyIds) {
      await db.insert(activities).values({
        familyId: fid,
        type: "system",
        direction: "inbound",
        summary: `Parent stopped all emails by replying with a stop word (${params.normFrom})`,
        body: params.item.bodyText || params.item.subject,
        createdAt: now,
      });
    }
  } else {
    // Fix 9: Second address (not on any guardian) on a family's email thread sends a stop word:
    // record a note on that family without stopping the main guardian!
    const threadMatch = await matchByReplyHeaders(params.item.inReplyTo, params.item.references);
    if (threadMatch) {
      await db.insert(activities).values({
        familyId: threadMatch.familyId,
        applicationId: threadMatch.applicationId,
        type: "system",
        direction: "inbound",
        summary: `${params.normFrom} asked us to stop emails`,
        body: `This address is not the main guardian's email, so only ${params.normFrom} was stopped. The main guardian's contact settings were not changed.`,
        createdAt: now,
      });
    }
  }

  // Record inbound_emails row: if unknown sender -> status 'ignored' (NO enquiry created!)
  const finalStatus = primaryFamilyId ? "threaded" : "ignored";
  if (params.existingRowId) {
    await db
      .update(inboundEmails)
      .set({
        status: finalStatus,
        familyId: primaryFamilyId,
        needsReply: false,
        stopWordTriggered: true,
        stopWordHint: false,
        lastError: null,
        updatedAt: now,
      })
      .where(eq(inboundEmails.id, params.existingRowId));
  } else {
    await db.insert(inboundEmails).values({
      provider: "fake",
      providerMessageId: params.item.providerMessageId,
      rfcMessageId: params.item.rfcMessageId,
      inReplyTo: params.item.inReplyTo,
      referencesHeader: params.item.references,
      fromEmail: params.normFrom,
      fromName: params.item.fromName,
      toEmail: params.item.toEmail,
      subject: params.item.subject,
      bodyText: params.item.bodyText,
      receivedAt: params.item.receivedAt,
      status: finalStatus,
      familyId: primaryFamilyId,
      needsReply: false,
      stopWordTriggered: true,
      stopWordHint: false,
    });
  }

  await stopSequencesForEmailAddress(params.normFrom, "Parent replied with a stop word.");

  await logAudit({
    action: "email.stopped_by_word",
    entityType: "email_opt_out",
    afterJson: {
      emailNormalised: params.normFrom,
      affectedFamilyIds,
      unknownSender: affectedFamilyIds.length === 0,
    },
  });
}

export class DuplicateMatchError extends Error {
  readonly matches: PossibleFamilyMatch[];
  constructor(message: string, matches: PossibleFamilyMatch[]) {
    super(message);
    this.name = "DuplicateMatchError";
    this.matches = matches;
  }
}

export type SortTab = "needs_matching" | "filtered" | "failed";

function assertCanSortEmails(actor: SessionUser) {
  if (actor.role !== "super_admin" && actor.role !== "head_of_admissions") {
    throw new ForbiddenError("Only Super Admin and Head of Admissions can access Emails to sort.");
  }
}

function getHeaderCI(headers: Record<string, string>, name: string): string | null {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower && v !== undefined && v !== null) {
      return String(v).trim();
    }
  }
  return null;
}

/**
 * Extracts an application reference hint such as MEC-2027-0009 from the subject.
 * Item 4: Used ONLY as a visual hint on the matching screen, NEVER to auto-thread.
 */
export function extractReferenceHint(subject: string): string | null {
  const m = /\bMEC-\d{4}-\d{4}(?:-[A-Z0-9]{2})?\b/i.exec(subject || "");
  return m ? m[0].toUpperCase() : null;
}

/**
 * Classifies whether an inbound email should be filtered (never dropped silently — Item 2 & 7).
 */
export function classifyFilteredEmail(item: InboundRawMessage): FilterReason | null {
  const normFrom = normaliseEmail(item.fromEmail) ?? "";
  const ownSender = normaliseEmail(getConfiguredSender().fromAddress);
  const headers = item.headers ?? {};

  // 1. Own outbound message / loop
  if (
    (ownSender && normFrom === ownSender) ||
    getHeaderCI(headers, "X-MEC-ONE-Outbound")
  ) {
    return "own_message";
  }

  // 2. Out-of-office / automatic replies (Item 7: never counts as parent reply)
  const autoSubmitted = (getHeaderCI(headers, "Auto-Submitted") ?? "").toLowerCase();
  const autoSuppress = getHeaderCI(headers, "X-Auto-Response-Suppress");
  const precedence = (getHeaderCI(headers, "Precedence") ?? "").toLowerCase();
  const subjLower = (item.subject ?? "").trim().toLowerCase();

  if (
    autoSubmitted === "auto-replied" ||
    Boolean(autoSuppress) ||
    precedence === "auto_reply" ||
    /^(automatic reply|out of office|ooo:|auto:|autoreply)/i.test(subjLower)
  ) {
    return "out_of_office";
  }
  if (autoSubmitted === "auto-generated") {
    return "auto_reply";
  }

  // 3. Spam flagged by mail server
  const spamFlag = (getHeaderCI(headers, "X-Spam-Flag") ?? "").toLowerCase();
  const spamStatus = (getHeaderCI(headers, "X-Spam-Status") ?? "").toLowerCase();
  if (spamFlag === "yes" || spamStatus.startsWith("yes")) {
    return "spam";
  }

  // 4. Bulk / newsletters
  if (
    getHeaderCI(headers, "List-Unsubscribe") ||
    getHeaderCI(headers, "List-Id") ||
    precedence === "bulk" ||
    precedence === "list" ||
    precedence === "junk"
  ) {
    return "newsletter_bulk";
  }

  // 5. No-reply addresses (kept in Filtered with "Make this an enquiry" button — Item 2!)
  const localPart = normFrom.split("@")[0] ?? "";
  if (
    /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|notifications?)$/i.test(localPart)
  ) {
    return "no_reply_sender";
  }

  return null;
}

function normaliseMessageIdToken(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.startsWith("<") && trimmed.endsWith(">") ? trimmed : `<${trimmed.replace(/^<|>$/g, "")}>`;
}

async function alertHoAAndAdmin(params: {
  kind: string;
  message: string;
  dedupeKey: string;
  familyId?: string | null;
  applicationId?: string | null;
}) {
  await db
    .insert(inAppAlerts)
    .values({
      recipientRole: "head_of_admissions",
      recipientUserId: null,
      familyId: params.familyId ?? null,
      applicationId: params.applicationId ?? null,
      kind: params.kind,
      message: params.message,
      dedupeKey: `${params.dedupeKey}:hoa`,
    })
    .onConflictDoNothing();
}

async function findActiveHoAUserId(): Promise<string | null> {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.status, "active"), inArray(users.role, ["head_of_admissions", "super_admin"])))
    .orderBy(asc(users.role)) // head_of_admissions before super_admin alphabetically
    .limit(1);
  return row?.id ?? null;
}

async function getEmailChannelTargetMinutes(): Promise<number> {
  const [row] = await db
    .select({ targetWorkingMinutes: channelSlaTargets.targetWorkingMinutes })
    .from(channelSlaTargets)
    .where(eq(channelSlaTargets.channel, "email"))
    .limit(1);
  return row?.targetWorkingMinutes ?? 240;
}

async function computeInboundTaskDueAt(receivedAt: Date): Promise<Date> {
  const [cal, targetMins] = await Promise.all([
    loadWorkingCalendarFromDb(db),
    getEmailChannelTargetMinutes(),
  ]);
  const target = computeChannelResponseDue(receivedAt, "email", targetMins, cal);
  if (target.getTime() > Date.now()) return target;
  const now = new Date();
  return isWithinWorkingHours(now, cal)
    ? addWorkingMinutes(now, 60, cal)
    : getNextWorkingOpenTime(now, cal);
}

/**
 * Matches reply headers (In-Reply-To / References) to an existing family & application.
 */
async function matchByReplyHeaders(
  inReplyTo: string | null,
  references: string[]
): Promise<{ familyId: string; applicationId: string | null } | null> {
  const rawIds = [inReplyTo, ...references]
    .map((x) => x?.trim())
    .filter((x): x is string => Boolean(x));
  if (rawIds.length === 0) return null;

  const candidates = new Set<string>();
  for (const id of rawIds) {
    candidates.add(id);
    const norm = normaliseMessageIdToken(id);
    if (norm) candidates.add(norm);
    candidates.add(id.replace(/^<|>$/g, ""));
  }
  const idList = Array.from(candidates);

  // 1. Check outbound_messages.external_message_id
  const [outHit] = await db
    .select({
      familyId: outboundMessages.familyId,
      applicationId: outboundMessages.applicationId,
    })
    .from(outboundMessages)
    .innerJoin(families, eq(families.id, outboundMessages.familyId))
    .where(and(inArray(outboundMessages.externalMessageId, idList), eq(families.status, "active")))
    .orderBy(desc(outboundMessages.createdAt))
    .limit(1);
  if (outHit) return outHit;

  // 2. Check activities.external_message_id
  const [actHit] = await db
    .select({
      familyId: activities.familyId,
      applicationId: activities.applicationId,
    })
    .from(activities)
    .innerJoin(families, eq(families.id, activities.familyId))
    .where(and(inArray(activities.externalMessageId, idList), eq(families.status, "active")))
    .orderBy(desc(activities.createdAt))
    .limit(1);
  if (actHit) return actHit;

  // 3. Check already-threaded inbound_emails.rfc_message_id
  const [inHit] = await db
    .select({
      familyId: inboundEmails.familyId,
      applicationId: inboundEmails.applicationId,
    })
    .from(inboundEmails)
    .where(
      and(
        inArray(inboundEmails.rfcMessageId, idList),
        inArray(inboundEmails.status, ["threaded", "new_enquiry"]),
        sql`${inboundEmails.familyId} IS NOT NULL`
      )
    )
    .orderBy(desc(inboundEmails.receivedAt))
    .limit(1);
  if (inHit && inHit.familyId) {
    return { familyId: inHit.familyId, applicationId: inHit.applicationId };
  }

  return null;
}

/**
 * Finds all active families that have a guardian with this normalised email address.
 */
async function findActiveFamiliesByEmail(normEmail: string): Promise<string[]> {
  if (!normEmail) return [];
  const rows = await db
    .select({ familyId: guardians.familyId })
    .from(guardians)
    .innerJoin(families, eq(families.id, guardians.familyId))
    .where(
      and(
        eq(families.status, "active"),
        isNull(guardians.mergedIntoGuardianId),
        sql`LOWER(TRIM(${guardians.email})) = ${normEmail}`
      )
    );
  return Array.from(new Set(rows.map((r) => r.familyId)));
}

/**
 * Threads an inbound email onto an existing family inside a transaction.
 * Respects Items 4 (senderNotOnRecord), 8 (closed applications never reopened), and 10 (stopped senders).
 */
async function threadOntoFamily(params: {
  item: InboundRawMessage;
  familyId: string;
  applicationId: string | null;
  senderNotOnRecord: boolean;
  referenceHint: string | null;
  existingRowId?: string | null;
  matchedBy?: string | null;
  newEnquiry?: { childName?: string | null; gradeId?: string | null };
}) {
  const normFrom = normaliseEmail(params.item.fromEmail) ?? params.item.fromEmail.trim().toLowerCase();
  const now = new Date();

  const [fam] = await db
    .select()
    .from(families)
    .where(eq(families.id, params.familyId))
    .limit(1);
  if (!fam) throw new NotFoundError("Family not found.");

  const guardRows = await db
    .select()
    .from(guardians)
    .where(and(eq(guardians.familyId, fam.id), isNull(guardians.mergedIntoGuardianId)));
  const matchedGuard =
    guardRows.find((g) => normaliseEmail(g.email) === normFrom) ??
    guardRows.find((g) => g.id === fam.primaryGuardianId) ??
    guardRows[0] ??
    null;

  const appRows = await db
    .select({
      id: applications.id,
      stage: applications.stage,
      childName: children.name,
      ownerId: applications.ownerId,
    })
    .from(applications)
    .innerJoin(children, eq(children.id, applications.childId))
    .where(and(eq(applications.familyId, fam.id), ne(applications.stage, "closed_duplicate")))
    .orderBy(desc(applications.createdAt));

  // A family without an enquiry, such as an imported current parent, is in no list and has no
  // clock, so the email starts their first enquiry.
  if (appRows.length === 0) {
    return createNewEnquiryFromInbound({
      item: params.item,
      referenceHint: params.referenceHint,
      existingRowId: params.existingRowId,
      matchedBy: params.matchedBy,
      overrides: params.newEnquiry,
      existing: matchedGuard
        ? { family: fam, guardian: matchedGuard, senderNotOnRecord: params.senderNotOnRecord }
        : undefined,
    });
  }

  let targetApp = params.applicationId
    ? appRows.find((a) => a.id === params.applicationId) ?? null
    : appRows.length === 1
      ? appRows[0]
      : appRows.find((a) => !CLOSED_STAGES.has(a.stage)) ?? appRows[0] ?? null;

  const isClosedApp = Boolean(targetApp && CLOSED_STAGES.has(targetApp.stage));
  const optedOut = matchedGuard
    ? await isGuardianOrEmailOptedOut(matchedGuard.id, normFrom)
    : false;
  const hasPhone = Boolean(matchedGuard?.phonePrimary || matchedGuard?.phoneSecondary);

  const dueAt = await computeInboundTaskDueAt(params.item.receivedAt);
  const hoaId = await findActiveHoAUserId();

  // Item 10: Stopped sender with no phone goes to Head of Admissions
  const taskOwnerId =
    optedOut && !hasPhone
      ? hoaId ?? fam.ownerId
      : fam.ownerId ?? targetApp?.ownerId ?? hoaId;

  const saved = await db.transaction(async (tx) => {
    const noticePrefix = params.senderNotOnRecord
      ? "Sent from an address not on this record.\n\n"
      : "";
    const closedSuffix = isClosedApp && targetApp
      ? ` (about closed ${targetApp.stage} application for ${targetApp.childName})`
      : "";

    const [act] = await tx
      .insert(activities)
      .values({
        familyId: fam.id,
        applicationId: targetApp?.id ?? null,
        type: "email",
        direction: "inbound",
        summary: `Email from ${params.item.fromName || normFrom}: ${params.item.subject}${closedSuffix}`,
        // Part 1 #7: Keep activity body clean; UI displays the "Sent from an address not on this record" badge once
        body: params.item.bodyText,
        externalMessageId: params.item.rfcMessageId ?? params.item.providerMessageId,
        metadata: {
          providerMessageId: params.item.providerMessageId,
          fromEmail: normFrom,
          fromName: params.item.fromName,
          subject: params.item.subject,
          inReplyTo: params.item.inReplyTo,
          senderNotOnRecord: params.senderNotOnRecord,
          isClosedApplicationReply: isClosedApp,
        },
        createdAt: params.item.receivedAt,
      })
      .returning();

    let inboundRow: typeof inboundEmails.$inferSelect;
    if (params.existingRowId) {
      const [upd] = await tx
        .update(inboundEmails)
        .set({
          status: "threaded",
          familyId: fam.id,
          applicationId: targetApp?.id ?? null,
          activityId: act.id,
          ownerId: fam.ownerId,
          senderNotOnRecord: params.senderNotOnRecord,
          needsReply: true,
          matchedBy: params.matchedBy ?? null,
          matchedAt: params.matchedBy ? now : null,
          candidateFamilyIds: [],
          updatedAt: now,
        })
        .where(eq(inboundEmails.id, params.existingRowId))
        .returning();
      inboundRow = upd;
    } else {
      const [ins] = await tx
        .insert(inboundEmails)
        .values({
          provider: "fake",
          providerMessageId: params.item.providerMessageId,
          rfcMessageId: params.item.rfcMessageId,
          inReplyTo: params.item.inReplyTo,
          referencesHeader: params.item.references,
          fromEmail: normFrom,
          fromName: params.item.fromName,
          toEmail: params.item.toEmail,
          subject: params.item.subject,
          bodyText: params.item.bodyText,
          receivedAt: params.item.receivedAt,
          status: "threaded",
          senderNotOnRecord: params.senderNotOnRecord,
          referenceHint: params.referenceHint,
          familyId: fam.id,
          applicationId: targetApp?.id ?? null,
          activityId: act.id,
          ownerId: fam.ownerId,
          needsReply: true,
          matchedBy: params.matchedBy ?? null,
          matchedAt: params.matchedBy ? now : null,
        })
        .returning();
      inboundRow = ins;
    }

    // Update lastActivityAt on open application only (NEVER reopen closed applications — Item 8!)
    if (targetApp && !isClosedApp) {
      await tx
        .update(applications)
        .set({ lastActivityAt: params.item.receivedAt, stalledFlaggedAt: null, updatedAt: now })
        .where(eq(applications.id, targetApp.id));
    }

    // Create follow-up task for owner (or HoA if stopped & no phone — Fix 2a, or bounce-blocked — Fix 4)
    if (taskOwnerId && targetApp?.id) {
      const [activeBounceBlock] = await tx
        .select({ emailNormalised: emailAddressBlocks.emailNormalised })
        .from(emailAddressBlocks)
        .where(
          and(
            eq(emailAddressBlocks.emailNormalised, normFrom),
            isNull(emailAddressBlocks.clearedAt)
          )
        )
        .limit(1);

      if (optedOut && !hasPhone) {
        // Fix 2a: Unreachable parent -> one deduped HoA decision task in working hours
        const [existingUnreach] = await tx
          .select({ id: tasks.id })
          .from(tasks)
          .where(
            and(
              eq(tasks.familyId, fam.id),
              eq(tasks.status, "open"),
              eq(tasks.templateKey, `unreachable_parent:${fam.id}`)
            )
          )
          .limit(1);
        if (!existingUnreach) {
          await tx.insert(tasks).values({
            familyId: fam.id,
            applicationId: targetApp.id,
            type: "other",
            title: "No way to contact this parent: decide whether to keep or close",
            dueAt,
            ownerId: hoaId ?? taskOwnerId,
            status: "open",
            taskKind: "unreachable_parent",
            templateKey: `unreachable_parent:${fam.id}`,
          });
        }
      } else if (activeBounceBlock) {
        // Fix 4: Blocked address wrote to us after a bounce -> HoA task noting it may be working (do NOT auto-clear)
        const hoaOwner = hoaId ?? taskOwnerId;
        const bounceReplyKey = `wrote_after_bounce:${fam.id}:${normFrom}`;
        const [existingBounceReply] = await tx
          .select({ id: tasks.id })
          .from(tasks)
          .where(
            and(
              eq(tasks.familyId, fam.id),
              eq(tasks.status, "open"),
              eq(tasks.templateKey, bounceReplyKey)
            )
          )
          .limit(1);
        if (!existingBounceReply) {
          await tx.insert(tasks).values({
            familyId: fam.id,
            applicationId: targetApp.id,
            type: "other",
            title: `${normFrom} wrote to us after the bounce. It may be working.`.slice(0, 200),
            dueAt,
            ownerId: hoaOwner,
            status: "open",
            taskKind: "bounce_follow_up",
            templateKey: bounceReplyKey,
          });
        }
      } else {
        const taskType: "email" | "call" = optedOut ? "call" : "email";
        let taskTitle: string;
        if (optedOut) {
          taskTitle = `Call ${matchedGuard?.name ?? normFrom} about their email (emails stopped)`;
        } else if (isClosedApp && targetApp) {
          taskTitle = `Parent replied about closed application (${targetApp.childName}) — ${params.item.subject}`;
        } else if (!hasPhone) {
          taskTitle = `Reply to ${matchedGuard?.name ?? normFrom} (ask for phone number)`;
        } else {
          taskTitle = `Reply to ${matchedGuard?.name ?? normFrom} — ${params.item.subject}`;
        }

        await tx.insert(tasks).values({
          familyId: fam.id,
          applicationId: targetApp.id,
          type: taskType,
          title: taskTitle.slice(0, 200),
          dueAt,
          ownerId: taskOwnerId,
          status: "open",
          taskKind: "inbound_email_reply",
          templateKey: `inbound_reply:${inboundRow.id}`,
        });
      }
    }

    // Move any attachments already saved on this inbound email onto the family
    await tx
      .update(inboundAttachments)
      .set({ familyId: fam.id })
      .where(eq(inboundAttachments.inboundEmailId, inboundRow.id));

    return inboundRow;
  });

  if (optedOut && !hasPhone) {
    await alertHoAAndAdmin({
      kind: "stopped_sender_no_phone",
      familyId: fam.id,
      applicationId: targetApp?.id ?? null,
      message: `${matchedGuard?.name ?? normFrom} wrote by email, has stopped emails, and has no phone number on file.`,
      dedupeKey: `stopped_no_phone:${saved.id}`,
    });
  }

  await stopFamilySequences(fam.id, { reason: "Parent replied by email." });

  return saved;
}

/**
 * Creates a brand-new email enquiry from an unknown sender (or promoted from Filtered / Needs matching).
 * Respects Items 6 (clock starts at receivedAt), 9 (contactBasis = 'contacted_by_email', NO 'given' in consents),
 * 10 (stopped sender kept + routed to HoA if no phone), and 11 (phonePrimary = null, task asks for phone).
 */
async function createNewEnquiryFromInbound(params: {
  item: InboundRawMessage;
  referenceHint: string | null;
  existingRowId?: string | null;
  matchedBy?: string | null;
  overrides?: {
    parentName?: string;
    email?: string | null;
    phone?: string | null;
    childName?: string | null;
    gradeId?: string | null;
    possibleDuplicateFamilyId?: string | null;
  };
  /** Adds the enquiry to this family instead of creating one. */
  existing?: {
    family: typeof families.$inferSelect;
    guardian: typeof guardians.$inferSelect;
    senderNotOnRecord: boolean;
  };
}) {
  const normFrom = normaliseEmail(params.item.fromEmail) ?? params.item.fromEmail.trim().toLowerCase();
  const now = new Date();
  const { existing } = params;
  const overrideEmail =
    params.overrides && params.overrides.email !== undefined
      ? normaliseEmail(params.overrides.email)
      : normFrom;
  const guardianEmail = existing
    ? existing.guardian.email
    : overrideEmail && !isNoReplyOrBulkOrOwnAddress(overrideEmail) ? overrideEmail : null;
  const guardianPhone = existing
    ? existing.guardian.phonePrimary ?? existing.guardian.phoneSecondary
    : params.overrides?.phone?.trim()
      ? normaliseKenyanPhone(params.overrides.phone.trim()) ?? params.overrides.phone.trim()
      : null;
  const senderDisplay =
    existing?.guardian.name ||
    params.overrides?.parentName?.trim() ||
    params.item.fromName?.trim() ||
    (guardianEmail ?? normFrom)
      .split("@")[0]
      .replace(/[._-]+/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
  const childName = params.overrides?.childName?.trim() || "Child (to confirm)";
  let sectionId: string | null = null;
  let gradeId: string | null = null;
  if (params.overrides?.gradeId) {
    const [gRow] = await db
      .select({ id: grades.id, sectionId: grades.sectionId })
      .from(grades)
      .where(eq(grades.id, params.overrides.gradeId))
      .limit(1);
    if (gRow) {
      gradeId = gRow.id;
      sectionId = gRow.sectionId;
    }
  }

  const [defaultIntake] = await db
    .select({ id: intakes.id, year: intakes.year })
    .from(intakes)
    .where(eq(intakes.isDefault, true))
    .limit(1);

  const [emailOpt] = guardianEmail
    ? await db
        .select()
        .from(emailOptOuts)
        .where(eq(emailOptOuts.emailNormalised, guardianEmail))
        .limit(1)
    : [];
  const optedOut = Boolean(emailOpt) || Boolean(existing?.guardian.optedOutAll);

  // Assign via default rota (or HoA fallback if none)
  const resolvedOwner = await resolveOwnerForEnquiry({
    existingFamilyId: existing?.family.id,
    gradeId,
  });
  const hoaId = await findActiveHoAUserId();
  const ownerId =
    optedOut && !guardianPhone
      ? hoaId ?? resolvedOwner?.userId ?? null
      : resolvedOwner?.userId ?? hoaId;

  const [cal, emailTargetMins] = await Promise.all([
    loadWorkingCalendarFromDb(db),
    getEmailChannelTargetMinutes(),
  ]);
  // Item 6: Response clock starts at provider's receivedAt (never Date header)
  const firstResponseDueAt = computeChannelResponseDue(
    params.item.receivedAt,
    "email",
    emailTargetMins,
    cal
  );

  const activeDocTypes = await db
    .select({ id: documentTypes.id })
    .from(documentTypes)
    .where(eq(documentTypes.isActive, true));

  const saved = await db.transaction(async (tx) => {
    const reference = await generateApplicationReference(
      tx,
      defaultIntake?.year ?? now.getFullYear()
    );
    const surname = senderDisplay.split(/\s+/).pop() || senderDisplay;
    const [fam] = existing
      ? await tx
          .update(families)
          .set({ ownerId, updatedAt: now })
          .where(eq(families.id, existing.family.id))
          .returning()
      : await tx
          .insert(families)
          .values({
            displayName: `${surname} family`,
            ownerId,
            status: "active",
          })
          .returning();

    if (existing && !existing.senderNotOnRecord && !existing.guardian.contactBasis) {
      await tx
        .update(guardians)
        .set({ contactBasis: "contacted_by_email", contactBasisAt: params.item.receivedAt })
        .where(eq(guardians.id, existing.guardian.id));
    }
    const [guard] = existing
      ? [existing.guardian]
      : await tx
          .insert(guardians)
          .values({
            familyId: fam.id,
            name: senderDisplay,
            relationship: "Parent",
            phonePrimary: guardianPhone, // Item 11: nullable for email-first enquiries
            email: guardianEmail,
            preferredChannel: guardianEmail ? "email" : "phone",
            preferredLanguage: "en",
            contactBasis: "contacted_by_email", // Item 9: NOT a ticked consent in consents ledger!
            contactBasisAt: params.item.receivedAt,
            optedOutAll: optedOut,
            optedOutAt: optedOut ? emailOpt?.optedOutAt ?? now : null,
          })
          .returning();

    await tx
      .update(families)
      .set({ primaryGuardianId: existing?.family.primaryGuardianId ?? guard.id })
      .where(eq(families.id, fam.id));

    const [child] = await tx
      .insert(children)
      .values({
        familyId: fam.id,
        name: childName,
      })
      .returning();

    const [app] = await tx
      .insert(applications)
      .values({
        reference,
        familyId: fam.id,
        childId: child.id,
        sectionId,
        gradeId,
        intakeId: defaultIntake?.id ?? null,
        stage: "new",
        ownerId,
        firstChannel: "email",
        firstSourceLabel: "Admissions email",
        firstResponseDueAt,
        firstResponseStatus: "measured",
        possibleDuplicateFamilyId: params.overrides?.possibleDuplicateFamilyId ?? null,
        lastActivityAt: params.item.receivedAt,
        createdAt: params.item.receivedAt,
      })
      .returning();

    if (activeDocTypes.length > 0) {
      await tx.insert(documents).values(
        activeDocTypes.map((dt) => ({
          applicationId: app.id,
          documentTypeId: dt.id,
          status: "missing" as const,
          version: 1,
          isCurrent: true,
        }))
      );
    }

    await tx.insert(touches).values({
      applicationId: app.id,
      channel: "email",
      sourceLabel: "Admissions email",
      isFirstTouch: true,
      createdAt: params.item.receivedAt,
    });

    const [act] = await tx
      .insert(activities)
      .values({
        familyId: fam.id,
        applicationId: app.id,
        type: "email",
        direction: "inbound",
        summary: `Email enquiry from ${senderDisplay}: ${params.item.subject}`,
        body: params.item.bodyText,
        externalMessageId: params.item.rfcMessageId ?? params.item.providerMessageId,
        metadata: {
          providerMessageId: params.item.providerMessageId,
          fromEmail: normFrom,
          fromName: params.item.fromName,
          subject: params.item.subject,
          senderNotOnRecord: existing?.senderNotOnRecord ?? false,
        },
        createdAt: params.item.receivedAt,
      })
      .returning();

    let inboundRow: typeof inboundEmails.$inferSelect;
    if (params.existingRowId) {
      const [upd] = await tx
        .update(inboundEmails)
        .set({
          status: "new_enquiry",
          senderNotOnRecord: existing?.senderNotOnRecord ?? false,
          familyId: fam.id,
          applicationId: app.id,
          activityId: act.id,
          ownerId,
          needsReply: true,
          matchedBy: params.matchedBy ?? null,
          matchedAt: params.matchedBy ? now : null,
          candidateFamilyIds: [],
          updatedAt: now,
        })
        .where(eq(inboundEmails.id, params.existingRowId))
        .returning();
      inboundRow = upd;
    } else {
      const [ins] = await tx
        .insert(inboundEmails)
        .values({
          provider: "fake",
          providerMessageId: params.item.providerMessageId,
          rfcMessageId: params.item.rfcMessageId,
          inReplyTo: params.item.inReplyTo,
          referencesHeader: params.item.references,
          fromEmail: normFrom,
          fromName: params.item.fromName,
          toEmail: params.item.toEmail,
          subject: params.item.subject,
          bodyText: params.item.bodyText,
          receivedAt: params.item.receivedAt,
          status: "new_enquiry",
          senderNotOnRecord: existing?.senderNotOnRecord ?? false,
          referenceHint: params.referenceHint,
          familyId: fam.id,
          applicationId: app.id,
          activityId: act.id,
          ownerId,
          needsReply: true,
          matchedBy: params.matchedBy ?? null,
          matchedAt: params.matchedBy ? now : null,
        })
        .returning();
      inboundRow = ins;
    }

    if (ownerId) {
      // Fix 2a: Stopped sender with no phone -> HoA unreachable-parent task (never "Call")
      if (optedOut && !guardianPhone) {
        await tx.insert(tasks).values({
          familyId: fam.id,
          applicationId: app.id,
          type: "other",
          title: "No way to contact this parent: decide whether to keep or close",
          dueAt: firstResponseDueAt,
          ownerId: hoaId ?? ownerId,
          status: "open",
          taskKind: "unreachable_parent",
          templateKey: `unreachable_parent:${fam.id}`,
        });
      } else {
        const taskTitle = optedOut
          ? `Call ${senderDisplay} about their email (emails stopped)`
          : guardianPhone
            ? `Follow up with ${senderDisplay}`
            : `Reply to ${senderDisplay} (ask for phone number)`;
        await tx.insert(tasks).values({
          familyId: fam.id,
          applicationId: app.id,
          type: optedOut || (!guardianEmail && guardianPhone) ? "call" : "email",
          title: taskTitle.slice(0, 200),
          dueAt: firstResponseDueAt,
          ownerId,
          status: "open",
          taskKind: "inbound_email_reply",
          templateKey: `inbound_reply:${inboundRow.id}`,
        });
      }
    }

    // Move any attachments already saved on this inbound email onto the new family
    await tx
      .update(inboundAttachments)
      .set({ familyId: fam.id })
      .where(eq(inboundAttachments.inboundEmailId, inboundRow.id));

    return { inboundRow, familyId: fam.id, applicationId: app.id, reference };
  });

  if (optedOut && !guardianPhone) {
    await alertHoAAndAdmin({
      kind: "stopped_sender_no_phone",
      familyId: saved.familyId,
      applicationId: saved.applicationId,
      message: `${senderDisplay} (${normFrom}) emailed admissions, has stopped emails, and has no phone number on file.`,
      dedupeKey: `stopped_no_phone:${saved.inboundRow.id}`,
    });
  }

  await logAudit({
    action: "inbound_email.new_enquiry",
    entityType: "application",
    entityId: saved.applicationId,
    afterJson: {
      familyId: saved.familyId,
      reference: saved.reference,
      inboundEmailId: saved.inboundRow.id,
      receivedAt: params.item.receivedAt.toISOString(),
    },
  });

  return saved.inboundRow;
}

/**
 * Processes a single inbound email in isolation so one bad email never blocks the rest (Item 1).
 */
async function processSingleInboundItem(
  item: InboundRawMessage,
  opts: { canCreateNewEnquiry: boolean }
): Promise<"threaded" | "new_enquiry" | "needs_matching" | "filtered" | "duplicate" | "limit_deferred" | "failed_retry" | "failed_permanent"> {
  // Check if already terminally processed (idempotent duplicate protection)
  const [existing] = await db
    .select()
    .from(inboundEmails)
    .where(eq(inboundEmails.providerMessageId, item.providerMessageId))
    .limit(1);

  if (existing && existing.status !== "retrying") {
    return "duplicate";
  }

  let workingRowId = existing?.id ?? null;

  try {
    // Allow fake inbox to simulate a corrupt/unreadable email for testing Item 1
    const simErr = getHeaderCI(item.headers ?? {}, "X-Simulate-Error");
    if (simErr) {
      throw new Error(simErr);
    }

    const normFrom = normaliseEmail(item.fromEmail);
    if (!normFrom) {
      throw new Error(`Invalid sender email address: "${item.fromEmail}"`);
    }

    const referenceHint = extractReferenceHint(item.subject);

    // 0. Save any attachments first (orphan-free on crash!)
    const simCrashHdr = getHeaderCI(item.headers ?? {}, "X-Simulate-Attachment-Crash");
    const simulateCrashAtIndex =
      simCrashHdr !== null && simCrashHdr !== "" && !Number.isNaN(Number(simCrashHdr))
        ? Number(simCrashHdr)
        : null;

    if (item.attachments && item.attachments.length > 0) {
      if (!workingRowId) {
        const [placeholder] = await db
          .insert(inboundEmails)
          .values({
            provider: "fake",
            providerMessageId: item.providerMessageId,
            rfcMessageId: item.rfcMessageId,
            inReplyTo: item.inReplyTo,
            referencesHeader: item.references,
            fromEmail: normFrom,
            fromName: item.fromName,
            toEmail: item.toEmail,
            subject: item.subject,
            bodyText: item.bodyText,
            receivedAt: item.receivedAt,
            status: "retrying",
            referenceHint,
            needsReply: false,
          })
          .returning({ id: inboundEmails.id });
        workingRowId = placeholder.id;
      }

      const existingAtts = await db
        .select({ id: inboundAttachments.id })
        .from(inboundAttachments)
        .where(eq(inboundAttachments.inboundEmailId, workingRowId))
        .limit(1);
      if (existingAtts.length === 0) {
        await saveInboundAttachmentsForEmail({
          inboundEmailId: workingRowId,
          familyId: null,
          attachments: item.attachments,
          simulateCrashAtIndex,
        });
      }
    }

    // 0b. Bounce / DSN check BEFORE generic filter (mailer-daemon@ would otherwise hit no-reply)
    const parsedBounce = parseBounceNotice(item);
    if (parsedBounce.isBounce) {
      if (!workingRowId) {
        const [ins] = await db
          .insert(inboundEmails)
          .values({
            provider: "fake",
            providerMessageId: item.providerMessageId,
            rfcMessageId: item.rfcMessageId,
            inReplyTo: item.inReplyTo,
            referencesHeader: item.references,
            fromEmail: normFrom,
            fromName: item.fromName,
            toEmail: item.toEmail,
            subject: item.subject,
            bodyText: item.bodyText,
            receivedAt: item.receivedAt,
            status: "filtered",
            filterReason: "unmatched_bounce",
            referenceHint,
            needsReply: false,
          })
          .returning({ id: inboundEmails.id });
        workingRowId = ins.id;
      }
      const bounceRes = await handleBounceInboundEmail({
        item,
        parsed: parsedBounce,
        inboundEmailRowId: workingRowId,
      });
      await db
        .update(inboundEmails)
        .set({
          status: bounceRes.matched ? "ignored" : "filtered",
          filterReason: bounceRes.matched
            ? `bounce_${bounceRes.bounceType}`
            : "unmatched_bounce",
          needsReply: false,
          lastError: null,
          updatedAt: new Date(),
        })
        .where(eq(inboundEmails.id, workingRowId));
      return "filtered";
    }

    // 1. Filter check (Item 2 & 7: never dropped silently; OOO never sets needsReply or stops anything)
    const filterReason = classifyFilteredEmail(item);
    if (filterReason) {
      if (workingRowId) {
        await db
          .update(inboundEmails)
          .set({
            status: "filtered",
            filterReason,
            referenceHint,
            needsReply: false,
            lastError: null,
            updatedAt: new Date(),
          })
          .where(eq(inboundEmails.id, workingRowId));
      } else {
        await db.insert(inboundEmails).values({
          provider: "fake",
          providerMessageId: item.providerMessageId,
          rfcMessageId: item.rfcMessageId,
          inReplyTo: item.inReplyTo,
          referencesHeader: item.references,
          fromEmail: normFrom,
          fromName: item.fromName,
          toEmail: item.toEmail,
          subject: item.subject,
          bodyText: item.bodyText,
          receivedAt: item.receivedAt,
          status: "filtered",
          filterReason,
          referenceHint,
          needsReply: false,
        });
      }
      return "filtered";
    }

    // 1b. Stop-word check (Part 2B)
    const senderFamilies = await findActiveFamiliesByEmail(normFrom);
    const stopCheck = detectStopWord(item.subject, item.bodyText);
    if (stopCheck.isExactStop) {
      await applyPermanentEmailStopByWord({
        normFrom,
        item,
        senderFamilies,
        existingRowId: workingRowId,
      });
      return senderFamilies.length > 0 ? "threaded" : "filtered";
    }

    // 2. Match by reply headers first, WITH Item 4 second check against sender address
    const headerMatch = await matchByReplyHeaders(item.inReplyTo, item.references);

    if (headerMatch) {
      const senderBelongsToHeaderFamily = senderFamilies.includes(headerMatch.familyId);
      if (senderFamilies.length > 0 && !senderBelongsToHeaderFamily) {
        // Item 4: Reply headers point to Family A, but sender is a guardian of Family B -> Needs matching!
        const candidates = Array.from(new Set([headerMatch.familyId, ...senderFamilies]));
        const savedNm = await saveNeedsMatching(item, normFrom, referenceHint, candidates, workingRowId ?? undefined);
        if (stopCheck.hasStopHint && savedNm?.id) {
          await db.update(inboundEmails).set({ stopWordHint: true }).where(eq(inboundEmails.id, savedNm.id));
        }
        return "needs_matching";
      }

      // Sender is either guardian of headerMatch family OR unknown (senderNotOnRecord = true, do NOT add email!)
      const threadedRow = await threadOntoFamily({
        item,
        familyId: headerMatch.familyId,
        applicationId: headerMatch.applicationId,
        senderNotOnRecord: senderFamilies.length === 0,
        referenceHint,
        existingRowId: workingRowId,
      });
      if (stopCheck.hasStopHint && threadedRow?.id) {
        await db.update(inboundEmails).set({ stopWordHint: true }).where(eq(inboundEmails.id, threadedRow.id));
      }
      return "threaded";
    }

    // 3. No header match -> match by exact sender email
    if (senderFamilies.length === 1) {
      const threadedRow = await threadOntoFamily({
        item,
        familyId: senderFamilies[0],
        applicationId: null,
        senderNotOnRecord: false,
        referenceHint,
        existingRowId: workingRowId,
      });
      if (stopCheck.hasStopHint && threadedRow?.id) {
        await db.update(inboundEmails).set({ stopWordHint: true }).where(eq(inboundEmails.id, threadedRow.id));
      }
      return "threaded";
    }

    if (senderFamilies.length > 1) {
      // Multiple families share this address -> Needs matching (never guess!)
      const savedNm = await saveNeedsMatching(item, normFrom, referenceHint, senderFamilies, workingRowId ?? undefined);
      if (stopCheck.hasStopHint && savedNm?.id) {
        await db.update(inboundEmails).set({ stopWordHint: true }).where(eq(inboundEmails.id, savedNm.id));
      }
      return "needs_matching";
    }

    // 4. Unknown sender -> New enquiry (subject to per-run cap, Item 15)
    if (!opts.canCreateNewEnquiry) {
      return "limit_deferred";
    }

    const newRow = await createNewEnquiryFromInbound({
      item,
      referenceHint,
      existingRowId: workingRowId,
    });
    if (stopCheck.hasStopHint && newRow?.id) {
      await db.update(inboundEmails).set({ stopWordHint: true }).where(eq(inboundEmails.id, newRow.id));
    }
    return "new_enquiry";
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Failed to read inbound email";
    const nextFailCount = (existing?.failureCount ?? 0) + 1;
    const isPermanentFail = nextFailCount >= 3;
    const now = new Date();

    if (workingRowId) {
      await db
        .update(inboundEmails)
        .set({
          status: isPermanentFail ? "failed" : "retrying",
          failureCount: nextFailCount,
          lastError: errMsg,
          updatedAt: now,
        })
        .where(eq(inboundEmails.id, workingRowId));
    } else {
      await db.insert(inboundEmails).values({
        provider: "fake",
        providerMessageId: item.providerMessageId,
        rfcMessageId: item.rfcMessageId,
        inReplyTo: item.inReplyTo,
        referencesHeader: item.references,
        fromEmail: item.fromEmail || "unknown",
        fromName: item.fromName,
        toEmail: item.toEmail,
        subject: item.subject || "(no subject)",
        bodyText: item.bodyText,
        receivedAt: item.receivedAt,
        status: isPermanentFail ? "failed" : "retrying",
        failureCount: nextFailCount,
        lastError: errMsg,
        needsReply: false,
      });
    }

    if (isPermanentFail) {
      await alertHoAAndAdmin({
        kind: "inbound_email_failed",
        message: `An incoming email ("${item.subject || "No subject"}") could not be read after 3 attempts and was moved to Emails to sort → Could not be read.`,
        dedupeKey: `inbound_failed:${item.providerMessageId}`,
      });
      return "failed_permanent";
    }

    return "failed_retry";
  }
}

async function saveNeedsMatching(
  item: InboundRawMessage,
  normFrom: string,
  referenceHint: string | null,
  candidateFamilyIds: string[],
  existingRowId?: string
): Promise<{ id: string } | undefined> {
  const now = new Date();
  if (existingRowId) {
    const [upd] = await db
      .update(inboundEmails)
      .set({
        status: "needs_matching",
        referenceHint,
        candidateFamilyIds,
        needsReply: false,
        lastError: null,
        updatedAt: now,
      })
      .where(eq(inboundEmails.id, existingRowId))
      .returning({ id: inboundEmails.id });
    return upd;
  } else {
    const [ins] = await db
      .insert(inboundEmails)
      .values({
        provider: "fake",
        providerMessageId: item.providerMessageId,
        rfcMessageId: item.rfcMessageId,
        inReplyTo: item.inReplyTo,
        referencesHeader: item.references,
        fromEmail: normFrom,
        fromName: item.fromName,
        toEmail: item.toEmail,
        subject: item.subject,
        bodyText: item.bodyText,
        receivedAt: item.receivedAt,
        status: "needs_matching",
        referenceHint,
        candidateFamilyIds,
        needsReply: false,
      })
      .returning({ id: inboundEmails.id });
    return ins;
  }
}

/**
 * Main inbound mailbox sync runner.
 * Item 15: Acquires a PostgreSQL advisory lock on a DEDICATED pg.Client (never a pooled connection),
 * caps new enquiries per run (default 50), purges filtered email content older than 30 days (Item 2),
 * and warns before Needs matching emails pass the email response target (Item 6).
 */
async function isBounceForOwnOutbound(raw: InboundRawMessage): Promise<boolean> {
  const parsed = parseBounceNotice(raw);
  if (!parsed) return false;

  const candidateIds = [
    parsed.originalMessageId,
    raw.inReplyTo,
    ...(raw.references ?? []),
  ]
    .map((v) => v?.trim())
    .filter((v): v is string => Boolean(v));

  if (candidateIds.length > 0) {
    const [byId] = await db
      .select({ id: outboundMessages.id })
      .from(outboundMessages)
      .where(inArray(outboundMessages.externalMessageId, candidateIds))
      .limit(1);
    if (byId) return true;
  }

  const failedRecip = normaliseEmail(parsed.failedRecipient);
  if (failedRecip) {
    const [byRecip] = await db
      .select({ id: outboundMessages.id })
      .from(outboundMessages)
      .where(sql`LOWER(TRIM(${outboundMessages.toEmail})) = ${failedRecip}`)
      .limit(1);
    if (byRecip) return true;
  }

  return false;
}

export async function processInboundMailbox(opts?: {
  now?: Date;
  maxNewEnquiriesPerRun?: number;
  batchLimit?: number;
}): Promise<{
  skipped?: boolean;
  reason?: string;
  fetched: number;
  threaded: number;
  newEnquiries: number;
  needsMatching: number;
  filtered: number;
  failedPermanent: number;
  failedRetry: number;
  limitReached: boolean;
  filteredPurged: number;
  needsMatchingWarned: number;
  attachmentsWarned60d?: number;
  attachmentsDeleted90d?: number;
}> {
  const now = opts?.now ?? new Date();
  const maxNew = opts?.maxNewEnquiriesPerRun ?? DEFAULT_MAX_NEW_ENQUIRIES_PER_RUN;
  const batchLimit = opts?.batchLimit ?? 100;

  // Dedicated connection for advisory lock (Item 15)
  const lockClient = new Client({ connectionString: process.env.DATABASE_URL });
  await lockClient.connect();

  let lockHeld = false;
  try {
    const lockRes = await lockClient.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock($1) AS locked",
      [INBOUND_ADVISORY_LOCK_KEY]
    );
    lockHeld = Boolean(lockRes.rows[0]?.locked);
    if (!lockHeld) {
      return {
        skipped: true,
        reason: "already_running",
        fetched: 0,
        threaded: 0,
        newEnquiries: 0,
        needsMatching: 0,
        filtered: 0,
        failedPermanent: 0,
        failedRetry: 0,
        limitReached: false,
        filteredPurged: 0,
        needsMatchingWarned: 0,
      };
    }

    const { provider, mailboxAddress: configuredMailboxAddr } =
      await resolveInboundMailboxProviderAsync();
    const [syncRow] = await db
      .select()
      .from(mailboxSyncState)
      .where(eq(mailboxSyncState.provider, provider.name))
      .limit(1);

    let fetched = 0;
    let threaded = 0;
    let newEnquiries = 0;
    let needsMatching = 0;
    let filtered = 0;
    let failedPermanent = 0;
    let failedRetry = 0;
    let limitReached = false;

    try {
      const { items, nextCursor } = await provider.fetchNewMessages(
        syncRow?.cursor ?? null,
        batchLimit
      );
      fetched = items.length;

      // For real mailbox receiving (imap, google_workspace, microsoft_365):
      // ignore our own outbound mail, mail from staff accounts, and (outside production)
      // any sender who is not a tester (Settings or EMAIL_ALLOWLIST) except bounces for our own messages.
      const isRealMailboxProvider = provider.name !== "fake";
      let staffEmailSet: Set<string> | null = null;
      let ownAddressSet: Set<string> | null = null;
      let nonProdAllowlist: Set<string> | null = null;
      if (isRealMailboxProvider && items.length > 0) {
        const staffRows = await db.select({ email: users.email }).from(users);
        staffEmailSet = new Set(
          staffRows.map((u) => normaliseEmail(u.email)).filter((e): e is string => Boolean(e))
        );
        ownAddressSet = new Set(
          [
            normaliseEmail(getConfiguredSender().fromAddress),
            normaliseEmail(process.env.MAILBOX_USER),
            normaliseEmail(configuredMailboxAddr),
          ].filter((e): e is string => Boolean(e))
        );
        if (getAppEnv() !== "production") {
          nonProdAllowlist = new Set(
            getEmailDeliveryStatus(await getTesterEmails()).allowlistEntries
          );
        }
      }

      for (const item of items) {
        if (isRealMailboxProvider) {
          const fromNorm = normaliseEmail(item.fromEmail);
          const hasOutboundHeader = Boolean(
            item.headers["x-mec-one-outbound"] || item.headers["X-MEC-ONE-Outbound"]
          );
          if (hasOutboundHeader || (fromNorm && ownAddressSet?.has(fromNorm))) {
            continue;
          }
          if (fromNorm && staffEmailSet?.has(fromNorm) && !parseBounceNotice(item)) {
            continue;
          }
          if (nonProdAllowlist !== null) {
            const allowedSender = Boolean(fromNorm && nonProdAllowlist.has(fromNorm));
            if (!allowedSender) {
              const ownBounce = await isBounceForOwnOutbound(item);
              if (!ownBounce) {
                continue;
              }
            }
          }
        }

        const outcome = await processSingleInboundItem(item, {
          canCreateNewEnquiry: newEnquiries < maxNew,
        });
        if (outcome === "threaded") threaded++;
        else if (outcome === "new_enquiry") newEnquiries++;
        else if (outcome === "needs_matching") needsMatching++;
        else if (outcome === "filtered") filtered++;
        else if (outcome === "failed_permanent") failedPermanent++;
        else if (outcome === "failed_retry") failedRetry++;
        else if (outcome === "limit_deferred") {
          limitReached = true;
        }
      }

      if (limitReached) {
        await alertHoAAndAdmin({
          kind: "inbound_enquiry_limit_reached",
          message: `Inbound email sync reached the limit of ${maxNew} new enquiries in one run. Remaining emails will be processed on the next run; check for unusual email volume.`,
          dedupeKey: `inbound_limit:${now.toISOString().slice(0, 13)}`,
        });
      }

      await db
        .insert(mailboxSyncState)
        .values({
          provider: provider.name,
          cursor: nextCursor,
          lastAttemptAt: now,
          lastSuccessAt: now,
          consecutiveFailures: 0,
          lastError: null,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: mailboxSyncState.provider,
          set: {
            cursor: nextCursor,
            lastAttemptAt: now,
            lastSuccessAt: now,
            consecutiveFailures: 0,
            lastError: null,
            updatedAt: now,
          },
        });
    } catch (syncErr) {
      const errMsg = syncErr instanceof Error ? syncErr.message : "Mailbox sync failed";
      const nextFails = (syncRow?.consecutiveFailures ?? 0) + 1;
      await db
        .insert(mailboxSyncState)
        .values({
          provider: provider.name,
          cursor: syncRow?.cursor ?? null,
          lastAttemptAt: now,
          lastSuccessAt: syncRow?.lastSuccessAt ?? null,
          consecutiveFailures: nextFails,
          lastError: errMsg,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: mailboxSyncState.provider,
          set: {
            lastAttemptAt: now,
            consecutiveFailures: nextFails,
            lastError: errMsg,
            updatedAt: now,
          },
        });
      if (nextFails >= 3) {
        await alertHoAAndAdmin({
          kind: "mailbox_sync_failing",
          message: `Admissions mailbox sync (${provider.name}) has failed ${nextFails} times in a row: ${errMsg}`,
          dedupeKey: `mailbox_sync_fail:${now.toISOString().slice(0, 13)}`,
        });
      }
      throw syncErr;
    }

    // Item 2: Purge filtered email content after 30 days (keep only ID, date, reason)
    const purgeCutoff = new Date(now.getTime() - FILTERED_PURGE_DAYS * 24 * 60 * 60 * 1000);
    const purged = await db
      .update(inboundEmails)
      .set({
        bodyText: null,
        subject: "[Content deleted after 30 days]",
        fromEmail: "[redacted]",
        fromName: null,
        contentPurgedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(inboundEmails.status, "filtered"),
          isNull(inboundEmails.contentPurgedAt),
          lt(inboundEmails.receivedAt, purgeCutoff)
        )
      )
      .returning({ id: inboundEmails.id });

    if (purged.length > 0) {
      await deleteAttachmentsForEmails(purged.map((p) => p.id));
    }

    // Part 2A: Warn at 60 days and delete at 90 days for unfiled attachments
    const attachmentLifecycle = await processAttachmentLifecycle(now);

    // Item 6: Warn before Needs matching emails pass the email response target
    const [cal, emailTargetMins] = await Promise.all([
      loadWorkingCalendarFromDb(db),
      getEmailChannelTargetMinutes(),
    ]);
    const waitingMatch = await db
      .select()
      .from(inboundEmails)
      .where(eq(inboundEmails.status, "needs_matching"));

    let needsMatchingWarned = 0;
    for (const m of waitingMatch) {
      const targetDue = computeChannelResponseDue(m.receivedAt, "email", emailTargetMins, cal);
      const totalMins = Math.max(1, workingMinutesBetween(m.receivedAt, targetDue, cal));
      const elapsedMins = workingMinutesBetween(m.receivedAt, now, cal);
      if (elapsedMins >= totalMins * 0.75 || now.getTime() >= targetDue.getTime()) {
        const overdue = now.getTime() >= targetDue.getTime();
        await alertHoAAndAdmin({
          kind: "needs_matching_sla_warning",
          message: overdue
            ? `An unmatched email ("${m.subject}") has passed the email response target — match it in Emails to sort.`
            : `An unmatched email ("${m.subject}") is approaching the email response target — match it in Emails to sort.`,
          dedupeKey: `needs_match_sla:${m.id}`,
        });
        needsMatchingWarned++;
      }
    }

    return {
      fetched,
      threaded,
      newEnquiries,
      needsMatching,
      filtered,
      failedPermanent,
      failedRetry,
      limitReached,
      filteredPurged: purged.length,
      needsMatchingWarned,
      attachmentsWarned60d: attachmentLifecycle.warned60d,
      attachmentsDeleted90d: attachmentLifecycle.deleted90d,
    };
  } finally {
    if (lockHeld) {
      await lockClient
        .query("SELECT pg_advisory_unlock($1)", [INBOUND_ADVISORY_LOCK_KEY])
        .catch(() => {});
    }
    await lockClient.end().catch(() => {});
  }
}

/**
 * Counts for the "Emails to sort" badge on My day and the 3 tabs (Super Admin & HoA only).
 */
export async function getEmailsToSortCounts(): Promise<{
  needsMatching: number;
  filtered: number;
  failed: number;
  totalActionable: number;
}> {
  const rows = await db
    .select({
      status: inboundEmails.status,
      count: sql<number>`count(*)::int`,
    })
    .from(inboundEmails)
    .where(inArray(inboundEmails.status, ["needs_matching", "filtered", "failed"]))
    .groupBy(inboundEmails.status);

  const byStatus = new Map(rows.map((r) => [r.status, Number(r.count)]));
  const needsMatching = byStatus.get("needs_matching") ?? 0;
  const filtered = byStatus.get("filtered") ?? 0;
  const failed = byStatus.get("failed") ?? 0;

  return {
    needsMatching,
    filtered,
    failed,
    totalActionable: needsMatching + failed,
  };
}

/**
 * Lists items for one tab of "Emails to sort" (Item 3: Super Admin & Head of Admissions only).
 */
export async function listEmailsToSort(tab: SortTab, actor: SessionUser) {
  assertCanSortEmails(actor);
  const now = new Date();
  const [cal, emailTargetMins] = await Promise.all([
    loadWorkingCalendarFromDb(db),
    getEmailChannelTargetMinutes(),
  ]);

  const rows = await db
    .select()
    .from(inboundEmails)
    .where(eq(inboundEmails.status, tab))
    .orderBy(desc(inboundEmails.receivedAt))
    .limit(100);

  // Hydrate candidate families for Needs matching tab
  const allCandIds = Array.from(new Set(rows.flatMap((r) => r.candidateFamilyIds ?? [])));
  const candMap = new Map<
    string,
    { id: string; displayName: string; ownerName: string; childrenSummary: string[] }
  >();

  if (allCandIds.length > 0) {
    const famRows = await db
      .select({
        id: families.id,
        displayName: families.displayName,
        ownerName: users.name,
      })
      .from(families)
      .leftJoin(users, eq(users.id, families.ownerId))
      .where(inArray(families.id, allCandIds));

    const appRows = await db
      .select({
        familyId: applications.familyId,
        childName: children.name,
        reference: applications.reference,
        stage: applications.stage,
      })
      .from(applications)
      .innerJoin(children, eq(children.id, applications.childId))
      .where(and(inArray(applications.familyId, allCandIds), ne(applications.stage, "closed_duplicate")));

    for (const f of famRows) {
      const fApps = appRows
        .filter((a) => a.familyId === f.id)
        .map((a) => `${a.childName} (${a.reference}, ${a.stage.replace(/_/g, " ")})`);
      candMap.set(f.id, {
        id: f.id,
        displayName: f.displayName,
        ownerName: f.ownerName ?? "Unassigned",
        childrenSummary: fApps,
      });
    }
  }

  const emailIds = rows.map((r) => r.id);
  const attRows =
    emailIds.length > 0
      ? await db
          .select({
            id: inboundAttachments.id,
            inboundEmailId: inboundAttachments.inboundEmailId,
            originalFilename: inboundAttachments.originalFilename,
            mimeType: inboundAttachments.mimeType,
            sizeBytes: inboundAttachments.sizeBytes,
            status: inboundAttachments.status,
            blockReason: inboundAttachments.blockReason,
            virusScanned: inboundAttachments.virusScanned,
          })
          .from(inboundAttachments)
          .where(inArray(inboundAttachments.inboundEmailId, emailIds))
          .orderBy(asc(inboundAttachments.createdAt), asc(inboundAttachments.id))
      : [];
  const attByEmail = new Map<string, typeof attRows>();
  for (const a of attRows) {
    const list = attByEmail.get(a.inboundEmailId) ?? [];
    list.push(a);
    attByEmail.set(a.inboundEmailId, list);
  }

  return rows.map((r) => {
    const targetDue = computeChannelResponseDue(r.receivedAt, "email", emailTargetMins, cal);
    const waitingWorkingMins = workingMinutesBetween(r.receivedAt, now, cal);
    const totalTargetMins = Math.max(1, workingMinutesBetween(r.receivedAt, targetDue, cal));
    const isOverdue = tab === "needs_matching" && now.getTime() >= targetDue.getTime();
    const isApproaching =
      tab === "needs_matching" && !isOverdue && waitingWorkingMins >= totalTargetMins * 0.75;

    return {
      id: r.id,
      provider: r.provider,
      providerMessageId: r.providerMessageId,
      fromEmail: r.fromEmail,
      fromName: r.fromName,
      subject: r.subject,
      bodyText: r.bodyText,
      receivedAt: r.receivedAt.toISOString(),
      status: r.status,
      filterReason: r.filterReason,
      failureCount: r.failureCount,
      lastError: r.lastError,
      referenceHint: r.referenceHint,
      stopWordHint: r.stopWordHint,
      contentPurgedAt: r.contentPurgedAt ? r.contentPurgedAt.toISOString() : null,
      waitingWorkingMins,
      targetDueAt: targetDue.toISOString(),
      isOverdue,
      isApproaching,
      attachments: attByEmail.get(r.id) ?? [],
      candidates: (r.candidateFamilyIds ?? [])
        .map((cid) => candMap.get(cid))
        .filter((c): c is NonNullable<typeof c> => Boolean(c)),
    };
  });
}

/**
 * Manually attaches a Needs matching (or Filtered) email to a chosen family.
 */
export async function attachInboundEmailToFamily(
  inboundEmailId: string,
  familyId: string,
  actor: SessionUser,
  newEnquiry?: { childName?: string | null; gradeId?: string | null }
) {
  assertCanSortEmails(actor);
  const [row] = await db
    .select()
    .from(inboundEmails)
    .where(eq(inboundEmails.id, inboundEmailId))
    .limit(1);
  if (!row) throw new NotFoundError("Inbound email not found.");
  if (row.status !== "needs_matching" && row.status !== "filtered") {
    throw new Error("Only Needs matching or Filtered emails can be attached to a family.");
  }
  if (row.contentPurgedAt) {
    throw new Error("This filtered email's content was deleted after 30 days and can no longer be attached.");
  }

  const normFrom = normaliseEmail(row.fromEmail) ?? row.fromEmail;
  const senderFams = await findActiveFamiliesByEmail(normFrom);
  const senderNotOnRecord = !senderFams.includes(familyId);

  const item: InboundRawMessage = {
    providerMessageId: row.providerMessageId,
    rfcMessageId: row.rfcMessageId,
    inReplyTo: row.inReplyTo,
    references: row.referencesHeader ?? [],
    fromEmail: row.fromEmail,
    fromName: row.fromName,
    toEmail: row.toEmail,
    subject: row.subject,
    bodyText: row.bodyText ?? "",
    headers: {},
    receivedAt: row.receivedAt,
  };

  const updated = await threadOntoFamily({
    item,
    familyId,
    applicationId: null,
    senderNotOnRecord,
    referenceHint: row.referenceHint,
    existingRowId: row.id,
    matchedBy: actor.id,
    newEnquiry,
  });

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "inbound_email.matched_to_family",
    entityType: "inbound_email",
    entityId: updated.id,
    afterJson: { familyId, senderNotOnRecord },
  });

  return updated;
}

/**
 * Promotes a Needs matching or Filtered email into a new enquiry ("Make this an enquiry" — Item 2 & 6).
 * Response clock starts from the original receivedAt.
 */
export async function promoteInboundEmailToNewEnquiry(
  inboundEmailId: string,
  actor: SessionUser,
  overrides?: {
    parentName?: string;
    email?: string | null;
    phone?: string | null;
    childName?: string | null;
    gradeId?: string | null;
    duplicateResolution?: "attach" | "separate" | null;
    attachFamilyId?: string | null;
  }
) {
  assertCanSortEmails(actor);
  const [row] = await db
    .select()
    .from(inboundEmails)
    .where(eq(inboundEmails.id, inboundEmailId))
    .limit(1);
  if (!row) throw new NotFoundError("Inbound email not found.");
  if (row.status !== "needs_matching" && row.status !== "filtered") {
    throw new Error("Only Needs matching or Filtered emails can be turned into a new enquiry.");
  }
  if (row.filterReason === "own_message") {
    throw new Error("Own outbound messages cannot be turned into an enquiry.");
  }
  if (row.contentPurgedAt) {
    throw new Error("This filtered email's content was deleted after 30 days.");
  }

  // Part 1 #4: For Filtered emails, never save a no-reply/bulk/own address; require a valid email or phone.
  const suppliedEmail =
    overrides && overrides.email !== undefined
      ? normaliseEmail(overrides.email)
      : row.status === "filtered" && isNoReplyOrBulkOrOwnAddress(row.fromEmail)
        ? null
        : normaliseEmail(row.fromEmail);

  if (suppliedEmail && isNoReplyOrBulkOrOwnAddress(suppliedEmail)) {
    throw new Error(
      "A no-reply, bulk or school email address cannot be saved as a parent's email. Enter the parent's real email or phone number."
    );
  }

  const rawPhone = overrides?.phone?.trim() ?? "";
  const suppliedPhone = rawPhone ? normaliseKenyanPhone(rawPhone) : null;
  if (rawPhone && !suppliedPhone) {
    throw new Error("Enter a valid phone number (for example 0712 345 678 or +254712345678).");
  }

  if (row.status === "filtered" && !suppliedEmail && !suppliedPhone) {
    throw new Error(
      "Enter the parent's email address or phone number before creating an enquiry."
    );
  }

  // Fix 1: Check for existing families matching this phone or email BEFORE creating a duplicate
  const matches = await findPossibleMatches({
    phone: suppliedPhone ?? undefined,
    email: suppliedEmail ?? undefined,
    viewerRole: actor.role,
  });

  if (matches.length > 0) {
    if (overrides?.duplicateResolution === "attach") {
      const targetFamilyId = overrides.attachFamilyId?.trim() || matches[0].familyId;
      return attachInboundEmailToFamily(inboundEmailId, targetFamilyId, actor, {
        childName: overrides.childName,
        gradeId: overrides.gradeId?.trim() || null,
      });
    }
    if (overrides?.duplicateResolution !== "separate") {
      throw new DuplicateMatchError("We may already know this family.", matches);
    }
  }

  const item: InboundRawMessage = {
    providerMessageId: row.providerMessageId,
    rfcMessageId: row.rfcMessageId,
    inReplyTo: row.inReplyTo,
    references: row.referencesHeader ?? [],
    fromEmail: row.fromEmail,
    fromName: row.fromName,
    toEmail: row.toEmail,
    subject: row.subject,
    bodyText: row.bodyText ?? "",
    headers: {},
    receivedAt: row.receivedAt,
  };

  const updated = await createNewEnquiryFromInbound({
    item,
    referenceHint: row.referenceHint,
    existingRowId: row.id,
    matchedBy: actor.id,
    overrides:
      overrides || row.status === "filtered"
        ? {
            parentName: overrides?.parentName?.trim() || undefined,
            email: suppliedEmail,
            phone: suppliedPhone,
            childName: overrides?.childName?.trim() || null,
            gradeId: overrides?.gradeId?.trim() || null,
            possibleDuplicateFamilyId:
              matches.length > 0 && overrides?.duplicateResolution === "separate"
                ? matches[0].familyId
                : null,
          }
        : undefined,
  });

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "inbound_email.promoted_to_enquiry",
    entityType: "inbound_email",
    entityId: updated.id,
    afterJson: { familyId: updated.familyId, applicationId: updated.applicationId },
  });

  return updated;
}

export async function dismissInboundEmail(
  inboundEmailId: string,
  reason: string,
  actor: SessionUser
) {
  assertCanSortEmails(actor);
  const [row] = await db
    .select()
    .from(inboundEmails)
    .where(eq(inboundEmails.id, inboundEmailId))
    .limit(1);
  if (!row) throw new NotFoundError("Inbound email not found.");
  if (!["needs_matching", "filtered", "failed"].includes(row.status)) {
    throw new Error("This email cannot be dismissed.");
  }

  const [updated] = await db
    .update(inboundEmails)
    .set({
      status: "ignored",
      matchedBy: actor.id,
      matchedAt: new Date(),
      needsReply: false,
      updatedAt: new Date(),
    })
    .where(eq(inboundEmails.id, row.id))
    .returning();

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "inbound_email.dismissed",
    entityType: "inbound_email",
    entityId: updated.id,
    afterJson: { previousStatus: row.status, reason: reason.trim() || "Dismissed by staff" },
  });

  return updated;
}

/**
 * Item 13: Officers can remove sensitive text (e.g. health or disciplinary details) from an incoming email.
 * Keeps a note of who did it and when, NEVER storing the removed text anywhere (including audit logs).
 */
export async function redactInboundEmailText(
  inboundEmailId: string,
  params: { redactedBody: string; redactedSubject?: string },
  actor: SessionUser
) {
  if (
    actor.role !== "super_admin" &&
    actor.role !== "head_of_admissions" &&
    actor.role !== "admissions_officer"
  ) {
    throw new ForbiddenError("Your role cannot redact incoming email text.");
  }

  const [row] = await db
    .select()
    .from(inboundEmails)
    .where(eq(inboundEmails.id, inboundEmailId))
    .limit(1);
  if (!row) throw new NotFoundError("Inbound email not found.");
  if (!row.familyId) {
    throw new Error("Only emails attached to a family can be edited here.");
  }

  const { permissions } = await evaluateFamilyAccess(row.familyId, actor);
  if (!permissions.canEdit) {
    throw new ForbiddenError("You can only redact emails on families assigned to you.");
  }

  const cleanBody = params.redactedBody.trim() || "[Sensitive text removed]";
  const cleanSubject = params.redactedSubject?.trim() || row.subject;
  const now = new Date();
  const note = `Sensitive text removed by ${actor.name} on ${formatDateTimeNairobi(now)}.`;

  // Find lines/tokens removed from the old body so we can scrub them from task titles & alerts too (Part 1 #8)
  const oldLines = (row.bodyText ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 4 && !cleanBody.includes(l));

  const [updated] = await db.transaction(async (tx) => {
    const res = await tx
      .update(inboundEmails)
      .set({
        subject: cleanSubject,
        bodyText: cleanBody,
        redactedBy: actor.id,
        redactedAt: now,
        redactedNote: note,
        updatedAt: now,
      })
      .where(eq(inboundEmails.id, row.id))
      .returning();

    // Part 1 #7: Keep activity.body clean (no duplicate redactedNote baked in)
    if (row.activityId) {
      await tx
        .update(activities)
        .set({
          summary: `Email received: ${cleanSubject}`,
          body: cleanBody,
        })
        .where(eq(activities.id, row.activityId));
    }

    // Part 1 #8: Also scrub test_inbox copy so removed text is gone from fake inbox too
    await tx
      .update(testInbox)
      .set({
        subject: cleanSubject,
        bodyText: cleanBody,
      })
      .where(eq(testInbox.providerMessageId, row.providerMessageId));

    // Part 1 #8: Scrub any task titles or alerts for this family that referenced old subject or removed text
    const familyTasks = await tx
      .select({ id: tasks.id, title: tasks.title, templateKey: tasks.templateKey })
      .from(tasks)
      .where(eq(tasks.familyId, row.familyId!));
    for (const t of familyTasks) {
      let nextTitle = t.title;
      if (t.templateKey === `inbound_reply:${row.id}` && cleanSubject !== row.subject) {
        nextTitle = nextTitle.replace(row.subject, cleanSubject);
      }
      for (const removed of oldLines) {
        if (nextTitle.includes(removed)) {
          nextTitle = nextTitle.replaceAll(removed, "[removed]");
        }
      }
      if (nextTitle !== t.title) {
        await tx.update(tasks).set({ title: nextTitle }).where(eq(tasks.id, t.id));
      }
    }

    const familyAlerts = await tx
      .select({ id: inAppAlerts.id, message: inAppAlerts.message })
      .from(inAppAlerts)
      .where(eq(inAppAlerts.familyId, row.familyId!));
    for (const al of familyAlerts) {
      let nextMsg = al.message;
      if (cleanSubject !== row.subject && nextMsg.includes(row.subject)) {
        nextMsg = nextMsg.replaceAll(row.subject, cleanSubject);
      }
      for (const removed of oldLines) {
        if (nextMsg.includes(removed)) {
          nextMsg = nextMsg.replaceAll(removed, "[removed]");
        }
      }
      if (nextMsg !== al.message) {
        await tx.update(inAppAlerts).set({ message: nextMsg }).where(eq(inAppAlerts.id, al.id));
      }
    }

    return res;
  });

  // Audit log records ONLY who did it and when — NEVER the removed text (Item 13)
  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "inbound_email.sensitive_text_removed",
    entityType: "inbound_email",
    entityId: updated.id,
    afterJson: {
      familyId: row.familyId,
      redactedAt: now.toISOString(),
      redactedByName: actor.name,
    },
  });

  return updated;
}

/**
 * Item 12: Keep inbound_emails.owner_id aligned on owner change / deactivation.
 */
export async function syncInboundEmailsOwner(
  familyIds: string[],
  newOwnerId: string | null
) {
  if (familyIds.length === 0) return;
  await db
    .update(inboundEmails)
    .set({ ownerId: newOwnerId, updatedAt: new Date() })
    .where(inArray(inboundEmails.familyId, familyIds));
}

/**
 * Clears `needs_reply` when staff reply to a family by email or log an answered call.
 */
export async function markInboundRepliesAnswered(
  familyId: string,
  applicationId: string | null | undefined,
  now: Date
) {
  const conds = [
    eq(inboundEmails.familyId, familyId),
    eq(inboundEmails.needsReply, true),
  ];
  if (applicationId) {
    conds.push(or(eq(inboundEmails.applicationId, applicationId), isNull(inboundEmails.applicationId))!);
  }
  await db
    .update(inboundEmails)
    .set({ needsReply: false, repliedAt: now, updatedAt: now })
    .where(and(...conds));
}

/**
 * Item 16: Simulate an incoming email into `test_inbox` (local & staging ONLY — refused when APP_ENV=production).
 */
export async function simulateFakeInboundEmail(
  params: {
    fromEmail: string;
    fromName?: string | null;
    subject: string;
    bodyText: string;
    inReplyTo?: string | null;
    references?: string[];
    headers?: Record<string, string>;
    attachments?: Array<{
      filename: string;
      mimeType: string;
      contentBase64: string;
      sizeBytes?: number;
    }>;
    receivedAt?: Date | string;
    providerMessageId?: string;
    runSyncNow?: boolean;
  },
  actor: SessionUser
) {
  if (getAppEnv() === "production") {
    throw new ForbiddenError("Simulating incoming emails is disabled in production.");
  }
  assertCanSortEmails(actor);

  const fromEmail = params.fromEmail.trim();
  const subject = params.subject.trim();
  const bodyText = (params.bodyText ?? "").trim();
  if (!fromEmail || !subject) {
    throw new Error("Sender email and subject are required.");
  }

  const receivedAt = params.receivedAt ? new Date(params.receivedAt) : new Date();
  if (Number.isNaN(receivedAt.getTime())) {
    throw new Error("Invalid receivedAt timestamp.");
  }

  const providerMessageId =
    params.providerMessageId?.trim() || `fake-in-${crypto.randomUUID()}`;
  const rfcMessageId = `<${providerMessageId}@example.invalid>`;

  const [inserted] = await db
    .insert(testInbox)
    .values({
      providerMessageId,
      rfcMessageId,
      inReplyTo: params.inReplyTo?.trim() || null,
      referencesHeader: params.references ?? [],
      fromEmail,
      fromName: params.fromName?.trim() || null,
      toEmail: getConfiguredSender().fromAddress,
      subject,
      bodyText,
      headersJson: params.headers ?? {},
      attachmentsJson: params.attachments ?? [],
      receivedAt,
      createdBy: actor.id,
    })
    .returning();

  let syncResult = null;
  let destination: {
    status: string;
    label: string;
    href: string;
    familyId: string | null;
    familyName: string | null;
  } | null = null;

  if (params.runSyncNow !== false) {
    syncResult = await processInboundMailbox();
    const [imported] = await db
      .select({
        id: inboundEmails.id,
        status: inboundEmails.status,
        familyId: inboundEmails.familyId,
        filterReason: inboundEmails.filterReason,
        stopWordTriggered: inboundEmails.stopWordTriggered,
      })
      .from(inboundEmails)
      .where(eq(inboundEmails.providerMessageId, providerMessageId))
      .limit(1);

    if (imported) {
      let familyName: string | null = null;
      if (imported.familyId) {
        const [f] = await db
          .select({ displayName: families.displayName })
          .from(families)
          .where(eq(families.id, imported.familyId))
          .limit(1);
        familyName = f?.displayName ?? null;
      }

      const FILTER_PLAIN_LABELS: Record<string, string> = {
        own_message: "own outbound message",
        out_of_office: "out-of-office reply",
        auto_reply: "automatic reply",
        newsletter_bulk: "newsletter or bulk email",
        no_reply_sender: "no-reply sender",
        unmatched_bounce: "unmatched bounce notice",
        spam: "flagged as spam",
      };

      if (imported.filterReason?.startsWith("bounce_")) {
        const [bRow] = await db
          .select({ familyId: emailBounces.familyId, bounceType: emailBounces.bounceType, smtpCode: emailBounces.smtpCode })
          .from(emailBounces)
          .where(eq(emailBounces.inboundEmailId, imported.id))
          .limit(1);
        let bounceFamName: string | null = null;
        if (bRow?.familyId) {
          const [bf] = await db
            .select({ displayName: families.displayName })
            .from(families)
            .where(eq(families.id, bRow.familyId))
            .limit(1);
          bounceFamName = bf?.displayName ?? null;
        }
        const famLabel = bounceFamName ?? "the family";
        const bounceLabel =
          imported.filterReason === "bounce_hard"
            ? `Hard bounce recorded for ${famLabel} — address blocked and response clock checked`
            : imported.filterReason === "bounce_soft"
              ? `Temporary bounce noted for ${famLabel} (address not blocked)`
              : `Sender policy problem (5.7.x) for ${famLabel} — Super Admin alerted, parent not blocked`;
        destination = {
          status: imported.filterReason,
          label: bounceLabel,
          href: bRow?.familyId ? `/families/${bRow.familyId}` : "/my-day",
          familyId: bRow?.familyId ?? null,
          familyName: bounceFamName,
        };
      } else if (imported.familyId) {
        destination = {
          status: imported.status,
          label:
            imported.status === "new_enquiry"
              ? `Created new enquiry: ${familyName ?? "Family"}`
              : imported.stopWordTriggered
                ? `Stopped emails for ${familyName ?? "Family"}`
                : `Threaded onto ${familyName ?? "Family"}`,
          href: `/families/${imported.familyId}`,
          familyId: imported.familyId,
          familyName,
        };
      } else if (imported.status === "needs_matching") {
        destination = {
          status: "needs_matching",
          label: "Sent to Emails to sort → Needs matching",
          href: "/emails-to-sort?tab=needs_matching",
          familyId: null,
          familyName: null,
        };
      } else if (imported.status === "filtered") {
        const plainReason =
          (imported.filterReason && FILTER_PLAIN_LABELS[imported.filterReason]) || "filtered";
        destination = {
          status: "filtered",
          label: `Sent to Emails to sort → Filtered (${plainReason})`,
          href: "/emails-to-sort?tab=filtered",
          familyId: null,
          familyName: null,
        };
      } else if (imported.status === "failed" || imported.status === "retrying") {
        destination = {
          status: imported.status,
          label:
            imported.status === "failed"
              ? "Moved to Emails to sort → Could not be read"
              : "Delivery failed (will retry on next sync; moves to Could not be read after 3 attempts)",
          href: "/emails-to-sort?tab=failed",
          familyId: null,
          familyName: null,
        };
      } else if (imported.stopWordTriggered) {
        destination = {
          status: imported.status,
          label: "Recorded permanent email stop for this address (no enquiry created)",
          href: "/settings",
          familyId: null,
          familyName: null,
        };
      } else {
        destination = {
          status: imported.status,
          label: "Email processed",
          href: "/emails-to-sort",
          familyId: null,
          familyName: null,
        };
      }
    }
  }

  return { testInboxRow: inserted, syncResult, destination };
}

export async function getMailboxSyncStatus(actor: SessionUser) {
  assertCanSortEmails(actor);
  const { syncKey, syncRow, receivingEnabled } = await getInboundSyncStatus(
    await getPrimaryMailboxRow()
  );
  const counts = await getEmailsToSortCounts();
  return {
    appEnv: getAppEnv(),
    provider: syncKey,
    receivingEnabled,
    simulationEnabled: getAppEnv() !== "production",
    state: syncRow ?? null,
    counts,
  };
}
