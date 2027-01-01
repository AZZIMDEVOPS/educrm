import { and, asc, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applicationForms,
  applications,
  children,
  consents,
  documents,
  documentTypes,
  families,
  grades,
  guardians,
  intakes,
  sections,
  stageTaskTemplates,
  systemSettings,
  tasks,
  users,
} from "@/db/schema";
import {
  APPLICATION_DECLARATION,
  APPLICATION_DECLARATION_STAFF,
  buildApplicationConsentWording,
  ENQUIRE_TBC,
  RELIGION_HEALTH_CONSENT,
  RELIGION_HEALTH_CONSENT_STAFF,
} from "@/config/enquire-content";
import {
  APPLICATION_FIELDS,
  asSectionSlug,
  cleanAnswers,
  cleanRuleOverrides,
  findAnswerProblems,
  SENSITIVE_KEYS,
  splitSensitive,
  formatAnswer,
  fieldTitle,
  visibleFields,
  type ApplicationAnswers,
  type FieldRuleOverrides,
  type SectionSlug,
} from "@/lib/application-form";
import { formatPhoneDisplay, normalisePhone } from "@/lib/format";
import { getStageIndex } from "@/lib/pipeline-stages";
import { isPlaceholderChildName } from "@/lib/sequence-shared";
import { hasCapability } from "@/server/auth/rbac";
import { decryptString, encryptString } from "@/server/crypto/file-crypto";
import type { SessionUser } from "@/server/auth/session";
import { signSameFamilyToken } from "@/server/security/altcha";
import {
  ApplicationFormError,
  hashApplicationToken,
  issueApplicationLink,
  linkExpiryFrom,
  whyFormUnavailable,
} from "./application-link-service";
import { logAudit } from "./audit-service";
import {
  ensureApplicationDocumentChecklist,
  storeApplicationDocument,
  uploadApplicationDocument,
} from "./document-service";
import { evaluateFamilyAccess, ForbiddenError, NotFoundError } from "./family-service";
import { createOwnerAlert, draftApplicationLinkEmail } from "./message-service";
import {
  getRetentionMonths,
  hashDraftToken,
  submitPublicEnquiry,
  type PublicDraftInput,
} from "./public-enquire-service";
import { stopApplicationSequenceIfInvalidStage, stopFamilySequences } from "./sequence-service";
import { advanceStageForApplicationForm } from "./stage-service";
import { addWorkingDaysAtHour, loadWorkingCalendarFromDb } from "./working-time";

export { ApplicationFormError } from "./application-link-service";

type DbOrTx = Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db;

const RULES_KEY = "application_form_rules";
const NOT_FOR_FAMILIES = ["offer_letter", "immunisation_record"];
/** Stops one link from filling the disk. */
const MAX_FAMILY_UPLOADS_PER_TYPE = 10;

export type FamilyDocumentNeed = "now" | "before_offer" | "optional";

export interface ApplicationFormDocument {
  documentTypeId: string;
  name: string;
  need: FamilyDocumentNeed;
  status: "missing" | "pending" | "verified" | "rejected";
  filename: string | null;
  rejectionReason: string | null;
}

export interface ApplicationFormView {
  reference: string;
  childName: string | null;
  sectionSlug: SectionSlug;
  sectionName: string;
  gradeName: string;
  intakeName: string;
  status: "not_started" | "in_progress" | "submitted";
  submittedAt: string | null;
  /** Never holds the religion and health answers. */
  answers: ApplicationAnswers;
  /** The religion and health answers are complete. They are not shown again, only replaced. */
  sensitiveSaved: boolean;
  rules: FieldRuleOverrides;
  documents: ApplicationFormDocument[];
}

// ─── Settings: which questions each section asks (APP-05) ─────────────────

export async function getFieldRules(tx: DbOrTx = db): Promise<FieldRuleOverrides> {
  const [row] = await tx
    .select({ value: systemSettings.value })
    .from(systemSettings)
    .where(eq(systemSettings.key, RULES_KEY))
    .limit(1);
  return cleanRuleOverrides(row?.value);
}

export async function saveFieldRules(raw: unknown, actor: SessionUser): Promise<FieldRuleOverrides> {
  if (
    !hasCapability(actor.role, "settings.pipeline_templates_sla") &&
    !hasCapability(actor.role, "settings.users_and_system")
  ) {
    throw new ForbiddenError("Only Super Admin or Head of Admissions can change the application form.");
  }
  const before = await getFieldRules();
  const rules = cleanRuleOverrides(raw);
  await db
    .insert(systemSettings)
    .values({
      key: RULES_KEY,
      value: rules,
      description: "Application form questions: required, optional or hidden for each section",
      updatedBy: actor.id,
    })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: { value: rules, updatedBy: actor.id, updatedAt: new Date() },
    });
  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "application_form.rules_updated",
    entityType: "system_setting",
    beforeJson: before,
    afterJson: rules,
  });
  return rules;
}

// ─── Loading one form ─────────────────────────────────────────────────────

async function loadContext(
  tx: DbOrTx,
  where: { applicationId: string } | { tokenHash: string }
) {
  const [row] = await tx
    .select({
      form: applicationForms,
      app: applications,
      child: children,
      family: families,
      sectionSlug: sections.slug,
      sectionName: sections.name,
      gradeName: grades.name,
      intakeName: intakes.name,
    })
    .from(applications)
    .innerJoin(children, eq(children.id, applications.childId))
    .innerJoin(families, eq(families.id, applications.familyId))
    .leftJoin(applicationForms, eq(applicationForms.applicationId, applications.id))
    .leftJoin(sections, eq(sections.id, applications.sectionId))
    .leftJoin(grades, eq(grades.id, applications.gradeId))
    .leftJoin(intakes, eq(intakes.id, applications.intakeId))
    .where(
      "tokenHash" in where
        ? eq(applicationForms.tokenHash, where.tokenHash)
        : eq(applications.id, where.applicationId)
    )
    .limit(1);
  return row ?? null;
}

