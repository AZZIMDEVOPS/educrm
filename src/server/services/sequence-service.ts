import { Client } from "pg";
import { and, asc, desc, eq, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applications,
  children,
  families,
  grades,
  guardians,
  inAppAlerts,
  inboundEmails,
  intakes,
  outboundMessages,
  sections,
  sequenceEnrolments,
  sequences,
  templates,
  users,
  type SequenceStepDef,
} from "@/db/schema";
import {
  ALLOWED_SEQUENCE_STAGE_SET,
  getRealChildName,
  isPlaceholderChildName,
  SEQUENCE_STAGE_OPTIONS,
} from "@/lib/sequence-shared";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import { evaluateFamilyAccess, ForbiddenError, NotFoundError } from "./family-service";
import {
  computeMessageContentHash,
  hasActiveMarketingConsent,
  isEmailBounceBlocked,
  isGuardianOrEmailOptedOut,
  normaliseEmail,
} from "./message-service";
import {
  formatGradeForLanguage,
  formatIntakeForLanguage,
  renderEmailTemplate,
  sanitiseEmailHeader,
  type TemplateLanguage,
} from "./template-service";
import { addWorkingDaysKeepingTime, loadWorkingCalendarFromDb } from "./working-time";

const SEQUENCE_JOB_LOCK_KEY = 61002;
const MAX_SEQUENCE_STEPS = 5;
const CLOSED_STAGES = new Set(["lost", "enrolled", "closed_duplicate"]);

const ALLOWED_SEQUENCE_STAGES = ALLOWED_SEQUENCE_STAGE_SET;

function assertCanManageSequenceDefinitions(actor: SessionUser) {
  if (actor.role !== "super_admin" && actor.role !== "head_of_admissions") {
    throw new ForbiddenError(
      "Only Super Admin and Head of Admissions can manage follow-up sequences."
    );
  }
}

async function assertCanUseSequencesOnFamily(familyId: string, actor: SessionUser) {
  if (
    actor.role === "front_office" ||
    actor.role === "marketing" ||
    actor.role === "leadership"
  ) {
    throw new ForbiddenError("Your role cannot view or manage follow-up sequences.");
  }
  const access = await evaluateFamilyAccess(familyId, actor);
  if (!access.permissions.canEdit) {
    throw new ForbiddenError("You can only use follow-up sequences on families assigned to you.");
  }
  return access;
}

function validateStepsInput(rawSteps: SequenceStepDef[]): SequenceStepDef[] {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    throw new Error("A follow-up sequence must have between 1 and 5 steps.");
  }
  if (rawSteps.length > MAX_SEQUENCE_STEPS) {
    throw new Error(`A follow-up sequence can have at most ${MAX_SEQUENCE_STEPS} steps.`);
  }
  return rawSteps.map((s, idx) => {
    const delay = Number(s.delayWorkingDays);
    if (!Number.isInteger(delay) || delay < 1 || delay > 60) {
      throw new Error(`Step ${idx + 1} delay must be a whole number between 1 and 60 working days.`);
    }
    const slug = String(s.templateSlug ?? "").trim();
    if (!slug) {
      throw new Error(`Step ${idx + 1} must choose a template.`);
    }
    return {
      stepOrder: idx + 1,
      delayWorkingDays: delay,
      templateSlug: slug,
    };
  });
}

function validateStagesInput(rawStages: string[]): string[] {
  const trimmed = rawStages.map((s) => String(s).trim()).filter(Boolean);
  const unknown = trimmed.filter((s) => !ALLOWED_SEQUENCE_STAGES.has(s));
  if (unknown.length > 0) {
    const allowedLabels = SEQUENCE_STAGE_OPTIONS.map((o) => o.label).join(", ");
    throw new Error(
      `Unknown application stage: ${unknown.map((u) => `"${u}"`).join(", ")}. Choose from: ${allowedLabels}.`
    );
  }
  const cleaned = Array.from(new Set(trimmed));
  if (cleaned.length === 0) {
    throw new Error("Choose at least one valid application stage for this sequence.");
  }
  return cleaned;
}

/**
 * Lists sequences for Settings (HoA/Admin: all) or Family Record Start modal (Officers: active only).
 */
export async function listSequences(actor: SessionUser) {
  if (
    actor.role === "front_office" ||
    actor.role === "marketing" ||
    actor.role === "leadership"
  ) {
    throw new ForbiddenError("Your role cannot view follow-up sequences.");
  }

  const canManage = actor.role === "super_admin" || actor.role === "head_of_admissions";
  const rows = await db
    .select()
    .from(sequences)
    .where(canManage ? undefined : eq(sequences.isActive, true))
    .orderBy(asc(sequences.createdAt));

  const seqIds = rows.map((r) => r.id);
  const runningCounts = new Map<string, number>();
  if (seqIds.length > 0) {
    const activeEnrols = await db
      .select({
        sequenceId: sequenceEnrolments.sequenceId,
        cnt: sql<number>`count(*)::int`,
      })
      .from(sequenceEnrolments)
      .where(
        and(
          inArray(sequenceEnrolments.sequenceId, seqIds),
          eq(sequenceEnrolments.status, "active")
        )
      )
      .groupBy(sequenceEnrolments.sequenceId);
    for (const a of activeEnrols) {
      runningCounts.set(a.sequenceId, Number(a.cnt));
    }
  }

  // Also return available sequence-compatible template slugs (English name preferred, with languages & category)
  const tplRows = await db
    .select({
      slug: templates.slug,
      name: templates.name,
      language: templates.language,
      category: templates.category,
      subject: templates.subject,
      body: templates.body,
      mergeFields: templates.mergeFields,
      approvalStatus: templates.approvalStatus,
    })
    .from(templates)
    .where(eq(templates.isActive, true))
    .orderBy(asc(templates.slug), asc(templates.language));

  const incompatibleSlugs = new Set<string>();
  for (const t of tplRows) {
    if (getUnsupportedSequenceFields(t).length > 0) {
      incompatibleSlugs.add(t.slug);
    }
  }

  const slugMap = new Map<
    string,
    {
      slug: string;
      name: string;
      hasEnglishName: boolean;
      category: "service" | "marketing";
      languages: string[];
      allApproved: boolean;
    }
  >();
  for (const t of tplRows) {
    if (incompatibleSlugs.has(t.slug)) continue;
    const existing = slugMap.get(t.slug);
    if (!existing) {
      slugMap.set(t.slug, {
        slug: t.slug,
        name: t.name,
        hasEnglishName: t.language === "en",
        category: t.category,
        languages: [t.language],
        allApproved: t.approvalStatus === "approved",
      });
    } else {
      if (t.language === "en" && !existing.hasEnglishName) {
        existing.name = t.name;
        existing.hasEnglishName = true;
      }
      if (!existing.languages.includes(t.language)) {
        existing.languages.push(t.language);
      }
      existing.languages.sort((a, b) => (a === "en" ? -1 : b === "en" ? 1 : a.localeCompare(b)));
      existing.allApproved = existing.allApproved && t.approvalStatus === "approved";
    }
  }

  return {
    sequences: rows.map((r) => ({
      ...r,
      runningCount: runningCounts.get(r.id) ?? 0,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      approvedAt: r.approvedAt ? r.approvedAt.toISOString() : null,
    })),
    templateOptions: Array.from(slugMap.values()).map(
      ({ hasEnglishName: _ignored, ...opt }) => opt
    ),
  };
}

