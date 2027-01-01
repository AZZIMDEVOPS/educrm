import crypto from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applications,
  children,
  consents,
  documents,
  documentTypes,
  emailAddressBlocks,
  emailOptOuts,
  emailOutbox,
  families,
  grades,
  guardians,
  guardianStopTokens,
  inAppAlerts,
  inboundEmails,
  intakes,
  outboundMessages,
  sections,
  sequenceEnrolments,
  tasks,
  templates,
  users,
  visits,
} from "@/db/schema";
import { APPLICATION_LINK_MARKER } from "@/lib/application-form";
import {
  formatMissingMergeFieldsMessage,
  getRealChildName,
} from "@/lib/sequence-shared";
import type { SessionUser } from "@/server/auth/session";
import {
  EmailSendError,
} from "@/server/adapters/email-adapter";
import { resolveEmailProviderForRecipientAsync } from "./mailbox-connection-service";
import { logAudit } from "./audit-service";
import { recordHumanActivityAndMaybeStopClock } from "./clock-and-jobs-service";
import { readAndValidatePdfDocument } from "./document-service";
import { evaluateFamilyAccess, ForbiddenError, NotFoundError } from "./family-service";
import {
  getHolidaySet,
  getNextAllowedSendTime,
  getQuietHoursConfig,
  isInQuietHours,
} from "./quiet-hours";
import { issueApplicationLink, whyFormUnavailable } from "./application-link-service";
import {
  checkSequenceEligibility,
  handleSequenceDraftCancel,
  onSequenceMessageSent,
  stopFamilySequences,
  stopSequencesForEmailAddress,
} from "./sequence-service";
import {
  buildSafeEmailHtml,
  findUnresolvedPlaceholders,
  formatDateForLanguage,
  formatDocumentNameForLanguage,
  formatGradeForLanguage,
  formatIntakeForLanguage,
  formatUnambiguousTime,
  formatVisitTypeForLanguage,
  renderEmailTemplate,
  sanitiseEmailHeader,
  type TemplateLanguage,
} from "./template-service";
import {
  addWorkingDaysKeepingTime,
  addWorkingMinutes,
  getNextWorkingOpenTime,
  isWithinWorkingHours,
  loadWorkingCalendarFromDb,
} from "./working-time";

export class ContentChangedError extends Error {
  readonly currentMessage: typeof outboundMessages.$inferSelect;
  constructor(message: string, current: typeof outboundMessages.$inferSelect) {
    super(message);
    this.name = "ContentChangedError";
    this.currentMessage = current;
  }
}

export function normaliseEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const clean = email.trim().toLowerCase();
  return clean.includes("@") ? clean : null;
}

export function computeMessageContentHash(params: {
  toEmail: string | null;
  subject: string;
  body: string;
  attachmentDocumentId: string | null;
}): string {
  const payload = JSON.stringify({
    toEmail: (params.toEmail ?? "").trim().toLowerCase(),
    subject: params.subject,
    body: params.body,
    attachmentDocumentId: params.attachmentDocumentId ?? null,
  });
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}

function getAppBaseUrl(): string {
  return (process.env.APP_URL ?? "http://localhost:3000").replace(/\/+$/, "");
}

/**
 * Checks opt-out at BOTH the guardian record level AND the email-address level (Item 10).
 */
export async function isGuardianOrEmailOptedOut(
  guardianId: string,
  email: string | null | undefined
): Promise<boolean> {
  const [g] = await db
    .select({ optedOutAll: guardians.optedOutAll, email: guardians.email })
    .from(guardians)
    .where(eq(guardians.id, guardianId))
    .limit(1);

  if (g?.optedOutAll) return true;

  const norm = normaliseEmail(email ?? g?.email);
  if (!norm) return false;

  const [opt] = await db
    .select({ emailNormalised: emailOptOuts.emailNormalised })
    .from(emailOptOuts)
    .where(eq(emailOptOuts.emailNormalised, norm))
    .limit(1);
  if (opt) return true;

  const [otherGuardian] = await db
    .select({ id: guardians.id })
    .from(guardians)
    .where(and(eq(guardians.optedOutAll, true), sql`LOWER(TRIM(${guardians.email})) = ${norm}`))
    .limit(1);

  return Boolean(otherGuardian);
}

export async function hasActiveMarketingConsent(guardianId: string): Promise<boolean> {
  const [latest] = await db
    .select({ action: consents.action })
    .from(consents)
    .where(and(eq(consents.guardianId, guardianId), eq(consents.purpose, "marketing")))
    .orderBy(desc(consents.createdAt))
    .limit(1);
  return latest?.action === "given";
}

function assertCanManageMessage(
  actor: SessionUser,
  msg: { ownerId: string | null; isBulk: boolean }
) {
  if (actor.role === "super_admin" || actor.role === "head_of_admissions") return;
  if (msg.isBulk) {
    throw new ForbiddenError("Only Head of Admissions or Super Admin can release bulk messages.");
  }
  if (actor.role === "admissions_officer") {
    if (!msg.ownerId) {
      throw new ForbiddenError(
        "This family is unassigned. Head of Admissions must release its messages."
      );
    }
    if (msg.ownerId !== actor.id) {
      throw new ForbiddenError("You can only release messages for families assigned to you.");
    }
    return;
  }
  throw new ForbiddenError("Your role does not have permission to manage outbound messages.");
}

export async function createOwnerAlert(params: {
  ownerId: string | null;
  familyId: string;
  applicationId: string | null;
  kind: string;
  message: string;
  dedupeKey: string;
  alsoNotifyHoA?: boolean;
}) {
  const rows: Array<{
    recipientRole: string;
    recipientUserId: string | null;
    applicationId: string | null;
    familyId: string;
    kind: string;
    message: string;
    dedupeKey: string;
  }> = [];

  if (params.ownerId) {
    rows.push({
      recipientRole: "admissions_officer",
      recipientUserId: params.ownerId,
      applicationId: params.applicationId,
      familyId: params.familyId,
      kind: params.kind,
      message: params.message,
      dedupeKey: `${params.dedupeKey}:owner`,
    });
  }
  if (!params.ownerId || params.alsoNotifyHoA) {
    rows.push({
      recipientRole: "head_of_admissions",
      recipientUserId: null,
      applicationId: params.applicationId,
      familyId: params.familyId,
      kind: params.kind,
      message: params.message,
      dedupeKey: `${params.dedupeKey}:hoa`,
    });
  }

  for (const r of rows) {
    await db.insert(inAppAlerts).values(r).onConflictDoNothing();
  }
}

async function computeWorkingHoursDueAt(now: Date, workingMinsFromNow = 120): Promise<Date> {
  const cal = await loadWorkingCalendarFromDb(db);
  return addWorkingMinutes(now, workingMinsFromNow, cal);
}

/**
 * Fix 3: When a school offer letter is uploaded and verified while an offer email is waiting,
 * switch the waiting email to the verified letter, recompute its contentHash, and return it
 * to 'queued' ("Waiting to release") if it was scheduled.
 */
export async function switchWaitingOfferEmailsToVerifiedLetter(
  applicationId: string,
  verifiedDocumentId: string
): Promise<number> {
  const waiting = await db
    .select()
    .from(outboundMessages)
    .where(
      and(
        eq(outboundMessages.applicationId, applicationId),
        eq(outboundMessages.messageKind, "offer"),
        inArray(outboundMessages.status, [
          "draft",
          "queued",
          "scheduled",
          "held_quiet_hours",
          "failed",
        ])
      )
    );

  if (waiting.length === 0) return 0;

  const now = new Date();
  for (const m of waiting) {
    const newHash = computeMessageContentHash({
      toEmail: m.toEmail,
      subject: m.subject,
      body: m.body,
      attachmentDocumentId: verifiedDocumentId,
    });
    const wasScheduled = m.status === "scheduled" || m.status === "held_quiet_hours";
    await db
      .update(outboundMessages)
      .set({
        attachmentDocumentId: verifiedDocumentId,
        attachmentHasDraftFooter: false,
        contentHash: newHash,
        ...(wasScheduled
          ? {
              status: "queued",
              scheduledReason: null,
              scheduledAfter: null,
              releasedBy: null,
              releasedAt: null,
              quietHoursOverrideBy: null,
              quietHoursOverrideReason: null,
            }
          : {}),
        updatedAt: now,
      })
      .where(eq(outboundMessages.id, m.id));
  }

  return waiting.length;
}

async function createNoEmailCallTask(params: {
  familyId: string;
  applicationId: string;
  ownerId: string | null;
  title: string;
  templateKey: string;
  now?: Date;
}) {
  let effectiveOwnerId = params.ownerId;
  if (!effectiveOwnerId) {
    const [hoa] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.status, "active"), inArray(users.role, ["head_of_admissions", "super_admin"])))
      .limit(1);
    effectiveOwnerId = hoa?.id ?? null;
  }
  if (!effectiveOwnerId) return null;

  const existing = await db
    .select({ id: tasks.id })
    .from(tasks)
    .where(
      and(
        eq(tasks.applicationId, params.applicationId),
        eq(tasks.status, "open"),
        eq(tasks.templateKey, params.templateKey)
      )
    )
    .limit(1);
  if (existing[0]) return existing[0];

  const dueAt = await computeWorkingHoursDueAt(params.now ?? new Date(), 120);

  const [created] = await db
    .insert(tasks)
    .values({
      familyId: params.familyId,
      applicationId: params.applicationId,
      type: "call",
      title: params.title,
      dueAt,
      ownerId: effectiveOwnerId,
      status: "open",
      taskKind: "no_email_fallback",
      templateKey: params.templateKey,
    })
    .returning();
  return created;
}

/**
 * Item 2: Validates offer_issued and offer_reminder emails on BOTH save and release.
 * Ensures the child is at Offer issued, the offer has not expired, the message contains
 * the current offer expiry date, and offer_issued has the current offer letter attached.
 */
async function validateOfferMessageRules(params: {
  templateSlug: string | null;
  messageKind: string;
  applicationId: string | null;
  language: TemplateLanguage;
  subject: string;
  body: string;
  attachmentDocumentId: string | null;
  now: Date;
}): Promise<{
  offerExpiresAt: Date | null;
  resolvedAttachmentDocumentId: string | null;
  resolvedAttachmentHasDraftFooter: boolean;
}> {
  const isOfferIssued = params.templateSlug === "offer_issued";
  const isOfferReminder = params.templateSlug === "offer_reminder";
  const isOfferMsg = isOfferIssued || isOfferReminder || params.messageKind === "offer";

  if (!isOfferMsg) {
    return {
      offerExpiresAt: null,
      resolvedAttachmentDocumentId: params.attachmentDocumentId,
      resolvedAttachmentHasDraftFooter: false,
    };
  }

  if (!params.applicationId) {
    throw new Error("Offer emails must be linked to a child with an active offer.");
  }

  const [app] = await db
    .select({
      id: applications.id,
      stage: applications.stage,
      offerExpiresAt: applications.offerExpiresAt,
      offerLapsedAt: applications.offerLapsedAt,
    })
    .from(applications)
    .where(eq(applications.id, params.applicationId))
    .limit(1);

  if (!app || app.stage !== "offer_issued") {
    throw new Error("Offer emails can only be saved or released for a child at Offer issued.");
  }
  if (app.offerLapsedAt !== null || !app.offerExpiresAt || app.offerExpiresAt <= params.now) {
    throw new Error("This child's offer has expired or lapsed. Extend the offer first.");
  }

  const expectedDateStr = formatDateForLanguage(app.offerExpiresAt, params.language);
  const combined = `${params.subject}\n${params.body}`;
  if (!combined.includes(expectedDateStr)) {
    throw new Error(
      `The offer expiry date in the message must match the child's current offer expiry (${expectedDateStr}).`
    );
  }

  let resolvedAttachmentDocumentId = params.attachmentDocumentId;
  let resolvedAttachmentHasDraftFooter = false;

  if (isOfferIssued || (!isOfferReminder && params.messageKind === "offer")) {
    const [offerDocType] = await db
      .select({ id: documentTypes.id })
      .from(documentTypes)
      .where(eq(documentTypes.slug, "offer_letter"))
      .limit(1);

    const [currentLetter] = offerDocType
      ? await db
          .select()
          .from(documents)
          .where(
            and(
              eq(documents.applicationId, app.id),
              eq(documents.documentTypeId, offerDocType.id),
              eq(documents.isCurrent, true)
            )
          )
          .limit(1)
      : [];

    if (!currentLetter || !currentLetter.storagePath) {
      throw new Error(
        "An offer email requires the current offer letter PDF to be attached. Upload or generate an offer letter first."
      );
    }

    if (!resolvedAttachmentDocumentId) {
      resolvedAttachmentDocumentId = currentLetter.id;
    } else if (resolvedAttachmentDocumentId !== currentLetter.id) {
      throw new Error("The attached offer letter is not the current version for this offer.");
    }

    resolvedAttachmentHasDraftFooter =
      currentLetter.status !== "verified" &&
      (currentLetter.originalFilename ?? "").startsWith("MEC-Offer-Letter-");
  }

  return {
    offerExpiresAt: app.offerExpiresAt,
    resolvedAttachmentDocumentId,
    resolvedAttachmentHasDraftFooter,
  };
}

