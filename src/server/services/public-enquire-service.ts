import crypto from "crypto";
import { and, asc, eq, ilike, isNull, lte, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applications,
  channelSlaTargets,
  children,
  consents,
  families,
  grades,
  guardians,
  intakes,
  sections,
  sources,
  stageChanges,
  systemSettings,
  tasks,
  touches,
  users,
} from "@/db/schema";
import {
  buildAdmissionsConsentWording,
  ENQUIRE_TBC,
} from "@/config/enquire-content";
import { normalisePhone } from "@/lib/format";
import { addWorkingMinutes, nextWorkingDayAt } from "./clock-service";
import { resolveOwnerForEnquiry } from "./assign-service";
import { findReferrer, REFERRAL_SOURCE_LABEL } from "./referral-service";
import { generateApplicationReference } from "./reference-service";
import type { EnquiryChannel } from "./enquiry-service";
import { signSameFamilyToken, verifySameFamilyToken } from "@/server/security/altcha";

export interface PublicAttributionInput {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  fbclid?: string;
  ttclid?: string;
  gclid?: string;
  referrerUrl?: string;
  landingPage?: string;
  qrCode?: string;
  eventCode?: string;
  referralCodeParam?: string;
}

export interface PublicDraftInput {
  draftToken: string;
  sameFamilyToken?: string;
  admissionsConsent: boolean;
  newsConsent?: boolean;
  name: string;
  phone: string;
  replyPreference?: "call" | "email";
  email?: string;
  sectionSlug?: string;
  curriculum?: string;
  childName?: string;
  childAgeText?: string;
  currentSchool?: string;
  gradeValue?: string; // grade UUID, grade name, or "Not sure yet"
  intakeValue?: string; // intake UUID, intake name, or "Not sure yet"
  pathway?: string;
  message?: string;
  referralCode?: string;
  attribution?: PublicAttributionInput;
}

export interface PublicDraftResult {
  saved: boolean;
  alreadySubmitted?: boolean;
  reference: string;
}

export interface PublicSubmitResult {
  reference: string;
  sameFamilyToken: string;
}

/** What differs when a parent begins the full application form instead of an enquiry. */
export interface PublicSubmitOptions {
  consentWording?: string;
  consentVersion?: string;
  historySummary?: string;
}

export const ABANDONED_DRAFT_IDLE_MINUTES = 30;

export function hashDraftToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function cleanShort(val?: string | null, max = 200): string | null {
  if (!val) return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}

/**
 * Strips any query string from landingPage/referrer if needed, keeping path only
 * for landingPage so no accidental PII query params are persisted.
 */
function sanitiseLandingPath(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed, "https://example.invalid");
    return u.pathname.slice(0, 200);
  } catch {
    return trimmed.split("?")[0]?.slice(0, 200) ?? null;
  }
}

function sanitiseReferrer(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    return `${u.origin}${u.pathname}`.slice(0, 300);
  } catch {
    return null;
  }
}

function deriveFamilyDisplayName(guardianName: string): string {
  const parts = guardianName.trim().split(/\s+/).filter(Boolean);
  const surname = parts[parts.length - 1] ?? guardianName.trim();
  return `${surname} family`;
}

/**
 * Reads the configured retention period (months) from Settings (`system_settings.retention_months`).
 */
export async function getRetentionMonths(): Promise<number> {
  const [row] = await db
    .select({ value: systemSettings.value })
    .from(systemSettings)
    .where(eq(systemSettings.key, "retention_months"))
    .limit(1);
  const parsed = Number(row?.value);
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.round(parsed);
  }
  return ENQUIRE_TBC.defaultRetentionMonths;
}

/**
 * Public metadata for /enquire: active sections, grades, intakes, and retention period from Settings.
 * Returns zero staff names, zero capacities, and zero family data.
 */
