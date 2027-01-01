import { and, asc, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applications,
  emailAddressBlocks,
  emailBounces,
  families,
  guardians,
  inAppAlerts,
  inboundEmails,
  outboundMessages,
  tasks,
  users,
} from "@/db/schema";
import type { SessionUser } from "@/server/auth/session";
import type { InboundRawMessage } from "@/server/adapters/inbound-mailbox-adapter";
import { logAudit } from "./audit-service";
import { ForbiddenError } from "./family-service";
import { normaliseEmail } from "./message-service";
import { stopSequencesForEmailAddress } from "./sequence-service";
import {
  addWorkingMinutes,
  getNextWorkingOpenTime,
  isWithinWorkingHours,
  loadWorkingCalendarFromDb,
} from "./working-time";

export type BounceClassification = "hard" | "soft" | "sender_policy";

export interface ParsedBounceNotice {
  isBounce: boolean;
  smtpCode: string | null;
  classification: BounceClassification | null;
  failedRecipient: string | null;
  originalMessageId: string | null;
  diagnostic: string;
}

function getHeaderCI(headers: Record<string, string>, name: string): string | null {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return null;
}

export function classifySmtpCode(code: string | null, diagnostic: string): BounceClassification {
  if (code) {
    if (/^5\.7\./.test(code)) return "sender_policy";
    if (/^5\.1\.(0|1|2|3|6|10)$/.test(code)) return "hard";
    if (/^5\.2\.2$/.test(code) || /^4\./.test(code)) return "soft";
  }
  const lower = diagnostic.toLowerCase();
  if (
    /spf|dkim|dmarc|policy|relay access denied|not authorized|blocked by spam|5\.7\./i.test(lower)
  ) {
    return "sender_policy";
  }
  if (
    /mailbox full|over quota|temporar|try again later|4\.2\.2|5\.2\.2/i.test(lower)
  ) {
    return "soft";
  }
  if (
    /user unknown|no such user|does not exist|address rejected|unknown recipient|5\.1\.1|5\.1\.2|5\.1\.10/i.test(
      lower
    )
  ) {
    return "hard";
  }
  return "soft";
}

/**
 * Parses an inbound DSN / bounce notice.
 */
export function parseBounceNotice(item: InboundRawMessage): ParsedBounceNotice {
  const normFrom = normaliseEmail(item.fromEmail) ?? "";
  const headers = item.headers ?? {};
  const contentType = (getHeaderCI(headers, "Content-Type") ?? "").toLowerCase();
  const xFailed = getHeaderCI(headers, "X-Failed-Recipients");
  const xBounceCode = getHeaderCI(headers, "X-Bounce-Code");
  const finalRecipientHdr = getHeaderCI(headers, "Final-Recipient");
  const origMsgIdHdr = getHeaderCI(headers, "Original-Message-ID");

  const fromLooksLikeMailerDaemon =
    /^(mailer-daemon|postmaster|mail-daemon|bounce|bounces)@/i.test(normFrom);
  const subjectLooksLikeBounce =
    /\b(delivery status notification|undelivered mail|mail delivery failed|returned mail|delivery failure|undeliverable)\b/i.test(
      item.subject
    );

  const isBounce =
    Boolean(xBounceCode) ||
    Boolean(xFailed) ||
    contentType.includes("delivery-status") ||
    (fromLooksLikeMailerDaemon && subjectLooksLikeBounce);

  if (!isBounce) {
    return {
      isBounce: false,
      smtpCode: null,
      classification: null,
      failedRecipient: null,
      originalMessageId: null,
      diagnostic: "",
    };
  }

  const body = item.bodyText ?? "";

  // Extract SMTP enhanced status code (e.g. 5.1.1, 5.2.2, 4.2.2, 5.7.1)
  const codeMatch =
    xBounceCode?.match(/\b([45]\.\d\.\d{1,2})\b/) ??
    body.match(/\bStatus:\s*([45]\.\d\.\d{1,2})\b/i) ??
    body.match(/\b([45]\.\d\.\d{1,2})\b/);
  const smtpCode = codeMatch ? codeMatch[1] : null;

  // Extract failed recipient
  let failedRecipient =
    normaliseEmail(xFailed) ??
    normaliseEmail(finalRecipientHdr?.replace(/^rfc822;\s*/i, "")) ??
    null;
  if (!failedRecipient) {
    const bodyRecip =
      body.match(/Final-Recipient:\s*(?:rfc822;\s*)?([^\s<>]+@[^\s<>]+)/i) ??
      body.match(/Original-Recipient:\s*(?:rfc822;\s*)?([^\s<>]+@[^\s<>]+)/i) ??
      body.match(/<([^\s<>]+@[^\s<>]+)>/);
    if (bodyRecip) failedRecipient = normaliseEmail(bodyRecip[1]);
  }

  // Extract original Message-ID
  let originalMessageId =
    origMsgIdHdr?.trim() ||
    item.inReplyTo?.trim() ||
    item.references?.[0]?.trim() ||
    null;
  if (!originalMessageId) {
    const midMatch = body.match(/Message-ID:\s*(<[^>\s]+>)/i);
    if (midMatch) originalMessageId = midMatch[1].trim();
  }

  const diagnosticLine =
    body
      .split(/\r?\n/)
      .find((l) => /diagnostic-code|status:|5\.\d\.|4\.\d\.|user unknown|mailbox full|policy/i.test(l))
      ?.trim() || item.subject;

  const classification = classifySmtpCode(smtpCode, `${item.subject} ${body}`);

  return {
    isBounce: true,
    smtpCode,
    classification,
    failedRecipient,
    originalMessageId,
    diagnostic: diagnosticLine.slice(0, 300),
  };
}