const SEQUENCE_ALLOWED_MERGE_FIELDS = new Set([
  "guardian_name",
  "parent_name",
  "child_name",
  "grade_name",
  "section_name",
  "intake_name",
  "reference",
  "officer_name",
]);

function getUnsupportedSequenceFields(tpl: {
  subject: string;
  body: string;
  mergeFields?: string[] | null;
}): string[] {
  const found = new Set<string>();
  const pattern = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
  for (const text of [tpl.subject ?? "", tpl.body ?? ""]) {
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(text)) !== null) {
      if (m[1]) found.add(m[1]);
    }
  }
  for (const f of tpl.mergeFields ?? []) {
    if (f) found.add(f);
  }
  return Array.from(found).filter((f) => !SEQUENCE_ALLOWED_MERGE_FIELDS.has(f));
}

async function validateSequenceTemplates(
  steps: SequenceStepDef[],
  category: "service" | "marketing"
): Promise<void> {
  const uniqueSlugs = Array.from(new Set(steps.map((s) => s.templateSlug)));
  if (uniqueSlugs.length === 0) return;

  const tplRows = await db
    .select({
      slug: templates.slug,
      name: templates.name,
      language: templates.language,
      category: templates.category,
      subject: templates.subject,
      body: templates.body,
      mergeFields: templates.mergeFields,
    })
    .from(templates)
    .where(and(inArray(templates.slug, uniqueSlugs), eq(templates.isActive, true)));

  const bySlug = new Map<string, typeof tplRows>();
  for (const row of tplRows) {
    const arr = bySlug.get(row.slug) ?? [];
    arr.push(row);
    bySlug.set(row.slug, arr);
  }

  for (const step of steps) {
    const matching = bySlug.get(step.templateSlug) ?? [];
    if (matching.length === 0) {
      throw new Error(
        `Step ${step.stepOrder} uses unknown or inactive template "${step.templateSlug}". Choose an existing template.`
      );
    }
    for (const tpl of matching) {
      if (tpl.category !== category) {
        throw new Error(
          `Step ${step.stepOrder} uses a ${tpl.category} template ("${tpl.slug}"), which cannot be used in a ${category} sequence.`
        );
      }
      const badFields = getUnsupportedSequenceFields(tpl);
      if (badFields.length > 0) {
        throw new Error(
          `Step ${step.stepOrder} uses template "${tpl.slug}", which needs fields a follow-up sequence cannot fill (${badFields.map((f) => `{{${f}}}`).join(", ")}).`
        );
      }
    }
  }
}

export async function createSequence(
  params: {
    name: string;
    description?: string | null;
    category: "service" | "marketing";
    validStages: string[];
    steps: SequenceStepDef[];
    isActive?: boolean;
  },
  actor: SessionUser
) {
  assertCanManageSequenceDefinitions(actor);
  const name = params.name.trim();
  if (!name) throw new Error("Sequence name is required.");
  const validStages = validateStagesInput(params.validStages);
  const steps = validateStepsInput(params.steps);
  const effectiveCategory: "service" | "marketing" =
    params.category === "marketing" ? "marketing" : "service";
  await validateSequenceTemplates(steps, effectiveCategory);
  const slug = `${name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")}_${Date.now().toString(36).slice(-4)}`;

  const [created] = await db
    .insert(sequences)
    .values({
      slug,
      name,
      description: params.description?.trim() || null,
      category: params.category === "marketing" ? "marketing" : "service",
      validStages,
      stepsJson: steps,
      version: 1,
      approvalStatus: "awaiting_approval",
      isActive: Boolean(params.isActive),
      stopOnReply: true,
    })
    .returning();

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "sequence.created",
    entityType: "sequence",
    entityId: created.id,
    afterJson: { name: created.name, category: created.category, stepCount: steps.length },
  });

  return created;
}

export async function updateSequence(
  sequenceId: string,
  params: {
    name?: string;
    description?: string | null;
    category?: "service" | "marketing";
    validStages?: string[];
    steps?: SequenceStepDef[];
    isActive?: boolean;
    approvalStatus?: "awaiting_approval" | "approved";
  },
  actor: SessionUser
) {
  assertCanManageSequenceDefinitions(actor);
  const [existing] = await db
    .select()
    .from(sequences)
    .where(eq(sequences.id, sequenceId))
    .limit(1);
  if (!existing) throw new NotFoundError("Sequence not found.");

  const patch: Partial<typeof sequences.$inferInsert> = {
    updatedAt: new Date(),
  };

  if (params.name !== undefined) {
    const clean = params.name.trim();
    if (!clean) throw new Error("Sequence name is required.");
    patch.name = clean;
  }
  if (params.description !== undefined) {
    patch.description = params.description?.trim() || null;
  }
  const effectiveCategory: "service" | "marketing" =
    params.category !== undefined
      ? params.category === "marketing"
        ? "marketing"
        : "service"
      : existing.category;

  if (params.category !== undefined) {
    patch.category = effectiveCategory;
  }
  if (params.validStages !== undefined) {
    patch.validStages = validateStagesInput(params.validStages);
  }
  if (params.steps !== undefined) {
    const nextSteps = validateStepsInput(params.steps);
    await validateSequenceTemplates(nextSteps, effectiveCategory);
    patch.stepsJson = nextSteps;
    // Rule 3: bump version when steps change; running enrolments keep their snapshot!
    patch.version = existing.version + 1;
    patch.approvalStatus = "awaiting_approval";
    patch.approvedBy = null;
    patch.approvedAt = null;
  } else if (params.category !== undefined && params.category !== existing.category) {
    await validateSequenceTemplates(existing.stepsJson ?? [], effectiveCategory);
  }
  if (params.isActive !== undefined) {
    patch.isActive = Boolean(params.isActive);
  }
  if (params.approvalStatus !== undefined && params.steps === undefined) {
    patch.approvalStatus = params.approvalStatus;
    patch.approvedBy = params.approvalStatus === "approved" ? actor.id : null;
    patch.approvedAt = params.approvalStatus === "approved" ? new Date() : null;
  }

  const [updated] = await db
    .update(sequences)
    .set(patch)
    .where(eq(sequences.id, sequenceId))
    .returning();

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "sequence.updated",
    entityType: "sequence",
    entityId: updated.id,
    afterJson: {
      name: updated.name,
      version: updated.version,
      isActive: updated.isActive,
      approvalStatus: updated.approvalStatus,
    },
  });

  return updated;
}