export async function getPublicEnquireMeta() {
  const [secRows, gradeRows, intakeRows, retentionMonths] = await Promise.all([
    db
      .select({
        id: sections.id,
        slug: sections.slug,
        name: sections.name,
        sortOrder: sections.sortOrder,
      })
      .from(sections)
      .where(eq(sections.isActive, true))
      .orderBy(asc(sections.sortOrder)),
    db
      .select({
        id: grades.id,
        sectionId: grades.sectionId,
        name: grades.name,
        sortOrder: grades.sortOrder,
      })
      .from(grades)
      .where(eq(grades.isActive, true))
      .orderBy(asc(grades.sortOrder)),
    db
      .select({
        id: intakes.id,
        name: intakes.name,
        year: intakes.year,
        term: intakes.term,
        isDefault: intakes.isDefault,
      })
      .from(intakes)
      .where(eq(intakes.isActive, true))
      .orderBy(asc(intakes.year), asc(intakes.term)),
    getRetentionMonths(),
  ]);

  return {
    retentionMonths,
    sections: secRows.map((s) => ({
      id: s.id,
      slug: s.slug,
      name: s.name,
      grades: gradeRows
        .filter((g) => g.sectionId === s.id)
        .map((g) => ({ id: g.id, name: g.name })),
    })),
    intakes: intakeRows.map((i) => ({
      id: i.id,
      name: i.name,
      year: i.year,
      term: i.term,
      isDefault: i.isDefault,
    })),
  };
}

/**
 * Picks Head of Admissions (fallback: Super Admin) when a part-finished enquiry
 * does not have a section yet.
 */
async function pickOwnerWhenSectionUnknown(): Promise<string | null> {
  const [hoa] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.status, "active"), eq(users.role, "head_of_admissions")))
    .limit(1);
  if (hoa) return hoa.id;

  const [admin] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.status, "active"), eq(users.role, "super_admin")))
    .limit(1);
  return admin?.id ?? null;
}

async function resolvePublicOwner(params: {
  sectionSlug?: string | null;
  sectionName?: string | null;
  matchedOrExistingFamilyId?: string | null;
}): Promise<string | null> {
  // If we know the family (either "another child" or a matched existing family),
  // honour its active owner if active.
  if (params.matchedOrExistingFamilyId) {
    const [fam] = await db
      .select({ ownerId: families.ownerId })
      .from(families)
      .where(eq(families.id, params.matchedOrExistingFamilyId))
      .limit(1);
    if (fam?.ownerId) {
      const [owner] = await db
        .select({ id: users.id, status: users.status })
        .from(users)
        .where(eq(users.id, fam.ownerId))
        .limit(1);
      if (owner && owner.status === "active") {
        return owner.id;
      }
    }
  }

  if (params.sectionSlug) {
    const picked = await resolveOwnerForEnquiry({
      sectionSlug: params.sectionSlug,
      sectionName: params.sectionName ?? undefined,
    });
    if (picked?.userId) return picked.userId;
  }

  return pickOwnerWhenSectionUnknown();
}