/**
 * Handles a detected bounce notice (Part 2C):
 * - MUST match a real outbound email we sent to that address; otherwise returns `{ matched: false }`
 *   so the caller puts it in Filtered and changes nothing.
 * - Hard bounce (5.1.1 / 5.1.2 / 5.1.10 etc.): mark outbound 'bounced', block address, cancel waiting emails,
 *   warn owner, create working-hours call task (or alert HoA if no phone), and reopen response clock if it was the first reply.
 * - Soft bounce (5.2.2 / 4.x.x): note on record, do NOT block, warn owner after 2 within 48 hours.
 * - Sender policy (5.7.x): alert Super Admin, do NOT block parent.
 */
export async function handleBounceInboundEmail(params: {
  item: InboundRawMessage;
  parsed: ParsedBounceNotice;
  inboundEmailRowId: string;
}): Promise<{
  matched: boolean;
  bounceType: BounceClassification | null;
  duplicate?: boolean;
  familyId?: string | null;
}> {
  const { parsed } = params;
  if (!parsed.isBounce || !parsed.failedRecipient || !parsed.classification) {
    return { matched: false, bounceType: null };
  }

  const failedEmail = parsed.failedRecipient;
  const now = new Date();

  // Match against a REAL outbound email we actually sent to `failedEmail`
  let matchedOutbound: typeof outboundMessages.$inferSelect | undefined;
  if (parsed.originalMessageId) {
    const [byMid] = await db
      .select()
      .from(outboundMessages)
      .where(
        and(
          eq(outboundMessages.externalMessageId, parsed.originalMessageId),
          sql`LOWER(${outboundMessages.toEmail}) = ${failedEmail}`
        )
      )
      .limit(1);
    matchedOutbound = byMid;
  } else {
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const [recent] = await db
      .select()
      .from(outboundMessages)
      .where(
        and(
          inArray(outboundMessages.status, ["sent", "bounced"]),
          sql`LOWER(${outboundMessages.toEmail}) = ${failedEmail}`,
          gte(outboundMessages.sentAt, sevenDaysAgo)
        )
      )
      .orderBy(desc(outboundMessages.sentAt))
      .limit(1);
    matchedOutbound = recent;
  }

  // Unmatched bounce -> caller sends to Filtered and changes nothing!
  if (!matchedOutbound) {
    return { matched: false, bounceType: null };
  }

  // Fix 5: Deduplicate repeated bounce notices for the same outbound message
  if (parsed.classification === "hard" && matchedOutbound.status === "bounced") {
    return {
      matched: true,
      bounceType: "hard",
      duplicate: true,
      familyId: matchedOutbound.familyId,
    };
  }
  const existingBounceConds = [
    eq(emailBounces.outboundMessageId, matchedOutbound.id),
    eq(emailBounces.bounceType, parsed.classification),
  ];
  if (parsed.classification !== "hard" && parsed.smtpCode) {
    existingBounceConds.push(eq(emailBounces.smtpCode, parsed.smtpCode));
  }
  const [existingBounce] = await db
    .select({ id: emailBounces.id })
    .from(emailBounces)
    .where(and(...existingBounceConds))
    .limit(1);
  if (existingBounce) {
    return {
      matched: true,
      bounceType: parsed.classification,
      duplicate: true,
      familyId: matchedOutbound.familyId,
    };
  }

  const [bounceRow] = await db
    .insert(emailBounces)
    .values({
      emailNormalised: failedEmail,
      outboundMessageId: matchedOutbound.id,
      inboundEmailId: params.inboundEmailRowId,
      familyId: matchedOutbound.familyId,
      applicationId: matchedOutbound.applicationId,
      bounceType: parsed.classification,
      smtpCode: parsed.smtpCode,
      diagnostic: parsed.diagnostic,
      createdAt: now,
    })
    .returning();

  // 1. SENDER POLICY (5.7.x): our sending issue, NOT the parent — alert Super Admin, do NOT block
  if (parsed.classification === "sender_policy") {
    const admins = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.status, "active"), eq(users.role, "super_admin")));
    for (const a of admins) {
      await db
        .insert(inAppAlerts)
        .values({
          recipientRole: "super_admin",
          recipientUserId: a.id,
          kind: "bounce_sender_policy",
          familyId: matchedOutbound.familyId,
          applicationId: matchedOutbound.applicationId,
          message: `Email sending policy problem (${parsed.smtpCode ?? "5.7.x"}): ${parsed.diagnostic}. Check school SPF/DKIM/DMARC settings. The parent's address was not blocked.`,
          dedupeKey: `bounce_policy:${bounceRow.id}:${a.id}`,
        })
        .onConflictDoNothing();
    }
    await db.insert(activities).values({
      familyId: matchedOutbound.familyId,
      applicationId: matchedOutbound.applicationId,
      type: "system",
      direction: "internal",
      summary: `Email delivery blocked by sender policy (${parsed.smtpCode ?? "5.7.x"})`,
      body: `This looks like a school sending problem rather than the parent's address. Super Admin has been alerted. Details: ${parsed.diagnostic}`,
      createdAt: now,
    });
    return { matched: true, bounceType: "sender_policy", familyId: matchedOutbound.familyId };
  }

  // 2. SOFT / TEMPORARY BOUNCE (5.2.2 mailbox full or 4.x.x): note on record, warn after 2 in 48h, do NOT block
  if (parsed.classification === "soft") {
    await db.insert(activities).values({
      familyId: matchedOutbound.familyId,
      applicationId: matchedOutbound.applicationId,
      type: "system",
      direction: "internal",
      summary: `Temporary email bounce (${parsed.smtpCode ?? "4.x.x"}) for ${failedEmail}`,
      body: `Temporary delivery problem (address not blocked): ${parsed.diagnostic}`,
      createdAt: now,
    });

    const cutoff48h = new Date(now.getTime() - 48 * 60 * 60 * 1000);
    const recentSoft = await db
      .select({ id: emailBounces.id })
      .from(emailBounces)
      .where(
        and(
          eq(emailBounces.emailNormalised, failedEmail),
          eq(emailBounces.bounceType, "soft"),
          gte(emailBounces.createdAt, cutoff48h)
        )
      );

    if (recentSoft.length >= 2 && matchedOutbound.ownerId) {
      await db
        .insert(inAppAlerts)
        .values({
          recipientRole: "admissions_officer",
          recipientUserId: matchedOutbound.ownerId,
          kind: "bounce_soft_repeated",
          familyId: matchedOutbound.familyId,
          applicationId: matchedOutbound.applicationId,
          message: `${failedEmail} has had ${recentSoft.length} temporary delivery failures in the last 48 hours (${parsed.smtpCode ?? "4.x.x"}). Check with the parent by phone if needed.`,
          dedupeKey: `bounce_soft2:${failedEmail}:${now.toISOString().slice(0, 10)}`,
        })
        .onConflictDoNothing();
    }

    return { matched: true, bounceType: "soft", familyId: matchedOutbound.familyId };
  }

  // 3. HARD BOUNCE (5.1.1 / 5.1.2 / 5.1.10 etc.): permanent block + cancel waiting + call task + reopen clock
  await db
    .update(outboundMessages)
    .set({
      status: "bounced",
      bouncedAt: now,
      bounceCode: parsed.smtpCode,
      bounceReason: parsed.diagnostic,
      updatedAt: now,
    })
    .where(eq(outboundMessages.id, matchedOutbound.id));

  await db
    .insert(emailAddressBlocks)
    .values({
      emailNormalised: failedEmail,
      bounceId: bounceRow.id,
      smtpCode: parsed.smtpCode,
      reason: parsed.diagnostic || "Address does not exist",
      blockedAt: now,
      clearedAt: null,
      clearedBy: null,
      clearedReason: null,
    })
    .onConflictDoUpdate({
      target: emailAddressBlocks.emailNormalised,
      set: {
        bounceId: bounceRow.id,
        smtpCode: parsed.smtpCode,
        reason: parsed.diagnostic || "Address does not exist",
        blockedAt: now,
        clearedAt: null,
        clearedBy: null,
        clearedReason: null,
      },
    });

  // Cancel all waiting emails to this address
  await db
    .update(outboundMessages)
    .set({
      status: "cancelled",
      cancelledAt: now,
      cancelReason: `Email address ${failedEmail} bounced permanently (${parsed.smtpCode ?? "hard bounce"}).`,
      nextRetryAt: null,
      updatedAt: now,
    })
    .where(
      and(
        sql`LOWER(${outboundMessages.toEmail}) = ${failedEmail}`,
        inArray(outboundMessages.status, ["queued", "scheduled", "held_quiet_hours", "failed"])
      )
    );

  // Check if this bounced email was the first human reply for any application; if so, REOPEN response clock!
  const affectedApps = await db
    .select({
      id: applications.id,
      familyId: applications.familyId,
      createdAt: applications.createdAt,
    })
    .from(applications)
    .where(eq(applications.firstResponseOutboundMessageId, matchedOutbound.id));

  for (const app of affectedApps) {
    // Only reopen if no other non-bounced human call/meeting/email answered after enquiry creation
    const [otherHumanReply] = await db
      .select({ id: activities.id })
      .from(activities)
      .where(
        and(
          eq(activities.familyId, app.familyId),
          sql`(
            (${activities.type} = 'call' AND ${activities.outcome} = 'answered')
            OR ${activities.type} = 'visit'
          )`,
          gte(activities.createdAt, app.createdAt)
        )
      )
      .limit(1);

    if (!otherHumanReply) {
      await db
        .update(applications)
        .set({
          firstRespondedAt: null,
          firstResponseWorkingMins: null,
          firstResponseOutboundMessageId: null,
          firstResponseReopenedAt: now,
          firstResponseReopenedReason: "bounced_email",
          updatedAt: now,
        })
        .where(eq(applications.id, app.id));
    }
  }

  // Warn owner and create a working-hours call task (or alert HoA if no phone number)
  const [guard] = await db
    .select({ id: guardians.id, name: guardians.name, phonePrimary: guardians.phonePrimary })
    .from(guardians)
    .where(eq(guardians.id, matchedOutbound.guardianId))
    .limit(1);
  const hasPhone = Boolean(guard?.phonePrimary?.trim());

  const [hoa] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.status, "active"), inArray(users.role, ["head_of_admissions", "super_admin"])))
    .orderBy(asc(users.role))
    .limit(1);

  const cal = await loadWorkingCalendarFromDb(db);
  const workingDueAt = isWithinWorkingHours(now, cal)
    ? addWorkingMinutes(now, 60, cal)
    : addWorkingMinutes(getNextWorkingOpenTime(now, cal), 30, cal);

  const targetOwnerId = hasPhone
    ? matchedOutbound.ownerId ?? hoa?.id ?? null
    : hoa?.id ?? matchedOutbound.ownerId ?? null;

  if (matchedOutbound.ownerId) {
    await db
      .insert(inAppAlerts)
      .values({
        recipientRole: "admissions_officer",
        recipientUserId: matchedOutbound.ownerId,
        kind: "bounce_hard",
        familyId: matchedOutbound.familyId,
        applicationId: matchedOutbound.applicationId,
        message: `Email to ${failedEmail} bounced permanently (${parsed.smtpCode ?? "5.1.1"}). Further emails to this address are blocked.${!hasPhone ? " No phone number is on file — Head of Admissions has been notified." : ""}`,
        dedupeKey: `bounce_hard:${bounceRow.id}:${matchedOutbound.ownerId}`,
      })
      .onConflictDoNothing();
  }

  if (!hasPhone && hoa && hoa.id !== matchedOutbound.ownerId) {
    await db
      .insert(inAppAlerts)
      .values({
        recipientRole: "head_of_admissions",
        recipientUserId: hoa.id,
        kind: "bounce_hard_no_phone",
        familyId: matchedOutbound.familyId,
        applicationId: matchedOutbound.applicationId,
        message: `Email to ${guard?.name ?? failedEmail} (${failedEmail}) bounced permanently and the family has no phone number on file.`,
        dedupeKey: `bounce_hard_nophone:${bounceRow.id}:${hoa.id}`,
      })
      .onConflictDoNothing();
  }

  const targetAppId =
    matchedOutbound.applicationId ??
    (
      await db
        .select({ id: applications.id })
        .from(applications)
        .where(eq(applications.familyId, matchedOutbound.familyId))
        .limit(1)
    )[0]?.id ??
    null;

  if (targetOwnerId && targetAppId) {
    await db.insert(tasks).values({
      familyId: matchedOutbound.familyId,
      applicationId: targetAppId,
      type: "call",
      title: hasPhone
        ? `Call ${guard?.name ?? "parent"} — email bounced (${failedEmail})`
        : `No phone number yet — email bounced (${failedEmail}), needs Head of Admissions`,
      dueAt: workingDueAt,
      ownerId: targetOwnerId,
      status: "open",
      taskKind: "bounce_follow_up",
      templateKey: `bounce:${bounceRow.id}`,
    });
  }

  // Tasks belong to an enquiry. An imported parent may have none, so someone is told instead.
  if (!targetAppId && hasPhone && hoa && hoa.id !== matchedOutbound.ownerId) {
    await db
      .insert(inAppAlerts)
      .values({
        recipientRole: "head_of_admissions",
        recipientUserId: hoa.id,
        kind: "bounce_hard",
        familyId: matchedOutbound.familyId,
        message: `Email to ${guard?.name ?? "a parent"} (${failedEmail}) bounced permanently. They have no enquiry yet, so call them for the right address.`,
        dedupeKey: `bounce_hard_no_enquiry:${bounceRow.id}:${hoa.id}`,
      })
      .onConflictDoNothing();
  }

  await db.insert(activities).values({
    familyId: matchedOutbound.familyId,
    applicationId: matchedOutbound.applicationId,
    type: "system",
    direction: "internal",
    summary: `Email bounced permanently (${parsed.smtpCode ?? "5.1.1"}): ${failedEmail}`,
    body: `${parsed.diagnostic}${affectedApps.length > 0 ? " Response clock was reopened from the original enquiry time." : ""}`,
    createdAt: now,
  });

  await stopSequencesForEmailAddress(
    failedEmail,
    `Permanent email bounce (${parsed.smtpCode ?? "5.1.1"}).`
  );

  await logAudit({
    action: "email.hard_bounced",
    entityType: "outbound_message",
    entityId: matchedOutbound.id,
    afterJson: {
      emailNormalised: failedEmail,
      smtpCode: parsed.smtpCode,
      reopenedApplicationIds: affectedApps.map((a) => a.id),
    },
  });

  return { matched: true, bounceType: "hard", familyId: matchedOutbound.familyId };
}