type FormContext = NonNullable<Awaited<ReturnType<typeof loadContext>>>;

async function loadPrimaryGuardian(tx: DbOrTx, family: FormContext["family"]) {
  const rows = await tx
    .select()
    .from(guardians)
    .where(and(eq(guardians.familyId, family.id), isNull(guardians.mergedIntoGuardianId)))
    .orderBy(asc(guardians.createdAt));
  return {
    all: rows,
    primary: rows.find((g) => g.id === family.primaryGuardianId) ?? rows[0] ?? null,
  };
}

/** What PREMIUM EDUCATIONAL INSTITUTION CRM already knows, so the family does not type it again on a form from staff. */
function prefillAnswers(
  ctx: FormContext,
  primary: typeof guardians.$inferSelect | null
): ApplicationAnswers {
  // Whoever began a form on the website is not known to be the parent on the record. Their form
  // starts from what they typed, so the link can never show what the school already holds.
  if (ctx.form?.websiteStart) return {};
  return cleanAnswers({
    childName: isPlaceholderChildName(ctx.child.name) ? "" : ctx.child.name,
    dateOfBirth: ctx.child.dateOfBirth ?? "",
    gender: ctx.child.gender ?? "",
    currentSchool: ctx.child.currentSchool ?? "",
    currentGrade: ctx.child.currentGrade ?? "",
    curriculum: ctx.app.curriculum ?? "",
    pathway: ctx.app.pathway ?? "",
    g1Name: primary?.name ?? "",
    g1Relationship: primary?.relationship ?? "",
    g1Phone: primary?.phonePrimary ?? "",
    g1Email: primary?.email ?? "",
    g1Estate: primary?.estate ?? ctx.family.estate ?? "",
  });
}

function readSensitive(form: typeof applicationForms.$inferSelect | null): ApplicationAnswers {
  if (!form?.sensitiveEncrypted) return {};
  return JSON.parse(decryptString(form.sensitiveEncrypted)) as ApplicationAnswers;
}

function sealSensitive(answers: ApplicationAnswers): string | null {
  return Object.values(answers).some(Boolean) ? encryptString(JSON.stringify(answers)) : null;
}

async function buildView(ctx: FormContext): Promise<ApplicationFormView> {
  const section = asSectionSlug(ctx.sectionSlug);
  if (!section) throw new ApplicationFormError("Choose the grade and intake for this child first.");
  await ensureApplicationDocumentChecklist(ctx.app.id);
  const [rules, { primary }, docRows] = await Promise.all([
    getFieldRules(),
    loadPrimaryGuardian(db, ctx.family),
    db
      .select({ doc: documents, type: documentTypes })
      .from(documents)
      .innerJoin(documentTypes, eq(documentTypes.id, documents.documentTypeId))
      .where(
        and(
          eq(documents.applicationId, ctx.app.id),
          eq(documents.isCurrent, true),
          eq(documentTypes.isActive, true),
          notInArray(documentTypes.slug, NOT_FOR_FAMILIES)
        )
      )
      .orderBy(asc(documentTypes.sortOrder)),
  ]);
  const interviewIdx = getStageIndex("interview_or_assessment");
  const answers = { ...prefillAnswers(ctx, primary), ...(ctx.form?.answers ?? {}) };
  const sensitiveProblems = Object.keys(
    findAnswerProblems(section, rules, { ...answers, ...readSensitive(ctx.form) })
  ).filter((key) => SENSITIVE_KEYS.includes(key));
  return {
    reference: ctx.app.reference,
    childName: isPlaceholderChildName(ctx.child.name) ? null : ctx.child.name,
    sectionSlug: section,
    sectionName: ctx.sectionName ?? "",
    gradeName: ctx.gradeName ?? "",
    intakeName: ctx.intakeName ?? "",
    status: (ctx.form?.status ?? "not_started") as ApplicationFormView["status"],
    submittedAt: ctx.form?.submittedAt?.toISOString() ?? null,
    answers,
    sensitiveSaved: Boolean(ctx.form?.sensitiveEncrypted) && sensitiveProblems.length === 0,
    rules,
    documents: docRows
      .filter(({ type }) => !type.exemptSectionSlugs.includes(section))
      .map(({ doc, type }) => ({
        documentTypeId: type.id,
        name: type.name,
        need: !type.requiredBeforeStage
          ? "optional"
          : getStageIndex(type.requiredBeforeStage) <= interviewIdx
            ? "now"
            : "before_offer",
        status: doc.status,
        filename: doc.storagePath ? doc.originalFilename : null,
        rejectionReason: doc.status === "rejected" ? doc.rejectionReason : null,
      })),
  };
}

// ─── The family's side: opened with the private link ──────────────────────

/**
 * Finds the form behind a link. Every refusal looks the same to the visitor except an expired
 * link, which tells a real family to ask for a new one.
 */
async function openByToken(rawToken: string, now = new Date()): Promise<FormContext> {
  const ctx =
    /^[\w-]{43}$/.test(rawToken) &&
    (await loadContext(db, { tokenHash: hashApplicationToken(rawToken) }));
  if (!ctx || !ctx.form || ctx.family.status !== "active" || whyFormUnavailable(ctx.app)) {
    throw new ApplicationFormError("This link is not working.", 404);
  }
  if (!ctx.form.linkExpiresAt || ctx.form.linkExpiresAt <= now) {
    throw new ApplicationFormError("This link has expired.", 410);
  }
  return ctx;
}

export async function assertFamilyLinkWorks(rawToken: string): Promise<void> {
  await openByToken(rawToken);
}