async function resolvePublicSource(
  attribution?: PublicAttributionInput,
  referralCodeInput?: string,
  enquirer?: { phone?: string | null; familyId?: string | null }
): Promise<{
  channel: EnquiryChannel;
  sourceId: string | null;
  sourceLabel: string;
  referredByGuardianId: string | null;
  referralCodeRaw: string | null;
  qrCode: string | null;
  eventCode: string | null;
  clickId: string | null;
}> {
  const qrCode = cleanShort(attribution?.qrCode, 80);
  const eventCode = cleanShort(attribution?.eventCode, 80);
  const referralCodeRaw = cleanShort(
    referralCodeInput || attribution?.referralCodeParam,
    80
  );

  const clickParts = [
    attribution?.gclid ? `gclid:${cleanShort(attribution.gclid, 120)}` : null,
    attribution?.fbclid ? `fbclid:${cleanShort(attribution.fbclid, 120)}` : null,
    attribution?.ttclid ? `ttclid:${cleanShort(attribution.ttclid, 120)}` : null,
  ].filter(Boolean);
  const clickId = clickParts.length > 0 ? clickParts.join("|") : null;

  // Credited to the referring parent whichever channel the enquiry came through.
  const referredByGuardianId = (await findReferrer(referralCodeRaw, enquirer))?.id ?? null;

  // 1. Check QR source. A retired code still counts, because printed copies stay up.
  if (qrCode) {
    const [src] = await db
      .select()
      .from(sources)
      .where(
        and(
          eq(sources.channel, "qr_code"),
          sql`lower(${sources.shortCode}) = lower(${qrCode})`
        )
      )
      .limit(1);
    if (src) {
      return {
        channel: "qr_code",
        sourceId: src.id,
        sourceLabel: src.name,
        referredByGuardianId,
        referralCodeRaw,
        qrCode,
        eventCode,
        clickId,
      };
    }
  }

  // 2. Check valid event / open day source
  if (eventCode) {
    const [src] = await db
      .select()
      .from(sources)
      .where(
        and(
          eq(sources.isActive, true),
          eq(sources.channel, "open_day"),
          sql`lower(${sources.shortCode}) = lower(${eventCode})`
        )
      )
      .limit(1);
    if (src) {
      return {
        channel: "open_day",
        sourceId: src.id,
        sourceLabel: src.name,
        referredByGuardianId,
        referralCodeRaw,
        qrCode,
        eventCode,
        clickId,
      };
    }
  }

  // 3. Check valid parent referral code (unknown code never blocks)
  if (referredByGuardianId) {
    return {
      channel: "referral",
      sourceId: null,
      sourceLabel: REFERRAL_SOURCE_LABEL,
      referredByGuardianId,
      referralCodeRaw,
      qrCode,
      eventCode,
      clickId,
    };
  }

  // 4. Default website channel (attach seeded Website form source if present)
  const [webSrc] = await db
    .select()
    .from(sources)
    .where(and(eq(sources.isActive, true), eq(sources.channel, "website")))
    .limit(1);

  return {
    channel: "website",
    sourceId: webSrc?.id ?? null,
    sourceLabel: webSrc?.name ?? "Website form",
    referredByGuardianId: null,
    referralCodeRaw,
    qrCode,
    eventCode,
    clickId,
  };
}

async function resolveSectionGradeIntake(params: {
  sectionSlug?: string;
  gradeValue?: string;
  intakeValue?: string;
}) {
  let sectionRow: { id: string; slug: string; name: string } | null = null;
  if (params.sectionSlug) {
    const slugMap: Record<string, string> = {
      pre: "pre-school",
      pri: "primary",
      jun: "junior",
      sen: "senior",
      cam: "cambridge",
    };
    const normalisedSlug = slugMap[params.sectionSlug] ?? params.sectionSlug;
    const [sec] = await db
      .select({ id: sections.id, slug: sections.slug, name: sections.name })
      .from(sections)
      .where(and(eq(sections.isActive, true), eq(sections.slug, normalisedSlug)))
      .limit(1);
    if (sec) sectionRow = sec;
  }

  let gradeId: string | null = null;
  if (params.gradeValue && params.gradeValue !== "Not sure yet") {
    const isUuid = /^[0-9a-f-]{36}$/i.test(params.gradeValue);
    const [g] = await db
      .select({ id: grades.id, sectionId: grades.sectionId })
      .from(grades)
      .where(
        and(
          eq(grades.isActive, true),
          isUuid ? eq(grades.id, params.gradeValue) : ilike(grades.name, params.gradeValue),
          sectionRow ? eq(grades.sectionId, sectionRow.id) : sql`true`
        )
      )
      .limit(1);
    if (g) gradeId = g.id;
  }

  let intakeId: string | null = null;
  let intakeYear: number | null = null;
  if (params.intakeValue && params.intakeValue !== "Not sure yet") {
    const isUuid = /^[0-9a-f-]{36}$/i.test(params.intakeValue);
    const [i] = await db
      .select({ id: intakes.id, year: intakes.year })
      .from(intakes)
      .where(
        and(
          eq(intakes.isActive, true),
          isUuid ? eq(intakes.id, params.intakeValue) : ilike(intakes.name, params.intakeValue)
        )
      )
      .limit(1);
    if (i) {
      intakeId = i.id;
      intakeYear = i.year;
    }
  }

  return { sectionRow, gradeId, intakeId, intakeYear };
}