/**
 * Builds merge field values for a family/application/guardian/visit in the target language (Item 12).
 */
export async function buildMergeFieldValues(params: {
  familyId: string;
  guardianId: string;
  applicationId?: string | null;
  visitId?: string | null;
  language: TemplateLanguage;
  actorName?: string | null;
}): Promise<{
  values: Record<string, string>;
  guardian: typeof guardians.$inferSelect;
  family: typeof families.$inferSelect;
  missingDocTypeIds: string[];
}> {
  const [family] = await db
    .select()
    .from(families)
    .where(eq(families.id, params.familyId))
    .limit(1);
  if (!family) throw new NotFoundError("Family not found.");

  const [guardian] = await db
    .select()
    .from(guardians)
    .where(and(eq(guardians.id, params.guardianId), eq(guardians.familyId, params.familyId)))
    .limit(1);
  if (!guardian) throw new NotFoundError("Guardian not found.");

  let ownerName = params.actorName ?? "Admissions Office";
  if (family.ownerId) {
    const [own] = await db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, family.ownerId))
      .limit(1);
    if (own?.name) ownerName = own.name;
  }

  const values: Record<string, string> = {
    guardian_name: guardian.name,
    officer_name: ownerName,
  };

  let missingDocTypeIds: string[] = [];

  if (params.applicationId) {
    const [appRow] = await db
      .select({
        app: applications,
        childName: children.name,
        gradeName: grades.name,
        intakeName: intakes.name,
        sectionSlug: sections.slug,
      })
      .from(applications)
      .innerJoin(children, eq(children.id, applications.childId))
      .leftJoin(grades, eq(grades.id, applications.gradeId))
      .leftJoin(intakes, eq(intakes.id, applications.intakeId))
      .leftJoin(sections, eq(sections.id, applications.sectionId))
      .where(eq(applications.id, params.applicationId))
      .limit(1);

    if (appRow) {
      const realChildName = getRealChildName(appRow.childName);
      if (realChildName) {
        values.child_name = realChildName;
      }
      values.reference = appRow.app.reference;
      if (!whyFormUnavailable(appRow.app)) {
        values.application_link = APPLICATION_LINK_MARKER;
      }
      if (appRow.gradeName) {
        values.grade = formatGradeForLanguage(appRow.gradeName, params.language);
      }
      if (appRow.intakeName) {
        values.intake = formatIntakeForLanguage(appRow.intakeName, params.language);
      }
      if (appRow.app.offerExpiresAt) {
        values.offer_expiry = formatDateForLanguage(appRow.app.offerExpiresAt, params.language);
      }

      // Compute currently missing/rejected required documents
      const docRows = await db
        .select({
          docTypeId: documents.documentTypeId,
          status: documents.status,
          docName: documentTypes.name,
          exemptSlugs: documentTypes.exemptSectionSlugs,
          requiredStage: documentTypes.requiredBeforeStage,
        })
        .from(documents)
        .innerJoin(documentTypes, eq(documentTypes.id, documents.documentTypeId))
        .where(and(eq(documents.applicationId, params.applicationId), eq(documents.isCurrent, true)));

      const missingList = docRows.filter((d) => {
        if (!d.requiredStage) return false;
        if (appRow.sectionSlug && Array.isArray(d.exemptSlugs) && d.exemptSlugs.includes(appRow.sectionSlug)) {
          return false;
        }
        return d.status === "missing" || d.status === "rejected";
      });
      missingDocTypeIds = missingList.map((d) => d.docTypeId);
      if (missingList.length > 0) {
        values.missing_documents = missingList
          .map((d) => `- ${formatDocumentNameForLanguage(d.docName, params.language)}`)
          .join("\n");
      }
    }
  }

  // Fix 2: Populate visit merge fields from explicit visitId OR the child's next upcoming booked visit
  let resolvedVisit: typeof visits.$inferSelect | null = null;
  if (params.visitId) {
    const [v] = await db.select().from(visits).where(eq(visits.id, params.visitId)).limit(1);
    resolvedVisit = v ?? null;
  } else if (params.applicationId) {
    const [nextV] = await db
      .select()
      .from(visits)
      .where(
        and(
          eq(visits.applicationId, params.applicationId),
          inArray(visits.status, ["booked", "rescheduled"]),
          sql`${visits.startsAt} > NOW()`
        )
      )
      .orderBy(asc(visits.startsAt))
      .limit(1);
    resolvedVisit = nextV ?? null;
  }
  if (resolvedVisit) {
    values.visit_type = formatVisitTypeForLanguage(resolvedVisit.type, params.language);
    values.visit_date = formatDateForLanguage(resolvedVisit.startsAt, params.language);
    values.visit_time = formatUnambiguousTime(resolvedVisit.startsAt);
  }

  return { values, guardian, family, missingDocTypeIds };
}

/**
 * Review Item 3: Server-side permission-checked preview for the composer (`POST /api/messages` action="preview").
 * Enforces the exact same role + ownership rules as drafting a message.
 */
export async function previewOutboundMessage(
  params: {
    familyId: string;
    guardianId: string;
    applicationId?: string | null;
    visitId?: string | null;
    templateId?: string | null;
    language?: TemplateLanguage;
    subject?: string;
    body?: string;
  },
  actor: SessionUser
) {
  if (
    actor.role !== "super_admin" &&
    actor.role !== "head_of_admissions" &&
    actor.role !== "admissions_officer"
  ) {
    throw new ForbiddenError("Your role cannot preview family messages.");
  }
  if (!params.familyId) {
    throw new Error("familyId is required.");
  }
  const { permissions } = await evaluateFamilyAccess(params.familyId, actor);
  if (!permissions.canEdit) {
    throw new ForbiddenError("You can only preview messages for families assigned to you.");
  }

  const lang: TemplateLanguage = params.language === "sw" ? "sw" : "en";
  const { values } = await buildMergeFieldValues({
    familyId: params.familyId,
    guardianId: params.guardianId,
    applicationId: params.applicationId ?? null,
    visitId: params.visitId ?? null,
    language: lang,
    actorName: actor.name,
  });

  let subjectTpl = params.subject ?? "";
  let bodyTpl = params.body ?? "";
  if (params.templateId) {
    const [tpl] = await db
      .select()
      .from(templates)
      .where(eq(templates.id, params.templateId))
      .limit(1);
    if (!tpl) throw new NotFoundError("Template not found.");
    subjectTpl = tpl.subject;
    bodyTpl = tpl.body;
  }

  return renderEmailTemplate(subjectTpl, bodyTpl, values);
}

export async function isEmailBounceBlocked(
  emailRaw: string | null | undefined
): Promise<{ blocked: boolean; reason: string | null; smtpCode: string | null }> {
  const email = normaliseEmail(emailRaw);
  if (!email) return { blocked: false, reason: null, smtpCode: null };
  const [row] = await db
    .select({
      reason: emailAddressBlocks.reason,
      smtpCode: emailAddressBlocks.smtpCode,
      clearedAt: emailAddressBlocks.clearedAt,
    })
    .from(emailAddressBlocks)
    .where(and(eq(emailAddressBlocks.emailNormalised, email), isNull(emailAddressBlocks.clearedAt)))
    .limit(1);
  if (!row) return { blocked: false, reason: null, smtpCode: null };
  return { blocked: true, reason: row.reason, smtpCode: row.smtpCode };
}

/**
 * Drafts a manual message into the approval queue (`queued`) — NEVER sends directly (Rule 1).
 */
