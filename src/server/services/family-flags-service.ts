import { eq } from "drizzle-orm";
import { db } from "@/db";
import { activities, families } from "@/db/schema";
import {
  FAMILY_FLAGS,
  FAMILY_TAG_MAX_LENGTH,
  FAMILY_TAGS_MAX,
  FLAG_DETAIL_MAX,
  type FamilyFlagKey,
  type FamilyFlags,
  flagLabels,
} from "@/lib/family-flags";
import { formatDateNairobi } from "@/lib/format";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import { evaluateFamilyAccess, ForbiddenError } from "./family-service";
import { CURRENT_PARENT_TAG } from "./referral-service";

/** A message that is safe and useful to show to the person saving. */
export class FamilyFlagsError extends Error {}

const tidy = (s: string) => s.replace(/\s+/g, " ").trim();

/** Keeps only known flags that are on, and a detail only beside its own flag. */
function cleanFlags(input: FamilyFlags): FamilyFlags {
  const flags: FamilyFlags = {};
  for (const f of FAMILY_FLAGS) {
    if (!input[f.key]) continue;
    flags[f.key] = true;
    const detail = f.detail && tidy(input[f.detail.key] ?? "").slice(0, FLAG_DETAIL_MAX);
    if (f.detail && detail) flags[f.detail.key] = detail;
  }
  return flags;
}

/** The import tag is set by PREMIUM EDUCATIONAL INSTITUTION CRM and decides where a family is listed, so nobody types or removes it. */
function cleanTags(input: string[], current: string[]): string[] {
  const isSystemTag = (t: string) => t.toLowerCase() === CURRENT_PARENT_TAG.toLowerCase();
  const tags = current.filter(isSystemTag);
  let custom = 0;
  for (const raw of input) {
    const tag = tidy(raw);
    if (!tag || isSystemTag(tag)) continue;
    if (tag.length > FAMILY_TAG_MAX_LENGTH) {
      throw new FamilyFlagsError(`Keep each tag to ${FAMILY_TAG_MAX_LENGTH} letters or fewer.`);
    }
    if (tags.some((t) => t.toLowerCase() === tag.toLowerCase())) continue;
    if (++custom > FAMILY_TAGS_MAX) {
      throw new FamilyFlagsError(`A family can have up to ${FAMILY_TAGS_MAX} tags.`);
    }
    tags.push(tag);
  }
  return tags;
}

export async function updateFamilyFlags(
  params: { familyId: string; flags: FamilyFlags; tags: string[] },
  actor: SessionUser
): Promise<{ flags: FamilyFlags; tags: string[] }> {
  const { family, permissions } = await evaluateFamilyAccess(params.familyId, actor);
  if (!permissions.canEdit) {
    throw new ForbiddenError("You cannot change the flags on this family.");
  }

  const before = { flags: cleanFlags(family.flags), tags: family.tags };
  const after = { flags: cleanFlags(params.flags), tags: cleanTags(params.tags, family.tags) };
  if (JSON.stringify(before) === JSON.stringify(after)) return after;

  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.update(families).set({ ...after, updatedAt: now }).where(eq(families.id, family.id));
    await tx.insert(activities).values({
      familyId: family.id,
      type: "system",
      direction: "internal",
      summary: "Family flags and tags changed",
      body: `Now: ${[...flagLabels(after.flags), ...after.tags].join(", ") || "none"}`,
      createdBy: actor.id,
      createdAt: now,
    });
  });
  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "family.flags_update",
    entityType: "family",
    entityId: family.id,
    beforeJson: before,
    afterJson: after,
  });
  return after;
}

export interface FlagSuggestion {
  key: FamilyFlagKey;
  reason: string;
}

/** Flags that PREMIUM EDUCATIONAL INSTITUTION CRM's own records point to. A person decides whether to add them. */
export function suggestFamilyFlags(
  family: { flags: FamilyFlags; tags: string[] },
  apps: Array<{
    childId: string;
    childName: string;
    reference: string;
    stage: string;
    createdAt: Date;
    closedAt: Date | null;
  }>
): FlagSuggestion[] {
  const suggestions: FlagSuggestion[] = [];
  const real = apps.filter((a) => a.stage !== "closed_duplicate");

  if (!family.flags.siblingAtMec) {
    const enrolled = real.find(
      (a) => a.stage === "enrolled" && real.some((b) => b.childId !== a.childId)
    );
    if (enrolled) {
      suggestions.push({
        key: "siblingAtMec",
        reason: `${enrolled.childName} is enrolled (${enrolled.reference}).`,
      });
    } else if (family.tags.includes(CURRENT_PARENT_TAG)) {
      suggestions.push({
        key: "siblingAtMec",
        reason: "They were imported from the list of current parents.",
      });
    }
  }

  if (!family.flags.returningFamily) {
    const earlier = real.find(
      (a) => a.stage === "lost" && a.closedAt && real.some((b) => b.createdAt > a.closedAt!)
    );
    if (earlier) {
      suggestions.push({
        key: "returningFamily",
        reason: `An earlier enquiry (${earlier.reference}) closed on ${formatDateNairobi(earlier.closedAt!)}.`,
      });
    }
  }
  return suggestions;
}
