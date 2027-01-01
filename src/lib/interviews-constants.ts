/** Client-safe constants and types for the Daily / Weekly / Monthly / Termly Admissions Interviews Sheet. */

export const INTERVIEW_SECTIONS = [
  "PRESCHOOL",
  "LOWER PRIMARY",
  "UPPER PRIMARY",
  "JUNIOR SCHOOL",
  "SENIOR SCHOOL",
  "CAMBRIDGE INTERNATIONAL",
] as const;
export type InterviewSection = (typeof INTERVIEW_SECTIONS)[number];

export const INTERVIEW_GRADE_CATALOG: ReadonlyArray<{
  section: InterviewSection;
  grade: string;
}> = [
  { section: "PRESCHOOL", grade: "RECEPTION" },
  { section: "PRESCHOOL", grade: "PP1" },
  { section: "PRESCHOOL", grade: "PP2" },
  { section: "LOWER PRIMARY", grade: "GRADE 1" },
  { section: "LOWER PRIMARY", grade: "GRADE 2" },
  { section: "LOWER PRIMARY", grade: "GRADE 3" },
  { section: "UPPER PRIMARY", grade: "GRADE 4" },
  { section: "UPPER PRIMARY", grade: "GRADE 5" },
  { section: "UPPER PRIMARY", grade: "GRADE 6" },
  { section: "JUNIOR SCHOOL", grade: "GRADE 7" },
  { section: "JUNIOR SCHOOL", grade: "GRADE 8" },
  { section: "JUNIOR SCHOOL", grade: "GRADE 9" },
  { section: "SENIOR SCHOOL", grade: "GRADE 10" },
  { section: "SENIOR SCHOOL", grade: "GRADE 11" },
  { section: "SENIOR SCHOOL", grade: "GRADE 12" },
  { section: "CAMBRIDGE INTERNATIONAL", grade: "CAMBRIDGE YEAR 1" },
  { section: "CAMBRIDGE INTERNATIONAL", grade: "CAMBRIDGE YEAR 2" },
  { section: "CAMBRIDGE INTERNATIONAL", grade: "CAMBRIDGE YEAR 3" },
  { section: "CAMBRIDGE INTERNATIONAL", grade: "CAMBRIDGE YEAR 4" },
  { section: "CAMBRIDGE INTERNATIONAL", grade: "CAMBRIDGE YEAR 5" },
  { section: "CAMBRIDGE INTERNATIONAL", grade: "CAMBRIDGE YEAR 6" },
];

export const INTERVIEW_OUTCOMES = [
  "Completed",
  "Recommended",
  "Pending Review",
  "Follow-up Needed",
] as const;
export type InterviewOutcome = (typeof INTERVIEW_OUTCOMES)[number];

export function deriveTermLabelForInterview(dateStr: string, section: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  const year = match ? Number(match[1]) : new Date().getFullYear();
  const month = match ? Number(match[2]) : new Date().getMonth() + 1;
  const isCambridge = section.toUpperCase().includes("CAMBRIDGE");

  if (isCambridge) {
    if (month >= 9) return `Cambridge Term 1, ${year}-${year + 1}`;
    const startYear = year - 1;
    const term = month <= 4 ? 2 : 3;
    return `Cambridge Term ${term}, ${startYear}-${year}`;
  }

  const term = month <= 4 ? 1 : month <= 8 ? 2 : 3;
  return `CBC Term ${term}, ${year}`;
}

export interface InterviewEntryView {
  id: string;
  interviewDate: string; // YYYY-MM-DD
  learnerName: string;
  parentName: string;
  parentPhone: string | null;
  section: string;
  grade: string;
  termLabel: string;
  outcome: InterviewOutcome;
  remarks: string;
  recordedByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface InterviewRollupBucket {
  key: string;
  label: string;
  sublabel?: string;
  total: number;
  bySection: Record<string, number>;
  byOutcome: Record<string, number>;
}

export interface InterviewsSheetData {
  canEdit: boolean;
  lastUpdatedAt: string | null;
  lastUpdatedByName: string | null;
  summary: {
    todayCount: number;
    thisWeekCount: number;
    thisMonthCount: number;
    thisTermCount: number;
    allTimeCount: number;
    currentCbcTerm: string;
    currentCambridgeTerm: string;
  };
  entries: InterviewEntryView[];
  daily: InterviewRollupBucket[];
  weekly: InterviewRollupBucket[];
  monthly: InterviewRollupBucket[];
  termly: InterviewRollupBucket[];
}
