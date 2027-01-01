import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applications,
  channelSlaTargets,
  children,
  consents,
  documents,
  documentTypes,
  emailOptOuts,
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
} from "@/db/schema";
import { normaliseKenyanPhone } from "@/lib/format";
import { addWorkingMinutes, nextWorkingDayAt } from "./clock-service";
import { resolveOwnerForEnquiry } from "./assign-service";
import {
  computeChannelResponseDue,
  loadWorkingCalendarFromDb,
} from "./working-time";
import { logAudit } from "./audit-service";
import { generateApplicationReference } from "./reference-service";
import { checkReferralCode, type ReferralCheck } from "./referral-service";
import type { SessionUser } from "@/server/auth/session";

export type EnquiryChannel =
  | "website"
  | "email"
  | "telephone"
  | "walk_in"
  | "open_day"
  | "qr_code"
  | "referral"
  | "social_media"
  | "other_manual";

export interface CreateEnquiryInput {
  channel: EnquiryChannel;
  phone: string;
  guardianName: string;
  guardianEmail?: string;
  estate?: string;
  childName: string;
  gradeId: string;
  intakeId: string;
  notes?: string;
  /** Dynamic channel-specific detail */
  whoTookCall?: string;
  sourceId?: string;
  sourceLabelOverride?: string;
  referralCode?: string;
  otherChannelName?: string;
  /** Consent ticks (admissionsServiceConsent MUST be true) */
  admissionsServiceConsent: boolean;
  marketingConsent: boolean;
  /** Explicit officer decision when a possible match was shown */
  attachToFamilyId?: string | null;
  /** Idempotency key for offline tablet sync */
  clientSubmissionId?: string;
}

export interface CreateEnquiryResult {
  familyId: string;
  familyDisplayName: string;
  applicationId: string;
  reference: string;
  stage: "new" | "contacted";
  ownerId: string | null;
  ownerName: string;
  nextStepDueAt: string;
  /** Null when no code was typed. Never says whose code it is. */
  referralCodeStatus: ReferralCheck["status"] | null;
}

const CONTACTED_ON_CREATE: ReadonlySet<EnquiryChannel> = new Set([
  "telephone",
  "walk_in",
  "open_day",
  "referral",
  "other_manual",
]);

async function responseDueAt(
  now: Date,
  channels: readonly EnquiryChannel[]
): Promise<Partial<Record<EnquiryChannel, Date>>> {
  const [targets, workingCal] = await Promise.all([
    db.select().from(channelSlaTargets).where(inArray(channelSlaTargets.channel, [...channels])),
    loadWorkingCalendarFromDb(),
  ]);
  return Object.fromEntries(
    channels.map((channel) => {
      const mins =
        targets.find((t) => t.channel === channel)?.targetWorkingMinutes ??
        (CONTACTED_ON_CREATE.has(channel) ? 480 : 240);
      return [channel, computeChannelResponseDue(now, channel, mins, workingCal)];
    })
  );
}

/** Staff who log a live conversation for a family they look after have already answered it. */
function isAnsweredOnCreate(channel: EnquiryChannel, actor: SessionUser, ownerId: string | null) {
  return CONTACTED_ON_CREATE.has(channel) && actor.role !== "front_office" && ownerId === actor.id;
}

/** When the next step would be due if the enquiry were saved now, for the New enquiry page. */
export async function previewNextStepDue(actor: SessionUser, now = new Date()) {
  const channels: EnquiryChannel[] = [
    "telephone",
    "walk_in",
    "open_day",
    "referral",
    "email",
    "other_manual",
  ];
  const [due, nextDay] = await Promise.all([responseDueAt(now, channels), nextWorkingDayAt(now, 10)]);
  return Object.fromEntries(
    channels.map((channel) => [
      channel,
      {
        yours: (isAnsweredOnCreate(channel, actor, actor.id) ? nextDay : due[channel]!).toISOString(),
        someoneElses: due[channel]!.toISOString(),
      },
    ])
  );
}

function deriveFamilyDisplayName(guardianName: string): string {
  const parts = guardianName.trim().split(/\s+/).filter(Boolean);
  const surname = parts[parts.length - 1] ?? guardianName.trim();
  return `${surname} family`;
}

