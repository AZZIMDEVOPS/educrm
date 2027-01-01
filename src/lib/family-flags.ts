/** Family flags (FAM-07), shared by the screens and the server. */
export type FamilyFlagKey = "siblingAtMec" | "returningFamily" | "staffChild" | "alumniParent";

export interface FamilyFlags {
  siblingAtMec?: boolean;
  /** Who the brother or sister is, for example "Amani, Grade 4". */
  siblingDetail?: string;
  returningFamily?: boolean;
  staffChild?: boolean;
  alumniParent?: boolean;
  /** Who studied here and when, for example "Mother, class of 2004". */
  alumniDetail?: string;
}

export const FAMILY_FLAGS: Array<{
  key: FamilyFlagKey;
  label: string;
  hint: string;
  detail?: { key: "siblingDetail" | "alumniDetail"; label: string; placeholder: string };
}> = [
  {
    key: "siblingAtMec",
    label: "Sibling at MEC",
    hint: "A brother or sister is a learner here now.",
    detail: { key: "siblingDetail", label: "Which child", placeholder: "e.g. Amani, Grade 4" },
  },
  {
    key: "alumniParent",
    label: "Alumni parent",
    hint: "A parent or guardian studied here.",
    detail: {
      key: "alumniDetail",
      label: "Who, and which year",
      placeholder: "e.g. Mother, class of 2004",
    },
  },
  { key: "staffChild", label: "Staff child", hint: "A parent or guardian works at the school." },
  { key: "returningFamily", label: "Returning family", hint: "They enquired before." },
];

export const FLAG_DETAIL_MAX = 80;
export const FAMILY_TAG_MAX_LENGTH = 30;
export const FAMILY_TAGS_MAX = 10;

export function isFamilyFlagKey(value: string): value is FamilyFlagKey {
  return FAMILY_FLAGS.some((f) => f.key === value);
}

export function flagLabels(flags: FamilyFlags | null | undefined): string[] {
  return FAMILY_FLAGS.filter((f) => flags?.[f.key]).map((f) => f.label);
}

type FlagsAndTags = { flags: FamilyFlags; tags: string[] };

function hasTag(tags: string[], tag: string): boolean {
  return tags.some((t) => t.toLowerCase() === tag.toLowerCase());
}

/** What the surviving family gains when another family is merged into it. */
export function carryOverFlags(from: FlagsAndTags, into: FlagsAndTags) {
  const addedFlags: FamilyFlags = {};
  for (const f of FAMILY_FLAGS) {
    if (!from.flags[f.key]) continue;
    if (!into.flags[f.key]) addedFlags[f.key] = true;
    const detail = f.detail && from.flags[f.detail.key];
    if (f.detail && detail && !into.flags[f.detail.key]) addedFlags[f.detail.key] = detail;
  }
  return { addedFlags, addedTags: from.tags.filter((t) => !hasTag(into.tags, t)) };
}

/** Takes off what a merge added, leaving a detail that someone has since rewritten. */
export function removeCarriedFlags(
  now: FlagsAndTags,
  addedFlags: FamilyFlags,
  addedTags: string[]
): FlagsAndTags {
  const flags = { ...now.flags };
  for (const f of FAMILY_FLAGS) {
    if (addedFlags[f.key]) delete flags[f.key];
    if (f.detail && addedFlags[f.detail.key] === flags[f.detail.key]) delete flags[f.detail.key];
    if (f.detail && !flags[f.key]) delete flags[f.detail.key];
  }
  return { flags, tags: now.tags.filter((t) => !hasTag(addedTags, t)) };
}