export async function getFormForFamily(rawToken: string): Promise<ApplicationFormView> {
  const ctx = await openByToken(rawToken);
  const view = await buildView(ctx);
  await logAudit({
    action: "application_form.opened_by_family",
    entityType: "application",
    entityId: ctx.app.id,
  });
  // Once sent, the link shows only progress and documents, so a stray link gives away less.
  return view.status === "submitted" ? { ...view, answers: {} } : view;
}

export async function saveFormAsFamily(rawToken: string, patch: unknown): Promise<void> {
  const ctx = await openByToken(rawToken);
  await saveAnswers(ctx.app.id, patch, null);
}

export async function submitFormAsFamily(
  rawToken: string,
  input: { answers: unknown; declarationName: string; agreed: boolean }
) {
  const ctx = await openByToken(rawToken);
  return submitForm(ctx.app.id, input, null);
}

export async function uploadDocumentAsFamily(
  rawToken: string,
  file: { documentTypeId: string; originalFilename: string; buffer: Buffer }
): Promise<ApplicationFormDocument[]> {
  const ctx = await openByToken(rawToken);
  const view = await buildView(ctx);
  const slot = view.documents.find((d) => d.documentTypeId === file.documentTypeId);
  if (!slot) throw new ApplicationFormError("Choose which document this is.");
  if (slot.status === "verified") {
    throw new ApplicationFormError("The school has already checked this document.");
  }
  const [{ uploads }] = await db
    .select({ uploads: sql<number>`count(*)::int` })
    .from(documents)
    .where(
      and(
        eq(documents.applicationId, ctx.app.id),
        eq(documents.documentTypeId, file.documentTypeId),
        eq(documents.uploadedByFamily, true)
      )
    );
  if (uploads >= MAX_FAMILY_UPLOADS_PER_TYPE) {
    throw new ApplicationFormError(
      "This document was replaced too many times. Please call the admissions office."
    );
  }

  const now = new Date();
  await markStarted(ctx.app.id, null, now);
  const saved = await storeApplicationDocument({
    ...file,
    familyId: ctx.app.familyId,
    applicationId: ctx.app.id,
    actor: null,
  });
  await db
    .update(applicationForms)
    .set({ linkExpiresAt: linkExpiryFrom(now), lastSavedAt: now, lastSavedBy: null, updatedAt: now })
    .where(eq(applicationForms.applicationId, ctx.app.id));

  if (ctx.form?.status === "submitted") {
    await createOwnerAlert({
      ownerId: ctx.app.ownerId ?? ctx.family.ownerId,
      familyId: ctx.app.familyId,
      applicationId: ctx.app.id,
      kind: "application_document",
      message: `${ctx.child.name}'s family added a document to check: ${slot.name}.`,
      dedupeKey: `application_document:${saved.id}`,
    });
  }
  const fresh = await loadContext(db, { applicationId: ctx.app.id });
  return (await buildView(fresh!)).documents;
}

/**
 * Lets a family that has just applied begin a form for a brother or sister in the same family
 * record. Gives back no contact details, because the link alone should not reveal them.
 */
export async function getSiblingToken(rawToken: string): Promise<string> {
  const ctx = await openByToken(rawToken);
  return signSameFamilyToken(ctx.family.id);
}

// ─── Beginning a form on the website ──────────────────────────────────────

export type StartApplicationInput = Pick<
  PublicDraftInput,
  | "draftToken"
  | "sameFamilyToken"
  | "admissionsConsent"
  | "newsConsent"
  | "name"
  | "phone"
  | "email"
  | "childName"
  | "referralCode"
  | "attribution"
> & { gradeId: string; intakeId: string };

/** What the visitor typed before the form opened. Nothing else is filled in for them. */
export type TypedDetails = Partial<
  Pick<
    PublicDraftInput,
    "name" | "phone" | "email" | "childName" | "currentSchool" | "curriculum" | "pathway"
  >
>;

export interface StartedForm {
  path: string;
  /** The link was also drafted as an email for the admissions team to release. */
  linkWillBeEmailed: boolean;
}

export async function startApplicationOnWebsite(
  input: StartApplicationInput
): Promise<StartedForm> {
  if (!input.childName?.trim()) throw new ApplicationFormError("Enter your child's name.");
  const [grade] = await db
    .select({ sectionSlug: sections.slug })
    .from(grades)
    .innerJoin(sections, eq(sections.id, grades.sectionId))
    .where(and(eq(grades.id, input.gradeId), eq(grades.isActive, true), eq(sections.isActive, true)))
    .limit(1);
  if (!grade) throw new ApplicationFormError("Choose a grade.");
  const [intake] = await db
    .select({ id: intakes.id })
    .from(intakes)
    .where(and(eq(intakes.id, input.intakeId), eq(intakes.isActive, true)))
    .limit(1);
  if (!intake) throw new ApplicationFormError("Choose a term.");

  await submitPublicEnquiry(
    {
      ...input,
      replyPreference: "call",
      sectionSlug: grade.sectionSlug,
      gradeValue: input.gradeId,
      intakeValue: input.intakeId,
    },
    {
      consentWording: buildApplicationConsentWording(await getRetentionMonths()),
      consentVersion: ENQUIRE_TBC.applicationConsentVersion,
      historySummary: "Began an application on the website",
    }
  );
  return beginFromDraftToken(input.draftToken, input);
}

/** The parent has just sent an enquiry in this browser tab and goes straight on to the form. */
export async function startApplicationFromEnquiry(
  draftToken: string,
  typed: TypedDetails = {}
): Promise<StartedForm> {
  return beginFromDraftToken(draftToken, typed);
}

