import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  applications,
  bulkEmailBatches,
  children,
  families,
  grades,
  guardians,
  intakes,
  outboundMessages,
  sections,
  systemSettings,
  templates,
  users,
} from "@/db/schema";
import { isFamilyFlagKey, type FamilyFlagKey, type FamilyFlags } from "@/lib/family-flags";
import { getCurrentEmailDeliveryStatus } from "./mailbox-connection-service";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import { ForbiddenError, NotFoundError } from "./family-service";
import {
  attemptDispatchMessage,
  buildMergeFieldValues,
  computeMessageContentHash,
  hasActiveMarketingConsent,
  isEmailBounceBlocked,
  isGuardianOrEmailOptedOut,
  normaliseEmail,
} from "./message-service";
import {
  getHolidaySet,
  getNextAllowedSendTime,
  getQuietHoursConfig,
  isInQuietHours,
} from "./quiet-hours";
import {
  extractMergeFields,
  findUnresolvedPlaceholders,
  renderEmailTemplate,
  type TemplateLanguage,
} from "./template-service";

export const BULK_BATCH_SIZE_SETTING_KEY = "bulk_email_batch_size";
export const DEFAULT_BULK_BATCH_SIZE = 40;
export const MIN_BULK_BATCH_SIZE = 1;
export const MAX_BULK_BATCH_SIZE = 200;

/** Merge fields that only make sense for a single visit, offer, or missing-documents email. */
const DISALLOWED_BULK_MERGE_FIELDS = new Set([
  "visit_type",
  "visit_date",
  "visit_time",
  "offer_expiry",
  "missing_documents",
]);

export interface BulkEmailFilters {
  intakeIds?: string[];
  sectionIds?: string[];
  gradeIds?: string[];
  stages?: string[];
  firstChannels?: string[];
  familyFlags?: FamilyFlagKey[];
  tags?: string[];
}

export type BulkExclusionReason =
  | "merged_family"
  | "missing_email"
  | "stopped"
  | "bounced"
  | "no_marketing_consent"
  | "duplicate_address"
  | "missing_template_language"
  | "unresolved_merge_fields";

export interface BulkResolvedRecipient {
  familyId: string;
  familyName: string;
  applicationId: string;
  childName: string;
  guardianId: string;
  guardianName: string;
  email: string;
  language: TemplateLanguage;
  ownerId: string | null;
  templateId: string;
  templateVersion: number;
  templateApprovalStatus: "draft" | "approved";
  subject: string;
  body: string;
}

export interface BulkPreviewResult {
  templateKey: string;
  templateName: string;
  category: "service" | "marketing";
  hasApprovedEn: boolean;
  hasApprovedSw: boolean;
  allUsedTemplatesApproved: boolean;
  recipientCount: number;
  excludedTotal: number;
  excludedByReason: Record<BulkExclusionReason, number>;
  samplePreviews: Array<{
    language: TemplateLanguage;
    guardianName: string;
    email: string;
    familyName: string;
    childName: string;
    subject: string;
    body: string;
  }>;
  recipientsPreview: Array<{
    guardianName: string;
    email: string;
    language: TemplateLanguage;
    familyName: string;
    childName: string;
  }>;
  deliveryMode: {
    effectiveMode: string;
    allowlistCount: number;
    productionLocked: boolean;
  };
}

export interface BulkBatchCounts {
  sent: number;
  waiting: number;
  skipped: number;
  failed: number;
}

export interface BulkBatchSummary {
  id: string;
  title: string;
  templateKey: string;
  category: "service" | "marketing";
  filters: BulkEmailFilters;
  status: string;
  recipientCount: number;
  excludedSummary: Record<string, number>;
  counts: BulkBatchCounts;
  createdByName: string | null;
  releasedByName: string | null;
  releasedAt: string | null;
  cancelledByName: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  completedAt: string | null;
  createdAt: string;
}

export function assertBulkEmailAllowed(actor: SessionUser): void {
  if (actor.role !== "super_admin" && actor.role !== "head_of_admissions") {
    throw new ForbiddenError(
      "Only Head of Admissions and Super Admin can create, release, or manage bulk emails."
    );
  }
}

export async function getBulkEmailBatchSize(): Promise<number> {
  const [row] = await db
    .select({ value: systemSettings.value })
    .from(systemSettings)
    .where(eq(systemSettings.key, BULK_BATCH_SIZE_SETTING_KEY))
    .limit(1);

  if (row?.value !== undefined && row?.value !== null) {
    const parsed =
      typeof row.value === "number"
        ? row.value
        : typeof row.value === "object" && row.value !== null && "batchSize" in row.value
          ? Number((row.value as { batchSize: unknown }).batchSize)
          : Number(row.value);
    if (Number.isInteger(parsed) && parsed >= MIN_BULK_BATCH_SIZE && parsed <= MAX_BULK_BATCH_SIZE) {
      return parsed;
    }
  }

  const envVal = Number.parseInt(process.env.BULK_EMAIL_BATCH_SIZE ?? "", 10);
  if (Number.isInteger(envVal) && envVal >= MIN_BULK_BATCH_SIZE && envVal <= MAX_BULK_BATCH_SIZE) {
    return envVal;
  }

  return DEFAULT_BULK_BATCH_SIZE;
}