/**
 * Fix 3: Replaces open "email bounced" tasks on a family with "Reply to <parent>" assigned to the family's owner.
 */
export async function replaceBounceTasksWithReplyTask(
  familyId: string,
  guardianName: string,
  now = new Date()
): Promise<number> {
  const openBounceTasks = await db
    .select({ id: tasks.id, applicationId: tasks.applicationId })
    .from(tasks)
    .where(
      and(
        eq(tasks.familyId, familyId),
        eq(tasks.status, "open"),
        sql`(${tasks.taskKind} = 'bounce_follow_up' OR ${tasks.title} ILIKE '%email bounced%')`
      )
    );
  if (openBounceTasks.length === 0) return 0;

  const [fam] = await db
    .select({ ownerId: families.ownerId })
    .from(families)
    .where(eq(families.id, familyId))
    .limit(1);
  let targetOwnerId = fam?.ownerId ?? null;
  if (!targetOwnerId) {
    const [hoa] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.status, "active"), inArray(users.role, ["head_of_admissions", "super_admin"])))
      .orderBy(asc(users.role))
      .limit(1);
    targetOwnerId = hoa?.id ?? null;
  }
  if (!targetOwnerId) return 0;

  const cal = await loadWorkingCalendarFromDb(db);
  const dueAt = isWithinWorkingHours(now, cal)
    ? addWorkingMinutes(now, 60, cal)
    : addWorkingMinutes(getNextWorkingOpenTime(now, cal), 30, cal);

  // Update the first open bounce task in place, cancel any extras
  const [first, ...rest] = openBounceTasks;
  await db
    .update(tasks)
    .set({
      type: "email",
      title: `Reply to ${guardianName || "parent"}`,
      ownerId: targetOwnerId,
      dueAt,
      taskKind: "manual",
      templateKey: null,
    })
    .where(eq(tasks.id, first.id));

  if (rest.length > 0) {
    await db
      .update(tasks)
      .set({ status: "cancelled", completedAt: now, outcome: "Replaced after bounce resolved" })
      .where(inArray(tasks.id, rest.map((r) => r.id)));
  }

  return openBounceTasks.length;
}