export async function draftOutboundMessage(
  params: {
    familyId: string;
    guardianId: string;
    applicationId?: string | null;
    templateId?: string | null;
    language?: TemplateLanguage;
    category?: "service" | "marketing";
    subject: string;
    body: string;
    messageKind?:
      | "manual"
      | "visit_confirmation"
      | "visit_reminder"
      | "missing_documents"
      | "application_link"
      | "offer";
    visitId?: string | null;
    visitStartsAtSnapshot?: Date | null;
    offerExpiresAtSnapshot?: Date | null;
    missingDocTypeIds?: string[] | null;
    attachmentDocumentId?: string | null;
    attachmentHasDraftFooter?: boolean;
    inReplyTo?: string | null;
    referencesHeader?: string | null;
    replyToInboundEmailId?: string | null;
    idempotencyKey?: string | null;
  },
  actor: SessionUser
) {
  const { family, permissions } = await evaluateFamilyAccess(params.familyId, actor);
  if (actor.role === "front_office" || actor.role === "leadership" || actor.role === "marketing") {
    throw new ForbiddenError("Your role cannot draft family messages.");
  }
  if (!permissions.canEdit) {
    throw new ForbiddenError("You can only draft messages for families assigned to you.");
  }

  const [guardian] = await db
    .select()
    .from(guardians)
    .where(and(eq(guardians.id, params.guardianId), eq(guardians.familyId, params.familyId)))
    .limit(1);
  if (!guardian) throw new NotFoundError("Guardian not found.");

  const toEmail = normaliseEmail(guardian.email);
  if (!toEmail) {
    throw new Error("This guardian has no email address on file. Add an email or create a call task instead.");
  }

  if (await isGuardianOrEmailOptedOut(guardian.id, toEmail)) {
    throw new Error("This guardian or email address has stopped all messages. No email can be drafted.");
  }

  const bounceBlock = await isEmailBounceBlocked(toEmail);
  if (bounceBlock.blocked) {
    throw new Error(
      `This email address is blocked after a permanent bounce (${bounceBlock.smtpCode ?? "bounce"}): ${bounceBlock.reason ?? "address does not exist"}. Correct the guardian's email or ask Head of Admissions to clear the block.`
    );
  }

  let resolvedInReplyTo = params.inReplyTo ?? null;
  let resolvedReferences = params.referencesHeader ?? null;
  let resolvedReplyInboundId: string | null = null;
  if (params.replyToInboundEmailId) {
    const [inRow] = await db
      .select({
        id: inboundEmails.id,
        familyId: inboundEmails.familyId,
        rfcMessageId: inboundEmails.rfcMessageId,
        referencesHeader: inboundEmails.referencesHeader,
      })
      .from(inboundEmails)
      .where(
        and(
          eq(inboundEmails.id, params.replyToInboundEmailId),
          eq(inboundEmails.familyId, params.familyId)
        )
      )
      .limit(1);
    if (inRow) {
      resolvedReplyInboundId = inRow.id;
      if (!resolvedInReplyTo && inRow.rfcMessageId) {
        resolvedInReplyTo = inRow.rfcMessageId;
      }
      if (!resolvedReferences) {
        const refs = [...(inRow.referencesHeader ?? [])];
        if (inRow.rfcMessageId && !refs.includes(inRow.rfcMessageId)) {
          refs.push(inRow.rfcMessageId);
        }
        resolvedReferences = refs.length > 0 ? refs.join(" ") : null;
      }
    }
  }

  let templateVersion: number | null = null;
  let templateSlug: string | null = null;
  let effectiveCategory: "service" | "marketing" = params.category ?? "service";
  let effectiveLang: TemplateLanguage =
    params.language ?? (guardian.preferredLanguage === "sw" ? "sw" : "en");
  let templateEdited = false;

  if (params.templateId) {
    const [tpl] = await db
      .select()
      .from(templates)
      .where(eq(templates.id, params.templateId))
      .limit(1);
    if (!tpl) throw new NotFoundError("Template not found.");
    templateVersion = tpl.version;
    templateSlug = tpl.slug;
    effectiveCategory = tpl.category;
    effectiveLang = tpl.language === "sw" ? "sw" : "en";

    // Detect if officer edited the rendered template wording (Item 13)
    const { values } = await buildMergeFieldValues({
      familyId: params.familyId,
      guardianId: params.guardianId,
      applicationId: params.applicationId,
      visitId: params.visitId,
      language: effectiveLang,
      actorName: actor.name,
    });
    const rendered = renderEmailTemplate(tpl.subject, tpl.body, values);
    if (
      sanitiseEmailHeader(params.subject) !== rendered.subject ||
      params.body.trim() !== rendered.bodyText.trim()
    ) {
      templateEdited = true;
    }
  }

  if (effectiveCategory === "marketing") {
    const okMarketing = await hasActiveMarketingConsent(guardian.id);
    if (!okMarketing) {
      throw new Error(
        "Marketing messages can only be sent to guardians with active school-news (marketing) consent."
      );
    }
  }

  const cleanSubject = sanitiseEmailHeader(params.subject);
  const cleanBody = params.body.trim();
  if (!cleanSubject || !cleanBody) {
    throw new Error("Subject and message body are required.");
  }

  const isOfferTemplate = templateSlug === "offer_issued" || templateSlug === "offer_reminder";
  const kind = params.messageKind ?? (isOfferTemplate ? "offer" : "manual");

  // Item 2: Validate offer_issued and offer_reminder rules on save
  const offerCheck = await validateOfferMessageRules({
    templateSlug,
    messageKind: kind,
    applicationId: params.applicationId ?? null,
    language: effectiveLang,
    subject: cleanSubject,
    body: cleanBody,
    attachmentDocumentId: params.attachmentDocumentId ?? null,
    now: new Date(),
  });

  const effectiveAttachmentDocId = offerCheck.resolvedAttachmentDocumentId;
  const effectiveAttachmentHasDraftFooter =
    params.attachmentHasDraftFooter ?? offerCheck.resolvedAttachmentHasDraftFooter;
  const effectiveOfferExpiresSnapshot =
    params.offerExpiresAtSnapshot ?? offerCheck.offerExpiresAt;

  // Item 14: Only a reply written or chosen by a person for that family stops the response clock.
  const countsAsHumanReply = kind === "manual" || kind === "visit_confirmation" || kind === "missing_documents" || kind === "application_link" || kind === "offer";

  const contentHash = computeMessageContentHash({
    toEmail,
    subject: cleanSubject,
    body: cleanBody,
    attachmentDocumentId: effectiveAttachmentDocId,
  });

  if (params.idempotencyKey) {
    const [existing] = await db
      .select()
      .from(outboundMessages)
      .where(eq(outboundMessages.idempotencyKey, params.idempotencyKey))
      .limit(1);
    if (existing) return existing;
  }

  const [created] = await db
    .insert(outboundMessages)
    .values({
      familyId: family.id,
      applicationId: params.applicationId ?? null,
      guardianId: guardian.id,
      ownerId: family.ownerId,
      toEmail,
      channel: "email",
      language: effectiveLang,
      templateId: params.templateId ?? null,
      templateVersion,
      category: effectiveCategory,
      messageKind: kind,
      countsAsHumanReply,
      templateEdited,
      subject: cleanSubject,
      body: cleanBody,
      contentHash,
      status: "queued",
      draftedBy: actor.id,
      visitId: params.visitId ?? null,
      visitStartsAtSnapshot: params.visitStartsAtSnapshot ?? null,
      offerExpiresAtSnapshot: effectiveOfferExpiresSnapshot,
      missingDocTypeIds: params.missingDocTypeIds ?? null,
      attachmentDocumentId: effectiveAttachmentDocId,
      attachmentHasDraftFooter: effectiveAttachmentHasDraftFooter,
      inReplyTo: resolvedInReplyTo,
      referencesHeader: resolvedReferences,
      replyToInboundEmailId: resolvedReplyInboundId,
      idempotencyKey: params.idempotencyKey ?? null,
    })
    .returning();

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "message.drafted",
    entityType: "outbound_message",
    entityId: created.id,
    afterJson: {
      familyId: family.id,
      guardianId: guardian.id,
      category: effectiveCategory,
      messageKind: kind,
      templateVersion,
      templateEdited,
    },
  });

  return created;
}

/**
 * Edits a waiting (`queued` or `scheduled`) message.
 * Item 5: Editing a released message that is still waiting (`scheduled`) returns it to `queued` for a new release!
 * Item 13: Records `templateEdited = true` when template wording is edited.
 */
export async function editOutboundMessage(
  messageId: string,
  params: { subject: string; body: string },
  actor: SessionUser
) {
  const [msg] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.id, messageId))
    .limit(1);
  if (!msg) throw new NotFoundError("Message not found.");

  assertCanManageMessage(actor, msg);

  if (
    msg.status !== "draft" &&
    msg.status !== "queued" &&
    msg.status !== "scheduled" &&
    msg.status !== "held_quiet_hours" &&
    msg.status !== "failed"
  ) {
    throw new Error("Only waiting or failed messages can be edited.");
  }

  const cleanSubject = sanitiseEmailHeader(params.subject);
  const cleanBody = params.body.trim();
  if (!cleanSubject || !cleanBody) {
    throw new Error("Subject and message body are required.");
  }

  const returnedToQueue =
    msg.status === "scheduled" || msg.status === "held_quiet_hours";
  const wasEdited = cleanSubject !== msg.subject || cleanBody !== msg.body;
  const newHash = computeMessageContentHash({
    toEmail: msg.toEmail,
    subject: cleanSubject,
    body: cleanBody,
    attachmentDocumentId: msg.attachmentDocumentId,
  });

  const [updated] = await db
    .update(outboundMessages)
    .set({
      subject: cleanSubject,
      body: cleanBody,
      contentHash: newHash,
      templateEdited: msg.templateId ? msg.templateEdited || wasEdited : msg.templateEdited,
      status: "queued",
      errorMessage: null,
      scheduledReason: null,
      scheduledAfter: null,
      releasedBy: returnedToQueue ? null : msg.releasedBy,
      releasedAt: returnedToQueue ? null : msg.releasedAt,
      quietHoursOverrideBy: returnedToQueue ? null : msg.quietHoursOverrideBy,
      quietHoursOverrideReason: returnedToQueue ? null : msg.quietHoursOverrideReason,
      updatedAt: new Date(),
    })
    .where(eq(outboundMessages.id, messageId))
    .returning();

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "message.edited",
    entityType: "outbound_message",
    entityId: updated.id,
    beforeJson: { status: msg.status, contentHash: msg.contentHash },
    afterJson: {
      status: updated.status,
      contentHash: updated.contentHash,
      returnedToQueue,
      templateEdited: updated.templateEdited,
    },
  });

  return { message: updated, returnedToQueue };
}

export async function cancelOutboundMessage(
  messageId: string,
  reason: string,
  actor: SessionUser,
  sequenceCancelMode?: "skip" | "stop"
) {
  const [msg] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.id, messageId))
    .limit(1);
  if (!msg) throw new NotFoundError("Message not found.");

  assertCanManageMessage(actor, msg);

  if (msg.status === "sent" || msg.status === "sending" || msg.status === "cancelled") {
    throw new Error("This message can no longer be cancelled.");
  }

  const now = new Date();
  const [updated] = await db
    .update(outboundMessages)
    .set({
      status: "cancelled",
      cancelledBy: actor.id,
      cancelledAt: now,
      cancelReason: reason.trim() || "Cancelled by staff",
      nextRetryAt: null,
      updatedAt: now,
    })
    .where(eq(outboundMessages.id, messageId))
    .returning();

  // Rule 9: Sequence draft cancel either skips this step or stops the sequence
  if (updated.messageKind === "sequence" && updated.sequenceEnrolmentId) {
    await handleSequenceDraftCancel(
      updated.sequenceEnrolmentId,
      updated.sequenceStepOrder ?? 1,
      sequenceCancelMode === "skip" ? "skip" : "stop",
      updated.cancelReason ?? "Cancelled by staff",
      actor
    );
  }

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "message.cancelled",
    entityType: "outbound_message",
    entityId: updated.id,
    afterJson: {
      cancelReason: updated.cancelReason,
      sequenceCancelMode: updated.sequenceEnrolmentId ? sequenceCancelMode ?? "stop" : undefined,
    },
  });

  return updated;
}

/**
 * Generates a fresh opaque stop token for a specific outbound email (Item 9).
 * Stores ONLY the SHA-256 hash in `guardian_stop_tokens`; older tokens keep working.
 */
async function createFreshStopUrl(params: {
  guardianId: string;
  emailNormalised: string;
  outboundMessageId: string;
}): Promise<string> {
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
  await db.insert(guardianStopTokens).values({
    guardianId: params.guardianId,
    emailNormalised: params.emailNormalised,
    tokenHash,
    outboundMessageId: params.outboundMessageId,
  });
  return `${getAppBaseUrl()}/stop/${rawToken}`;
}

/**
 * Verifies all pre-send invariants right before dispatching (Item 3, 6, 7 & Rule 4, 7).
 */
/** The real link is only made when the email leaves, so check first that it can be. */
async function findApplicationLinkProblem(
  msg: typeof outboundMessages.$inferSelect
): Promise<string | null> {
  if (!msg.body.includes(APPLICATION_LINK_MARKER)) {
    return msg.messageKind === "application_link"
      ? `The form link is missing. Put ${APPLICATION_LINK_MARKER} back where the link should go.`
      : null;
  }
  const [app] = msg.applicationId
    ? await db.select().from(applications).where(eq(applications.id, msg.applicationId)).limit(1)
    : [];
  const unavailable = app
    ? whyFormUnavailable(app)
    : "Choose which child the email is about when you write it.";
  return unavailable ? `The application form link cannot be sent. ${unavailable}` : null;
}