export async function setBulkEmailBatchSize(
  batchSize: number,
  actor: SessionUser
): Promise<number> {
  assertBulkEmailAllowed(actor);
  if (!Number.isInteger(batchSize) || batchSize < MIN_BULK_BATCH_SIZE || batchSize > MAX_BULK_BATCH_SIZE) {
    throw new Error(
      `Batch size must be a whole number between ${MIN_BULK_BATCH_SIZE} and ${MAX_BULK_BATCH_SIZE}.`
    );
  }
  const now = new Date();
  await db
    .insert(systemSettings)
    .values({
      key: BULK_BATCH_SIZE_SETTING_KEY,
      value: { batchSize },
      updatedBy: actor.id,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: {
        value: { batchSize },
        updatedBy: actor.id,
        updatedAt: now,
      },
    });

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "bulk_email.batch_size_updated",
    entityType: "system_settings",
    entityId: BULK_BATCH_SIZE_SETTING_KEY,
    afterJson: { batchSize },
  });

  return batchSize;
}

/**
 * Returns filter options and eligible bulk templates for the Bulk Email screen.
 */
export async function getBulkEmailMeta(actor: SessionUser) {
  assertBulkEmailAllowed(actor);

  const [intakeRows, sectionRows, gradeRows, tplRows, tagRows, batchSize] = await Promise.all([
    db.select().from(intakes).where(eq(intakes.isActive, true)).orderBy(asc(intakes.name)),
    db.select().from(sections).where(eq(sections.isActive, true)).orderBy(asc(sections.sortOrder)),
    db
      .select({ id: grades.id, name: grades.name, sectionId: grades.sectionId })
      .from(grades)
      .innerJoin(sections, eq(sections.id, grades.sectionId))
      .where(eq(grades.isActive, true))
      .orderBy(asc(sections.sortOrder), asc(grades.sortOrder)),
    db
      .select()
      .from(templates)
      .where(eq(templates.isActive, true))
      .orderBy(asc(templates.slug), desc(templates.version)),
    db
      .select({ tags: families.tags })
      .from(families)
      .where(eq(families.status, "active")),
    getBulkEmailBatchSize(),
  ]);

  // Dedupe latest active version per (key, language) and exclude visit/offer/missing-doc templates
  const grouped = new Map<
    string,
    {
      key: string;
      name: string;
      category: "service" | "marketing";
      languages: TemplateLanguage[];
      enApproved: boolean;
      swApproved: boolean;
      disallowed: boolean;
    }
  >();
  const seenKeyLang = new Set<string>();

  for (const t of tplRows) {
    const kl = `${t.slug}:${t.language}`;
    if (seenKeyLang.has(kl)) continue;
    seenKeyLang.add(kl);

    const fields = extractMergeFields(t.subject, t.body);
    const hasDisallowed = fields.some((f) => DISALLOWED_BULK_MERGE_FIELDS.has(f));

    const existing = grouped.get(t.slug) ?? {
      key: t.slug,
      name: t.name,
      category: t.category,
      languages: [],
      enApproved: false,
      swApproved: false,
      disallowed: false,
    };

    if (hasDisallowed) existing.disallowed = true;
    if (t.language === "en") {
      existing.name = t.name;
      if (!existing.languages.includes("en")) existing.languages.unshift("en");
      if (t.approvalStatus === "approved") existing.enApproved = true;
    } else if (t.language === "sw") {
      if (!existing.languages.includes("sw")) existing.languages.push("sw");
      if (t.approvalStatus === "approved") existing.swApproved = true;
    }
    grouped.set(t.slug, existing);
  }

  const eligibleTemplates = Array.from(grouped.values())
    .filter((g) => !g.disallowed)
    .sort((a, b) => a.name.localeCompare(b.name));

  const tagSet = new Set<string>();
  for (const r of tagRows) {
    for (const t of r.tags ?? []) {
      const trimmed = t.trim();
      if (trimmed) tagSet.add(trimmed);
    }
  }

  return {
    intakes: intakeRows.map((i) => ({ id: i.id, name: i.name })),
    sections: sectionRows.map((s) => ({ id: s.id, name: s.name })),
    grades: gradeRows,
    tags: Array.from(tagSet).sort((a, b) => a.localeCompare(b)),
    templates: eligibleTemplates,
    batchSize,
  };
}