/**
 * Allows Super Admin or Head of Admissions to clear a wrong bounce block with a logged reason (Part 2C).
 */
export async function clearEmailBounceBlock(
  params: { email: string; reason: string; familyId?: string | null },
  actor: SessionUser
) {
  if (actor.role !== "super_admin" && actor.role !== "head_of_admissions") {
    throw new ForbiddenError(
      "Only Super Admin and Head of Admissions can clear an email bounce block."
    );
  }

  const norm = normaliseEmail(params.email);
  if (!norm) throw new Error("A valid email address is required.");
  const cleanReason = params.reason.trim();
  if (!cleanReason) {
    throw new Error("A reason is required to clear a bounce block.");
  }

  const now = new Date();
  const [updated] = await db
    .update(emailAddressBlocks)
    .set({
      clearedAt: now,
      clearedBy: actor.id,
      clearedReason: cleanReason,
    })
    .where(and(eq(emailAddressBlocks.emailNormalised, norm), isNull(emailAddressBlocks.clearedAt)))
    .returning();

  if (!updated) {
    throw new Error("No active bounce block found for that email address.");
  }

  // Fix 3: Replace open "email bounced" next step with "Reply to <parent>" assigned to the family's owner
  const affectedGuards = await db
    .select({ familyId: guardians.familyId, name: guardians.name })
    .from(guardians)
    .where(sql`LOWER(${guardians.email}) = ${norm}`);
  const handledFamilies = new Set<string>();
  for (const g of affectedGuards) {
    if (!handledFamilies.has(g.familyId)) {
      handledFamilies.add(g.familyId);
      await replaceBounceTasksWithReplyTask(g.familyId, g.name, now);
    }
  }
  if (params.familyId && !handledFamilies.has(params.familyId)) {
    const [g] = await db
      .select({ name: guardians.name })
      .from(guardians)
      .where(eq(guardians.familyId, params.familyId))
      .limit(1);
    await replaceBounceTasksWithReplyTask(params.familyId, g?.name ?? "parent", now);
  }

  if (params.familyId) {
    await db.insert(activities).values({
      familyId: params.familyId,
      type: "system",
      direction: "internal",
      summary: `Email bounce block cleared for ${norm}`,
      body: `Cleared by ${actor.name}: ${cleanReason}`,
      createdBy: actor.id,
      createdAt: now,
    });
  }

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "email_block.cleared",
    entityType: "email_address_block",
    afterJson: { emailNormalised: norm, reason: cleanReason, familyId: params.familyId ?? null },
  });

  return updated;
}