async function beginFromDraftToken(draftToken: string, typed: TypedDetails): Promise<StartedForm> {
  const [app] = await db
    .select({
      id: applications.id,
      isPartFinished: applications.isPartFinished,
      createdAt: applications.createdAt,
      createdFamily: applications.draftCreatedFamily,
    })
    .from(applications)
    .where(eq(applications.draftTokenHash, hashDraftToken(draftToken)))
    .limit(1);
  const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;
  if (!app || app.isPartFinished || app.createdAt.getTime() < oneDayAgo) {
    throw new ApplicationFormError("We could not open the form. Please start again.", 404);
  }
  await db
    .insert(applicationForms)
    .values({
      applicationId: app.id,
      websiteStart: app.createdFamily ? "new_family" : "known_family",
      answers: cleanAnswers({
        childName: typed.childName,
        currentSchool: typed.currentSchool,
        curriculum: typed.curriculum,
        pathway: typed.pathway,
        g1Name: typed.name,
        g1Phone: typed.phone,
        g1Email: typed.email,
      }),
    })
    .onConflictDoNothing({ target: applicationForms.applicationId });
  const [form] = await db
    .select({
      status: applicationForms.status,
      websiteStart: applicationForms.websiteStart,
      linkFromStaff: applicationForms.linkFromStaff,
      tokenHash: applicationForms.tokenHash,
    })
    .from(applicationForms)
    .where(eq(applicationForms.applicationId, app.id));
  // Staff opened this form and may have filled it in from the family record, gave the link to the
  // parent on record, or turned the link off. None of that may be undone from the browser tab.
  const staffTookOver =
    !form?.websiteStart ||
    (form.websiteStart === "known_family" && form.linkFromStaff) ||
    (form.status !== "not_started" && !form.tokenHash);
  if (staffTookOver) {
    throw new ApplicationFormError(
      "The admissions office is looking after this form. Please ask them for the link.",
      409
    );
  }
  const link = await issueApplicationLink(app.id, { givenBy: "visitor", actorId: null });
  const isNew = await markStarted(app.id, null, new Date());
  // For a known family the email would go to the address on record, which this visitor may not own
  const draft =
    isNew && form.websiteStart === "new_family"
      ? await draftApplicationLinkEmail(app.id, null)
      : null;
  return { path: link.path, linkWillBeEmailed: draft?.kind === "message" };
}

// ─── Saving and sending ───────────────────────────────────────────────────

async function pickFallbackOwnerId(tx: DbOrTx): Promise<string | null> {
  const [row] = await tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(eq(users.status, "active"), inArray(users.role, ["head_of_admissions", "super_admin"]))
    )
    .orderBy(sql`${users.role} = 'head_of_admissions' DESC`, asc(users.createdAt))
    .limit(1);
  return row?.id ?? null;
}

async function lockForm(tx: DbOrTx, applicationId: string) {
  const [form] = await tx
    .select()
    .from(applicationForms)
    .where(eq(applicationForms.applicationId, applicationId))
    .limit(1)
    .for("update");
  if (!form) throw new ApplicationFormError("This form has not been opened yet.", 404);
  return form;
}

/** Records the start once and moves the application to Application started (APP-03). */
async function markStarted(
  applicationId: string,
  actor: SessionUser | null,
  now: Date
): Promise<boolean> {
  const started = await db.transaction(async (tx) => {
    const form = await lockForm(tx, applicationId);
    if (form.status !== "not_started") return null;
    await tx
      .update(applicationForms)
      .set({ status: "in_progress", startedAt: now, updatedAt: now })
      .where(eq(applicationForms.id, form.id));
    const moved = await advanceStageForApplicationForm(tx, {
      applicationId,
      toStage: "application_started",
      actor,
      reason: actor
        ? "Staff began the application form for the family."
        : "The family began the application form.",
      fallbackOwnerId: await pickFallbackOwnerId(tx),
      now,
    });
    const [app] = await tx
      .select({ familyId: applications.familyId, stage: applications.stage })
      .from(applications)
      .where(eq(applications.id, applicationId));
    if (!moved) {
      await tx.insert(activities).values({
        familyId: app.familyId,
        applicationId,
        type: "system",
        direction: "internal",
        summary: actor ? "Application form begun by staff" : "Application form begun by the family",
        createdBy: actor?.id ?? null,
        createdAt: now,
      });
    }
    return app;
  });
  if (!started) return false;
  // A family that begins its form has not gone quiet, so follow-up emails stop as for a reply
  if (!actor) {
    await stopFamilySequences(started.familyId, { reason: "Parent began the application form." });
  }
  await stopApplicationSequenceIfInvalidStage(applicationId, started.stage, actor?.id);
  return true;
}

async function saveAnswers(applicationId: string, rawPatch: unknown, actor: SessionUser | null) {
  const patch = cleanAnswers(rawPatch);
  if (Object.keys(patch).length === 0) return;
  const now = new Date();
  await markStarted(applicationId, actor, now);
  await db.transaction(async (tx) => {
    const form = await lockForm(tx, applicationId);
    if (form.status === "submitted") {
      throw new ApplicationFormError("This form has already been sent.", 409);
    }
    const { open, sensitive } = splitSensitive(patch);
    const answers = { ...form.answers, ...open };
    const hadConsent = form.answers.sensitiveConsent === "yes";
    const hasConsent = answers.sensitiveConsent === "yes";
    if (hadConsent !== hasConsent) {
      await recordReligionHealthConsent(tx, applicationId, hasConsent, actor, now);
    }
    await tx
      .update(applicationForms)
      .set({
        answers,
        // Without the parent's consent nothing is kept, and taking it back deletes what was
        sensitiveEncrypted: hasConsent
          ? sealSensitive({ ...(hadConsent ? readSensitive(form) : {}), ...sensitive })
          : null,
        lastSavedAt: now,
        lastSavedBy: actor?.id ?? null,
        // Only the family's own use keeps the link alive
        ...(actor ? {} : { linkExpiresAt: linkExpiryFrom(now) }),
        updatedAt: now,
      })
      .where(eq(applicationForms.id, form.id));
    await tx
      .update(applications)
      .set({ lastActivityAt: now, stalledFlaggedAt: null, updatedAt: now })
      .where(eq(applications.id, applicationId));
  });
}