/**
 * Rule 3: Separate admin action "Stop all running" (switching a sequence off only stops new starts).
 */
export async function stopAllRunningForSequence(
  sequenceId: string,
  reason: string,
  actor: SessionUser
) {
  assertCanManageSequenceDefinitions(actor);
  const [seq] = await db
    .select({ id: sequences.id, name: sequences.name })
    .from(sequences)
    .where(eq(sequences.id, sequenceId))
    .limit(1);
  if (!seq) throw new NotFoundError("Sequence not found.");

  const running = await db
    .select()
    .from(sequenceEnrolments)
    .where(
      and(
        eq(sequenceEnrolments.sequenceId, sequenceId),
        eq(sequenceEnrolments.status, "active")
      )
    );

  const cleanReason = reason.trim() || `Stopped all running "${seq.name}" sequences by ${actor.name}`;
  for (const enrol of running) {
    await stopSingleEnrolmentInternal(enrol, cleanReason, actor.id);
  }

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "sequence.stop_all_running",
    entityType: "sequence",
    entityId: sequenceId,
    afterJson: { stoppedCount: running.length, reason: cleanReason },
  });

  return { stoppedCount: running.length };
}

/**
 * Rules 1, 2 & 6: Central eligibility check used on start, preview, draft creation, AND release!
 */
export async function checkSequenceEligibility(params: {
  applicationId: string;
  guardianId: string;
  category: "service" | "marketing";
  validStages: string[];
  checkStartOnly?: { sequenceId: string; sequenceIsActive: boolean; steps?: SequenceStepDef[] };
}): Promise<{ ok: true; email: string; language: TemplateLanguage } | { ok: false; reason: string }> {
  if (params.checkStartOnly && !params.checkStartOnly.sequenceIsActive) {
    return {
      ok: false,
      reason: "This sequence is switched off in Settings. Turn it on before starting it.",
    };
  }

  const [app] = await db
    .select({
      id: applications.id,
      familyId: applications.familyId,
      stage: applications.stage,
    })
    .from(applications)
    .where(eq(applications.id, params.applicationId))
    .limit(1);
  if (!app) return { ok: false, reason: "Application not found." };

  if (CLOSED_STAGES.has(app.stage)) {
    return {
      ok: false,
      reason: `This application is closed (${app.stage.replace(/_/g, " ")}).`,
    };
  }

  if (params.validStages.length > 0 && !params.validStages.includes(app.stage)) {
    return {
      ok: false,
      reason: `This sequence is not valid for stage "${app.stage.replace(/_/g, " ")}".`,
    };
  }

  if (params.checkStartOnly) {
    const [existingActive] = await db
      .select({ id: sequenceEnrolments.id, sequenceName: sequenceEnrolments.sequenceName })
      .from(sequenceEnrolments)
      .where(
        and(
          eq(sequenceEnrolments.applicationId, app.id),
          eq(sequenceEnrolments.status, "active")
        )
      )
      .limit(1);
    if (existingActive) {
      return {
        ok: false,
        reason: `This child already has an active sequence ("${existingActive.sequenceName}"). Stop it first.`,
      };
    }
  }

  const [guard] = await db
    .select({
      id: guardians.id,
      familyId: guardians.familyId,
      email: guardians.email,
      preferredLanguage: guardians.preferredLanguage,
    })
    .from(guardians)
    .where(and(eq(guardians.id, params.guardianId), eq(guardians.familyId, app.familyId)))
    .limit(1);
  if (!guard) return { ok: false, reason: "Selected guardian was not found on this family." };

  const email = normaliseEmail(guard.email);
  if (!email) {
    return {
      ok: false,
      reason: "This guardian has no email address on file.",
    };
  }

  if (await isGuardianOrEmailOptedOut(guard.id, email)) {
    return {
      ok: false,
      reason: "This guardian or email address has stopped all emails.",
    };
  }

  const bounceBlock = await isEmailBounceBlocked(email);
  if (bounceBlock.blocked) {
    return {
      ok: false,
      reason: `This email address is blocked after a permanent bounce (${bounceBlock.smtpCode ?? "bounce"}).`,
    };
  }

  if (params.category === "marketing") {
    const hasMkt = await hasActiveMarketingConsent(guard.id);
    if (!hasMkt) {
      return {
        ok: false,
        reason: "This guardian has not given school-news (marketing) consent.",
      };
    }
  }

  // Rule 2 & 6: Refuse if a parent's email is still waiting for our reply
  const [waitingReply] = await db
    .select({ id: inboundEmails.id })
    .from(inboundEmails)
    .where(
      and(
        eq(inboundEmails.familyId, app.familyId),
        eq(inboundEmails.needsReply, true),
        inArray(inboundEmails.status, ["threaded", "new_enquiry"])
      )
    )
    .limit(1);
  if (waitingReply) {
    return {
      ok: false,
      reason: "A parent's email is still waiting for our reply. Reply to them first.",
    };
  }

  const language: TemplateLanguage = guard.preferredLanguage === "sw" ? "sw" : "en";

  // Fix 6: Refuse to start if ANY step has no active template in the parent's language, naming which step
  if (params.checkStartOnly?.steps && params.checkStartOnly.steps.length > 0) {
    const stepSlugs = Array.from(new Set(params.checkStartOnly.steps.map((s) => s.templateSlug)));
    const foundTpls = await db
      .select({ slug: templates.slug })
      .from(templates)
      .where(
        and(
          inArray(templates.slug, stepSlugs),
          eq(templates.language, language),
          eq(templates.isActive, true)
        )
      );
    const foundSet = new Set(foundTpls.map((t) => t.slug));
    const langLabel = language === "sw" ? "Kiswahili" : "English";
    for (const step of params.checkStartOnly.steps) {
      if (!foundSet.has(step.templateSlug)) {
        return {
          ok: false,
          reason: `Step ${step.stepOrder} has no ${langLabel} template ("${step.templateSlug}"). Add the ${langLabel} template or change the guardian's language before starting.`,
        };
      }
    }
  }

  return { ok: true, email, language };
}