function defaultSourceLabel(channel: EnquiryChannel, otherChannelName?: string): string {
  switch (channel) {
    case "telephone":
      return "Telephone";
    case "walk_in":
      return "Walk-in";
    case "open_day":
      return "Open day";
    case "referral":
      return "Parent referral";
    case "email":
      return "Email";
    case "website":
      return "Website form";
    case "qr_code":
      return "QR code";
    case "social_media":
      return otherChannelName?.trim() || "Social media";
    case "other_manual":
      return otherChannelName?.trim() || "Another way";
  }
}

export async function createEnquiry(
  input: CreateEnquiryInput,
  actor: SessionUser
): Promise<CreateEnquiryResult> {
  if (!input.admissionsServiceConsent) {
    throw new Error("The parent must agree to be contacted about this enquiry.");
  }

  const normalisedPhone = normaliseKenyanPhone(input.phone);
  if (!normalisedPhone) {
    throw new Error("Enter a valid Kenyan phone number (for example 0700 000 318).");
  }

  const [gradeRow] = await db
    .select({
      id: grades.id,
      name: grades.name,
      sectionId: sections.id,
      sectionSlug: sections.slug,
      sectionName: sections.name,
    })
    .from(grades)
    .innerJoin(sections, eq(grades.sectionId, sections.id))
    .where(eq(grades.id, input.gradeId))
    .limit(1);

  if (!gradeRow) {
    throw new Error("Choose a valid grade.");
  }

  const [intakeRow] = await db
    .select()
    .from(intakes)
    .where(eq(intakes.id, input.intakeId))
    .limit(1);

  if (!intakeRow) {
    throw new Error("Choose a valid intake.");
  }

  // Resolve source label
  let sourceId: string | null = input.sourceId ?? null;
  let sourceLabel =
    input.sourceLabelOverride?.trim() ||
    defaultSourceLabel(input.channel, input.otherChannelName);
  if (sourceId) {
    const [src] = await db
      .select()
      .from(sources)
      .where(eq(sources.id, sourceId))
      .limit(1);
    if (src) {
      sourceLabel = src.name;
    } else {
      sourceId = null;
    }
  }

  // Resolve referral parent if code provided
  let referral: ReferralCheck | null = null;
  if (input.channel === "referral" && input.referralCode?.trim()) {
    referral = await checkReferralCode(input.referralCode, {
      phones: [normalisedPhone],
      familyId: input.attachToFamilyId,
    });
  }
  const referredByGuardianId = referral?.status === "found" ? referral.guardianId : null;

  // Consent wording from settings
  const [wordingRow] = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.key, "consent_wording"))
    .limit(1);

  const wording = (wordingRow?.value as {
    version?: string;
    admissionsText?: string;
    marketingText?: string;
  }) ?? {};
  const wordingVersion = wording.version ?? "v1-2026-12";
  const admissionsText =
    wording.admissionsText ??
    "We will keep your details to answer this enquiry. You can ask us to delete them at any time.";
  const marketingText =
    wording.marketingText ??
    "I would also like to receive school news and event invitations from Moi Educational Centre.";

  // Determine starting stage & response clock
  const now = new Date();
  const startsContacted = CONTACTED_ON_CREATE.has(input.channel);
  const initialStage: "new" | "contacted" = startsContacted ? "contacted" : "new";

  const computedDueAt = (await responseDueAt(now, [input.channel]))[input.channel] ?? null;
  const nextStepDueAt = await nextWorkingDayAt(now, 10);

  // Determine owner using the single shared resolver (keeps active family owner, or falls back to section rota / Super Admin if deactivated)
  let targetFamilyId: string | null = null;
  let familyDisplayName = deriveFamilyDisplayName(input.guardianName);
  let primaryGuardianId: string | null = null;

  if (input.attachToFamilyId) {
    const [existingFam] = await db
      .select()
      .from(families)
      .where(and(eq(families.id, input.attachToFamilyId), eq(families.status, "active")))
      .limit(1);

    if (!existingFam) {
      throw new Error("The selected family could not be found.");
    }
    targetFamilyId = existingFam.id;
    familyDisplayName = existingFam.displayName;
    primaryGuardianId = existingFam.primaryGuardianId;
  }

  const resolvedOwner = await resolveOwnerForEnquiry({
    existingFamilyId: targetFamilyId,
    sectionSlug: gradeRow.sectionSlug,
    sectionName: gradeRow.sectionName,
  });
  const ownerId = resolvedOwner?.userId ?? null;
  const ownerName = resolvedOwner?.name ?? "Unassigned";

  const docTypeRows = await db
    .select()
    .from(documentTypes)
    .where(eq(documentTypes.isActive, true));

  // If creating a new family ("Different family") when the phone already belongs
  // to an active family, keep a persistent possibleDuplicateFamilyId flag until dismissed.
  let possibleDuplicateFamilyId: string | null = null;
  if (!targetFamilyId) {
    const [phoneMatch] = await db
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
    if (phoneMatch) possibleDuplicateFamilyId = phoneMatch.familyId;
  }

  const created = await db.transaction(async (tx) => {
    const reference = await generateApplicationReference(tx, intakeRow.year);
    let familyId = targetFamilyId;
    let guardianId = primaryGuardianId;

    if (!familyId) {
      const [fam] = await tx
        .insert(families)
        .values({
          displayName: familyDisplayName,
          ownerId,
          estate: input.estate?.trim() || null,
          createdBy: actor.id,
        })
        .returning();
      familyId = fam.id;

      const cleanEmail = input.guardianEmail?.trim().toLowerCase() || null;
      let existingEmailOptOut: { optedOutAt: Date } | undefined;
      if (cleanEmail) {
        const [opt] = await tx
          .select({ optedOutAt: emailOptOuts.optedOutAt })
          .from(emailOptOuts)
          .where(eq(emailOptOuts.emailNormalised, cleanEmail))
          .limit(1);
        existingEmailOptOut = opt;
      }

      const [guard] = await tx
        .insert(guardians)
        .values({
          familyId,
          name: input.guardianName.trim(),
          relationship: "Parent",
          phonePrimary: normalisedPhone,
          email: cleanEmail,
          estate: input.estate?.trim() || null,
          preferredChannel: input.channel === "email" ? "email" : "telephone",
          ...(existingEmailOptOut
            ? { optedOutAll: true, optedOutAt: existingEmailOptOut.optedOutAt }
            : {}),
        })
        .returning();
      guardianId = guard.id;

      await tx
        .update(families)
        .set({ primaryGuardianId: guardianId })
        .where(eq(families.id, familyId));
    } else {
      // Keep family owner and existing applications aligned if resolved owner changed (e.g. previous owner was deactivated)
      if (ownerId) {
        await tx
          .update(families)
          .set({ ownerId, updatedAt: now })
          .where(and(eq(families.id, familyId), sql`${families.ownerId} IS DISTINCT FROM ${ownerId}`));
        await tx
          .update(applications)
          .set({ ownerId, updatedAt: now })
          .where(and(eq(applications.familyId, familyId), sql`${applications.ownerId} IS DISTINCT FROM ${ownerId}`));
      }
      if (!guardianId) {
        const [g] = await tx
          .select({ id: guardians.id })
          .from(guardians)
          .where(eq(guardians.familyId, familyId))
          .limit(1);
        guardianId = g?.id ?? null;
      }
    }

    // Record append-only consents
    if (guardianId) {
      await tx.insert(consents).values({
        guardianId,
        purpose: "admissions_service",
        channel: input.channel,
        wordingVersion,
        wordingText: admissionsText,
        action: "given",
        capturedBy: actor.id,
      });

      if (input.marketingConsent) {
        await tx.insert(consents).values({
          guardianId,
          purpose: "marketing",
          channel: input.channel,
          wordingVersion,
          wordingText: marketingText,
          action: "given",
          capturedBy: actor.id,
        });
      }
    }

    // Create child (strictly no health or disciplinary columns)
    const [child] = await tx
      .insert(children)
      .values({
        familyId,
        name: input.childName.trim(),
      })
      .returning();

    // If the assigned officer/admin themselves logged a live phone/walk-in call, mark answered immediately.
    // If Front Office logged it and handed it off, start the assigned officer's same-day response clock.
    const answeredImmediately = isAnsweredOnCreate(input.channel, actor, ownerId);

    // Create application with immutable first source
    const [app] = await tx
      .insert(applications)
      .values({
        reference,
        familyId,
        childId: child.id,
        sectionId: gradeRow.sectionId,
        gradeId: gradeRow.id,
        intakeId: intakeRow.id,
        stage: initialStage,
        ownerId,
        firstChannel: input.channel,
        firstSourceId: sourceId,
        firstSourceLabel: sourceLabel,
        referredByGuardianId,
        referralCodeRaw:
          input.channel === "referral" ? input.referralCode?.trim() || null : null,
        possibleDuplicateFamilyId,
        firstResponseDueAt: answeredImmediately ? null : computedDueAt,
        firstRespondedAt: answeredImmediately ? now : null,
        firstResponseWorkingMins: answeredImmediately ? 0 : null,
        firstResponseStatus: "measured",
        lastActivityAt: now,
        createdBy: actor.id,
      })
      .returning();

    // First touch
    await tx.insert(touches).values({
      applicationId: app.id,
      channel: input.channel,
      sourceId,
      sourceLabel,
      isFirstTouch: true,
    });

    // Initial stage change
    await tx.insert(stageChanges).values({
      applicationId: app.id,
      fromStage: null,
      toStage: initialStage,
      changedBy: actor.id,
      reason: `Enquiry captured via ${sourceLabel}`,
    });

    // Default document checklist rows (includes immunisation_record)
    if (docTypeRows.length > 0) {
      await tx.insert(documents).values(
        docTypeRows.map((dt) => ({
          applicationId: app.id,
          documentTypeId: dt.id,
          status: "missing" as const,
        }))
      );
    }

    // Initial timeline activity
    const activityType =
      input.channel === "telephone"
        ? "call"
        : input.channel === "email"
          ? "email"
          : input.channel === "walk_in" || input.channel === "open_day"
            ? "visit"
            : input.channel === "other_manual"
              ? "hand_logged_message"
              : "note";

    const summaryPrefix =
      input.channel === "telephone"
        ? `${input.guardianName.trim()} called about ${input.childName.trim()}`
        : input.channel === "walk_in"
          ? `${input.guardianName.trim()} walked in about ${input.childName.trim()}`
          : input.channel === "open_day"
            ? `${input.guardianName.trim()} enquired at ${sourceLabel}`
            : `Enquiry about ${input.childName.trim()} (${sourceLabel})`;

    await tx.insert(activities).values({
      familyId,
      applicationId: app.id,
      type: activityType,
      direction: "inbound",
      summary: summaryPrefix,
      body: input.notes?.trim() || null,
      metadata: {
        channel: input.channel,
        sourceLabel,
        whoTookCall: input.whoTookCall?.trim() || null,
        clientSubmissionId: input.clientSubmissionId ?? null,
      },
      createdBy: actor.id,
    });

    // Mandatory next action (TSK-02)
    const taskDueAt = answeredImmediately ? nextStepDueAt : computedDueAt ?? nextStepDueAt;
    if (ownerId) {
      await tx.insert(tasks).values({
        familyId,
        applicationId: app.id,
        type: input.channel === "email" ? "email" : "call",
        title: startsContacted
          ? `Follow up with ${input.guardianName.trim()} about ${input.childName.trim()}`
          : `Reply to ${input.guardianName.trim()} about ${input.childName.trim()}`,
        dueAt: taskDueAt,
        ownerId,
        status: "open",
      });
    }

    return { familyId, applicationId: app.id, reference, taskDueAt };
  });

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "enquiry.create",
    entityType: "application",
    entityId: created.applicationId,
    afterJson: {
      familyId: created.familyId,
      reference: created.reference,
      channel: input.channel,
      sourceLabel,
      stage: initialStage,
      attachedToExisting: Boolean(input.attachToFamilyId),
    },
  });

  return {
    familyId: created.familyId,
    familyDisplayName,
    applicationId: created.applicationId,
    reference: created.reference,
    stage: initialStage,
    ownerId,
    ownerName,
    nextStepDueAt: created.taskDueAt.toISOString(),
    referralCodeStatus: referral?.status ?? null,
  };
}
