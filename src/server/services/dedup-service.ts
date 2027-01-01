import { and, eq, ilike, inArray, or } from "drizzle-orm";
import { db } from "@/db";
import { applications, children, families, grades, guardians, users } from "@/db/schema";
import { normaliseKenyanPhone } from "@/lib/format";
import type { UserRole } from "@/server/auth/rbac";

import { resolveOwnerForEnquiry } from "./assign-service";

export interface PossibleFamilyMatch {
  familyId: string;
  strength: "strong" | "weak";
  reason: string;
  ownerId: string | null;
  ownerName: string;
  ownerStatus: "active" | "deactivated" | "invited" | null;
  /** Resolved active owner to use if "Same family" is chosen (same function as createEnquiry) */
  resolvedOwnerId: string | null;
  resolvedOwnerName: string | null;
  resolvedOwnerReason: string | null;
  /** Redacted for Front Office (Design Spec line 111) */
  redactedForFrontOffice: boolean;
  displayName: string | null;
  guardianSummary: string | null;
  childrenSummary: string[];
}

const STAGE_LABELS: Record<string, string> = {
  new: "New",
  contacted: "Contacted",
  qualified: "Qualified",
  application_started: "Application started",
  application_complete: "Application complete",
  interview_or_assessment: "Interview or assessment",
  offer_issued: "Offer issued",
  accepted: "Accepted",
  enrolled: "Enrolled",
  waitlisted: "Waitlisted",
  lost: "Lost",
};

/**
 * Duplicate detection on phone (normalised +254), email (strong), or name + estate (weak).
 * Never merges silently. Front Office sees only that a match exists and who owns it.
 */