async function buildMergeContextForApplication(
  familyId: string,
  guardianId: string,
  applicationId: string,
  language: TemplateLanguage
): Promise<Record<string, string>> {
  const [guard] = await db
    .select({ name: guardians.name })
    .from(guardians)
    .where(eq(guardians.id, guardianId))
    .limit(1);

  const [appRow] = await db
    .select({
      reference: applications.reference,
      childName: children.name,
      gradeName: grades.name,
      sectionName: sections.name,
      intakeName: intakes.name,
      ownerName: users.name,
    })
    .from(applications)
    .innerJoin(children, eq(children.id, applications.childId))
    .leftJoin(grades, eq(grades.id, applications.gradeId))
    .leftJoin(sections, eq(sections.id, applications.sectionId))
    .leftJoin(intakes, eq(intakes.id, applications.intakeId))
    .leftJoin(users, eq(users.id, applications.ownerId))
    .where(and(eq(applications.id, applicationId), eq(applications.familyId, familyId)))
    .limit(1);

  return {
    guardian_name: guard?.name ?? "",
    child_name: getRealChildName(appRow?.childName),
    grade_name: formatGradeForLanguage(appRow?.gradeName ?? null, language),
    section_name: appRow?.sectionName ?? "",
    intake_name: formatIntakeForLanguage(appRow?.intakeName ?? null, language),
    reference: appRow?.reference ?? "",
    officer_name: appRow?.ownerName ?? "Admissions Office",
  };
}

/**
 * Rule 1: Preview every step, its rendered wording in the parent's language, and its expected date before starting!
 */
export async function previewSequenceStart(
  params: {
    familyId: string;
    applicationId: string;
    sequenceId: string;
    guardianId: string;
  },
  actor: SessionUser
) {
  await assertCanUseSequencesOnFamily(params.familyId, actor);

  const [seq] = await db
    .select()
    .from(sequences)
    .where(eq(sequences.id, params.sequenceId))
    .limit(1);
  if (!seq) throw new NotFoundError("Sequence not found.");

  const eligibility = await checkSequenceEligibility({
    applicationId: params.applicationId,
    guardianId: params.guardianId,
    category: seq.category,
    validStages: seq.validStages ?? [],
    checkStartOnly: { sequenceId: seq.id, sequenceIsActive: seq.isActive, steps: seq.stepsJson ?? [] },
  });

  const [guard] = await db
    .select({ name: guardians.name, email: guardians.email, preferredLanguage: guardians.preferredLanguage })
    .from(guardians)
    .where(eq(guardians.id, params.guardianId))
    .limit(1);
  const language: TemplateLanguage = guard?.preferredLanguage === "sw" ? "sw" : "en";

  const cal = await loadWorkingCalendarFromDb(db);
  const ctx = await buildMergeContextForApplication(
    params.familyId,
    params.guardianId,
    params.applicationId,
    language
  );

  const steps = seq.stepsJson ?? [];
  const slugs = steps.map((s) => s.templateSlug);
  const tplRows =
    slugs.length > 0
      ? await db
          .select()
          .from(templates)
          .where(
            and(
              inArray(templates.slug, slugs),
              eq(templates.language, language),
              eq(templates.isActive, true)
            )
          )
      : [];
  const tplBySlug = new Map(tplRows.map((t) => [t.slug, t]));

  let cursorDate = new Date();
  let cumulativeWorkingDays = 0;
  const previewSteps = steps.map((s) => {
    cumulativeWorkingDays += s.delayWorkingDays;
    cursorDate = addWorkingDaysKeepingTime(cursorDate, s.delayWorkingDays, cal);
    const tpl = tplBySlug.get(s.templateSlug);
    if (!tpl) {
      return {
        stepOrder: s.stepOrder,
        delayWorkingDays: s.delayWorkingDays,
        totalWorkingDays: cumulativeWorkingDays,
        expectedDate: cursorDate.toISOString(),
        templateSlug: s.templateSlug,
        templateFound: false,
        subject: "",
        body: "",
        missingLanguageNote: `No ${language === "sw" ? "Kiswahili" : "English"} template found for "${s.templateSlug}". No draft will be created for this step.`,
      };
    }
    const rendered = renderEmailTemplate(tpl.subject, tpl.body, ctx);
    return {
      stepOrder: s.stepOrder,
      delayWorkingDays: s.delayWorkingDays,
      totalWorkingDays: cumulativeWorkingDays,
      expectedDate: cursorDate.toISOString(),
      templateSlug: s.templateSlug,
      templateFound: true,
      subject: rendered.subject,
      body: rendered.bodyText,
      missingLanguageNote: null,
    };
  });

  const [appMeta] = await db
    .select({
      childName: children.name,
      gradeId: applications.gradeId,
    })
    .from(applications)
    .innerJoin(children, eq(children.id, applications.childId))
    .where(eq(applications.id, params.applicationId))
    .limit(1);

  return {
    sequence: {
      id: seq.id,
      name: seq.name,
      category: seq.category,
      version: seq.version,
      approvalStatus: seq.approvalStatus,
      isActive: seq.isActive,
    },
    guardianName: guard?.name ?? "",
    guardianEmail: guard?.email ?? null,
    language,
    eligible: eligibility.ok,
    ineligibleReason: eligibility.ok ? null : eligibility.reason,
    missingChildName: isPlaceholderChildName(appMeta?.childName),
    missingGrade: !appMeta?.gradeId,
    steps: previewSteps,
  };
}