async function resolveActiveTemplatesForKey(templateKey: string): Promise<{
  en: typeof templates.$inferSelect | null;
  sw: typeof templates.$inferSelect | null;
  category: "service" | "marketing";
  name: string;
}> {
  const rows = await db
    .select()
    .from(templates)
    .where(and(eq(templates.slug, templateKey), eq(templates.isActive, true)))
    .orderBy(desc(templates.version));

  const en = rows.find((r) => r.language === "en") ?? null;
  const sw = rows.find((r) => r.language === "sw") ?? null;
  if (!en && !sw) {
    throw new Error(`No active email template found for "${templateKey}".`);
  }

  for (const tpl of [en, sw].filter((x): x is NonNullable<typeof x> => Boolean(x))) {
    const fields = extractMergeFields(tpl.subject, tpl.body);
    const disallowed = fields.filter((f) => DISALLOWED_BULK_MERGE_FIELDS.has(f));
    if (disallowed.length > 0) {
      throw new Error(
        `Template "${tpl.name}" uses ${disallowed.join(", ")} and cannot be used for bulk email.`
      );
    }
  }

  const primary = en ?? sw!;
  return {
    en,
    sw,
    category: primary.category,
    name: primary.name,
  };
}

/**
 * Evaluates audience filters, resolves per-guardian language templates + real merge fields,
 * and applies every mandatory exclusion rule (merged, missing email, stopped, bounced,
 * marketing consent, deduplication to one email per address, unresolved merge fields).
 */