async function recordReligionHealthConsent(
  tx: DbOrTx,
  applicationId: string,
  given: boolean,
  actor: SessionUser | null,
  now: Date
) {
  const ctx = (await loadContext(tx, { applicationId }))!;
  const { primary } = await loadPrimaryGuardian(tx, ctx.family);
  if (!primary) throw new ApplicationFormError("Add a parent or guardian to this family first.");
  await tx.insert(consents).values({
    guardianId: primary.id,
    purpose: "child_religion_health",
    channel: actor ? "staff_recorded" : "website",
    wordingVersion: ENQUIRE_TBC.religionHealthConsentVersion,
    wordingText: actor ? RELIGION_HEALTH_CONSENT_STAFF : RELIGION_HEALTH_CONSENT,
    action: given ? "given" : "withdrawn",
    capturedBy: actor?.id ?? null,
    createdAt: now,
  });
}

async function submitForm(
  applicationId: string,
  input: { answers: unknown; declarationName: string; agreed: boolean },
  actor: SessionUser | null
): Promise<{ reference: string }> {
  const declarationName = input.declarationName.trim().slice(0, 160);
  if (!input.agreed || declarationName.length < 2) {
    throw new ApplicationFormError(
      actor
        ? "Tick that the parent agreed, and enter their name."
        : "Tick the statement and enter your name before sending."
    );
  }
  await saveAnswers(applicationId, input.answers, actor).catch((err) => {
    // A second press of Send finds the form already sent, which is fine
    if (!(err instanceof ApplicationFormError && err.status === 409)) throw err;
  });

  const now = new Date();
  // A form that needed no typing, because everything was already known, still counts as begun
  await markStarted(applicationId, actor, now);
  const result = await db.transaction(async (tx) => {
    const form = await lockForm(tx, applicationId);
    const ctx = (await loadContext(tx, { applicationId }))!;
    if (form.status === "submitted") return { ctx, alreadySent: true, missingDocs: [] };

    const section = asSectionSlug(ctx.sectionSlug);
    if (!section) throw new ApplicationFormError("Choose the grade and intake for this child first.");
    const { all, primary } = await loadPrimaryGuardian(tx, ctx.family);
    const rules = await getFieldRules(tx);
    const everything = {
      ...prefillAnswers(ctx, primary),
      ...form.answers,
      ...readSensitive(form),
    };
    const problems = findAnswerProblems(section, rules, everything);
    if (Object.keys(problems).length > 0) {
      throw new ApplicationFormError("Some answers are missing or need another look.", 400, problems);
    }
    // Answers to questions that no longer apply are dropped, not kept out of sight
    const kept: ApplicationAnswers = {};
    for (const f of visibleFields(section, rules, everything)) {
      if (everything[f.key]) kept[f.key] = everything[f.key];
    }
    const { open: answers, sensitive } = splitSensitive(kept);

    const notes = await copyAnswersToRecords(tx, { ctx, all, primary, answers, now });

    await tx
      .update(applicationForms)
      .set({
        status: "submitted",
        answers,
        sensitiveEncrypted: sealSensitive(sensitive),
        startedAt: form.startedAt ?? now,
        submittedAt: now,
        submittedBy: actor?.id ?? null,
        declarationName,
        updatedAt: now,
      })
      .where(eq(applicationForms.id, form.id));

    if (primary) {
      await tx.insert(consents).values({
        guardianId: primary.id,
        purpose: "admissions_service",
        channel: actor ? "staff_recorded" : "website",
        wordingVersion: actor
          ? ENQUIRE_TBC.applicationDeclarationStaffVersion
          : ENQUIRE_TBC.applicationDeclarationVersion,
        wordingText: actor ? APPLICATION_DECLARATION_STAFF : APPLICATION_DECLARATION,
        action: "given",
        capturedBy: actor?.id ?? null,
        createdAt: now,
      });
    }

    await tx.insert(activities).values({
      familyId: ctx.app.familyId,
      applicationId,
      type: "system",
      direction: "internal",
      summary: actor
        ? `Application form filled in for ${declarationName}`
        : `Application form sent by ${declarationName}`,
      body: notes.length > 0 ? notes.join("\n") : null,
      createdBy: actor?.id ?? null,
      createdAt: now,
      metadata: { kind: "application_form_submitted" },
    });

    const childName = answers.childName;
    const missingDocs = await findMissingFormDocuments(tx, applicationId, section);
    await replaceChaseTask(tx, {
      ctx,
      childName,
      missingDocs,
      now,
    });
    return { ctx: { ...ctx, child: { ...ctx.child, name: childName } }, alreadySent: false, missingDocs };
  });

  const { ctx } = result;
  if (result.alreadySent) return { reference: ctx.app.reference };

  await logAudit({
    userId: actor?.id ?? null,
    userEmail: actor?.email,
    userRole: actor?.role,
    action: "application_form.submitted",
    entityType: "application",
    entityId: applicationId,
  });
  if (!actor) {
    await createOwnerAlert({
      ownerId: ctx.app.ownerId ?? ctx.family.ownerId,
      familyId: ctx.app.familyId,
      applicationId,
      kind: "application_form",
      message:
        `${ctx.child.name}'s application form has arrived (${ctx.app.reference}).` +
        (result.missingDocs.length > 0 ? ` Still missing: ${result.missingDocs.join(", ")}.` : ""),
      dedupeKey: `application_form:${applicationId}:${now.toISOString()}`,
    });
  }
  await stopFamilySequences(ctx.app.familyId, {
    reason: "The application form was sent.",
    stoppedBy: actor?.id,
  });
  await completeApplicationIfReady(applicationId, actor);
  return { reference: ctx.app.reference };
}