/**
 * Rules 1, 2 & 3: Starts a follow-up sequence on one child application, snapshotting steps & version.
 */
export async function startSequenceForApplication(
  params: {
    familyId: string;
    applicationId: string;
    sequenceId: string;
    guardianId: string;
  },
  actor: SessionUser
) {
  const { family } = await assertCanUseSequencesOnFamily(params.familyId, actor);

  const [seq] = await db
    .select()
    .from(sequences)
    .where(eq(sequences.id, params.sequenceId))
    .limit(1);
  if (!seq) throw new NotFoundError("Sequence not found.");

  const steps = seq.stepsJson ?? [];
  if (steps.length === 0) {
    throw new Error("This sequence has no steps configured.");
  }

  const eligibility = await checkSequenceEligibility({
    applicationId: params.applicationId,
    guardianId: params.guardianId,
    category: seq.category,
    validStages: seq.validStages ?? [],
    checkStartOnly: { sequenceId: seq.id, sequenceIsActive: seq.isActive, steps: seq.stepsJson ?? [] },
  });
  if (!eligibility.ok) {
    throw new Error(eligibility.reason);
  }

  const now = new Date();
  const cal = await loadWorkingCalendarFromDb(db);
  const firstStepDue = addWorkingDaysKeepingTime(now, steps[0].delayWorkingDays, cal);

  const [enrolment] = await db
    .insert(sequenceEnrolments)
    .values({
      sequenceId: seq.id,
      familyId: family.id,
      applicationId: params.applicationId,
      guardianId: params.guardianId,
      ownerId: family.ownerId,
      sequenceName: seq.name,
      sequenceVersion: seq.version,
      category: seq.category,
      validStages: seq.validStages ?? [],
      stepsSnapshotJson: steps,
      language: eligibility.language,
      currentStep: 1,
      status: "active",
      nextStepAt: firstStepDue,
      startedBy: actor.id,
      startedAt: now,
      updatedAt: now,
    })
    .returning();

  await db.insert(activities).values({
    familyId: family.id,
    applicationId: params.applicationId,
    type: "system",
    direction: "internal",
    summary: `Started follow-up sequence: ${seq.name}`,
    body: `${steps.length} steps (version ${seq.version}, ${eligibility.language === "sw" ? "Kiswahili" : "English"}). Each step saves to Messages to release for human approval.`,
    createdBy: actor.id,
    createdAt: now,
  });

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "sequence.started",
    entityType: "sequence_enrolment",
    entityId: enrolment.id,
    afterJson: {
      familyId: family.id,
      applicationId: params.applicationId,
      sequenceId: seq.id,
      sequenceVersion: seq.version,
      guardianId: params.guardianId,
      nextStepAt: firstStepDue.toISOString(),
    },
  });

  return enrolment;
}

async function stopSingleEnrolmentInternal(
  enrol: typeof sequenceEnrolments.$inferSelect,
  reason: string,
  stoppedBy?: string | null
) {
  const now = new Date();
  await db
    .update(sequenceEnrolments)
    .set({
      status: "stopped",
      stoppedAt: now,
      stoppedBy: stoppedBy ?? null,
      stopReason: reason,
      nextStepAt: null,
      updatedAt: now,
    })
    .where(and(eq(sequenceEnrolments.id, enrol.id), eq(sequenceEnrolments.status, "active")));

  // Cancel any waiting, scheduled or failed drafts belonging to this sequence enrolment
  await db
    .update(outboundMessages)
    .set({
      status: "cancelled",
      cancelledBy: stoppedBy ?? null,
      cancelledAt: now,
      cancelReason: `Sequence stopped: ${reason}`,
      nextRetryAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(outboundMessages.sequenceEnrolmentId, enrol.id),
        inArray(outboundMessages.status, ["draft", "queued", "scheduled", "held_quiet_hours", "failed"])
      )
    );

  if (enrol.familyId) {
    await db.insert(activities).values({
      familyId: enrol.familyId,
      applicationId: enrol.applicationId,
      type: "system",
      direction: "internal",
      summary: `Stopped follow-up sequence: ${enrol.sequenceName}`,
      body: reason,
      createdBy: stoppedBy ?? null,
      createdAt: now,
    });
  }
}

export async function stopSequenceEnrolmentById(
  enrolmentId: string,
  reason: string,
  actor: SessionUser,
  expectedScope?: { familyId?: string; applicationId?: string }
) {
  // Fix 1: Check permission on the requested family FIRST (403 if the family is not theirs)
  if (expectedScope?.familyId) {
    await assertCanUseSequencesOnFamily(expectedScope.familyId, actor);
  }

  const [enrol] = await db
    .select()
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, enrolmentId))
    .limit(1);
  if (!enrol || !enrol.familyId) throw new NotFoundError("Active sequence not found.");

  // Fix 1: Return 404 if enrolment does not belong to the family or child named in the request
  if (expectedScope?.familyId && enrol.familyId !== expectedScope.familyId) {
    throw new NotFoundError("That sequence does not belong to this family.");
  }
  if (expectedScope?.applicationId && enrol.applicationId !== expectedScope.applicationId) {
    throw new NotFoundError("That sequence does not belong to this child.");
  }

  await assertCanUseSequencesOnFamily(enrol.familyId, actor);

  if (enrol.status !== "active") {
    return enrol;
  }

  const cleanReason = reason.trim() || `Stopped by ${actor.name}`;
  await stopSingleEnrolmentInternal(enrol, cleanReason, actor.id);

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "sequence.stopped",
    entityType: "sequence_enrolment",
    entityId: enrol.id,
    afterJson: { reason: cleanReason, familyId: enrol.familyId, applicationId: enrol.applicationId },
  });

  const [updated] = await db
    .select()
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, enrol.id))
    .limit(1);
  return updated;
}

/**
 * Rule 11: Stop ALL active sequences on a family (reply, answered call, attended visit, stop-all, hard bounce).
 */