async function verifyFactsBeforeSend(
  msg: typeof outboundMessages.$inferSelect,
  deliveryMode: "outbox" | "live",
  now: Date
): Promise<{ ok: true } | { ok: false; cancelReason: string; hardBlock?: boolean }> {
  const toEmail = normaliseEmail(msg.toEmail);
  if (!toEmail) {
    return { ok: false, cancelReason: "Recipient has no valid email address." };
  }

  if (await isGuardianOrEmailOptedOut(msg.guardianId, toEmail)) {
    return { ok: false, cancelReason: "Guardian or email address has stopped all messages." };
  }

  const bounceBlock = await isEmailBounceBlocked(toEmail);
  if (bounceBlock.blocked) {
    return {
      ok: false,
      cancelReason: `Email address is blocked after a permanent bounce (${bounceBlock.smtpCode ?? "bounce"}).`,
    };
  }

  if (msg.isBulk) {
    const [fam] = await db
      .select({ status: families.status })
      .from(families)
      .where(eq(families.id, msg.familyId))
      .limit(1);
    if (!fam || fam.status !== "active") {
      return { ok: false, cancelReason: "Family record was merged or is no longer active." };
    }
  }

  if (msg.category === "marketing") {
    const okMkt = await hasActiveMarketingConsent(msg.guardianId);
    if (!okMkt) {
      return { ok: false, cancelReason: "Guardian does not have active marketing consent." };
    }
  }

  const unresolved = findUnresolvedPlaceholders(msg.subject, msg.body);
  if (unresolved.length > 0) {
    return {
      ok: false,
      cancelReason: formatMissingMergeFieldsMessage(unresolved),
      hardBlock: true,
    };
  }

  const linkProblem = await findApplicationLinkProblem(msg);
  if (linkProblem) return { ok: false, cancelReason: linkProblem, hardBlock: true };

  // Item 3: Live mode refuses unapproved templates and offer letters with draft footer
  if (deliveryMode === "live") {
    if (msg.templateId) {
      const [tpl] = await db
        .select({ approvalStatus: templates.approvalStatus })
        .from(templates)
        .where(eq(templates.id, msg.templateId))
        .limit(1);
      if (tpl && tpl.approvalStatus !== "approved") {
        return {
          ok: false,
          cancelReason: "Template is not approved by the school yet (live sending refused).",
          hardBlock: true,
        };
      }
    }
    if (msg.attachmentHasDraftFooter) {
      return {
        ok: false,
        cancelReason: "Offer letter still has the draft footer (live sending refused).",
        hardBlock: true,
      };
    }
  }

  // Item 6 & 7: Visit fact check
  if (msg.visitId) {
    const [v] = await db.select().from(visits).where(eq(visits.id, msg.visitId)).limit(1);
    if (!v || (v.status !== "booked" && v.status !== "rescheduled")) {
      return { ok: false, cancelReason: "The visit is no longer booked." };
    }
    if (
      msg.visitStartsAtSnapshot &&
      Math.abs(v.startsAt.getTime() - msg.visitStartsAtSnapshot.getTime()) > 60_000
    ) {
      return { ok: false, cancelReason: "The visit date or time has changed." };
    }
    if (msg.messageKind === "visit_reminder" && now.getTime() >= v.startsAt.getTime()) {
      return { ok: false, cancelReason: "The visit has already started; reminder cancelled." };
    }
  }

  // Item 6 & Review Item 2: Offer fact check
  if (msg.messageKind === "offer" && msg.applicationId) {
    const [app] = await db
      .select({
        stage: applications.stage,
        offerExpiresAt: applications.offerExpiresAt,
        offerLapsedAt: applications.offerLapsedAt,
      })
      .from(applications)
      .where(eq(applications.id, msg.applicationId))
      .limit(1);
    if (
      !app ||
      app.stage !== "offer_issued" ||
      app.offerLapsedAt !== null ||
      !app.offerExpiresAt ||
      app.offerExpiresAt <= now
    ) {
      return { ok: false, cancelReason: "The offer is no longer active." };
    }
    if (
      msg.offerExpiresAtSnapshot &&
      Math.abs(app.offerExpiresAt.getTime() - msg.offerExpiresAtSnapshot.getTime()) > 60_000
    ) {
      return { ok: false, cancelReason: "The offer expiry date has changed." };
    }
  }

  // Item 6: Missing documents fact check
  if (msg.messageKind === "missing_documents" && msg.applicationId && msg.missingDocTypeIds?.length) {
    const currentDocs = await db
      .select({ documentTypeId: documents.documentTypeId, status: documents.status })
      .from(documents)
      .where(
        and(
          eq(documents.applicationId, msg.applicationId),
          eq(documents.isCurrent, true),
          inArray(documents.documentTypeId, msg.missingDocTypeIds)
        )
      );
    const stillMissing = currentDocs.some((d) => d.status === "missing" || d.status === "rejected");
    if (!stillMissing) {
      return { ok: false, cancelReason: "All listed documents have already been uploaded or verified." };
    }
  }

  // Milestone 6b-2 (Rules 6 & 14): Sequence fact check right before send
  if (msg.messageKind === "sequence" && msg.sequenceEnrolmentId) {
    const [enrol] = await db
      .select()
      .from(sequenceEnrolments)
      .where(eq(sequenceEnrolments.id, msg.sequenceEnrolmentId))
      .limit(1);
    if (!enrol || enrol.status !== "active") {
      return { ok: false, cancelReason: "Follow-up sequence is no longer active." };
    }
    const elig = await checkSequenceEligibility({
      applicationId: enrol.applicationId,
      guardianId: enrol.guardianId ?? msg.guardianId,
      category: enrol.category,
      validStages: enrol.validStages ?? [],
    });
    if (!elig.ok) {
      return { ok: false, cancelReason: elig.reason };
    }
  }

  return { ok: true };
}

/** Records an attempt that failed before the email left, and plans the next one if any are left. */
async function recordRefusedSend(
  claimed: typeof outboundMessages.$inferSelect,
  toEmail: string,
  errMsg: string,
  now: Date
): Promise<{ outcome: "failed"; reason: string }> {
  // Clear pre-accept refusal -> safe to retry up to 3 attempts
  const nextAttempt = claimed.attemptCount + 1;
  const retryDelaysMins = [5, 15, 60];
  const nextRetryAt =
    nextAttempt < 3
      ? new Date(now.getTime() + retryDelaysMins[nextAttempt - 1] * 60 * 1000)
      : null;

  await db
    .update(outboundMessages)
    .set({
      status: "failed",
      attemptCount: nextAttempt,
      errorMessage: errMsg,
      nextRetryAt,
      updatedAt: now,
    })
    .where(eq(outboundMessages.id, claimed.id));

  if (!nextRetryAt) {
    await createOwnerAlert({
      ownerId: claimed.ownerId,
      familyId: claimed.familyId,
      applicationId: claimed.applicationId,
      kind: "message_failed",
      message: `Email "${claimed.subject}" to ${toEmail} could not be sent after ${nextAttempt} attempts. Check the address or call the family.`,
      dedupeKey: `msg_failed:${claimed.id}`,
    });
  }

  return { outcome: "failed", reason: errMsg };
}

/**
 * Atomic single-send dispatcher. Guarantees a message can NEVER be sent twice (Rule 6).
 */
export async function attemptDispatchMessage(
  messageId: string,
  opts?: {
    now?: Date;
    actor?: Pick<SessionUser, "id" | "email" | "role">;
  }
): Promise<{
  outcome: "sent" | "cancelled" | "failed" | "uncertain" | "already_claimed";
  reason?: string;
}> {
  const now = opts?.now ?? new Date();
  const lockToken = crypto.randomUUID();

  // Atomic DB claim — only ONE caller can transition into 'sending'
  const [claimed] = await db
    .update(outboundMessages)
    .set({
      status: "sending",
      sendLockToken: lockToken,
      sendLockedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(outboundMessages.id, messageId),
        inArray(outboundMessages.status, ["queued", "scheduled", "held_quiet_hours", "failed"])
      )
    )
    .returning();

  if (!claimed) {
    return { outcome: "already_claimed" };
  }

  const toEmail = normaliseEmail(claimed.toEmail) ?? "";
  let resolved: Awaited<ReturnType<typeof resolveEmailProviderForRecipientAsync>>;
  try {
    resolved = await resolveEmailProviderForRecipientAsync(toEmail);
  } catch (err) {
    // The mailbox settings could not be used, so nothing was sent and it is safe to try again.
    const errMsg = err instanceof Error ? err.message : "The mailbox settings could not be read.";
    return recordRefusedSend(claimed, toEmail, errMsg, now);
  }
  const { provider, deliveryMode } = resolved;

  const factCheck = await verifyFactsBeforeSend(claimed, deliveryMode, now);
  if (!factCheck.ok) {
    await db
      .update(outboundMessages)
      .set({
        status: "cancelled",
        cancelledAt: now,
        cancelReason: factCheck.cancelReason,
        nextRetryAt: null,
        updatedAt: now,
      })
      .where(eq(outboundMessages.id, claimed.id));

    await createOwnerAlert({
      ownerId: claimed.ownerId,
      familyId: claimed.familyId,
      applicationId: claimed.applicationId,
      kind: "message_cancelled",
      message: `Scheduled email "${claimed.subject}" was cancelled before sending: ${factCheck.cancelReason}`,
      dedupeKey: `msg_cancel:${claimed.id}`,
    });

    await logAudit({
      userId: opts?.actor?.id ?? claimed.releasedBy ?? undefined,
      userEmail: opts?.actor?.email,
      userRole: opts?.actor?.role,
      action: "message.auto_cancelled",
      entityType: "outbound_message",
      entityId: claimed.id,
      afterJson: { cancelReason: factCheck.cancelReason },
    });

    return { outcome: "cancelled", reason: factCheck.cancelReason };
  }

  // Build fresh per-email stop link (Item 9) & privacy notice link on EVERY email in the message's language (Review Item 8)
  const stopUrl = await createFreshStopUrl({
    guardianId: claimed.guardianId,
    emailNormalised: toEmail,
    outboundMessageId: claimed.id,
  });

  const privacyUrl = `${getAppBaseUrl()}/privacy`;

  const applicationUrl =
    claimed.applicationId && claimed.body.includes(APPLICATION_LINK_MARKER)
      ? (
          await issueApplicationLink(
            claimed.applicationId,
            { givenBy: "staff", actorId: claimed.releasedBy },
            now
          )
        ).url
      : null;

  const { textWithFooter, htmlWithFooter } = buildSafeEmailHtml({
    applicationUrl,
    bodyText: claimed.body,
    language: claimed.language === "sw" ? "sw" : "en",
    stopUrl,
    privacyUrl,
  });

  // Review Item 1: Read, decrypt, and validate PDF attachment before sending
  let attachment:
    | { filename: string; contentType: string; buffer: Buffer; documentId: string }
    | null = null;
  if (claimed.attachmentDocumentId) {
    try {
      const validated = await readAndValidatePdfDocument(claimed.attachmentDocumentId);
      attachment = {
        filename: validated.filename,
        contentType: validated.mimeType,
        buffer: validated.buffer,
        documentId: validated.documentId,
      };
    } catch {
      const timeLabel = formatUnambiguousTime(now);
      const staffNote = `Not sent at ${timeLabel}: the attached letter could not be read. Release it again or tell an administrator.`;
      // Keep message in queue so staff can fix the attachment and release again
      await db
        .update(outboundMessages)
        .set({
          status: "queued",
          scheduledReason: null,
          scheduledAfter: null,
          errorMessage: staffNote,
          updatedAt: now,
        })
        .where(eq(outboundMessages.id, claimed.id));
      await createOwnerAlert({
        ownerId: claimed.ownerId,
        familyId: claimed.familyId,
        applicationId: claimed.applicationId,
        kind: "message_attachment_error",
        message: `"${claimed.subject}" — ${staffNote}`,
        dedupeKey: `msg_attach_err:${claimed.id}:${now.toISOString().slice(0, 16)}`,
        alsoNotifyHoA: true,
      });
      return { outcome: "failed", reason: staffNote };
    }
  }

  try {
    const result = await provider.sendEmail({
      outboundMessageId: claimed.id,
      to: toEmail,
      subject: sanitiseEmailHeader(claimed.subject),
      bodyText: textWithFooter,
      bodyHtml: htmlWithFooter,
      stopUrl,
      inReplyTo: claimed.inReplyTo,
      references: claimed.referencesHeader,
      attachment,
    });

    await db
      .update(outboundMessages)
      .set({
        status: "sent",
        sentAt: now,
        externalMessageId: result.externalMessageId,
        errorMessage: null,
        nextRetryAt: null,
        attemptCount: claimed.attemptCount + 1,
        updatedAt: now,
      })
      .where(eq(outboundMessages.id, claimed.id));

    // Milestone 6b-2 (Rule 5): Advance sequence and schedule next working-day delay from SENT time
    if (claimed.messageKind === "sequence" && claimed.sequenceEnrolmentId && claimed.sequenceStepOrder) {
      await onSequenceMessageSent(claimed.sequenceEnrolmentId, claimed.sequenceStepOrder, now);
    }

    // Log outbound email in family history — NEVER store raw stopUrl (Item 9 & 13)
    const editedSuffix = claimed.templateEdited ? " (template wording edited)" : "";
    await db.insert(activities).values({
      familyId: claimed.familyId,
      applicationId: claimed.applicationId,
      type: "email",
      direction: "outbound",
      summary: `Email sent: ${claimed.subject}${editedSuffix}`,
      body: claimed.body,
      externalMessageId: result.externalMessageId,
      metadata: {
        outboundMessageId: claimed.id,
        toEmail,
        templateId: claimed.templateId,
        templateVersion: claimed.templateVersion,
        templateEdited: claimed.templateEdited,
        category: claimed.category,
        deliveryMode: result.deliveryMode,
        attachmentFilename: attachment?.filename ?? null,
      },
      createdBy: claimed.releasedBy ?? opts?.actor?.id ?? null,
      createdAt: now,
    });

    // Item 14 & Rule 9: Only a sent reply written/chosen by a person for that family stops the response clock!
    // Review Item 5: When a person's email reply is sent, complete open reply task(s) and set a normal follow-up.
    if (claimed.countsAsHumanReply && !claimed.isBulk && claimed.messageKind !== "visit_reminder" && claimed.messageKind !== "sequence") {
      await recordHumanActivityAndMaybeStopClock(db, {
        familyId: claimed.familyId,
        applicationId: claimed.applicationId,
        activityType: "email",
        outcome: "sent",
        outboundMessageId: claimed.id,
        now,
      });

      const { markInboundRepliesAnswered } = await import("./inbound-email-service");
      await markInboundRepliesAnswered(claimed.familyId, claimed.applicationId, now);

      const replyTaskConds = [
        eq(tasks.familyId, claimed.familyId),
        eq(tasks.status, "open"),
        or(eq(tasks.type, "email"), sql`${tasks.title} ILIKE 'Reply%'`),
      ];
      if (claimed.applicationId) {
        replyTaskConds.push(eq(tasks.applicationId, claimed.applicationId));
      }

      const completedReplyTasks = await db
        .update(tasks)
        .set({
          status: "completed",
          completedAt: now,
          outcome: `Replied by email: ${claimed.subject}`,
        })
        .where(and(...replyTaskConds))
        .returning({ id: tasks.id, applicationId: tasks.applicationId, ownerId: tasks.ownerId });

      if (completedReplyTasks.length > 0) {
        const targetAppId = claimed.applicationId ?? completedReplyTasks[0].applicationId;
        const [stillOpen] = await db
          .select({ id: tasks.id })
          .from(tasks)
          .where(
            and(
              eq(tasks.familyId, claimed.familyId),
              targetAppId ? eq(tasks.applicationId, targetAppId) : sql`true`,
              eq(tasks.status, "open")
            )
          )
          .limit(1);

        if (!stillOpen) {
          const cal = await loadWorkingCalendarFromDb(db);
          const followUpDue = addWorkingDaysKeepingTime(now, 2, cal);
          const taskOwnerId = claimed.ownerId ?? completedReplyTasks[0].ownerId;
          if (taskOwnerId) {
            const [gRow] = await db
              .select({ name: guardians.name, phonePrimary: guardians.phonePrimary })
              .from(guardians)
              .where(eq(guardians.id, claimed.guardianId))
              .limit(1);
            const hasPhone = Boolean(gRow?.phonePrimary?.trim());
            await db.insert(tasks).values({
              familyId: claimed.familyId,
              applicationId: targetAppId ?? null,
              type: hasPhone ? "call" : "email",
              title: hasPhone
                ? `Follow up with ${gRow?.name ?? "parent"} after email reply`
                : "Check for a reply and ask for a phone number",
              dueAt: followUpDue,
              ownerId: taskOwnerId,
              status: "open",
            });
          }
        }
      }
    }

    await logAudit({
      userId: claimed.releasedBy ?? opts?.actor?.id ?? undefined,
      userEmail: opts?.actor?.email,
      userRole: opts?.actor?.role,
      action: "message.sent",
      entityType: "outbound_message",
      entityId: claimed.id,
      afterJson: {
        toEmail,
        deliveryMode: result.deliveryMode,
        externalMessageId: result.externalMessageId,
        templateVersion: claimed.templateVersion,
        templateEdited: claimed.templateEdited,
      },
    });

    return { outcome: "sent" };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Email send failed";
    const isUncertain = err instanceof EmailSendError && err.kind === "uncertain_delivery";

    if (isUncertain) {
      // Item 4: Timeout / lost connection -> uncertain, DO NOT auto-retry, alert owner + HoA
      await db
        .update(outboundMessages)
        .set({
          status: "uncertain",
          attemptCount: claimed.attemptCount + 1,
          errorMessage: errMsg,
          nextRetryAt: null,
          updatedAt: now,
        })
        .where(eq(outboundMessages.id, claimed.id));

      await createOwnerAlert({
        ownerId: claimed.ownerId,
        familyId: claimed.familyId,
        applicationId: claimed.applicationId,
        kind: "message_uncertain",
        message: `Delivery uncertain for "${claimed.subject}" (${toEmail}). Check the admissions mailbox before resending.`,
        dedupeKey: `msg_uncertain:${claimed.id}`,
        alsoNotifyHoA: true,
      });

      return { outcome: "uncertain", reason: errMsg };
    }

    return recordRefusedSend(claimed, toEmail, errMsg, now);
  }
}

