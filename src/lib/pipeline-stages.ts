export type ApplicationStage =
  | "new"
  | "contacted"
  | "qualified"
  | "application_started"
  | "application_complete"
  | "interview_or_assessment"
  | "offer_issued"
  | "accepted"
  | "enrolled"
  | "waitlisted"
  | "lost"
  | "closed_duplicate";

export type MainPipelineStage =
  | "new"
  | "contacted"
  | "qualified"
  | "application_started"
  | "application_complete"
  | "interview_or_assessment"
  | "offer_issued"
  | "accepted"
  | "enrolled";

export interface StageDefinition {
  key: MainPipelineStage;
  label: string;
  shortLabel: string;
}

export const PIPELINE_STAGES: readonly StageDefinition[] = [
  { key: "new", label: "New", shortLabel: "New" },
  { key: "contacted", label: "Contacted", shortLabel: "Contacted" },
  { key: "qualified", label: "Qualified", shortLabel: "Qualified" },
  { key: "application_started", label: "Application started", shortLabel: "App started" },
  { key: "application_complete", label: "Application complete", shortLabel: "App complete" },
  {
    key: "interview_or_assessment",
    label: "Interview or assessment",
    shortLabel: "Assessment",
  },
  { key: "offer_issued", label: "Offer issued", shortLabel: "Offer issued" },
  { key: "accepted", label: "Accepted", shortLabel: "Accepted" },
  { key: "enrolled", label: "Enrolled", shortLabel: "Enrolled" },
] as const;

export const MAIN_STAGE_KEYS: readonly MainPipelineStage[] = PIPELINE_STAGES.map((s) => s.key);

export function getStageIndex(stage: string): number {
  return MAIN_STAGE_KEYS.indexOf(stage as MainPipelineStage);
}

export function isMainPipelineStage(stage: string): stage is MainPipelineStage {
  return getStageIndex(stage) >= 0;
}

export function getNextStage(stage: string): MainPipelineStage | null {
  const idx = getStageIndex(stage);
  if (idx < 0 || idx >= MAIN_STAGE_KEYS.length - 1) return null;
  return MAIN_STAGE_KEYS[idx + 1];
}

export function getPrevStage(stage: string): MainPipelineStage | null {
  const idx = getStageIndex(stage);
  if (idx <= 0) return null;
  return MAIN_STAGE_KEYS[idx - 1];
}

export function canEnterWaitlistFrom(stage: string): boolean {
  const idx = getStageIndex(stage);
  // Qualified (2) through Accepted (7)
  return idx >= 2 && idx <= 7;
}

export function canEnterLostFrom(stage: string): boolean {
  const idx = getStageIndex(stage);
  return (idx >= 0 && idx <= 7) || stage === "waitlisted";
}

export function formatStageLabel(stage: string): string {
  const found = PIPELINE_STAGES.find((s) => s.key === stage);
  if (found) return found.label;
  switch (stage) {
    case "waitlisted":
      return "Waitlisted";
    case "lost":
      return "Lost";
    case "closed_duplicate":
      return "Closed as duplicate";
    default:
      return stage;
  }
}

export const ACCEPTANCE_METHODS = [
  "Signed offer letter",
  "Email confirmation",
  "In person at school",
  "Telephone confirmation",
] as const;