export async function resolveBulkAudience(
  templateKey: string,
  filters: BulkEmailFilters
): Promise<{
  templateName: string;
  category: "service" | "marketing";
  hasApprovedEn: boolean;
  hasApprovedSw: boolean;
  recipients: BulkResolvedRecipient[];
  excludedByReason: Record<BulkExclusionReason, number>;
}> {
  const tplPair = await resolveActiveTemplatesForKey(templateKey);

  const excludedByReason: Record<BulkExclusionReason, number> = {
    merged_family: 0,
    missing_email: 0,
    stopped: 0,
    bounced: 0,
    no_marketing_consent: 0,
    duplicate_address: 0,
    missing_template_language: 0,
    unresolved_merge_fields: 0,
  };

  // Validate familyFlags
  const validFlags = (filters.familyFlags ?? []).filter((f): f is FamilyFlagKey =>
    isFamilyFlagKey(f)
  );
  const normTags = (filters.tags ?? [])
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);

  // Query all non-closed_duplicate applications joined with family, child, grade
  const appRows = await db
    .select({
      app: applications,
      family: families,
      childName: children.name,
      gradeSectionId: grades.sectionId,
    })
    .from(applications)
    .innerJoin(families, eq(families.id, applications.familyId))
    .innerJoin(children, eq(children.id, applications.childId))
    .leftJoin(grades, eq(grades.id, applications.gradeId))
    .where(ne(applications.stage, "closed_duplicate"))
    .orderBy(asc(families.createdAt), asc(applications.createdAt));

  // Filter applications in TypeScript so OR-within-facet / AND-across-facet & flags/tags are exact
  const matchedFamilyApps = new Map<
    string,
    { family: typeof families.$inferSelect; app: typeof applications.$inferSelect; childName: string }
  >();
  const countedMergedFamilies = new Set<string>();

  for (const row of appRows) {
    // Intake filter (supports "none" for null intakeId)
    if (filters.intakeIds && filters.intakeIds.length > 0) {
      const wantNone = filters.intakeIds.includes("none");
      const matches =
        (row.app.intakeId && filters.intakeIds.includes(row.app.intakeId)) ||
        (!row.app.intakeId && wantNone);
      if (!matches) continue;
    }

    // Section filter
    if (filters.sectionIds && filters.sectionIds.length > 0) {
      if (!row.gradeSectionId || !filters.sectionIds.includes(row.gradeSectionId)) continue;
    }

    // Grade filter
    if (filters.gradeIds && filters.gradeIds.length > 0) {
      if (!row.app.gradeId || !filters.gradeIds.includes(row.app.gradeId)) continue;
    }

    // Stage filter
    if (filters.stages && filters.stages.length > 0) {
      if (!filters.stages.includes(row.app.stage)) continue;
    }

    // First source channel filter
    if (filters.firstChannels && filters.firstChannels.length > 0) {
      if (!filters.firstChannels.includes(row.app.firstChannel)) continue;
    }

    // Family flags filter (matches if family has ANY selected flag)
    if (validFlags.length > 0) {
      const fFlags = (row.family.flags ?? {}) as FamilyFlags;
      if (!validFlags.some((k) => Boolean(fFlags[k]))) continue;
    }

    // Family tags filter (case-insensitive, matches if family has ANY selected tag)
    if (normTags.length > 0) {
      const fTags = (row.family.tags ?? []).map((t) => t.trim().toLowerCase());
      if (!normTags.some((t) => fTags.includes(t))) continue;
    }

    // Always exclude merged/inactive families
    if (row.family.status !== "active") {
      if (!countedMergedFamilies.has(row.family.id)) {
        countedMergedFamilies.add(row.family.id);
        excludedByReason.merged_family++;
      }
      continue;
    }

    // Keep first matching application per family for merge field context
    if (!matchedFamilyApps.has(row.family.id)) {
      matchedFamilyApps.set(row.family.id, {
        family: row.family,
        app: row.app,
        childName: row.childName,
      });
    }
  }

  if (matchedFamilyApps.size === 0) {
    return {
      templateName: tplPair.name,
      category: tplPair.category,
      hasApprovedEn: tplPair.en?.approvalStatus === "approved",
      hasApprovedSw: tplPair.sw?.approvalStatus === "approved",
      recipients: [],
      excludedByReason,
    };
  }

  // Load non-merged guardians for all matched active families
  const familyIds = Array.from(matchedFamilyApps.keys());
  const allGuards = await db
    .select()
    .from(guardians)
    .where(and(inArray(guardians.familyId, familyIds), isNull(guardians.mergedIntoGuardianId)))
    .orderBy(asc(guardians.createdAt));

  const guardsByFamily = new Map<string, Array<typeof guardians.$inferSelect>>();
  for (const g of allGuards) {
    const list = guardsByFamily.get(g.familyId) ?? [];
    list.push(g);
    guardsByFamily.set(g.familyId, list);
  }

  const seenEmails = new Set<string>();
  const recipients: BulkResolvedRecipient[] = [];

  for (const [familyId, ctx] of matchedFamilyApps.entries()) {
    const fGuards = guardsByFamily.get(familyId) ?? [];
    const primary =
      fGuards.find((g) => g.id === ctx.family.primaryGuardianId) ?? fGuards[0] ?? null;

    if (!primary) {
      excludedByReason.missing_email++;
      continue;
    }

    const email = normaliseEmail(primary.email);
    if (!email) {
      excludedByReason.missing_email++;
      continue;
    }

    // One email per address (deduplicate before expensive checks)
    if (seenEmails.has(email)) {
      excludedByReason.duplicate_address++;
      continue;
    }

    // Always exclude stopped addresses
    const optedOut = await isGuardianOrEmailOptedOut(primary.id, email);
    if (optedOut) {
      excludedByReason.stopped++;
      continue;
    }

    // Always exclude hard-bounced addresses
    const bounced = await isEmailBounceBlocked(email);
    if (bounced.blocked) {
      excludedByReason.bounced++;
      continue;
    }

    // Marketing templates require active marketing consent
    if (tplPair.category === "marketing") {
      const hasMkt = await hasActiveMarketingConsent(primary.id);
      if (!hasMkt) {
        excludedByReason.no_marketing_consent++;
        continue;
      }
    }

    // Pick template by guardian preferred language (sw -> sw if available else en)
    const prefLang: TemplateLanguage = primary.preferredLanguage === "sw" ? "sw" : "en";
    const chosenTpl =
      prefLang === "sw" ? (tplPair.sw ?? tplPair.en) : (tplPair.en ?? tplPair.sw);
    if (!chosenTpl) {
      excludedByReason.missing_template_language++;
      continue;
    }
    const chosenLang: TemplateLanguage = chosenTpl.language === "sw" ? "sw" : "en";

    const mergeResult = await buildMergeFieldValues({
      familyId,
      guardianId: primary.id,
      applicationId: ctx.app.id,
      language: chosenLang,
    });

    const rendered = renderEmailTemplate(chosenTpl.subject, chosenTpl.body, mergeResult.values);
    const unresolved = findUnresolvedPlaceholders(rendered.subject, rendered.bodyText);
    if (unresolved.length > 0) {
      excludedByReason.unresolved_merge_fields++;
      continue;
    }

    seenEmails.add(email);
    recipients.push({
      familyId,
      familyName: ctx.family.displayName,
      applicationId: ctx.app.id,
      childName: ctx.childName,
      guardianId: primary.id,
      guardianName: primary.name,
      email,
      language: chosenLang,
      ownerId: ctx.family.ownerId,
      templateId: chosenTpl.id,
      templateVersion: chosenTpl.version,
      templateApprovalStatus: chosenTpl.approvalStatus === "approved" ? "approved" : "draft",
      subject: rendered.subject,
      body: rendered.bodyText,
    });
  }

  return {
    templateName: tplPair.name,
    category: tplPair.category,
    hasApprovedEn: tplPair.en?.approvalStatus === "approved",
    hasApprovedSw: tplPair.sw?.approvalStatus === "approved",
    recipients,
    excludedByReason,
  };
}

/**
 * Preview audience count, exclusion reasons, and sample rendered messages with real merge fields.
 */