/**
 * Releases a queued message (Rule 1, 2, 3, 4, 5, 6, 7).
 * - Checks role & ownership
 * - Verifies exact `expectedContentHash` if provided (Item 5)
 * - Blocks release if any `{{merge_field}}` is unresolved (Rule 4)
 * - Handles quiet hours and planned-time (e.g. visit reminders 24h before visit) via single `scheduled` state (Item 7)
 * - Requires written reason for quiet-hours override (Rule 3)
 */
export async function releaseOutboundMessage(
  messageId: string,
  params: {
    expectedContentHash?: string;
    overrideQuietHours?: boolean;
    overrideReason?: string;
    now?: Date;
  },
  actor: SessionUser
) {
  const now = params.now ?? new Date();
  const [msg] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.id, messageId))
    .limit(1);
  if (!msg) throw new NotFoundError("Message not found.");

  assertCanManageMessage(actor, msg);

  if (
    msg.status !== "queued" &&
    msg.status !== "scheduled" &&
    msg.status !== "held_quiet_hours" &&
    msg.status !== "failed"
  ) {
    // Fix 8: Clear message when a parent reply arrived during release
    if (
      msg.status === "cancelled" &&
      msg.messageKind === "sequence" &&
      msg.cancelReason &&
      /repl/i.test(msg.cancelReason)
    ) {
      throw new Error("The parent has just replied, so this follow-up was stopped.");
    }
    throw new Error("This message is already sent, sending, or cancelled.");
  }

  // Review Item 4: Require expectedContentHash on both release and override
  const expectedHash = (params.expectedContentHash ?? "").trim();
  if (!expectedHash) {
    throw new Error("expectedContentHash is required to release a message.");
  }

  // Item 5: Exact content match check
  if (msg.contentHash && expectedHash !== msg.contentHash) {
    throw new ContentChangedError(
      "This message changed since you opened the page. Review the latest version before releasing.",
      msg
    );
  }

  // Rule 4: Block release if any merge field is unresolved (plain-English message for child_name / grade)
  const unresolved = findUnresolvedPlaceholders(msg.subject, msg.body);
  if (unresolved.length > 0) {
    throw new Error(formatMissingMergeFieldsMessage(unresolved));
  }
  const linkProblem = await findApplicationLinkProblem(msg);
  if (linkProblem) throw new Error(linkProblem);

  // Rule 7: Re-check opt-out, marketing consent, and email at release time
  const toEmail = normaliseEmail(msg.toEmail);
  if (!toEmail) throw new Error("Recipient has no valid email address.");
  if (await isGuardianOrEmailOptedOut(msg.guardianId, toEmail)) {
    throw new Error("This guardian or email address has stopped all messages.");
  }
  if (msg.category === "marketing" && !(await hasActiveMarketingConsent(msg.guardianId))) {
    throw new Error("Guardian does not have active marketing consent.");
  }

  // Milestone 6b-2 (Rules 6 & 14): Re-check sequence active status & eligibility at release time
  if (msg.messageKind === "sequence" && msg.sequenceEnrolmentId) {
    const [enrol] = await db
      .select()
      .from(sequenceEnrolments)
      .where(eq(sequenceEnrolments.id, msg.sequenceEnrolmentId))
      .limit(1);
    if (!enrol || enrol.status !== "active") {
      if (enrol?.stopReason && /repl/i.test(enrol.stopReason)) {
        throw new Error("The parent has just replied, so this follow-up was stopped.");
      }
      throw new Error("This follow-up sequence has already stopped, so this draft cannot be released.");
    }
    const elig = await checkSequenceEligibility({
      applicationId: enrol.applicationId,
      guardianId: enrol.guardianId ?? msg.guardianId,
      category: enrol.category,
      validStages: enrol.validStages ?? [],
    });
    if (!elig.ok) {
      throw new Error(elig.reason);
    }
  }

  // Review Item 2: Re-validate offer rules on release (active offer, matching date, attached letter)
  let tplSlug: string | null = null;
  if (msg.templateId) {
    const [tplRow] = await db
      .select({ slug: templates.slug })
      .from(templates)
      .where(eq(templates.id, msg.templateId))
      .limit(1);
    tplSlug = tplRow?.slug ?? null;
  }
  await validateOfferMessageRules({
    templateSlug: tplSlug,
    messageKind: msg.messageKind,
    applicationId: msg.applicationId,
    language: msg.language === "sw" ? "sw" : "en",
    subject: msg.subject,
    body: msg.body,
    attachmentDocumentId: msg.attachmentDocumentId,
    now,
  });

  // Review Item 1: Read the attachment back and verify it is a valid PDF before any release
  if (msg.attachmentDocumentId) {
    try {
      await readAndValidatePdfDocument(msg.attachmentDocumentId);
    } catch (attachErr) {
      const detail = attachErr instanceof Error ? attachErr.message : "Could not read attached PDF.";
      throw new Error(
        `Cannot release this message because the attachment is unreadable or not a valid PDF (${detail}). Check the document on the family record first.`
      );
    }
  }

  if (params.overrideQuietHours) {
    const cleanReason = (params.overrideReason ?? "").trim();
    if (cleanReason.length < 5) {
      throw new Error("Enter a short reason (at least 5 characters) to override quiet hours.");
    }
  }

  const [qhConfig, holidaySet] = await Promise.all([getQuietHoursConfig(), getHolidaySet()]);

  // Item 7: Planned-time scheduling for early-released visit reminders (24h before visit)
  let plannedSendAt: Date | null = null;
  if (msg.messageKind === "visit_reminder" && msg.visitStartsAtSnapshot) {
    if (now.getTime() >= msg.visitStartsAtSnapshot.getTime()) {
      throw new Error("This visit has already started, so the reminder cannot be sent.");
    }
    const twentyFourHoursBefore = new Date(msg.visitStartsAtSnapshot.getTime() - 24 * 60 * 60 * 1000);
    if (twentyFourHoursBefore.getTime() > now.getTime()) {
      plannedSendAt = getNextAllowedSendTime(twentyFourHoursBefore, qhConfig, holidaySet);
      // Never push past visit start
      if (plannedSendAt.getTime() >= msg.visitStartsAtSnapshot.getTime()) {
        plannedSendAt = twentyFourHoursBefore;
      }
    }
  }

  if (plannedSendAt && !params.overrideQuietHours) {
    const [scheduled] = await db
      .update(outboundMessages)
      .set({
        status: "scheduled",
        scheduledReason: "planned_time",
        scheduledAfter: plannedSendAt,
        errorMessage: null,
        releasedBy: actor.id,
        releasedAt: now,
        updatedAt: now,
      })
      .where(and(eq(outboundMessages.id, msg.id), inArray(outboundMessages.status, ["queued", "failed"])))
      .returning();

    if (!scheduled) {
      return { status: "already_claimed" as const, message: msg };
    }

    await logAudit({
      userId: actor.id,
      userEmail: actor.email,
      userRole: actor.role,
      action: "message.released_scheduled",
      entityType: "outbound_message",
      entityId: scheduled.id,
      afterJson: { scheduledReason: "planned_time", scheduledAfter: plannedSendAt.toISOString() },
    });

    return { status: "scheduled" as const, scheduledReason: "planned_time" as const, message: scheduled };
  }

  // Quiet hours check (Rule 3)
  const qh = isInQuietHours(now, qhConfig, holidaySet);
  if (qh.inQuietHours && !params.overrideQuietHours) {
    const nextAllowed = getNextAllowedSendTime(now, qhConfig, holidaySet);
    const [scheduled] = await db
      .update(outboundMessages)
      .set({
        status: "scheduled",
        scheduledReason: "quiet_hours",
        scheduledAfter: nextAllowed,
        errorMessage: null,
        releasedBy: actor.id,
        releasedAt: now,
        updatedAt: now,
      })
      .where(and(eq(outboundMessages.id, msg.id), inArray(outboundMessages.status, ["queued", "failed"])))
      .returning();

    if (!scheduled) {
      return { status: "already_claimed" as const, message: msg };
    }

    await logAudit({
      userId: actor.id,
      userEmail: actor.email,
      userRole: actor.role,
      action: "message.released_quiet_hours",
      entityType: "outbound_message",
      entityId: scheduled.id,
      afterJson: {
        scheduledReason: "quiet_hours",
        quietReason: qh.reason,
        scheduledAfter: nextAllowed.toISOString(),
      },
    });

    return { status: "scheduled" as const, scheduledReason: "quiet_hours" as const, message: scheduled };
  }

  // Stamp release metadata before atomic dispatch
  const overrideReason = params.overrideQuietHours ? (params.overrideReason ?? "").trim() : null;
  await db
    .update(outboundMessages)
    .set({
      releasedBy: actor.id,
      releasedAt: now,
      quietHoursOverrideBy: params.overrideQuietHours ? actor.id : msg.quietHoursOverrideBy,
      quietHoursOverrideReason: overrideReason ?? msg.quietHoursOverrideReason,
      updatedAt: now,
    })
    .where(eq(outboundMessages.id, msg.id));

  if (params.overrideQuietHours) {
    await logAudit({
      userId: actor.id,
      userEmail: actor.email,
      userRole: actor.role,
      action: "message.quiet_hours_override",
      entityType: "outbound_message",
      entityId: msg.id,
      afterJson: { overrideReason },
    });
  }

  const dispatch = await attemptDispatchMessage(msg.id, { now, actor });
  const [fresh] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.id, msg.id))
    .limit(1);

  return { status: dispatch.outcome, reason: dispatch.reason, message: fresh ?? msg };
}