/**
 * Commits admissions consent to the immutable ledger for any part-finished draft
 * that has been idle for >= 30 minutes. Never records marketing/news consent for
 * unsent forms. Idempotent via `draft_consent_committed_at`.
 */
export async function finalizeAbandonedDraftConsents(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - ABANDONED_DRAFT_IDLE_MINUTES * 60 * 1000);

  const staleDrafts = await db
    .select({
      id: applications.id,
      familyId: applications.familyId,
      draftConsentAt: applications.draftConsentAt,
      draftConsentVersion: applications.draftConsentVersion,
      draftConsentWording: applications.draftConsentWording,
    })
    .from(applications)
    .where(
      and(
        eq(applications.isPartFinished, true),
        isNull(applications.draftConsentCommittedAt),
        lte(applications.updatedAt, cutoff)
      )
    )
    .limit(50);

  const fallbackWording = buildAdmissionsConsentWording(await getRetentionMonths());
  let committed = 0;
  for (const draft of staleDrafts) {
    await db.transaction(async (tx) => {
      // Re-check inside transaction to avoid double-insert under concurrency
      const [current] = await tx
        .select({
          id: applications.id,
          draftConsentCommittedAt: applications.draftConsentCommittedAt,
          draftConsentAt: applications.draftConsentAt,
          draftConsentVersion: applications.draftConsentVersion,
          draftConsentWording: applications.draftConsentWording,
          familyId: applications.familyId,
        })
        .from(applications)
        .where(eq(applications.id, draft.id))
        .limit(1);

      if (!current || current.draftConsentCommittedAt) return;

      const [guardian] = await tx
        .select({ id: guardians.id })
        .from(guardians)
        .where(eq(guardians.familyId, current.familyId))
        .orderBy(asc(guardians.createdAt))
        .limit(1);

      if (guardian) {
        await tx.insert(consents).values({
          guardianId: guardian.id,
          purpose: "admissions_service",
          channel: "website",
          wordingVersion: current.draftConsentVersion ?? ENQUIRE_TBC.admissionsConsentVersion,
          wordingText: current.draftConsentWording ?? fallbackWording,
          action: "given",
          capturedBy: null,
          createdAt: current.draftConsentAt ?? now,
        });
      }

      await tx
        .update(applications)
        .set({ draftConsentCommittedAt: now })
        .where(eq(applications.id, current.id));

      committed += 1;
    });
  }

  return committed;
}

/**
 * Creates or updates a part-finished public enquiry tied to `draftToken`.
 * Never saves before `admissionsConsent` is true and name + valid phone are present.
 */