/**
 * Copies a sent form to the family record. The child's details are updated, because the form is
 * where the family gives them in full. A guardian's phone, email and name on record are never
 * overwritten from a link: the difference is noted in the history for the officer to settle.
 * A form begun on the website for a family already on record adds no contact details at all.
 */
async function copyAnswersToRecords(
  tx: DbOrTx,
  params: {
    ctx: FormContext;
    all: Array<typeof guardians.$inferSelect>;
    primary: typeof guardians.$inferSelect | null;
    answers: ApplicationAnswers;
    now: Date;
  }
): Promise<string[]> {
  const { ctx, all, primary, answers, now } = params;
  const notes: string[] = [];
  const mayAddContacts = ctx.form?.websiteStart !== "known_family";

  const childPatch: Partial<typeof children.$inferInsert> = {};
  const childFields = [
    ["name", "childName", "Child's name"],
    ["dateOfBirth", "dateOfBirth", "Date of birth"],
    ["gender", "gender", "Gender"],
    ["currentSchool", "currentSchool", "Current school"],
    ["currentGrade", "currentGrade", "Current grade"],
  ] as const;
  for (const [column, key, label] of childFields) {
    const next = answers[key];
    if (!next || next === ctx.child[column]) continue;
    childPatch[column] = next;
    notes.push(`${label}: ${ctx.child[column] ?? "None"} -> ${next}`);
  }
  if (Object.keys(childPatch).length > 0) {
    await tx
      .update(children)
      .set({ ...childPatch, updatedAt: now })
      .where(eq(children.id, ctx.child.id));
  }

  await tx
    .update(applications)
    .set({
      curriculum: answers.curriculum ?? ctx.app.curriculum,
      pathway: answers.pathway ?? ctx.app.pathway,
      lastActivityAt: now,
      updatedAt: now,
    })
    .where(eq(applications.id, ctx.app.id));

  if (primary) {
    const phone = normalisePhone(answers.g1Phone ?? "");
    const email = answers.g1Email?.toLowerCase() || null;
    const patch: Partial<typeof guardians.$inferInsert> = {};
    if (mayAddContacts) {
      if (!primary.phonePrimary && phone) patch.phonePrimary = phone;
      if (!primary.email && email) patch.email = email;
      if (!primary.estate && answers.g1Estate) patch.estate = answers.g1Estate;
      if (primary.relationship === "Parent" && answers.g1Relationship) {
        patch.relationship = answers.g1Relationship;
      }
    }
    if (Object.keys(patch).length > 0) {
      await tx
        .update(guardians)
        .set({ ...patch, updatedAt: now })
        .where(eq(guardians.id, primary.id));
      if (patch.phonePrimary) notes.push(`${primary.name}'s phone added: ${formatPhoneDisplay(phone)}`);
      if (patch.email) notes.push(`${primary.name}'s email added: ${email}`);
    }
    const differs: string[] = [];
    if (answers.g1Name && answers.g1Name.toLowerCase() !== primary.name.trim().toLowerCase()) {
      differs.push(`name ${answers.g1Name}`);
    }
    const phoneOnRecord = patch.phonePrimary ?? primary.phonePrimary;
    if (phone && phone !== phoneOnRecord && phone !== primary.phoneSecondary) {
      differs.push(`phone ${formatPhoneDisplay(phone)}`);
    }
    if (email && email !== (patch.email ?? primary.email)?.trim().toLowerCase()) {
      differs.push(`email ${email}`);
    }
    if (differs.length > 0) {
      notes.push(
        `To check: the form gives a different ${differs.join(", ")} for ${primary.name}. The record was not changed.`
      );
    }
  }

  if (answers.g2Name) {
    const phone = normalisePhone(answers.g2Phone ?? "");
    const email = answers.g2Email?.toLowerCase() || null;
    const known = all.some(
      (g) =>
        g.name.trim().toLowerCase() === answers.g2Name.toLowerCase() ||
        (phone && (g.phonePrimary === phone || g.phoneSecondary === phone)) ||
        (email && g.email?.trim().toLowerCase() === email)
    );
    if (!known && !mayAddContacts) {
      const contact = [phone && formatPhoneDisplay(phone), email].filter(Boolean).join(", ");
      notes.push(
        `To check: the form names another parent, ${answers.g2Name}${contact ? ` (${contact})` : ""}. They were not added to the record.`
      );
    } else if (!known) {
      await tx.insert(guardians).values({
        familyId: ctx.app.familyId,
        name: answers.g2Name,
        relationship: answers.g2Relationship || "Parent",
        phonePrimary: phone,
        email,
      });
      notes.push(`Guardian added: ${answers.g2Name} (${answers.g2Relationship || "Parent"})`);
    }
  }
  if (answers.siblingAtMec === "yes") {
    notes.push(`Says a brother or sister goes to MEC: ${answers.siblingDetails || "no name given"}`);
  }
  return notes;
}

/** Names of documents the form asks for now that have not been uploaded, or were rejected. */
async function findMissingFormDocuments(
  tx: DbOrTx,
  applicationId: string,
  section: SectionSlug
): Promise<string[]> {
  const interviewIdx = getStageIndex("interview_or_assessment");
  const types = await tx
    .select()
    .from(documentTypes)
    .where(eq(documentTypes.isActive, true))
    .orderBy(asc(documentTypes.sortOrder));
  const uploaded = await tx
    .select({ typeId: documents.documentTypeId })
    .from(documents)
    .where(
      and(
        eq(documents.applicationId, applicationId),
        eq(documents.isCurrent, true),
        inArray(documents.status, ["pending", "verified"]),
        sql`${documents.storagePath} IS NOT NULL`
      )
    );
  const have = new Set(uploaded.map((d) => d.typeId));
  return types
    .filter(
      (t) =>
        t.requiredBeforeStage &&
        getStageIndex(t.requiredBeforeStage) <= interviewIdx &&
        !t.exemptSectionSlugs.includes(section) &&
        !have.has(t.id)
    )
    .map((t) => t.name.toLowerCase());
}