export async function previewBulkEmail(
  params: { templateKey: string; filters: BulkEmailFilters },
  actor: SessionUser
): Promise<BulkPreviewResult> {
  assertBulkEmailAllowed(actor);
  const resolved = await resolveBulkAudience(params.templateKey, params.filters);

  const excludedTotal = Object.values(resolved.excludedByReason).reduce((a, b) => a + b, 0);

  // Pick up to 3 sample previews, ensuring both EN and SW are represented if present
  const samplePreviews: BulkPreviewResult["samplePreviews"] = [];
  const firstEn = resolved.recipients.find((r) => r.language === "en");
  const firstSw = resolved.recipients.find((r) => r.language === "sw");
  if (firstEn) {
    samplePreviews.push({
      language: firstEn.language,
      guardianName: firstEn.guardianName,
      email: firstEn.email,
      familyName: firstEn.familyName,
      childName: firstEn.childName,
      subject: firstEn.subject,
      body: firstEn.body,
    });
  }
  if (firstSw) {
    samplePreviews.push({
      language: firstSw.language,
      guardianName: firstSw.guardianName,
      email: firstSw.email,
      familyName: firstSw.familyName,
      childName: firstSw.childName,
      subject: firstSw.subject,
      body: firstSw.body,
    });
  }
  for (const r of resolved.recipients) {
    if (samplePreviews.length >= 3) break;
    if (samplePreviews.some((s) => s.email === r.email)) continue;
    samplePreviews.push({
      language: r.language,
      guardianName: r.guardianName,
      email: r.email,
      familyName: r.familyName,
      childName: r.childName,
      subject: r.subject,
      body: r.body,
    });
  }

  const allUsedTemplatesApproved = resolved.recipients.every(
    (r) => r.templateApprovalStatus === "approved"
  );
  const delivery = await getCurrentEmailDeliveryStatus();

  return {
    templateKey: params.templateKey,
    templateName: resolved.templateName,
    category: resolved.category,
    hasApprovedEn: resolved.hasApprovedEn,
    hasApprovedSw: resolved.hasApprovedSw,
    allUsedTemplatesApproved,
    recipientCount: resolved.recipients.length,
    excludedTotal,
    excludedByReason: resolved.excludedByReason,
    samplePreviews,
    recipientsPreview: resolved.recipients.slice(0, 20).map((r) => ({
      guardianName: r.guardianName,
      email: r.email,
      language: r.language,
      familyName: r.familyName,
      childName: r.childName,
    })),
    deliveryMode: {
      effectiveMode: delivery.effectiveMode,
      allowlistCount: delivery.allowlistEntries.length,
      productionLocked: delivery.liveLockedUntil6b || delivery.appEnv === "production",
    },
  };
}

/**
 * Step 1: Creates a draft bulk email batch with queued outbound_messages.
 * Nothing sends until `releaseBulkEmailBatch` is explicitly called!
 */
export async function createBulkEmailBatch(
  params: {
    title?: string;
    templateKey: string;
    filters: BulkEmailFilters;
  },
  actor: SessionUser
): Promise<BulkBatchSummary> {
  assertBulkEmailAllowed(actor);
  const resolved = await resolveBulkAudience(params.templateKey, params.filters);

  if (resolved.recipients.length === 0) {
    throw new Error("No eligible recipients matched these filters.");
  }

  const title = (params.title ?? "").trim() || resolved.templateName;

  const batchId = await db.transaction(async (tx) => {
    const [batch] = await tx
      .insert(bulkEmailBatches)
      .values({
        title,
        templateKey: params.templateKey,
        category: resolved.category,
        filtersJson: params.filters,
        status: "draft",
        recipientCount: resolved.recipients.length,
        excludedSummaryJson: resolved.excludedByReason,
        createdBy: actor.id,
      })
      .returning();

    const rowsToInsert = resolved.recipients.map((r) => ({
      familyId: r.familyId,
      applicationId: r.applicationId,
      guardianId: r.guardianId,
      ownerId: r.ownerId ?? actor.id,
      toEmail: r.email,
      channel: "email" as const,
      language: r.language,
      category: resolved.category,
      messageKind: "bulk" as const,
      templateId: r.templateId,
      templateVersion: r.templateVersion,
      subject: r.subject,
      body: r.body,
      contentHash: computeMessageContentHash({
        toEmail: r.email,
        subject: r.subject,
        body: r.body,
        attachmentDocumentId: null,
      }),
      status: "queued" as const,
      isBulk: true,
      bulkBatchId: batch.id,
      idempotencyKey: `bulk:${batch.id}:${r.email}`,
      createdBy: actor.id,
    }));

    // Insert in chunks of 100 to stay well within PG parameter limits
    for (let i = 0; i < rowsToInsert.length; i += 100) {
      await tx.insert(outboundMessages).values(rowsToInsert.slice(i, i + 100));
    }

    return batch.id;
  });

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "bulk_email.draft_created",
    entityType: "bulk_email_batch",
    entityId: batchId,
    afterJson: {
      title,
      templateKey: params.templateKey,
      category: resolved.category,
      recipientCount: resolved.recipients.length,
      excludedByReason: resolved.excludedByReason,
    },
  });

  return getBulkEmailBatch(batchId, actor);
}