export async function savePublicDraft(
  input: PublicDraftInput,
  options: PublicSubmitOptions = {}
): Promise<PublicDraftResult> {
  if (!input.admissionsConsent) {
    throw new Error("Admissions consent is required before saving.");
  }
  if (!input.draftToken || input.draftToken.length < 24 || input.draftToken.length > 128) {
    throw new Error("Invalid draft token.");
  }
  const cleanName = input.name.trim();
  if (cleanName.length < 2) {
    throw new Error("Enter your name.");
  }
  const normalisedPhone = normalisePhone(input.phone);
  if (!normalisedPhone) {
    throw new Error("Enter a valid phone number.");
  }
  const cleanEmail = cleanShort(input.email, 180)?.toLowerCase() ?? null;
  if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
    throw new Error("Enter a valid email address.");
  }

  const tokenHash = hashDraftToken(input.draftToken);
  const lockKey = `public_enquire_${tokenHash}`;
  const now = new Date();
  const { sectionRow, gradeId, intakeId, intakeYear } = await resolveSectionGradeIntake({
    sectionSlug: input.sectionSlug,
    gradeValue: input.gradeValue,
    intakeValue: input.intakeValue,
  });

  const gradeNotSure = input.gradeValue === "Not sure yet";
  const intakeNotSure = input.intakeValue === "Not sure yet";
  const preferredChannel = input.replyPreference === "email" ? "email" : "telephone";

  // Pre-compute read-only lookups outside the lock so the lock window stays tiny
  const verifiedSameFamilyId = verifySameFamilyToken(input.sameFamilyToken);
  let validSameFamilyId: string | null = null;
  if (verifiedSameFamilyId) {
    const [fam] = await db
      .select({ id: families.id })
      .from(families)
      .where(and(eq(families.id, verifiedSameFamilyId), eq(families.status, "active")))
      .limit(1);
    if (fam) validSameFamilyId = fam.id;
  }

  let possibleDuplicateFamilyId: string | null = null;
  if (!validSameFamilyId) {
    const [matchRow] = await db
      .select({ familyId: guardians.familyId })
      .from(guardians)
      .innerJoin(families, eq(families.id, guardians.familyId))
      .where(
        and(
          eq(families.status, "active"),
          or(
            eq(guardians.phonePrimary, normalisedPhone),
            eq(guardians.phoneSecondary, normalisedPhone)
          )
        )
      )
      .limit(1);
    if (matchRow) possibleDuplicateFamilyId = matchRow.familyId;
  }

  const sourceInfo = await resolvePublicSource(input.attribution, input.referralCode, {
    phone: normalisedPhone,
    familyId: validSameFamilyId,
  });
  const ownerIdForNew = await resolvePublicOwner({
    sectionSlug: sectionRow?.slug,
    sectionName: sectionRow?.name,
    matchedOrExistingFamilyId: validSameFamilyId ?? possibleDuplicateFamilyId,
  });

  const retentionMonths = await getRetentionMonths();
  const admissionsConsentWording =
    options.consentWording ?? buildAdmissionsConsentWording(retentionMonths);

  const [sla] = await db
    .select()
    .from(channelSlaTargets)
    .where(eq(channelSlaTargets.channel, sourceInfo.channel))
    .limit(1);
  const targetMins = sla?.targetWorkingMinutes ?? 120;
  const firstResponseDueAt = await addWorkingMinutes(now, targetMins);
  const nextStepDueAt = await nextWorkingDayAt(now, 10);

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

    const [existingApp] = await tx
      .select()
      .from(applications)
      .where(eq(applications.draftTokenHash, tokenHash))
      .limit(1);

    if (existingApp) {
      if (!existingApp.isPartFinished) {
        return {
          saved: true,
          alreadySubmitted: true,
          reference: existingApp.reference,
        };
      }

      let nextOwnerId = existingApp.ownerId;
      if (!existingApp.sectionId && sectionRow) {
        nextOwnerId = await resolvePublicOwner({
          sectionSlug: sectionRow.slug,
          sectionName: sectionRow.name,
          matchedOrExistingFamilyId:
            existingApp.possibleDuplicateFamilyId ??
            (!existingApp.draftCreatedFamily ? existingApp.familyId : null),
        });
      }

      const [fam] = await tx
        .select({ primaryGuardianId: families.primaryGuardianId })
        .from(families)
        .where(eq(families.id, existingApp.familyId))
        .limit(1);

      if (fam?.primaryGuardianId && existingApp.draftCreatedFamily) {
        await tx
          .update(guardians)
          .set({
            name: cleanName,
            phonePrimary: normalisedPhone,
            email: cleanEmail,
            preferredChannel,
            updatedAt: now,
          })
          .where(eq(guardians.id, fam.primaryGuardianId));

        await tx
          .update(families)
          .set({
            displayName: deriveFamilyDisplayName(cleanName),
            ownerId: nextOwnerId,
            updatedAt: now,
          })
          .where(eq(families.id, existingApp.familyId));
      }

      await tx
        .update(children)
        .set({
          name: cleanShort(input.childName, 120) || "Child (not named yet)",
          currentSchool: cleanShort(input.currentSchool, 160),
          updatedAt: now,
        })
        .where(eq(children.id, existingApp.childId));

      // If this draft has not been submitted/shown to the parent yet and an intake year
      // is now chosen that differs from the draft's provisional reference year, align the
      // reference to the intake year (never changing a reference already given to a parent).
      let nextReference = existingApp.reference;
      if (intakeYear && !existingApp.reference.startsWith(`MEC-${intakeYear}-`)) {
        nextReference = await generateApplicationReference(tx, intakeYear);
      }

      await tx
        .update(applications)
        .set({
          reference: nextReference,
          sectionId: sectionRow?.id ?? existingApp.sectionId,
          gradeId: gradeId ?? (gradeNotSure ? null : existingApp.gradeId),
          gradeNotSure: gradeId ? false : gradeNotSure || existingApp.gradeNotSure,
          intakeId: intakeId ?? (intakeNotSure ? null : existingApp.intakeId),
          intakeNotSure: intakeId ? false : intakeNotSure || existingApp.intakeNotSure,
          ownerId: nextOwnerId,
          curriculum: cleanShort(input.curriculum, 40),
          childAgeText: cleanShort(input.childAgeText, 40),
          pathway: cleanShort(input.pathway, 80),
          referralCodeRaw: cleanShort(input.referralCode, 80) ?? existingApp.referralCodeRaw,
          // The code box comes after the first autosave, so a typed code arrives here.
          referredByGuardianId:
            existingApp.firstChannel === "referral"
              ? existingApp.referredByGuardianId
              : sourceInfo.referredByGuardianId,
          draftNewsOptIn: Boolean(input.newsConsent),
          lastActivityAt: now,
          updatedAt: now,
        })
        .where(eq(applications.id, existingApp.id));

      return { saved: true, reference: nextReference };
    }

    let familyId: string;
    const draftCreatedFamily = !validSameFamilyId;
    const ownerId = ownerIdForNew;

    if (validSameFamilyId) {
      familyId = validSameFamilyId;
    } else {
      const [newFamily] = await tx
        .insert(families)
        .values({
          displayName: deriveFamilyDisplayName(cleanName),
          ownerId,
          status: "active",
          createdBy: null,
        })
        .returning();
      familyId = newFamily.id;

      const [newGuardian] = await tx
        .insert(guardians)
        .values({
          familyId,
          name: cleanName,
          relationship: "Parent",
          phonePrimary: normalisedPhone,
          email: cleanEmail,
          preferredChannel,
        })
        .returning();

      await tx
        .update(families)
        .set({ primaryGuardianId: newGuardian.id })
        .where(eq(families.id, familyId));
    }

    const [childRow] = await tx
      .insert(children)
      .values({
        familyId,
        name: cleanShort(input.childName, 120) || "Child (not named yet)",
        currentSchool: cleanShort(input.currentSchool, 160),
      })
      .returning();

    const ref = await generateApplicationReference(tx, intakeYear);

    const [appRow] = await tx
      .insert(applications)
      .values({
        reference: ref,
        familyId,
        childId: childRow.id,
        sectionId: sectionRow?.id ?? null,
        gradeId,
        gradeNotSure,
        intakeId,
        intakeNotSure,
        stage: "new",
        isPartFinished: true,
        draftTokenHash: tokenHash,
        draftCreatedFamily,
        draftConsentAt: now,
        draftConsentVersion: options.consentVersion ?? ENQUIRE_TBC.admissionsConsentVersion,
        draftConsentWording: admissionsConsentWording,
        draftNewsOptIn: Boolean(input.newsConsent),
        possibleDuplicateFamilyId,
        curriculum: cleanShort(input.curriculum, 40),
        childAgeText: cleanShort(input.childAgeText, 40),
        pathway: cleanShort(input.pathway, 80),
        referralCodeRaw: sourceInfo.referralCodeRaw,
        ownerId,
        firstChannel: sourceInfo.channel,
        firstSourceId: sourceInfo.sourceId,
        firstSourceLabel: sourceInfo.sourceLabel,
        referredByGuardianId: sourceInfo.referredByGuardianId,
        firstResponseDueAt,
        lastActivityAt: now,
        createdBy: null,
      })
      .returning();

    await tx.insert(stageChanges).values({
      applicationId: appRow.id,
      fromStage: null,
      toStage: "new",
      changedBy: null,
      reason: "Part-finished website enquiry saved.",
    });

    await tx.insert(touches).values({
      applicationId: appRow.id,
      channel: sourceInfo.channel,
      sourceId: sourceInfo.sourceId,
      sourceLabel: sourceInfo.sourceLabel,
      isFirstTouch: true,
      utmSource: cleanShort(input.attribution?.utmSource, 120),
      utmMedium: cleanShort(input.attribution?.utmMedium, 120),
      utmCampaign: cleanShort(input.attribution?.utmCampaign, 160),
      utmContent: cleanShort(input.attribution?.utmContent, 160),
      utmTerm: cleanShort(input.attribution?.utmTerm, 160),
      clickId: sourceInfo.clickId,
      referrerUrl: sanitiseReferrer(input.attribution?.referrerUrl),
      landingPage: sanitiseLandingPath(input.attribution?.landingPage),
      qrCode: sourceInfo.qrCode,
      eventCode: sourceInfo.eventCode,
      referralCodeRaw: sourceInfo.referralCodeRaw,
    });

    if (ownerId) {
      await tx.insert(tasks).values({
        familyId,
        applicationId: appRow.id,
        ownerId,
        type: preferredChannel === "email" ? "email" : "call",
        title:
          preferredChannel === "email"
            ? "Reply to website enquiry by email"
            : "Call parent about website enquiry",
        dueAt: nextStepDueAt,
        status: "open",
      });
    }

    return { saved: true, reference: ref };
  });
}