/** The "form still incomplete" follow-up is over: the next step is to check what came in. */
async function replaceChaseTask(
  tx: DbOrTx,
  params: { ctx: FormContext; childName: string; missingDocs: string[]; now: Date }
) {
  const { ctx, childName, missingDocs, now } = params;
  const chaseTemplates = await tx
    .select({ id: stageTaskTemplates.id })
    .from(stageTaskTemplates)
    .where(eq(stageTaskTemplates.stage, "application_started"));
  if (chaseTemplates.length > 0) {
    await tx
      .update(tasks)
      .set({ status: "completed", outcome: "The application form was sent", completedAt: now })
      .where(
        and(
          eq(tasks.applicationId, ctx.app.id),
          eq(tasks.status, "open"),
          inArray(
            tasks.templateKey,
            chaseTemplates.map((t) => t.id)
          )
        )
      );
  }
  const ownerId = ctx.app.ownerId ?? ctx.family.ownerId ?? (await pickFallbackOwnerId(tx));
  if (!ownerId) return;
  await tx.insert(tasks).values({
    familyId: ctx.app.familyId,
    applicationId: ctx.app.id,
    type: "other",
    title:
      missingDocs.length > 0
        ? `Check ${childName}'s application form and ask for the ${missingDocs.join(" and ")}`
        : `Check ${childName}'s application form and documents`,
    dueAt: addWorkingDaysAtHour(now, 1, await loadWorkingCalendarFromDb(tx), 10),
    ownerId,
    status: "open",
  });
}

/**
 * Moves a sent form's application to Application complete once every document it asks for is in
 * (APP-03). Called after the form is sent and after each upload, by the family or by staff.
 */
export async function completeApplicationIfReady(
  applicationId: string,
  actor: SessionUser | null
): Promise<boolean> {
  const now = new Date();
  const moved = await db.transaction(async (tx) => {
    const [form] = await tx
      .select({ status: applicationForms.status })
      .from(applicationForms)
      .where(eq(applicationForms.applicationId, applicationId))
      .limit(1);
    if (form?.status !== "submitted") return null;
    return advanceStageForApplicationForm(tx, {
      applicationId,
      toStage: "application_complete",
      actor,
      reason: "The application form was sent and its documents are in.",
      fallbackOwnerId: await pickFallbackOwnerId(tx),
      now,
    });
  });
  if (moved) await stopApplicationSequenceIfInvalidStage(applicationId, moved.toStage, actor?.id);
  return Boolean(moved);
}

// ─── The staff side ───────────────────────────────────────────────────────

async function openAsStaff(applicationId: string, actor: SessionUser, needsEdit: boolean) {
  const ctx = await loadContext(db, { applicationId });
  if (!ctx) throw new NotFoundError("Application not found.");
  const { permissions } = await evaluateFamilyAccess(ctx.app.familyId, actor);
  if (permissions.isFrontOfficeRestricted) {
    throw new ForbiddenError("You do not have permission to open application forms.");
  }
  if (needsEdit && !permissions.canEdit) {
    throw new ForbiddenError("You can only work on forms for families assigned to you.");
  }
  return ctx;
}

async function auditStaff(action: string, applicationId: string, actor: SessionUser) {
  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action,
    entityType: "application",
    entityId: applicationId,
  });
}

/** Answers to read on the family record. Says only whether religion and health were answered. */
export async function getAnswersForStaff(applicationId: string, actor: SessionUser) {
  const ctx = await openAsStaff(applicationId, actor, false);
  const view = await buildView(ctx);
  await auditStaff("application_form.read", applicationId, actor);
  return {
    declarationName: ctx.form?.declarationName ?? null,
    hasReligionHealth: Boolean(ctx.form?.sensitiveEncrypted),
    answers: visibleFields(view.sectionSlug, view.rules, view.answers)
      .filter((f) => !f.sensitive && f.type !== "consent")
      .map((f) => ({ key: f.key, label: fieldTitle(f), value: formatAnswer(f, view.answers[f.key]) })),
  };
}

/**
 * Religion and health answers. Only for Super Admin, Head of Admissions and the family's own
 * officer, and every opening is logged on its own. Do not add them to any other view or export. The one
 * exception is describeFormForExport, for a family that asks for its own data.
 */
export async function getReligionHealthForStaff(applicationId: string, actor: SessionUser) {
  const ctx = await openAsStaff(applicationId, actor, true);
  const section = asSectionSlug(ctx.sectionSlug);
  const sensitive = readSensitive(ctx.form);
  await auditStaff("application_form.religion_health_read", applicationId, actor);
  if (!section) return { answers: [] };
  return {
    answers: visibleFields(section, await getFieldRules(), { ...ctx.form?.answers, ...sensitive })
      .filter((f) => f.sensitive)
      .map((f) => ({ key: f.key, label: f.label, value: formatAnswer(f, sensitive[f.key]) })),
  };
}

/** Everything a family gave on its form, for the copy of its data it can ask for (DPA-06). */
export function describeFormForExport(form: typeof applicationForms.$inferSelect) {
  const describe = (answers: ApplicationAnswers) =>
    APPLICATION_FIELDS.filter((f) => answers[f.key]).map((f) => ({
      question: fieldTitle(f),
      answer: formatAnswer(f, answers[f.key]),
    }));
  let religionAndHealth: ReturnType<typeof describe> | null = null;
  try {
    religionAndHealth = describe(readSensitive(form));
  } catch (err) {
    console.error("Family export: could not read religion and health answers:", err);
  }
  return { answers: describe(form.answers), religionAndHealth };
}