export async function stopFamilySequences(
  familyId: string,
  params: {
    reason: string;
    stoppedBy?: string | null;
    onlyCategory?: "service" | "marketing";
    onlyGuardianId?: string | null;
  }
): Promise<number> {
  const conds = [
    eq(sequenceEnrolments.familyId, familyId),
    eq(sequenceEnrolments.status, "active"),
  ];
  if (params.onlyCategory) {
    conds.push(eq(sequenceEnrolments.category, params.onlyCategory));
  }
  if (params.onlyGuardianId) {
    conds.push(eq(sequenceEnrolments.guardianId, params.onlyGuardianId));
  }

  const activeRows = await db.select().from(sequenceEnrolments).where(and(...conds));
  for (const enrol of activeRows) {
    await stopSingleEnrolmentInternal(enrol, params.reason, params.stoppedBy ?? null);
  }
  return activeRows.length;
}

/**
 * Rule 12: Stop a single child's sequence if its stage moved outside valid stages or closed.
 */
export async function stopApplicationSequenceIfInvalidStage(
  applicationId: string,
  newStage: string,
  stoppedBy?: string | null
): Promise<number> {
  const activeRows = await db
    .select()
    .from(sequenceEnrolments)
    .where(
      and(
        eq(sequenceEnrolments.applicationId, applicationId),
        eq(sequenceEnrolments.status, "active")
      )
    );

  let stopped = 0;
  for (const enrol of activeRows) {
    const isClosed = CLOSED_STAGES.has(newStage);
    const outsideValid =
      (enrol.validStages ?? []).length > 0 && !(enrol.validStages ?? []).includes(newStage);
    if (isClosed || outsideValid) {
      const reason = isClosed
        ? `Application closed (${newStage.replace(/_/g, " ")}).`
        : `Stage moved to ${newStage.replace(/_/g, " ")}, outside this sequence's valid stages.`;
      await stopSingleEnrolmentInternal(enrol, reason, stoppedBy ?? null);
      stopped++;
    }
  }
  return stopped;
}

/**
 * Rule 11 helper: Stop active sequences across ALL families that share an opted-out or bounced email address.
 */
export async function stopSequencesForEmailAddress(
  emailRaw: string | null | undefined,
  reason: string,
  stoppedBy?: string | null
): Promise<number> {
  const email = normaliseEmail(emailRaw);
  if (!email) return 0;
  const gRows = await db
    .select({ familyId: guardians.familyId })
    .from(guardians)
    .where(sql`LOWER(${guardians.email}) = ${email}`);
  const famIds = Array.from(new Set(gRows.map((g) => g.familyId)));
  let total = 0;
  for (const fid of famIds) {
    total += await stopFamilySequences(fid, { reason, stoppedBy });
  }
  return total;
}

/**
 * Rule 5: Advances a running sequence ONLY when the previous step is actually SENT.
 */
export async function onSequenceMessageSent(
  enrolmentId: string,
  stepOrder: number,
  sentAt: Date
): Promise<void> {
  const [enrol] = await db
    .select()
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, enrolmentId))
    .limit(1);
  if (!enrol || enrol.status !== "active") return;

  const steps = enrol.stepsSnapshotJson ?? [];
  if (stepOrder >= steps.length) {
    await db
      .update(sequenceEnrolments)
      .set({
        status: "completed",
        completedAt: sentAt,
        nextStepAt: null,
        updatedAt: sentAt,
      })
      .where(eq(sequenceEnrolments.id, enrol.id));

    if (enrol.familyId) {
      await db.insert(activities).values({
        familyId: enrol.familyId,
        applicationId: enrol.applicationId,
        type: "system",
        direction: "internal",
        summary: `Completed follow-up sequence: ${enrol.sequenceName}`,
        body: `All ${steps.length} steps have been sent.`,
        createdAt: sentAt,
      });
    }
    return;
  }

  const nextStep = steps[stepOrder]; // 0-indexed, so stepOrder (1-based) is the next step!
  const cal = await loadWorkingCalendarFromDb(db);
  const nextDue = addWorkingDaysKeepingTime(sentAt, nextStep.delayWorkingDays, cal);
  await db
    .update(sequenceEnrolments)
    .set({
      currentStep: nextStep.stepOrder,
      nextStepAt: nextDue,
      missingLangWarnedStep: null,
      updatedAt: sentAt,
    })
    .where(eq(sequenceEnrolments.id, enrol.id));
}

/**
 * Rule 9: Cancelling a sequence draft lets staff choose "Skip this step" or "Stop the sequence".
 * A skipped step counts the next step's delay in working days from the skip time!
 */
export async function handleSequenceDraftCancel(
  enrolmentId: string,
  stepOrder: number,
  mode: "skip" | "stop",
  reason: string,
  actor: SessionUser
): Promise<void> {
  const [enrol] = await db
    .select()
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, enrolmentId))
    .limit(1);
  if (!enrol || enrol.status !== "active") return;

  const now = new Date();
  if (mode === "stop") {
    await stopSingleEnrolmentInternal(
      enrol,
      reason.trim() || `Stopped when cancelling step ${stepOrder}`,
      actor.id
    );
    return;
  }

  // mode === "skip"
  const steps = enrol.stepsSnapshotJson ?? [];
  if (enrol.familyId) {
    await db.insert(activities).values({
      familyId: enrol.familyId,
      applicationId: enrol.applicationId,
      type: "system",
      direction: "internal",
      summary: `Skipped step ${stepOrder} of ${steps.length} in ${enrol.sequenceName}`,
      body: reason.trim() || "Skipped by staff",
      createdBy: actor.id,
      createdAt: now,
    });
  }

  if (stepOrder >= steps.length) {
    await db
      .update(sequenceEnrolments)
      .set({
        status: "completed",
        completedAt: now,
        nextStepAt: null,
        updatedAt: now,
      })
      .where(eq(sequenceEnrolments.id, enrol.id));
    return;
  }

  const nextStep = steps[stepOrder];
  const cal = await loadWorkingCalendarFromDb(db);
  const nextDue = addWorkingDaysKeepingTime(now, nextStep.delayWorkingDays, cal);
  await db
    .update(sequenceEnrolments)
    .set({
      currentStep: nextStep.stepOrder,
      nextStepAt: nextDue,
      missingLangWarnedStep: null,
      updatedAt: now,
    })
    .where(eq(sequenceEnrolments.id, enrol.id));
}

/**
 * Rule 10 & Fix 2: Keep active sequences aligned when a family's owner changes or an officer is deactivated.
 * - Unedited waiting follow-up drafts are rebuilt with the new owner's name.
 * - Edited waiting follow-up drafts keep staff's text and show "Check the signature: the owner has changed."
 */