/**
 * Public stop-link confirmation (Items 9 & 10, Rule 5).
 * Always returns neutral `{ ok: true }` even for unknown tokens.
 * Applies to the email address across ALL guardians and families, writes consent withdrawals,
 * and cancels all waiting messages.
 */
export async function confirmStopByToken(rawToken: string): Promise<{ ok: true }> {
  const clean = rawToken.trim();
  if (!clean || clean.length < 16) return { ok: true };

  const tokenHash = crypto.createHash("sha256").update(clean, "utf8").digest("hex");
  const [tok] = await db
    .select()
    .from(guardianStopTokens)
    .where(eq(guardianStopTokens.tokenHash, tokenHash))
    .limit(1);

  if (!tok) {
    // Item 10: Unknown links show the exact same neutral confirmation page
    return { ok: true };
  }

  const now = new Date();
  const normEmail = tok.emailNormalised.trim().toLowerCase();

  await db.transaction(async (tx) => {
    await tx
      .update(guardianStopTokens)
      .set({ usedAt: now })
      .where(eq(guardianStopTokens.id, tok.id));

    // 1. Record email-level permanent opt-out
    const [primaryGuard] = await tx
      .select({ familyId: guardians.familyId })
      .from(guardians)
      .where(eq(guardians.id, tok.guardianId))
      .limit(1);

    await tx
      .insert(emailOptOuts)
      .values({
        emailNormalised: normEmail,
        guardianId: tok.guardianId,
        familyId: primaryGuard?.familyId ?? null,
        source: "stop_link",
        optedOutAt: now,
      })
      .onConflictDoNothing();

    // 2. Opt out EVERY guardian across ALL families with this email address (plus the token's guardianId)
    const affectedGuardians = await tx
      .select({ id: guardians.id, familyId: guardians.familyId, name: guardians.name })
      .from(guardians)
      .where(
        or(
          eq(guardians.id, tok.guardianId),
          sql`LOWER(TRIM(${guardians.email})) = ${normEmail}`
        )
      );

    const affectedGuardianIds = affectedGuardians.map((g) => g.id);
    const affectedFamilyIds = Array.from(new Set(affectedGuardians.map((g) => g.familyId)));

    if (affectedGuardianIds.length > 0) {
      await tx
        .update(guardians)
        .set({ optedOutAll: true, optedOutAt: now, updatedAt: now })
        .where(inArray(guardians.id, affectedGuardianIds));

      for (const g of affectedGuardians) {
        for (const purpose of ["admissions_service", "marketing"] as const) {
          await tx.insert(consents).values({
            guardianId: g.id,
            purpose,
            action: "withdrawn",
            channel: "email",
            wordingVersion: "stop_link_v1",
            wordingText: "Guardian clicked the email stop link and confirmed stopping all messages.",
          });
        }
      }
    }

    // 3. Cancel all waiting messages for this email or any affected guardian
    await tx
      .update(outboundMessages)
      .set({
        status: "cancelled",
        cancelledAt: now,
        cancelReason: "Guardian stopped all messages via stop link",
        nextRetryAt: null,
        updatedAt: now,
      })
      .where(
        and(
          inArray(outboundMessages.status, ["draft", "queued", "scheduled", "held_quiet_hours", "failed"]),
          or(
            sql`LOWER(TRIM(${outboundMessages.toEmail})) = ${normEmail}`,
            affectedGuardianIds.length > 0
              ? inArray(outboundMessages.guardianId, affectedGuardianIds)
              : sql`false`
          )
        )
      );

    // 4. Record family activity on each affected family — NEVER log raw stop link (Item 9)
    for (const fid of affectedFamilyIds) {
      await tx.insert(activities).values({
        familyId: fid,
        type: "system",
        direction: "inbound",
        summary: "Guardian stopped all messages via email stop link",
        body: "All waiting emails were cancelled automatically. No further messages can be sent to this address.",
        createdAt: now,
      });
    }

    // 5. Review Item 6: Convert open email/reply tasks on affected families to call tasks inside working hours
    if (affectedFamilyIds.length > 0) {
      const cal = await loadWorkingCalendarFromDb(tx);
      const emailTasks = await tx
        .select()
        .from(tasks)
        .where(
          and(
            inArray(tasks.familyId, affectedFamilyIds),
            eq(tasks.status, "open"),
            or(
              eq(tasks.type, "email"),
              sql`${tasks.title} ILIKE 'Reply%'`,
              sql`${tasks.title} ILIKE '%email%'`
            )
          )
        );
      for (const t of emailTasks) {
        const newTitle = t.title
          .replace(/^Reply to\b/i, "Call")
          .replace(/^Reply by email to\b/i, "Call")
          .replace(/^Email\b/i, "Call");
        const finalTitle = newTitle.includes("(emails stopped)")
          ? newTitle
          : `${newTitle} (emails stopped)`;
        const safeDue = isWithinWorkingHours(t.dueAt, cal)
          ? t.dueAt
          : getNextWorkingOpenTime(t.dueAt > now ? t.dueAt : now, cal);
        await tx
          .update(tasks)
          .set({ type: "call", title: finalTitle, dueAt: safeDue })
          .where(eq(tasks.id, t.id));
      }
    }
  });

  await logAudit({
    action: "guardian.stop_link_confirmed",
    entityType: "guardian",
    entityId: tok.guardianId,
    afterJson: { emailNormalised: normEmail },
  });

  // Milestone 6b-2 (Rule 11): Stop all running sequences for this email address
  await stopSequencesForEmailAddress(normEmail, "Guardian stopped all messages via stop link");

  return { ok: true };
}

/**
 * Staff-recorded stop-all hook: syncs `email_opt_outs`, opts out matching guardians by email,
 * and cancels all waiting messages (Item 10).
 */
export async function syncEmailOptOutOnStaffStop(guardianId: string, familyId: string, email: string | null) {
  const normEmail = normaliseEmail(email);
  const now = new Date();

  if (normEmail) {
    await db
      .insert(emailOptOuts)
      .values({
        emailNormalised: normEmail,
        guardianId,
        familyId,
        source: "staff_recorded",
        optedOutAt: now,
      })
      .onConflictDoNothing();

    await db
      .update(guardians)
      .set({ optedOutAll: true, optedOutAt: now, updatedAt: now })
      .where(sql`LOWER(TRIM(${guardians.email})) = ${normEmail}`);
  }

  await db
    .update(outboundMessages)
    .set({
      status: "cancelled",
      cancelledAt: now,
      cancelReason: "Stop-all recorded on family record",
      nextRetryAt: null,
      updatedAt: now,
    })
    .where(
      and(
        inArray(outboundMessages.status, ["draft", "queued", "scheduled", "held_quiet_hours", "failed"]),
        normEmail
          ? or(
              eq(outboundMessages.guardianId, guardianId),
              sql`LOWER(TRIM(${outboundMessages.toEmail})) = ${normEmail}`
            )
          : eq(outboundMessages.guardianId, guardianId)
      )
    );

  // Review Item 6: Convert open email/reply tasks on affected families to call tasks inside working hours
  const affectedFamilyIds = new Set<string>([familyId]);
  if (normEmail) {
    const otherFams = await db
      .select({ familyId: guardians.familyId })
      .from(guardians)
      .where(sql`LOWER(TRIM(${guardians.email})) = ${normEmail}`);
    for (const r of otherFams) affectedFamilyIds.add(r.familyId);
  }
  const cal = await loadWorkingCalendarFromDb(db);
  const openEmailTasks = await db
    .select()
    .from(tasks)
    .where(
      and(
        inArray(tasks.familyId, Array.from(affectedFamilyIds)),
        eq(tasks.status, "open"),
        or(
          eq(tasks.type, "email"),
          sql`${tasks.title} ILIKE 'Reply%'`,
          sql`${tasks.title} ILIKE '%email%'`
        )
      )
    );
  for (const t of openEmailTasks) {
    const newTitle = t.title
      .replace(/^Reply to\b/i, "Call")
      .replace(/^Reply by email to\b/i, "Call")
      .replace(/^Email\b/i, "Call");
    const finalTitle = newTitle.includes("(emails stopped)")
      ? newTitle
      : `${newTitle} (emails stopped)`;
    const safeDue = isWithinWorkingHours(t.dueAt, cal)
      ? t.dueAt
      : getNextWorkingOpenTime(t.dueAt > now ? t.dueAt : now, cal);
    await db
      .update(tasks)
      .set({ type: "call", title: finalTitle, dueAt: safeDue })
      .where(eq(tasks.id, t.id));
  }

  // Milestone 6b-2 (Rule 11): Stop all running sequences on this family / email
  await stopFamilySequences(familyId, { reason: "Stop-all recorded on family record" });
  if (normEmail) {
    await stopSequencesForEmailAddress(normEmail, "Stop-all recorded on family record");
  }
}

/**
 * Item 8: Waiting messages follow the family when owner changes, officer is deactivated,
 * families merge, or a merge is undone.
 */
export async function syncWaitingMessagesOwner(
  familyIds: string[],
  newOwnerId: string | null
) {
  if (familyIds.length === 0) return;
  await db
    .update(outboundMessages)
    .set({ ownerId: newOwnerId, updatedAt: new Date() })
    .where(
      and(
        inArray(outboundMessages.familyId, familyIds),
        inArray(outboundMessages.status, ["draft", "queued", "scheduled", "held_quiet_hours", "failed"])
      )
    );
}

/**
 * Auto-drafts a Visit confirmation email into the approval queue (VIS-03),
 * or creates a call task if the guardian has no email.
 */