/**
 * Step 2 (separate release step): Confirms exact recipient count and releases the batch
 * into the 15-minute batched sending queue, respecting quiet hours and public holidays.
 */
export async function releaseBulkEmailBatch(
  batchId: string,
  params: { confirmedCount: number; now?: Date },
  actor: SessionUser
): Promise<BulkBatchSummary> {
  assertBulkEmailAllowed(actor);
  const now = params.now ?? new Date();

  const [batch] = await db
    .select()
    .from(bulkEmailBatches)
    .where(eq(bulkEmailBatches.id, batchId))
    .limit(1);
  if (!batch) {
    throw new NotFoundError("Bulk email batch not found.");
  }
  if (batch.status !== "draft") {
    throw new Error(`This bulk email batch is already ${batch.status} and cannot be released again.`);
  }
  if (!Number.isInteger(params.confirmedCount) || params.confirmedCount !== batch.recipientCount) {
    throw new Error(
      `Please confirm the exact recipient count (${batch.recipientCount}) before releasing.`
    );
  }

  // Live mode refuses unapproved templates (same rule as 1:1 emails)
  const delivery = await getCurrentEmailDeliveryStatus();
  if (delivery.effectiveMode === "live") {
    const unapprovedRows = await db
      .select({ id: outboundMessages.id })
      .from(outboundMessages)
      .innerJoin(templates, eq(templates.id, outboundMessages.templateId))
      .where(
        and(
          eq(outboundMessages.bulkBatchId, batchId),
          ne(templates.approvalStatus, "approved")
        )
      )
      .limit(1);
    if (unapprovedRows.length > 0) {
      throw new Error(
        "This template is still a draft and has not been approved by the school. Approve it in Settings before releasing in live mode."
      );
    }
  }

  const qhConfig = await getQuietHoursConfig();
  const holidaySet = await getHolidaySet();
  const qh = isInQuietHours(now, qhConfig, holidaySet);
  const scheduledAfter = qh.inQuietHours
    ? getNextAllowedSendTime(now, qhConfig, holidaySet)
    : now;
  const nextRowStatus = qh.inQuietHours ? "held_quiet_hours" : "scheduled";
  const scheduledReason = qh.inQuietHours ? "quiet_hours" : "bulk_batch";

  await db.transaction(async (tx) => {
    await tx
      .update(outboundMessages)
      .set({
        status: nextRowStatus,
        releasedBy: actor.id,
        releasedAt: now,
        scheduledAfter,
        scheduledReason,
        updatedAt: now,
      })
      .where(
        and(
          eq(outboundMessages.bulkBatchId, batchId),
          eq(outboundMessages.status, "queued")
        )
      );

    await tx
      .update(bulkEmailBatches)
      .set({
        status: "released",
        releasedBy: actor.id,
        releasedAt: now,
        updatedAt: now,
      })
      .where(eq(bulkEmailBatches.id, batchId));
  });

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "bulk_email.released",
    entityType: "bulk_email_batch",
    entityId: batchId,
    afterJson: {
      recipientCount: batch.recipientCount,
      inQuietHours: qh.inQuietHours,
      scheduledAfter: scheduledAfter.toISOString(),
    },
  });

  return getBulkEmailBatch(batchId, actor);
}

/**
 * Cancels all unsent messages in a bulk batch without touching emails already sent.
 */
export async function cancelBulkEmailBatch(
  batchId: string,
  reason: string,
  actor: SessionUser
): Promise<BulkBatchSummary> {
  assertBulkEmailAllowed(actor);
  const cleanReason = reason.trim() || "Cancelled by staff";
  const now = new Date();

  const [batch] = await db
    .select()
    .from(bulkEmailBatches)
    .where(eq(bulkEmailBatches.id, batchId))
    .limit(1);
  if (!batch) {
    throw new NotFoundError("Bulk email batch not found.");
  }
  if (batch.status === "completed") {
    throw new Error("This bulk email batch has already finished sending.");
  }

  const cancelledRows = await db
    .update(outboundMessages)
    .set({
      status: "cancelled",
      cancelledAt: now,
      cancelReason: cleanReason,
      nextRetryAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(outboundMessages.bulkBatchId, batchId),
        or(
          inArray(outboundMessages.status, ["queued", "scheduled", "held_quiet_hours"]),
          // Refused emails that the job would otherwise try again after the cancel.
          and(eq(outboundMessages.status, "failed"), isNotNull(outboundMessages.nextRetryAt))
        )
      )
    )
    .returning({ id: outboundMessages.id });

  await db
    .update(bulkEmailBatches)
    .set({
      status: "cancelled",
      cancelledBy: actor.id,
      cancelledAt: now,
      cancelReason: cleanReason,
      updatedAt: now,
    })
    .where(eq(bulkEmailBatches.id, batchId));

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "bulk_email.cancelled",
    entityType: "bulk_email_batch",
    entityId: batchId,
    afterJson: {
      cancelledRemainingCount: cancelledRows.length,
      reason: cleanReason,
    },
  });

  return getBulkEmailBatch(batchId, actor);
}