export async function syncSequencesOwner(
  familyIds: string[],
  newOwnerId: string | null
): Promise<void> {
  if (familyIds.length === 0) return;
  const now = new Date();
  await db
    .update(sequenceEnrolments)
    .set({ ownerId: newOwnerId, updatedAt: now })
    .where(
      and(
        inArray(sequenceEnrolments.familyId, familyIds),
        eq(sequenceEnrolments.status, "active")
      )
    );

  // Fix 2: Refresh or flag waiting follow-up drafts for these families
  const waitingDrafts = await db
    .select()
    .from(outboundMessages)
    .where(
      and(
        inArray(outboundMessages.familyId, familyIds),
        eq(outboundMessages.messageKind, "sequence"),
        inArray(outboundMessages.status, [
          "draft",
          "queued",
          "scheduled",
          "held_quiet_hours",
          "failed",
        ])
      )
    );

  for (const draft of waitingDrafts) {
    if (draft.templateEdited) {
      await db
        .update(outboundMessages)
        .set({
          ownerId: newOwnerId,
          errorMessage: "Check the signature: the owner has changed.",
          updatedAt: now,
        })
        .where(eq(outboundMessages.id, draft.id));
      continue;
    }

    if (draft.templateId && draft.applicationId) {
      const [tpl] = await db
        .select()
        .from(templates)
        .where(eq(templates.id, draft.templateId))
        .limit(1);
      if (tpl) {
        const lang: TemplateLanguage = draft.language === "sw" ? "sw" : "en";
        const ctx = await buildMergeContextForApplication(
          draft.familyId,
          draft.guardianId,
          draft.applicationId,
          lang
        );
        const rendered = renderEmailTemplate(tpl.subject, tpl.body, ctx);
        const cleanSubject = sanitiseEmailHeader(rendered.subject);
        const cleanBody = rendered.bodyText.trim();
        const toEmail = normaliseEmail(draft.toEmail) ?? draft.toEmail ?? "";
        const contentHash = computeMessageContentHash({
          toEmail,
          subject: cleanSubject,
          body: cleanBody,
          attachmentDocumentId: draft.attachmentDocumentId,
        });
        const wasScheduled =
          draft.status === "scheduled" || draft.status === "held_quiet_hours";
        await db
          .update(outboundMessages)
          .set({
            ownerId: newOwnerId,
            subject: cleanSubject,
            body: cleanBody,
            contentHash,
            errorMessage: null,
            status: wasScheduled ? "queued" : draft.status,
            scheduledReason: wasScheduled ? null : draft.scheduledReason,
            scheduledAfter: wasScheduled ? null : draft.scheduledAfter,
            releasedBy: wasScheduled ? null : draft.releasedBy,
            releasedAt: wasScheduled ? null : draft.releasedAt,
            updatedAt: now,
          })
          .where(eq(outboundMessages.id, draft.id));
        continue;
      }
    }

    await db
      .update(outboundMessages)
      .set({ ownerId: newOwnerId, updatedAt: now })
      .where(eq(outboundMessages.id, draft.id));
  }
}

/**
 * Part A #1: When a child's name, grade, or intake is updated via Edit child,
 * rebuild unedited waiting sequence drafts so missing fields fill in automatically.
 * Edited drafts are left alone.
 */
export async function rebuildWaitingSequenceDraftsForApplication(
  applicationId: string
): Promise<number> {
  const now = new Date();
  const waitingDrafts = await db
    .select()
    .from(outboundMessages)
    .where(
      and(
        eq(outboundMessages.applicationId, applicationId),
        eq(outboundMessages.messageKind, "sequence"),
        eq(outboundMessages.templateEdited, false),
        inArray(outboundMessages.status, [
          "draft",
          "queued",
          "scheduled",
          "held_quiet_hours",
          "failed",
        ])
      )
    );

  let rebuilt = 0;
  for (const draft of waitingDrafts) {
    if (!draft.templateId) continue;
    const [tpl] = await db
      .select()
      .from(templates)
      .where(eq(templates.id, draft.templateId))
      .limit(1);
    if (!tpl) continue;

    const lang: TemplateLanguage = draft.language === "sw" ? "sw" : "en";
    const ctx = await buildMergeContextForApplication(
      draft.familyId,
      draft.guardianId,
      applicationId,
      lang
    );
    const rendered = renderEmailTemplate(tpl.subject, tpl.body, ctx);
    const cleanSubject = sanitiseEmailHeader(rendered.subject);
    const cleanBody = rendered.bodyText.trim();
    const toEmail = normaliseEmail(draft.toEmail) ?? draft.toEmail ?? "";
    const contentHash = computeMessageContentHash({
      toEmail,
      subject: cleanSubject,
      body: cleanBody,
      attachmentDocumentId: draft.attachmentDocumentId,
    });

    const wasScheduled =
      draft.status === "scheduled" || draft.status === "held_quiet_hours";
    await db
      .update(outboundMessages)
      .set({
        subject: cleanSubject,
        body: cleanBody,
        contentHash,
        status: wasScheduled ? "queued" : draft.status,
        scheduledReason: wasScheduled ? null : draft.scheduledReason,
        scheduledAfter: wasScheduled ? null : draft.scheduledAfter,
        releasedBy: wasScheduled ? null : draft.releasedBy,
        releasedAt: wasScheduled ? null : draft.releasedAt,
        updatedAt: now,
      })
      .where(eq(outboundMessages.id, draft.id));
    rebuilt++;
  }
  return rebuilt;
}

/**
 * Rules 4, 5, 6, 7, 8 & 20:
 * Called by the existing 15-minute job (`npm run jobs:offers`).
 * Uses a dedicated PostgreSQL advisory lock so running two jobs at once NEVER creates duplicate drafts.
 */