export async function draftVisitConfirmationOrCallTask(
  visitId: string,
  actor: SessionUser
) {
  const [v] = await db.select().from(visits).where(eq(visits.id, visitId)).limit(1);
  if (!v || (v.status !== "booked" && v.status !== "rescheduled")) return null;

  const [fam] = await db.select().from(families).where(eq(families.id, v.familyId)).limit(1);
  if (!fam) return null;

  const guardRows = await db
    .select()
    .from(guardians)
    .where(and(eq(guardians.familyId, fam.id), isNull(guardians.mergedIntoGuardianId)));
  const primary = guardRows.find((g) => g.id === fam.primaryGuardianId) ?? guardRows[0];
  if (!primary) return null;

  const toEmail = normaliseEmail(primary.email);
  const optedOut = await isGuardianOrEmailOptedOut(primary.id, toEmail);
  if (!toEmail || optedOut) {
    await createNoEmailCallTask({
      familyId: fam.id,
      applicationId: v.applicationId,
      ownerId: fam.ownerId,
      title: optedOut
        ? `Call ${primary.name} to confirm visit (emails stopped)`
        : `Call ${primary.name} to confirm visit (no email on file)`,
      templateKey: `visit_confirm_call:${v.id}`,
    });
    return null;
  }

  const lang: TemplateLanguage = primary.preferredLanguage === "sw" ? "sw" : "en";
  const [tpl] = await db
    .select()
    .from(templates)
    .where(and(eq(templates.slug, "visit_confirmation"), eq(templates.language, lang), eq(templates.isActive, true)))
    .orderBy(desc(templates.version))
    .limit(1);
  if (!tpl) return null;

  const { values } = await buildMergeFieldValues({
    familyId: fam.id,
    guardianId: primary.id,
    applicationId: v.applicationId,
    visitId: v.id,
    language: lang,
    actorName: actor.name,
  });
  const rendered = renderEmailTemplate(tpl.subject, tpl.body, values);

  return draftOutboundMessage(
    {
      familyId: fam.id,
      guardianId: primary.id,
      applicationId: v.applicationId,
      templateId: tpl.id,
      language: lang,
      category: "service",
      subject: rendered.subject,
      body: rendered.bodyText,
      messageKind: "visit_confirmation",
      visitId: v.id,
      visitStartsAtSnapshot: v.startsAt,
      idempotencyKey: `visit_confirmation:${v.id}:${v.startsAt.getTime()}`,
    },
    actor
  );
}

/**
 * Item 6: Cancels queued/scheduled confirmations & reminders for a cancelled or rescheduled visit.
 */
export async function cancelVisitMessages(visitId: string, reason: string) {
  await db
    .update(outboundMessages)
    .set({
      status: "cancelled",
      cancelledAt: new Date(),
      cancelReason: reason,
      nextRetryAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(outboundMessages.visitId, visitId),
        inArray(outboundMessages.status, ["draft", "queued", "scheduled", "held_quiet_hours", "failed"])
      )
    );
}

/**
 * Auto-drafts an Offer email (with offer letter PDF attached) into the approval queue (ENR-01),
 * or creates a call task if the guardian has no email.
 */
export async function draftOfferEmailOrCallTask(params: {
  applicationId: string;
  offerExpiresAt: Date;
  attachmentDocumentId: string;
  attachmentHasDraftFooter: boolean;
  actor: SessionUser;
}) {
  const [app] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, params.applicationId))
    .limit(1);
  if (!app) return null;

  const [fam] = await db.select().from(families).where(eq(families.id, app.familyId)).limit(1);
  if (!fam) return null;

  const guardRows = await db
    .select()
    .from(guardians)
    .where(and(eq(guardians.familyId, fam.id), isNull(guardians.mergedIntoGuardianId)));
  const primary = guardRows.find((g) => g.id === fam.primaryGuardianId) ?? guardRows[0];
  if (!primary) return null;

  const toEmail = normaliseEmail(primary.email);
  const optedOut = await isGuardianOrEmailOptedOut(primary.id, toEmail);
  if (!toEmail || optedOut) {
    await createNoEmailCallTask({
      familyId: fam.id,
      applicationId: app.id,
      ownerId: fam.ownerId,
      title: optedOut
        ? `Call ${primary.name} about offer of a place (emails stopped)`
        : `Call ${primary.name} about offer of a place (no email on file)`,
      templateKey: `offer_call:${app.id}:${params.offerExpiresAt.toISOString().slice(0, 10)}`,
    });
    return null;
  }

  const lang: TemplateLanguage = primary.preferredLanguage === "sw" ? "sw" : "en";
  const [tpl] = await db
    .select()
    .from(templates)
    .where(and(eq(templates.slug, "offer_issued"), eq(templates.language, lang), eq(templates.isActive, true)))
    .orderBy(desc(templates.version))
    .limit(1);
  if (!tpl) return null;

  const { values } = await buildMergeFieldValues({
    familyId: fam.id,
    guardianId: primary.id,
    applicationId: app.id,
    language: lang,
    actorName: params.actor.name,
  });
  values.offer_expiry = formatDateForLanguage(params.offerExpiresAt, lang);
  const rendered = renderEmailTemplate(tpl.subject, tpl.body, values);

  return draftOutboundMessage(
    {
      familyId: fam.id,
      guardianId: primary.id,
      applicationId: app.id,
      templateId: tpl.id,
      language: lang,
      category: "service",
      subject: rendered.subject,
      body: rendered.bodyText,
      messageKind: "offer",
      offerExpiresAtSnapshot: params.offerExpiresAt,
      attachmentDocumentId: params.attachmentDocumentId,
      attachmentHasDraftFooter: params.attachmentHasDraftFooter,
    },
    params.actor
  );
}

/**
 * Item 6: Cancels queued/scheduled offer email drafts when an offer is extended, lapses, or is closed.
 */
export async function cancelOfferDrafts(applicationId: string, reason: string) {
  await db
    .update(outboundMessages)
    .set({
      status: "cancelled",
      cancelledAt: new Date(),
      cancelReason: reason,
      nextRetryAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(outboundMessages.applicationId, applicationId),
        eq(outboundMessages.messageKind, "offer"),
        inArray(outboundMessages.status, ["draft", "queued", "scheduled", "held_quiet_hours", "failed"])
      )
    );
}

/**
 * Drafts a Missing Documents nudge email (DOC-04) into the approval queue,
 * or creates a call task if the guardian has no email.
 */
export async function draftMissingDocumentsNudge(
  applicationId: string,
  actor: SessionUser
) {
  const [app] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, applicationId))
    .limit(1);
  if (!app) throw new NotFoundError("Application not found.");

  const { family, permissions } = await evaluateFamilyAccess(app.familyId, actor);
  if (!permissions.canEdit) {
    throw new ForbiddenError("You can only nudge families assigned to you.");
  }

  const guardRows = await db
    .select()
    .from(guardians)
    .where(and(eq(guardians.familyId, family.id), isNull(guardians.mergedIntoGuardianId)));
  const primary = guardRows.find((g) => g.id === family.primaryGuardianId) ?? guardRows[0];
  if (!primary) throw new NotFoundError("Primary guardian not found.");

  const toEmail = normaliseEmail(primary.email);
  if (!toEmail) {
    const task = await createNoEmailCallTask({
      familyId: family.id,
      applicationId: app.id,
      ownerId: family.ownerId,
      title: `Call ${primary.name} about missing documents (no email on file)`,
      templateKey: `missing_docs_call:${app.id}`,
    });
    return { kind: "call_task" as const, task };
  }

  const lang: TemplateLanguage = primary.preferredLanguage === "sw" ? "sw" : "en";
  const { values, missingDocTypeIds } = await buildMergeFieldValues({
    familyId: family.id,
    guardianId: primary.id,
    applicationId: app.id,
    language: lang,
    actorName: actor.name,
  });

  if (missingDocTypeIds.length === 0) {
    throw new Error("There are no missing or rejected required documents for this child.");
  }

  const [tpl] = await db
    .select()
    .from(templates)
    .where(and(eq(templates.slug, "missing_documents"), eq(templates.language, lang), eq(templates.isActive, true)))
    .orderBy(desc(templates.version))
    .limit(1);
  if (!tpl) throw new NotFoundError("Missing documents template not found.");

  const rendered = renderEmailTemplate(tpl.subject, tpl.body, values);
  const msg = await draftOutboundMessage(
    {
      familyId: family.id,
      guardianId: primary.id,
      applicationId: app.id,
      templateId: tpl.id,
      language: lang,
      category: "service",
      subject: rendered.subject,
      body: rendered.bodyText,
      messageKind: "missing_documents",
      missingDocTypeIds,
    },
    actor
  );

  return { kind: "message" as const, message: msg };
}

/**
 * Drafts the email with the family's private link to the application form (APP-02).
 * Like every other email it waits for a person to release it (COM-01).
 * `actor` is empty when a parent started the form on the website: that draft does not count
 * as the school's first reply, because nobody chose to write it.
 */
export async function draftApplicationLinkEmail(
  applicationId: string,
  actor: SessionUser | null
): Promise<
  | { kind: "message"; toEmail: string; alreadyWaiting: boolean }
  | { kind: "not_possible"; reason: string }
> {
  const [app] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, applicationId))
    .limit(1);
  if (!app) throw new NotFoundError("Application not found.");
  if (actor) {
    const { permissions } = await evaluateFamilyAccess(app.familyId, actor);
    if (!permissions.canEdit) {
      throw new ForbiddenError("You can only write to families assigned to you.");
    }
  }
  const unavailable = whyFormUnavailable(app);
  if (unavailable) return { kind: "not_possible", reason: unavailable };

  const [family] = await db.select().from(families).where(eq(families.id, app.familyId)).limit(1);
  const guardRows = await db
    .select()
    .from(guardians)
    .where(and(eq(guardians.familyId, app.familyId), isNull(guardians.mergedIntoGuardianId)))
    .orderBy(asc(guardians.createdAt));
  const primary = guardRows.find((g) => g.id === family?.primaryGuardianId) ?? guardRows[0];
  const toEmail = normaliseEmail(primary?.email);
  if (!family || !primary || !toEmail) {
    return {
      kind: "not_possible",
      reason: "There is no email address for the main contact. Copy the link instead.",
    };
  }
  if (await isGuardianOrEmailOptedOut(primary.id, toEmail)) {
    return { kind: "not_possible", reason: "This parent has stopped all messages." };
  }
  if ((await isEmailBounceBlocked(toEmail)).blocked) {
    return {
      kind: "not_possible",
      reason: "Emails to this address came back. Correct it, or copy the link instead.",
    };
  }

  const [waiting] = await db
    .select({ id: outboundMessages.id })
    .from(outboundMessages)
    .where(
      and(
        eq(outboundMessages.applicationId, app.id),
        eq(outboundMessages.messageKind, "application_link"),
        eq(outboundMessages.toEmail, toEmail),
        inArray(outboundMessages.status, ["draft", "queued", "scheduled", "held_quiet_hours"])
      )
    )
    .limit(1);
  if (waiting) return { kind: "message", toEmail, alreadyWaiting: true };

  const lang: TemplateLanguage = primary.preferredLanguage === "sw" ? "sw" : "en";
  const [tpl] = await db
    .select()
    .from(templates)
    .where(
      and(
        eq(templates.slug, "application_link"),
        eq(templates.language, lang),
        eq(templates.isActive, true)
      )
    )
    .orderBy(desc(templates.version))
    .limit(1);
  if (!tpl) return { kind: "not_possible", reason: "The email template is missing. Copy the link instead." };

  const { values } = await buildMergeFieldValues({
    familyId: family.id,
    guardianId: primary.id,
    applicationId: app.id,
    language: lang,
    actorName: actor?.name,
  });
  const rendered = renderEmailTemplate(tpl.subject, tpl.body, values);

  if (actor) {
    await draftOutboundMessage(
      {
        familyId: family.id,
        guardianId: primary.id,
        applicationId: app.id,
        templateId: tpl.id,
        language: lang,
        category: "service",
        subject: rendered.subject,
        body: rendered.bodyText,
        messageKind: "application_link",
      },
      actor
    );
  } else {
    await db.insert(outboundMessages).values({
      familyId: family.id,
      applicationId: app.id,
      guardianId: primary.id,
      ownerId: family.ownerId,
      toEmail,
      channel: "email",
      language: lang,
      templateId: tpl.id,
      templateVersion: tpl.version,
      category: "service",
      messageKind: "application_link",
      countsAsHumanReply: false,
      subject: rendered.subject,
      body: rendered.bodyText,
      contentHash: computeMessageContentHash({
        toEmail,
        subject: rendered.subject,
        body: rendered.bodyText,
        attachmentDocumentId: null,
      }),
      status: "queued",
    });
  }
  return { kind: "message", toEmail, alreadyWaiting: false };
}