/**
 * Deletes ONLY what this draft created when the parent unticks "I agree" before Send.
 * Never deletes an existing family, an earlier child's enquiry, a submitted enquiry,
 * or an abandoned draft whose consent was already committed after 30 minutes idle.
 */
export async function deletePublicDraft(
  draftToken: string,
  now = new Date()
): Promise<{ deleted: boolean; reason?: "not_found" | "locked" }> {
  if (!draftToken || draftToken.length < 24) {
    return { deleted: false, reason: "not_found" };
  }

  // First commit any drafts idle >= 30 minutes so they become locked
  await finalizeAbandonedDraftConsents(now);

  const tokenHash = hashDraftToken(draftToken);
  const [app] = await db
    .select()
    .from(applications)
    .where(eq(applications.draftTokenHash, tokenHash))
    .limit(1);

  if (!app) {
    return { deleted: false, reason: "not_found" };
  }

  if (!app.isPartFinished || app.draftConsentCommittedAt !== null) {
    return { deleted: false, reason: "locked" };
  }

  await db.transaction(async (tx) => {
    // Delete only this draft application (cascades touches, stage_changes, tasks)
    await tx.delete(applications).where(eq(applications.id, app.id));

    // Delete the child only if no other application references it
    const [otherChildApp] = await tx
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.childId, app.childId))
      .limit(1);

    if (!otherChildApp) {
      await tx.delete(children).where(eq(children.id, app.childId));
    }

    // Delete family + guardian ONLY if this draft created the family AND nothing else remains
    if (app.draftCreatedFamily) {
      const [otherFamilyApp] = await tx
        .select({ id: applications.id })
        .from(applications)
        .where(eq(applications.familyId, app.familyId))
        .limit(1);

      const [existingConsent] = await tx
        .select({ id: consents.id })
        .from(consents)
        .innerJoin(guardians, eq(guardians.id, consents.guardianId))
        .where(eq(guardians.familyId, app.familyId))
        .limit(1);

      if (!otherFamilyApp && !existingConsent) {
        await tx.delete(families).where(eq(families.id, app.familyId));
      }
    }
  });

  return { deleted: true };
}