export async function processDueSequenceDrafts(now = new Date()): Promise<{
  skipped?: boolean;
  draftsCreated: number;
  stoppedIneligible: number;
  missingLanguageWarned: number;
}> {
  const lockClient = new Client({ connectionString: process.env.DATABASE_URL });
  await lockClient.connect();
  let lockHeld = false;

  try {
    const lockRes = await lockClient.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock($1) AS locked",
      [SEQUENCE_JOB_LOCK_KEY]
    );
    lockHeld = Boolean(lockRes.rows[0]?.locked);
    if (!lockHeld) {
      return {
        skipped: true,
        draftsCreated: 0,
        stoppedIneligible: 0,
        missingLanguageWarned: 0,
      };
    }

    const dueEnrols = await db
      .select()
      .from(sequenceEnrolments)
      .where(
        and(
          eq(sequenceEnrolments.status, "active"),
          lte(sequenceEnrolments.nextStepAt, now)
        )
      )
      .orderBy(asc(sequenceEnrolments.nextStepAt));

    let draftsCreated = 0;
    let stoppedIneligible = 0;
    let missingLanguageWarned = 0;

    for (const enrol of dueEnrols) {
      if (!enrol.familyId || !enrol.guardianId) continue;

      // Rule 5: Never create a step while ANY previous draft for this sequence is waiting, scheduled, sending, or failed!
      const [pendingDraft] = await db
        .select({ id: outboundMessages.id })
        .from(outboundMessages)
        .where(
          and(
            eq(outboundMessages.sequenceEnrolmentId, enrol.id),
            inArray(outboundMessages.status, [
              "draft",
              "queued",
              "scheduled",
              "held_quiet_hours",
              "sending",
              "failed",
              "uncertain",
            ])
          )
        )
        .limit(1);
      if (pendingDraft) continue;

      // Rule 6: Re-check every eligibility condition before creating the draft
      const eligibility = await checkSequenceEligibility({
        applicationId: enrol.applicationId,
        guardianId: enrol.guardianId,
        category: enrol.category,
        validStages: enrol.validStages ?? [],
      });
      if (!eligibility.ok) {
        await stopSingleEnrolmentInternal(enrol, eligibility.reason, null);
        stoppedIneligible++;
        continue;
      }

      const steps = enrol.stepsSnapshotJson ?? [];
      const step = steps.find((s) => s.stepOrder === enrol.currentStep) ?? steps[enrol.currentStep - 1];
      if (!step) {
        await db
          .update(sequenceEnrolments)
          .set({ status: "completed", completedAt: now, nextStepAt: null, updatedAt: now })
          .where(eq(sequenceEnrolments.id, enrol.id));
        continue;
      }

      // Rule 7: Resolve template in the parent's language ONLY — NEVER switch language silently!
      const lang: TemplateLanguage = enrol.language === "sw" ? "sw" : "en";
      const [tpl] = await db
        .select()
        .from(templates)
        .where(
          and(
            eq(templates.slug, step.templateSlug),
            eq(templates.language, lang),
            eq(templates.isActive, true)
          )
        )
        .orderBy(desc(templates.version))
        .limit(1);

      if (!tpl) {
        if (enrol.missingLangWarnedStep !== step.stepOrder) {
          const [fam] = await db
            .select({ ownerId: families.ownerId, displayName: families.displayName })
            .from(families)
            .where(eq(families.id, enrol.familyId))
            .limit(1);
          const recipientId = fam?.ownerId ?? enrol.ownerId;
          if (recipientId) {
            await db
              .insert(inAppAlerts)
              .values({
                recipientRole: "admissions_officer",
                recipientUserId: recipientId,
                familyId: enrol.familyId,
                applicationId: enrol.applicationId,
                kind: "sequence_missing_template",
                message: `Follow-up sequence "${enrol.sequenceName}" (step ${step.stepOrder} of ${steps.length}) for ${fam?.displayName ?? "family"} has no ${lang === "sw" ? "Kiswahili" : "English"} template ("${step.templateSlug}"). No draft was created.`,
                dedupeKey: `seq_missing_tpl:${enrol.id}:${step.stepOrder}`,
              })
              .onConflictDoNothing();
          }
          await db
            .update(sequenceEnrolments)
            .set({ missingLangWarnedStep: step.stepOrder, updatedAt: now })
            .where(eq(sequenceEnrolments.id, enrol.id));
          missingLanguageWarned++;
        }
        continue;
      }

      const ctx = await buildMergeContextForApplication(
        enrol.familyId,
        enrol.guardianId,
        enrol.applicationId,
        lang
      );
      const rendered = renderEmailTemplate(tpl.subject, tpl.body, ctx);
      const cleanSubject = sanitiseEmailHeader(rendered.subject);
      const cleanBody = rendered.bodyText.trim();
      const contentHash = computeMessageContentHash({
        toEmail: eligibility.email,
        subject: cleanSubject,
        body: cleanBody,
        attachmentDocumentId: null,
      });

      const [fam] = await db
        .select({ ownerId: families.ownerId })
        .from(families)
        .where(eq(families.id, enrol.familyId))
        .limit(1);

      // Rule 4 & 8: Creates a draft in `queued` (Messages to release), countsAsHumanReply = false!
      // Rule 5 & 20: idempotencyKey + unique index guarantees at most 1 draft per (enrolment, step)!
      const inserted = await db
        .insert(outboundMessages)
        .values({
          familyId: enrol.familyId,
          applicationId: enrol.applicationId,
          guardianId: enrol.guardianId,
          ownerId: fam?.ownerId ?? enrol.ownerId,
          toEmail: eligibility.email,
          channel: "email",
          language: lang,
          templateId: tpl.id,
          templateVersion: tpl.version,
          category: enrol.category,
          messageKind: "sequence",
          countsAsHumanReply: false,
          templateEdited: false,
          subject: cleanSubject,
          body: cleanBody,
          contentHash,
          status: "queued",
          draftedBy: null,
          sequenceEnrolmentId: enrol.id,
          sequenceStepOrder: step.stepOrder,
          sequenceTotalSteps: steps.length,
          idempotencyKey: `seq:${enrol.id}:step:${step.stepOrder}`,
        })
        .onConflictDoNothing()
        .returning({ id: outboundMessages.id });

      if (inserted.length > 0) {
        // Clear nextStepAt until this draft is actually SENT or SKIPPED (Rule 5: never create multiple drafts after downtime!)
        await db
          .update(sequenceEnrolments)
          .set({ nextStepAt: null, missingLangWarnedStep: null, updatedAt: now })
          .where(eq(sequenceEnrolments.id, enrol.id));
        draftsCreated++;
      }
    }

    return { draftsCreated, stoppedIneligible, missingLanguageWarned };
  } finally {
    if (lockHeld) {
      await lockClient.query("SELECT pg_advisory_unlock($1)", [SEQUENCE_JOB_LOCK_KEY]).catch(() => {});
    }
    await lockClient.end().catch(() => {});
  }
}