async function computeBatchCountsMap(batchIds: string[]): Promise<Map<string, BulkBatchCounts>> {
  const map = new Map<string, BulkBatchCounts>();
  for (const id of batchIds) {
    map.set(id, { sent: 0, waiting: 0, skipped: 0, failed: 0 });
  }
  if (batchIds.length === 0) return map;

  const rows = await db
    .select({
      bulkBatchId: outboundMessages.bulkBatchId,
      status: outboundMessages.status,
      cnt: sql<number>`count(*)::int`,
    })
    .from(outboundMessages)
    .where(inArray(outboundMessages.bulkBatchId, batchIds))
    .groupBy(outboundMessages.bulkBatchId, outboundMessages.status);

  for (const r of rows) {
    if (!r.bulkBatchId) continue;
    const c = map.get(r.bulkBatchId);
    if (!c) continue;
    const n = Number(r.cnt ?? 0);
    if (r.status === "sent") c.sent += n;
    else if (r.status === "cancelled") c.skipped += n;
    else if (r.status === "failed" || r.status === "uncertain") c.failed += n;
    else c.waiting += n; // queued | scheduled | held_quiet_hours | sending
  }

  return map;
}

export async function getBulkEmailBatch(
  batchId: string,
  actor: SessionUser
): Promise<BulkBatchSummary> {
  assertBulkEmailAllowed(actor);
  const [batch] = await db
    .select()
    .from(bulkEmailBatches)
    .where(eq(bulkEmailBatches.id, batchId))
    .limit(1);
  if (!batch) {
    throw new NotFoundError("Bulk email batch not found.");
  }

  const userIds = [batch.createdBy, batch.releasedBy, batch.cancelledBy].filter(
    (id): id is string => Boolean(id)
  );
  const userRows =
    userIds.length > 0
      ? await db
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(inArray(users.id, userIds))
      : [];
  const nameMap = new Map(userRows.map((u) => [u.id, u.name]));
  const countsMap = await computeBatchCountsMap([batch.id]);

  return {
    id: batch.id,
    title: batch.title,
    templateKey: batch.templateKey,
    category: batch.category,
    filters: (batch.filtersJson ?? {}) as BulkEmailFilters,
    status: batch.status,
    recipientCount: batch.recipientCount,
    excludedSummary: (batch.excludedSummaryJson ?? {}) as Record<string, number>,
    counts: countsMap.get(batch.id) ?? { sent: 0, waiting: 0, skipped: 0, failed: 0 },
    createdByName: nameMap.get(batch.createdBy) ?? null,
    releasedByName: batch.releasedBy ? (nameMap.get(batch.releasedBy) ?? null) : null,
    releasedAt: batch.releasedAt?.toISOString() ?? null,
    cancelledByName: batch.cancelledBy ? (nameMap.get(batch.cancelledBy) ?? null) : null,
    cancelledAt: batch.cancelledAt?.toISOString() ?? null,
    cancelReason: batch.cancelReason ?? null,
    completedAt: batch.completedAt?.toISOString() ?? null,
    createdAt: batch.createdAt.toISOString(),
  };
}

export async function listBulkEmailBatches(actor: SessionUser): Promise<BulkBatchSummary[]> {
  assertBulkEmailAllowed(actor);
  const rows = await db
    .select()
    .from(bulkEmailBatches)
    .orderBy(desc(bulkEmailBatches.createdAt))
    .limit(50);

  if (rows.length === 0) return [];

  const batchIds = rows.map((r) => r.id);
  const userIds = Array.from(
    new Set(
      rows
        .flatMap((r) => [r.createdBy, r.releasedBy, r.cancelledBy])
        .filter((id): id is string => Boolean(id))
    )
  );
  const [userRows, countsMap] = await Promise.all([
    userIds.length > 0
      ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
      : Promise.resolve([]),
    computeBatchCountsMap(batchIds),
  ]);
  const nameMap = new Map(userRows.map((u) => [u.id, u.name]));

  return rows.map((batch) => ({
    id: batch.id,
    title: batch.title,
    templateKey: batch.templateKey,
    category: batch.category,
    filters: (batch.filtersJson ?? {}) as BulkEmailFilters,
    status: batch.status,
    recipientCount: batch.recipientCount,
    excludedSummary: (batch.excludedSummaryJson ?? {}) as Record<string, number>,
    counts: countsMap.get(batch.id) ?? { sent: 0, waiting: 0, skipped: 0, failed: 0 },
    createdByName: nameMap.get(batch.createdBy) ?? null,
    releasedByName: batch.releasedBy ? (nameMap.get(batch.releasedBy) ?? null) : null,
    releasedAt: batch.releasedAt?.toISOString() ?? null,
    cancelledByName: batch.cancelledBy ? (nameMap.get(batch.cancelledBy) ?? null) : null,
    cancelledAt: batch.cancelledAt?.toISOString() ?? null,
    cancelReason: batch.cancelReason ?? null,
    completedAt: batch.completedAt?.toISOString() ?? null,
    createdAt: batch.createdAt.toISOString(),
  }));
}