/**
 * Final submission of /enquire.
 * Updates the existing part-finished draft (or creates one if none existed yet),
 * writes immutable consent ledger entries, marks isPartFinished = false, and
 * returns the real reference + signed sameFamilyToken for "Enquire for another child".
 * Double-Send with the same draftToken is idempotent and returns the same reference.
 */
export async function submitPublicEnquiry(
  input: PublicDraftInput,
  options: PublicSubmitOptions = {}
): Promise<PublicSubmitResult> {
  if (!input.admissionsConsent) {
    throw new Error("Tick the consent box so we can contact you.");
  }
  if (!input.sectionSlug) {
    throw new Error("Choose a section.");
  }
  if (!input.gradeValue) {
    throw new Error("Choose a grade, or \"Not sure yet\".");
  }
  if (!input.intakeValue) {
    throw new Error("Choose a term, or \"Not sure yet\".");
  }
  if (input.replyPreference === "email" && !input.email?.trim()) {
    throw new Error("Enter your email so we can reply.");
  }

  const tokenHash = hashDraftToken(input.draftToken);
  const lockKey = `public_enquire_${tokenHash}`;

  // Ensure draft exists and is up to date (savePublicDraft is itself advisory-locked on tokenHash)
  await savePublicDraft(input, options);

  const now = new Date();
  const cleanMessage = cleanShort(input.message, 1000);
  const fallbackWording = buildAdmissionsConsentWording(await getRetentionMonths());

  return db.transaction(async (tx) => {
    // Serialize concurrent double-Send requests for the same draftTokenHash
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

    const [app] = await tx
      .select()
      .from(applications)
      .where(eq(applications.draftTokenHash, tokenHash))
      .limit(1);

    if (!app) {
      throw new Error("Could not save enquiry.");
    }

    // If another parallel request already finalized this draft, return idempotently without duplicating rows
    if (!app.isPartFinished) {
      return {
        reference: app.reference,
        sameFamilyToken: signSameFamilyToken(app.familyId),
      };
    }

    const [guardian] = await tx
      .select({ id: guardians.id })
      .from(guardians)
      .where(eq(guardians.familyId, app.familyId))
      .orderBy(asc(guardians.createdAt))
      .limit(1);

    // 1. Write immutable admissions consent ledger entry if not already committed at 30-min idle
    if (guardian && !app.draftConsentCommittedAt) {
      await tx.insert(consents).values({
        guardianId: guardian.id,
        purpose: "admissions_service",
        channel: "website",
        wordingVersion: app.draftConsentVersion ?? ENQUIRE_TBC.admissionsConsentVersion,
        wordingText: app.draftConsentWording ?? fallbackWording,
        action: "given",
        capturedBy: null,
        createdAt: app.draftConsentAt ?? now,
      });
    }

    // 2. Write immutable school news consent ledger entry ONLY if ticked on Send
    if (guardian && input.newsConsent) {
      await tx.insert(consents).values({
        guardianId: guardian.id,
        purpose: "marketing",
        channel: "website",
        wordingVersion: ENQUIRE_TBC.newsConsentVersion,
        wordingText: ENQUIRE_TBC.newsConsentWording,
        action: "given",
        capturedBy: null,
        createdAt: now,
      });
    }

    // 3. Always add "Website enquiry sent" to family history (with parent's question as body if given)
    await tx.insert(activities).values({
      familyId: app.familyId,
      applicationId: app.id,
      type: "system",
      direction: "inbound",
      summary: options.historySummary ?? "Website enquiry sent",
      body: cleanMessage,
      createdBy: null,
    });

    // 4. The first source never changes, so a referral found after it is kept as a later touch
    if (app.referredByGuardianId && app.firstChannel !== "referral") {
      await tx.insert(touches).values({
        applicationId: app.id,
        channel: "referral",
        sourceLabel: REFERRAL_SOURCE_LABEL,
        referralCodeRaw: app.referralCodeRaw,
      });
    }

    // 5. Mark application as fully submitted
    await tx
      .update(applications)
      .set({
        isPartFinished: false,
        draftNewsOptIn: Boolean(input.newsConsent),
        draftConsentCommittedAt: app.draftConsentCommittedAt ?? now,
        lastActivityAt: now,
        updatedAt: now,
      })
      .where(eq(applications.id, app.id));

    return {
      reference: app.reference,
      sameFamilyToken: signSameFamilyToken(app.familyId),
    };
  });
}