export async function findPossibleMatches(params: {
  phone?: string;
  email?: string;
  guardianName?: string;
  estate?: string;
  gradeId?: string;
  viewerRole: UserRole;
}): Promise<PossibleFamilyMatch[]> {
  const normalisedPhone = params.phone ? normaliseKenyanPhone(params.phone) : null;
  const email = params.email?.trim().toLowerCase() || null;
  const guardianName = params.guardianName?.trim() || null;
  const estate = params.estate?.trim() || null;

  const matchedFamilySignals = new Map<
    string,
    { strength: "strong" | "weak"; reason: string }
  >();

  // 1. Strong signal: normalised phone or email
  if (normalisedPhone || email) {
    const conditions = [];
    if (normalisedPhone) {
      conditions.push(eq(guardians.phonePrimary, normalisedPhone));
      conditions.push(eq(guardians.phoneSecondary, normalisedPhone));
    }
    if (email) {
      conditions.push(ilike(guardians.email, email));
    }

    const strongRows = await db
      .select({
        familyId: guardians.familyId,
        phonePrimary: guardians.phonePrimary,
        phoneSecondary: guardians.phoneSecondary,
        email: guardians.email,
      })
      .from(guardians)
      .where(or(...conditions))
      .limit(10);

    for (const r of strongRows) {
      const phoneHit =
        Boolean(normalisedPhone) &&
        ((Boolean(r.phonePrimary) && r.phonePrimary === normalisedPhone) ||
          (Boolean(r.phoneSecondary) && r.phoneSecondary === normalisedPhone));
      matchedFamilySignals.set(r.familyId, {
        strength: "strong",
        reason: phoneHit ? "Same phone number." : "Same email address.",
      });
    }
  }

  // 2. Weak signal: guardian name + estate (only if both provided)
  if (guardianName && guardianName.length >= 3 && estate && estate.length >= 3) {
    const weakRows = await db
      .select({ familyId: guardians.familyId })
      .from(guardians)
      .where(
        and(
          ilike(guardians.name, `%${guardianName}%`),
          ilike(guardians.estate, `%${estate}%`)
        )
      )
      .limit(5);

    for (const r of weakRows) {
      if (!matchedFamilySignals.has(r.familyId)) {
        matchedFamilySignals.set(r.familyId, {
          strength: "weak",
          reason: "Weak match: similar name and estate.",
        });
      }
    }
  }

  const familyIds = Array.from(matchedFamilySignals.keys());
  if (familyIds.length === 0) return [];

  const famRows = await db
    .select({
      id: families.id,
      displayName: families.displayName,
      estate: families.estate,
      ownerId: families.ownerId,
      status: families.status,
      ownerName: users.name,
      ownerStatus: users.status,
    })
    .from(families)
    .leftJoin(users, eq(families.ownerId, users.id))
    .where(and(inArray(families.id, familyIds), eq(families.status, "active")));

  if (famRows.length === 0) return [];

  const isMaskedViewer =
    params.viewerRole === "front_office" || params.viewerRole === "marketing";

  const resolvedMap = new Map<
    string,
    { userId: string; name: string; reason: string } | null
  >();
  for (const f of famRows) {
    const resolved = await resolveOwnerForEnquiry({
      existingFamilyId: f.id,
      gradeId: params.gradeId ?? null,
    });
    resolvedMap.set(
      f.id,
      resolved ? { userId: resolved.userId, name: resolved.name, reason: resolved.reason } : null
    );
  }

  // Front Office & Marketing see ONLY that the family exists and who owns it (no personal details)
  if (isMaskedViewer) {
    return famRows.map((f) => {
      const sig = matchedFamilySignals.get(f.id)!;
      const resolved = resolvedMap.get(f.id);
      return {
        familyId: f.id,
        strength: sig.strength,
        reason: sig.reason,
        ownerId: f.ownerId,
        ownerName: f.ownerName ?? "Unassigned",
        ownerStatus: (f.ownerStatus as PossibleFamilyMatch["ownerStatus"]) ?? null,
        resolvedOwnerId: resolved?.userId ?? null,
        resolvedOwnerName: resolved?.name ?? null,
        resolvedOwnerReason: resolved?.reason ?? null,
        redactedForFrontOffice: true,
        displayName: null,
        guardianSummary: null,
        childrenSummary: [],
      };
    });
  }

  // Load primary guardian and children/applications for non-Front Office roles
  const [guardRows, appRows] = await Promise.all([
    db
      .select()
      .from(guardians)
      .where(inArray(guardians.familyId, famRows.map((f) => f.id))),
    db
      .select({
        familyId: applications.familyId,
        childName: children.name,
        gradeName: grades.name,
        stage: applications.stage,
      })
      .from(applications)
      .innerJoin(children, eq(applications.childId, children.id))
      .leftJoin(grades, eq(applications.gradeId, grades.id))
      .where(inArray(applications.familyId, famRows.map((f) => f.id))),
  ]);

  return famRows.map((f) => {
    const sig = matchedFamilySignals.get(f.id)!;
    const resolved = resolvedMap.get(f.id);
    const g = guardRows.find((gr) => gr.familyId === f.id);
    const guardianSummary = g
      ? [g.name, g.estate ?? f.estate].filter(Boolean).join(", ")
      : f.estate ?? null;

    const childrenSummary = appRows
      .filter((a) => a.familyId === f.id)
      .map(
        (a) =>
          `${a.childName}, ${a.gradeName ?? "Grade not chosen"}, ${STAGE_LABELS[a.stage] ?? a.stage}`
      );

    return {
      familyId: f.id,
      strength: sig.strength,
      reason: sig.reason,
      ownerId: f.ownerId,
      ownerName: f.ownerName ?? "Unassigned",
      ownerStatus: (f.ownerStatus as PossibleFamilyMatch["ownerStatus"]) ?? null,
      resolvedOwnerId: resolved?.userId ?? null,
      resolvedOwnerName: resolved?.name ?? null,
      resolvedOwnerReason: resolved?.reason ?? null,
      redactedForFrontOffice: false,
      displayName: f.displayName,
      guardianSummary,
      childrenSummary,
    };
  });
}
