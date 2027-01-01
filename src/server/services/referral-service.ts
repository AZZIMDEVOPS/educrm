import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { applications, families, guardians } from "@/db/schema";
import { generateEnquiryCode, normaliseReferralCode, referralShortPath } from "@/lib/enquiry-links";
import { getPublicBaseUrl } from "@/server/public-url";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import { evaluateFamilyAccess, ForbiddenError, NotFoundError } from "./family-service";

/** Shown to every role, so it never contains the referring parent's name. */
export const REFERRAL_SOURCE_LABEL = "Parent referral";

/** Marks families imported only so that a current parent can refer others. */
export const CURRENT_PARENT_TAG = "Current MEC parent";

export type ReferralCheck =
  | { status: "found"; guardianId: string }
  /** The enquirer typed their own code: same phone number or same family. Not credited. */
  | { status: "own" }
  | { status: "unknown" };

export async function checkReferralCode(
  rawCode: string | null | undefined,
  enquirer: { phones?: Array<string | null | undefined>; familyId?: string | null } = {}
): Promise<ReferralCheck> {
  const code = normaliseReferralCode(rawCode);
  if (!code) return { status: "unknown" };

  let [guardian] = await db
    .select()
    .from(guardians)
    .where(eq(guardians.referralCode, code))
    .limit(1);

  // A code keeps working after its owner was combined into another guardian.
  for (let hops = 0; guardian?.mergedIntoGuardianId && hops < 5; hops++) {
    [guardian] = await db
      .select()
      .from(guardians)
      .where(eq(guardians.id, guardian.mergedIntoGuardianId))
      .limit(1);
  }
  if (!guardian) return { status: "unknown" };

  const samePhone = enquirer.phones?.some(
    (p) => p && (p === guardian.phonePrimary || p === guardian.phoneSecondary)
  );
  const sameFamily = Boolean(enquirer.familyId) && guardian.familyId === enquirer.familyId;
  return samePhone || sameFamily ? { status: "own" } : { status: "found", guardianId: guardian.id };
}

/** The parent to credit for a code, or null for an unknown code and for a parent's own code. */
export async function findReferrer(
  rawCode: string | null | undefined,
  enquirer: { phone?: string | null; familyId?: string | null } = {}
): Promise<{ id: string } | null> {
  const check = await checkReferralCode(rawCode, {
    phones: [enquirer.phone],
    familyId: enquirer.familyId,
  });
  return check.status === "found" ? { id: check.guardianId } : null;
}

/** Gives a guardian a referral code, or returns the one they already have. */
export async function ensureReferralCode(
  params: { familyId: string; guardianId: string },
  actor: SessionUser
): Promise<string> {
  const { permissions } = await evaluateFamilyAccess(params.familyId, actor);
  if (!permissions.canEdit) {
    throw new ForbiddenError("You cannot create a referral code for this family.");
  }

  const ownGuardian = and(
    eq(guardians.id, params.guardianId),
    eq(guardians.familyId, params.familyId),
    isNull(guardians.mergedIntoGuardianId)
  );

  for (let attempt = 0; attempt < 5; attempt++) {
    const [guardian] = await db
      .select({ referralCode: guardians.referralCode })
      .from(guardians)
      .where(ownGuardian)
      .limit(1);
    if (!guardian) throw new NotFoundError();
    if (guardian.referralCode) return guardian.referralCode;

    const code = generateEnquiryCode();
    const [taken] = await db
      .select({ id: guardians.id })
      .from(guardians)
      .where(eq(guardians.referralCode, code))
      .limit(1);
    if (taken) continue;

    // Only fills an empty code, so two people pressing the button cannot replace each other's.
    const updated = await db
      .update(guardians)
      .set({ referralCode: code, updatedAt: new Date() })
      .where(and(ownGuardian, isNull(guardians.referralCode)))
      .returning({ id: guardians.id });
    if (updated.length === 0) continue;

    await logAudit({
      userId: actor.id,
      userEmail: actor.email,
      userRole: actor.role,
      action: "guardian.referral_code_create",
      entityType: "guardian",
      entityId: params.guardianId,
      afterJson: { referralCode: code },
    });
    return code;
  }
  throw new Error("Could not create a referral code. Please try again.");
}

export interface FamilyReferralView {
  /** By guardian id, for guardians who have a code or have referred someone. */
  byGuardian: Record<string, { code: string | null; link: string | null; referredFamilies: number }>;
  /** By referring guardian id. familyId is null when the viewer may not open that family. */
  referrers: Record<string, { name: string; familyId: string | null }>;
}

export async function getFamilyReferralView(
  guardianRows: Array<{ id: string; referralCode: string | null; mergedIntoGuardianId: string | null }>,
  referredByGuardianIds: Array<string | null>,
  actor: Pick<SessionUser, "id" | "role">
): Promise<FamilyReferralView> {
  const view: FamilyReferralView = { byGuardian: {}, referrers: {} };
  const base = getPublicBaseUrl();
  const guardianIds = guardianRows.map((g) => g.id);

  const referred = guardianIds.length
    ? await db
        .select({
          guardianId: applications.referredByGuardianId,
          familyId: applications.familyId,
          enquiries: count(),
        })
        .from(applications)
        .innerJoin(families, eq(families.id, applications.familyId))
        .where(
          and(
            inArray(applications.referredByGuardianId, guardianIds),
            eq(applications.isPartFinished, false),
            eq(families.status, "active")
          )
        )
        .groupBy(applications.referredByGuardianId, applications.familyId)
    : [];

  for (const g of guardianRows) {
    if (g.mergedIntoGuardianId) continue;
    const mergedIn = guardianRows.filter((m) => m.mergedIntoGuardianId === g.id);
    const ids = new Set([g.id, ...mergedIn.map((m) => m.id)]);
    const code = g.referralCode ?? mergedIn.find((m) => m.referralCode)?.referralCode ?? null;
    view.byGuardian[g.id] = {
      code,
      link: code ? `${base}${referralShortPath(code)}` : null,
      referredFamilies: new Set(
        referred.filter((r) => r.guardianId && ids.has(r.guardianId)).map((r) => r.familyId)
      ).size,
    };
  }

  const referrerIds = [...new Set(referredByGuardianIds.filter((id): id is string => Boolean(id)))];
  if (referrerIds.length > 0) {
    const rows = await db
      .select({ id: guardians.id, name: guardians.name, familyId: guardians.familyId })
      .from(guardians)
      .where(inArray(guardians.id, referrerIds))
      .orderBy(asc(guardians.name));
    for (const r of rows) {
      const canOpen = await evaluateFamilyAccess(r.familyId, actor).then(
        () => true,
        () => false
      );
      view.referrers[r.id] = { name: r.name, familyId: canOpen ? r.familyId : null };
    }
  }
  return view;
}