/**
 * Scheduled job pass for Milestone 6a (integrated into `mec-one-offers.service`):
 * 1. Marks messages stuck in `sending` > 15 min as `uncertain` + alerts owner & HoA (Item 4).
 * 2. Drafts visit reminders 2 working days ahead (or creates call task if no email) (Item 7).
 * 3. Dispatches due `scheduled` / `held_quiet_hours` messages once `scheduledAfter <= now`.
 * 4. Retries `failed` messages rejected before acceptance when `nextRetryAt <= now`.
 */
export async function processMessagingJobs(now: Date = new Date()): Promise<{
  stuckMarkedUncertain: number;
  visitRemindersDrafted: number;
  scheduledDispatched: number;
  retriesDispatched: number;
}> {
  let stuckMarkedUncertain = 0;
  let visitRemindersDrafted = 0;
  let scheduledDispatched = 0;
  let retriesDispatched = 0;

  // 1. Stuck in 'sending' for > 15 minutes -> 'uncertain' (Item 4)
  const stuckCutoff = new Date(now.getTime() - 15 * 60 * 1000);
  const stuckRows = await db
    .select()
    .from(outboundMessages)
    .where(and(eq(outboundMessages.status, "sending"), lte(outboundMessages.sendLockedAt, stuckCutoff)));

  for (const s of stuckRows) {
    await db
      .update(outboundMessages)
      .set({
        status: "uncertain",
        errorMessage: "Timed out in sending state after 15 minutes; check mailbox before resending.",
        nextRetryAt: null,
        updatedAt: now,
      })
      .where(and(eq(outboundMessages.id, s.id), eq(outboundMessages.status, "sending")));

    await createOwnerAlert({
      ownerId: s.ownerId,
      familyId: s.familyId,
      applicationId: s.applicationId,
      kind: "message_uncertain",
      message: `Delivery uncertain for "${s.subject}" (stuck in sending > 15 min). Check the admissions mailbox before resending.`,
      dedupeKey: `msg_stuck:${s.id}`,
      alsoNotifyHoA: true,
    });
    stuckMarkedUncertain++;
  }

  // 2. Draft visit reminders 2 working days ahead (Item 7)
  const cal = await loadWorkingCalendarFromDb(db);
  // Approximate 2 working days ahead using 18 working hours (2 * 9h) from now
  const twoWorkingDaysAhead = addWorkingMinutes(now, 18 * 60, cal);
  const upcomingVisits = await db
    .select({
      visit: visits,
      family: families,
    })
    .from(visits)
    .innerJoin(families, eq(families.id, visits.familyId))
    .where(
      and(
        inArray(visits.status, ["booked", "rescheduled"]),
        eq(families.status, "active"),
        sql`${visits.startsAt} > ${now}`,
        lte(visits.startsAt, twoWorkingDaysAhead)
      )
    );

  for (const row of upcomingVisits) {
    const idempKey = `visit_reminder:${row.visit.id}:${row.visit.startsAt.getTime()}`;
    const [exists] = await db
      .select({ id: outboundMessages.id })
      .from(outboundMessages)
      .where(eq(outboundMessages.idempotencyKey, idempKey))
      .limit(1);
    if (exists) continue;

    const guardRows = await db
      .select()
      .from(guardians)
      .where(and(eq(guardians.familyId, row.family.id), isNull(guardians.mergedIntoGuardianId)));
    const primary = guardRows.find((g) => g.id === row.family.primaryGuardianId) ?? guardRows[0];
    if (!primary) continue;

    const toEmail = normaliseEmail(primary.email);
    const optedOut = await isGuardianOrEmailOptedOut(primary.id, toEmail);
    if (!toEmail || optedOut) {
      await createNoEmailCallTask({
        familyId: row.family.id,
        applicationId: row.visit.applicationId,
        ownerId: row.family.ownerId,
        title: optedOut
          ? `Call ${primary.name} to remind them of tomorrow's visit (emails stopped)`
          : `Call ${primary.name} to remind them of tomorrow's visit (no email on file)`,
        templateKey: `visit_reminder_call:${row.visit.id}`,
        now,
      });
      continue;
    }

    const lang: TemplateLanguage = primary.preferredLanguage === "sw" ? "sw" : "en";
    const [tpl] = await db
      .select()
      .from(templates)
      .where(and(eq(templates.slug, "visit_reminder"), eq(templates.language, lang), eq(templates.isActive, true)))
      .orderBy(desc(templates.version))
      .limit(1);
    if (!tpl) continue;

    const { values } = await buildMergeFieldValues({
      familyId: row.family.id,
      guardianId: primary.id,
      applicationId: row.visit.applicationId,
      visitId: row.visit.id,
      language: lang,
    });
    const rendered = renderEmailTemplate(tpl.subject, tpl.body, values);
    const contentHash = computeMessageContentHash({
      toEmail,
      subject: rendered.subject,
      body: rendered.bodyText,
      attachmentDocumentId: null,
    });

    const inserted = await db
      .insert(outboundMessages)
      .values({
        familyId: row.family.id,
        applicationId: row.visit.applicationId,
        guardianId: primary.id,
        ownerId: row.family.ownerId,
        toEmail,
        channel: "email",
        language: lang,
        templateId: tpl.id,
        templateVersion: tpl.version,
        category: "service",
        messageKind: "visit_reminder",
        countsAsHumanReply: false, // Item 14: Reminders NEVER stop the response clock
        templateEdited: false,
        subject: rendered.subject,
        body: rendered.bodyText,
        contentHash,
        status: "queued",
        visitId: row.visit.id,
        visitStartsAtSnapshot: row.visit.startsAt,
        idempotencyKey: idempKey,
      })
      .onConflictDoNothing()
      .returning();

    if (inserted.length > 0) visitRemindersDrafted++;
  }

  // 3. Dispatch due scheduled / held_quiet_hours messages
  const [qhConfig, holidaySet] = await Promise.all([getQuietHoursConfig(), getHolidaySet()]);
  const inQuietNow = isInQuietHours(now, qhConfig, holidaySet).inQuietHours;

  const dueScheduled = await db
    .select()
    .from(outboundMessages)
    .where(
      and(
        eq(outboundMessages.isBulk, false),
        inArray(outboundMessages.status, ["scheduled", "held_quiet_hours"]),
        lte(outboundMessages.scheduledAfter, now)
      )
    )
    .orderBy(asc(outboundMessages.scheduledAfter))
    .limit(50);

  for (const m of dueScheduled) {
    if (inQuietNow && !m.quietHoursOverrideBy) {
      // Quiet hours still active (e.g. holiday added later) -> push forward to next allowed 7 AM
      const nextAllowed = getNextAllowedSendTime(now, qhConfig, holidaySet);
      await db
        .update(outboundMessages)
        .set({ scheduledAfter: nextAllowed, scheduledReason: "quiet_hours", updatedAt: now })
        .where(eq(outboundMessages.id, m.id));
      continue;
    }
    const res = await attemptDispatchMessage(m.id, { now });
    if (res.outcome === "sent") scheduledDispatched++;
  }

  // 4. Retry failed messages rejected before acceptance
  if (!inQuietNow) {
    const dueRetries = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.status, "failed"), lte(outboundMessages.nextRetryAt, now)))
      .orderBy(asc(outboundMessages.nextRetryAt))
      .limit(25);

    for (const m of dueRetries) {
      const res = await attemptDispatchMessage(m.id, { now });
      if (res.outcome === "sent") retriesDispatched++;
    }
  }

  // 5. Prune test outbox entries older than 30 days (Item 16 / Part 2 #6)
  const outboxCutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  await db.delete(emailOutbox).where(lt(emailOutbox.createdAt, outboxCutoff));

  return {
    stuckMarkedUncertain,
    visitRemindersDrafted,
    scheduledDispatched,
    retriesDispatched,
  };
}

/**
 * Lists messages waiting in the approval queue for My day or a specific family.
 */
export async function listApprovalQueue(
  actor: SessionUser,
  filters?: { familyId?: string; ownerId?: string }
) {
  if (actor.role === "front_office" || actor.role === "leadership" || actor.role === "marketing") {
    throw new ForbiddenError("Your role cannot view the message approval queue.");
  }

  const conds = [
    eq(outboundMessages.isBulk, false),
    inArray(outboundMessages.status, ["queued", "scheduled", "held_quiet_hours", "failed", "uncertain"]),
  ];

  if (filters?.familyId) {
    conds.push(eq(outboundMessages.familyId, filters.familyId));
  }

  if (actor.role === "admissions_officer") {
    conds.push(eq(outboundMessages.ownerId, actor.id));
    conds.push(eq(outboundMessages.isBulk, false));
  } else if (filters?.ownerId && filters.ownerId !== "all") {
    if (filters.ownerId === "unassigned") {
      conds.push(isNull(outboundMessages.ownerId));
    } else {
      conds.push(eq(outboundMessages.ownerId, filters.ownerId));
    }
  }

  const rows = await db
    .select({
      msg: outboundMessages,
      familyName: families.displayName,
      guardianName: guardians.name,
      childName: children.name,
      reference: applications.reference,
      ownerName: users.name,
      templateName: templates.name,
      templateApprovalStatus: templates.approvalStatus,
      attachmentFilename: documents.originalFilename,
    })
    .from(outboundMessages)
    .innerJoin(families, eq(families.id, outboundMessages.familyId))
    .innerJoin(guardians, eq(guardians.id, outboundMessages.guardianId))
    .leftJoin(applications, eq(applications.id, outboundMessages.applicationId))
    .leftJoin(children, eq(children.id, applications.childId))
    .leftJoin(users, eq(users.id, outboundMessages.ownerId))
    .leftJoin(templates, eq(templates.id, outboundMessages.templateId))
    .leftJoin(documents, eq(documents.id, outboundMessages.attachmentDocumentId))
    .where(and(...conds))
    .orderBy(asc(outboundMessages.createdAt))
    .limit(100);

  return rows.map((r) => ({
    id: r.msg.id,
    familyId: r.msg.familyId,
    familyName: r.familyName,
    applicationId: r.msg.applicationId,
    childName: r.childName ?? null,
    reference: r.reference ?? null,
    guardianId: r.msg.guardianId,
    guardianName: r.guardianName,
    toEmail: r.msg.toEmail ?? "",
    ownerId: r.msg.ownerId,
    ownerName: r.ownerName ?? "Unassigned",
    channel: r.msg.channel,
    language: r.msg.language,
    category: r.msg.category,
    messageKind: r.msg.messageKind,
    templateId: r.msg.templateId,
    templateName: r.templateName ?? "Custom email",
    templateVersion: r.msg.templateVersion,
    templateApprovalStatus: r.templateApprovalStatus ?? null,
    templateEdited: r.msg.templateEdited,
    subject: r.msg.subject,
    body: r.msg.body,
    contentHash: r.msg.contentHash,
    status: r.msg.status,
    scheduledReason: r.msg.scheduledReason,
    scheduledAfter: r.msg.scheduledAfter ? r.msg.scheduledAfter.toISOString() : null,
    errorMessage: r.msg.errorMessage,
    attachmentDocumentId: r.msg.attachmentDocumentId,
    attachmentFilename: r.attachmentFilename ?? null,
    attachmentHasDraftFooter: r.msg.attachmentHasDraftFooter,
    sequenceEnrolmentId: r.msg.sequenceEnrolmentId ?? null,
    sequenceStepOrder: r.msg.sequenceStepOrder ?? null,
    sequenceTotalSteps: r.msg.sequenceTotalSteps ?? null,
    createdAt: r.msg.createdAt.toISOString(),
  }));
}

/**
 * Lists captured test outbox entries (Super Admin & Head of Admissions ONLY, Item 16).
 */
export async function listTestOutbox(actor: SessionUser) {
  if (actor.role !== "super_admin" && actor.role !== "head_of_admissions") {
    throw new ForbiddenError("Only Super Admin and Head of Admissions can view the test outbox.");
  }

  return db
    .select()
    .from(emailOutbox)
    .orderBy(desc(emailOutbox.createdAt))
    .limit(100);
}