/**
 * Dispatches released bulk emails in small configurable batches (default 40) from the
 * 15-minute offers job (`processMessagingJobs`).
 * - Respects quiet hours & Kenyan public holidays.
 * - Uses atomic `attemptDispatchMessage` so overlapping runs NEVER send twice.
 * - Re-checks consent, opt-out, bounce, and active family right before each send.
 */
export async function processBulkEmailBatches(
  now: Date = new Date(),
  batchLimitOverride?: number
): Promise<{
  bulkSent: number;
  bulkSkipped: number;
  bulkFailed: number;
  bulkHeldQuietHours: number;
}> {
  let bulkSent = 0;
  let bulkSkipped = 0;
  let bulkFailed = 0;
  let bulkHeldQuietHours = 0;

  const qhConfig = await getQuietHoursConfig();
  const holidaySet = await getHolidaySet();
  const inQuietNow = isInQuietHours(now, qhConfig, holidaySet).inQuietHours;

  const batchLimit = batchLimitOverride ?? (await getBulkEmailBatchSize());

  const dueBulk = await db
    .select({
      id: outboundMessages.id,
      bulkBatchId: outboundMessages.bulkBatchId,
    })
    .from(outboundMessages)
    .where(
      and(
        eq(outboundMessages.isBulk, true),
        isNotNull(outboundMessages.bulkBatchId),
        inArray(outboundMessages.status, ["scheduled", "held_quiet_hours"]),
        lte(outboundMessages.scheduledAfter, now)
      )
    )
    .orderBy(
      asc(outboundMessages.scheduledAfter),
      asc(outboundMessages.createdAt),
      asc(outboundMessages.id)
    )
    .limit(batchLimit);

  if (dueBulk.length === 0) {
    return { bulkSent, bulkSkipped, bulkFailed, bulkHeldQuietHours };
  }

  if (inQuietNow) {
    const nextAllowed = getNextAllowedSendTime(now, qhConfig, holidaySet);
    const ids = dueBulk.map((m) => m.id);
    await db
      .update(outboundMessages)
      .set({
        status: "held_quiet_hours",
        scheduledAfter: nextAllowed,
        scheduledReason: "quiet_hours",
        updatedAt: now,
      })
      .where(
        and(
          inArray(outboundMessages.id, ids),
          inArray(outboundMessages.status, ["scheduled", "held_quiet_hours"])
        )
      );
    return {
      bulkSent: 0,
      bulkSkipped: 0,
      bulkFailed: 0,
      bulkHeldQuietHours: ids.length,
    };
  }

  const touchedBatchIds = new Set<string>();

  for (const m of dueBulk) {
    if (m.bulkBatchId) touchedBatchIds.add(m.bulkBatchId);
    const res = await attemptDispatchMessage(m.id, { now });
    if (res.outcome === "sent") bulkSent++;
    else if (res.outcome === "cancelled") bulkSkipped++;
    else if (res.outcome === "failed" || res.outcome === "uncertain") bulkFailed++;
  }

  // Update status of each touched bulk batch ('sending' vs 'completed')
  for (const batchId of touchedBatchIds) {
    const [batch] = await db
      .select({ status: bulkEmailBatches.status })
      .from(bulkEmailBatches)
      .where(eq(bulkEmailBatches.id, batchId))
      .limit(1);
    if (!batch || batch.status === "cancelled") continue;

    const countsMap = await computeBatchCountsMap([batchId]);
    const counts = countsMap.get(batchId);
    if (!counts) continue;

    if (counts.waiting === 0) {
      await db
        .update(bulkEmailBatches)
        .set({ status: "completed", completedAt: now, updatedAt: now })
        .where(eq(bulkEmailBatches.id, batchId));
    } else if (batch.status === "released") {
      await db
        .update(bulkEmailBatches)
        .set({ status: "sending", updatedAt: now })
        .where(eq(bulkEmailBatches.id, batchId));
    }
  }

  return { bulkSent, bulkSkipped, bulkFailed, bulkHeldQuietHours };
}
