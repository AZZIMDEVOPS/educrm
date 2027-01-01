/**
 * Shared client + server helpers for follow-up sequences and placeholder child names.
 */

const PLACEHOLDER_CHILD_NAMES = new Set([
  "child (to confirm)",
  "child (not named yet)",
]);

/**
 * Returns true if the child name is blank or one of PREMIUM EDUCATIONAL INSTITUTION CRM's placeholder names
 * ("Child (to confirm)", "Child (not named yet)"). Placeholders must NEVER be merged into emails.
 */
export function isPlaceholderChildName(name: string | null | undefined): boolean {
  const clean = (name ?? "").trim().toLowerCase();
  if (!clean) return true;
  return PLACEHOLDER_CHILD_NAMES.has(clean);
}

/**
 * Returns the trimmed child name if it is a real name, or "" if empty/placeholder
 * so {{child_name}} stays unresolved and blocks release until filled in.
 */
export function getRealChildName(name: string | null | undefined): string {
  if (isPlaceholderChildName(name)) return "";
  return (name ?? "").trim();
}

/**
 * Plain-English release error for unresolved merge fields.
 */
export function formatMissingMergeFieldsMessage(unresolved: string[]): string {
  const keys = new Set(
    unresolved.map((u) => u.replace(/^\{\{|\}\}$/g, "").trim())
  );
  const missingChild = keys.has("child_name");
  const missingGrade = keys.has("grade") || keys.has("grade_name");
  const otherFields = unresolved.filter((u) => {
    const k = u.replace(/^\{\{|\}\}$/g, "").trim();
    return k !== "child_name" && k !== "grade" && k !== "grade_name";
  });

  const sentences: string[] = [];
  if (missingChild && missingGrade) {
    sentences.push("Add the child's name and grade before releasing.");
  } else if (missingChild) {
    sentences.push("Add the child's name before releasing.");
  } else if (missingGrade) {
    sentences.push("Add the child's grade before releasing.");
  }
  if (otherFields.length > 0) {
    sentences.push(
      `Fill in missing fields before releasing: ${otherFields.join(", ")}.`
    );
  }
  return sentences.join(" ") || `Fill in missing fields before releasing: ${unresolved.join(", ")}.`;
}

/**
 * Exact shared list of valid stages for follow-up sequences (matching the Pipeline stage names).
 */
export const SEQUENCE_STAGE_OPTIONS: ReadonlyArray<{
  value: string;
  label: string;
}> = [
  { value: "new", label: "New" },
  { value: "contacted", label: "Contacted" },
  { value: "qualified", label: "Qualified" },
  { value: "application_started", label: "Application started" },
  { value: "application_complete", label: "Application complete" },
  { value: "interview_or_assessment", label: "Interview or assessment" },
  { value: "offer_issued", label: "Offer issued" },
  { value: "accepted", label: "Accepted" },
  { value: "waitlisted", label: "Waitlisted" },
];

export const ALLOWED_SEQUENCE_STAGE_SET = new Set<string>(
  SEQUENCE_STAGE_OPTIONS.map((s) => s.value)
);