/** Opens the form for staff to fill in with the parent, after a walk-in or call (APP-04). */
export async function getFormForStaff(
  applicationId: string,
  actor: SessionUser
): Promise<ApplicationFormView & { familyId: string }> {
  const ctx = await openAsStaff(applicationId, actor, true);
  const unavailable = whyFormUnavailable(ctx.app);
  if (unavailable) throw new ApplicationFormError(unavailable);
  await db
    .insert(applicationForms)
    .values({ applicationId, createdBy: actor.id })
    .onConflictDoNothing({ target: applicationForms.applicationId });
  await auditStaff("application_form.read", applicationId, actor);
  const fresh = (await loadContext(db, { applicationId }))!;
  return { ...(await buildView(fresh)), familyId: ctx.app.familyId };
}

export async function saveFormAsStaff(applicationId: string, patch: unknown, actor: SessionUser) {
  const ctx = await openAsStaff(applicationId, actor, true);
  const unavailable = whyFormUnavailable(ctx.app);
  if (unavailable) throw new ApplicationFormError(unavailable);
  await saveAnswers(applicationId, patch, actor);
}

export async function submitFormAsStaff(
  applicationId: string,
  input: { answers: unknown; declarationName: string; agreed: boolean },
  actor: SessionUser
) {
  const ctx = await openAsStaff(applicationId, actor, true);
  const unavailable = whyFormUnavailable(ctx.app);
  if (unavailable) throw new ApplicationFormError(unavailable);
  return submitForm(applicationId, input, actor);
}

export async function uploadDocumentAsStaff(
  applicationId: string,
  file: { documentTypeId: string; originalFilename: string; buffer: Buffer },
  actor: SessionUser
): Promise<ApplicationFormDocument[]> {
  const ctx = await openAsStaff(applicationId, actor, true);
  await uploadApplicationDocument({ ...file, familyId: ctx.app.familyId, applicationId, actor });
  return (await buildView(ctx)).documents;
}

export async function copyLinkAsStaff(applicationId: string, actor: SessionUser) {
  await openAsStaff(applicationId, actor, true);
  const link = await issueApplicationLink(applicationId, {
    givenBy: "staff",
    actorId: actor.id,
  });
  await auditStaff("application_form.link_copied", applicationId, actor);
  return {
    url: link.url,
    expiresAt: link.expiresAt.toISOString(),
    replacedVisitorLink: link.replacedVisitorLink,
  };
}

export async function emailLinkAsStaff(applicationId: string, actor: SessionUser) {
  await openAsStaff(applicationId, actor, true);
  const res = await draftApplicationLinkEmail(applicationId, actor);
  if (res.kind === "not_possible") throw new ApplicationFormError(res.reason);
  return res;
}

/** The old link stops working at once. Copying or emailing the link later makes a different one. */
export async function turnOffLinkAsStaff(applicationId: string, actor: SessionUser) {
  await openAsStaff(applicationId, actor, true);
  await db
    .update(applicationForms)
    .set({ tokenHash: null, tokenEncrypted: null, linkExpiresAt: null, updatedAt: new Date() })
    .where(eq(applicationForms.applicationId, applicationId));
  await auditStaff("application_form.link_turned_off", applicationId, actor);
}

/** Lets the family correct a form they have already sent. The stage does not move back. */
export async function reopenFormAsStaff(applicationId: string, actor: SessionUser) {
  const ctx = await openAsStaff(applicationId, actor, true);
  const now = new Date();
  const [reopened] = await db
    .update(applicationForms)
    .set({ status: "in_progress", updatedAt: now })
    .where(
      and(eq(applicationForms.applicationId, applicationId), eq(applicationForms.status, "submitted"))
    )
    .returning({ id: applicationForms.id });
  if (!reopened) throw new ApplicationFormError("Only a form that was sent can be opened again.");
  await db.insert(activities).values({
    familyId: ctx.app.familyId,
    applicationId,
    type: "system",
    direction: "internal",
    summary: "Application form opened again for changes",
    createdBy: actor.id,
    createdAt: now,
  });
  await auditStaff("application_form.reopened", applicationId, actor);
}

export interface ApplicationFormSummary {
  status: "not_started" | "in_progress" | "submitted";
  /** Why there can be no form yet, or null. */
  unavailable: string | null;
  linkExpiresAt: string | null;
  lastSavedAt: string | null;
  lastSavedByName: string | null;
  submittedAt: string | null;
  submittedByName: string | null;
}

/** One line per child for the family record. Holds no answers. */
export async function getFormSummaries(
  applicationIds: string[]
): Promise<Map<string, ApplicationFormSummary>> {
  const out = new Map<string, ApplicationFormSummary>();
  if (applicationIds.length === 0) return out;
  const rows = await db
    .select({ app: applications, form: applicationForms })
    .from(applications)
    .leftJoin(applicationForms, eq(applicationForms.applicationId, applications.id))
    .where(inArray(applications.id, applicationIds));
  const staffIds = rows.flatMap((r) =>
    [r.form?.lastSavedBy, r.form?.submittedBy].filter((id): id is string => Boolean(id))
  );
  const staff =
    staffIds.length > 0
      ? await db
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(inArray(users.id, staffIds))
      : [];
  const nameOf = (id: string | null | undefined) => staff.find((s) => s.id === id)?.name ?? null;
  for (const { app, form } of rows) {
    const linkOn = form?.tokenHash && form.linkExpiresAt && form.linkExpiresAt > new Date();
    out.set(app.id, {
      status: (form?.status ?? "not_started") as ApplicationFormSummary["status"],
      unavailable: whyFormUnavailable(app),
      linkExpiresAt: linkOn ? form.linkExpiresAt!.toISOString() : null,
      lastSavedAt: form?.lastSavedAt?.toISOString() ?? null,
      lastSavedByName: nameOf(form?.lastSavedBy),
      submittedAt: form?.submittedAt?.toISOString() ?? null,
      submittedByName: nameOf(form?.submittedBy),
    });
  }
  return out;
}
