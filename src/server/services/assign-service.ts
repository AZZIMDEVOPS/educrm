import { and, eq, notInArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { applications, families, grades, sections, users } from "@/db/schema";

export interface AssignedOwnerPreview {
  userId: string;
  name: string;
  reason: string;
  reassignedFromInactive?: boolean;
}

/**
 * Picks the next active Admissions Officer on the section's rota (least open applications),
 * honouring out-of-office cover (ASN-01, ASN-05), falling back to Head of Admissions
 * and then Super Admin if no active officer exists.
 */
export async function pickRotaOwnerForSection(
  sectionSlug?: string | null,
  sectionName?: string | null
): Promise<AssignedOwnerPreview | null> {
  const now = new Date();

  const activeOfficers = await db
    .select()
    .from(users)
    .where(and(eq(users.status, "active"), eq(users.role, "admissions_officer")));

  const eligible = sectionSlug
    ? activeOfficers.filter((u) => (u.sectionSlugs ?? []).includes(sectionSlug))
    : activeOfficers;

  const poolUsers = eligible.length > 0 ? eligible : activeOfficers;

  if (poolUsers.length === 0) {
    const [hoaFallback] = await db
      .select()
      .from(users)
      .where(and(eq(users.status, "active"), eq(users.role, "head_of_admissions")))
      .limit(1);
    if (hoaFallback) {
      return {
        userId: hoaFallback.id,
        name: hoaFallback.name,
        reason: "Head of Admissions (no active section officer)",
      };
    }
    const [adminFallback] = await db
      .select()
      .from(users)
      .where(and(eq(users.status, "active"), eq(users.role, "super_admin")))
      .limit(1);
    return adminFallback
      ? {
          userId: adminFallback.id,
          name: adminFallback.name,
          reason: "System owner (no active officers configured)",
        }
      : null;
  }

  const openCounts = await db
    .select({
      ownerId: applications.ownerId,
      count: sql<number>`count(*)::int`,
    })
    .from(applications)
    .where(notInArray(applications.stage, ["enrolled", "lost", "waitlisted", "closed_duplicate"]))
    .groupBy(applications.ownerId);

  const countMap = new Map(openCounts.map((r) => [r.ownerId, r.count]));

  const sorted = [...poolUsers].sort((a, b) => {
    const diff = (countMap.get(a.id) ?? 0) - (countMap.get(b.id) ?? 0);
    if (diff !== 0) return diff;
    return a.name.localeCompare(b.name);
  });

  const chosen = sorted[0];
  const secLabel = sectionName ? `the ${sectionName}` : "the section";

  if (chosen.outOfOfficeUntil && chosen.outOfOfficeUntil > now && chosen.coverUserId) {
    const [cover] = await db
      .select()
      .from(users)
      .where(and(eq(users.id, chosen.coverUserId), eq(users.status, "active")))
      .limit(1);
    if (cover) {
      return {
        userId: cover.id,
        name: cover.name,
        reason: `Covering for ${chosen.name} on ${secLabel} rota`,
      };
    }
  }

  return {
    userId: chosen.id,
    name: chosen.name,
    reason: `Next on ${secLabel} rota`,
  };
}

/**
 * Single server-side owner resolution function used by BOTH the "When you save" preview
 * and `createEnquiry` on save.
 *
 * - If attaching to an existing family whose owner is ACTIVE, keeps that owner (ASN-02).
 * - If that family's owner is DEACTIVATED (or missing), falls back to the next active
 *   officer on the section's rota, or Head of Admissions / Super Admin fallback.
 */
export async function resolveOwnerForEnquiry(params: {
  existingFamilyId?: string | null;
  gradeId?: string | null;
  sectionSlug?: string | null;
  sectionName?: string | null;
}): Promise<AssignedOwnerPreview | null> {
  let sectionSlug = params.sectionSlug ?? null;
  let sectionName = params.sectionName ?? null;

  if (!sectionSlug && params.gradeId) {
    const [gRow] = await db
      .select({
        slug: sections.slug,
        name: sections.name,
      })
      .from(grades)
      .innerJoin(sections, eq(grades.sectionId, sections.id))
      .where(eq(grades.id, params.gradeId))
      .limit(1);
    if (gRow) {
      sectionSlug = gRow.slug;
      sectionName = gRow.name;
    }
  }

  let inactivePrevOwnerName: string | null = null;

  if (params.existingFamilyId) {
    const [fam] = await db
      .select({
        ownerId: families.ownerId,
        ownerName: users.name,
        ownerStatus: users.status,
      })
      .from(families)
      .leftJoin(users, eq(families.ownerId, users.id))
      .where(and(eq(families.id, params.existingFamilyId), eq(families.status, "active")))
      .limit(1);

    if (fam?.ownerId && fam.ownerStatus === "active" && fam.ownerName) {
      return {
        userId: fam.ownerId,
        name: fam.ownerName,
        reason: "They already look after this family",
      };
    }

    if (fam?.ownerName && fam.ownerStatus !== "active") {
      inactivePrevOwnerName = fam.ownerName;
    }
  }

  const rota = await pickRotaOwnerForSection(sectionSlug, sectionName);
  if (!rota) return null;

  if (inactivePrevOwnerName) {
    return {
      ...rota,
      reason: `${inactivePrevOwnerName} is deactivated — ${rota.reason.charAt(0).toLowerCase()}${rota.reason.slice(1)}`,
      reassignedFromInactive: true,
    };
  }

  return rota;
}
