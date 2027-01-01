/** Shared by the import page and the server. */
export const PARENT_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const PARENT_IMPORT_MAX_ROWS = 5000;

/** Column positions, counted from 0. */
export interface ParentColumns {
  name: number | null;
  phone: number | null;
  email: number | null;
  /** A second parent in the same row, for files with father and mother side by side. */
  name2: number | null;
  phone2: number | null;
  email2: number | null;
}

export interface ParentImportPreview {
  headings: string[];
  columns: ParentColumns;
  newParents: number;
  /** Matched by phone, with a name that agrees. */
  alreadyInMecOne: number;
  /** Headings that look like another parent's details but are not used. */
  unusedColumns: string[];
  /** Phone numbers PREMIUM EDUCATIONAL INSTITUTION CRM has under a different name. These are never imported. */
  nameDiffers: Array<{ row: number; name: string; recordName: string; familyId: string }>;
  nameDiffersCount: number;
  /** First few rows that will be added, so the chosen columns can be checked by eye. */
  sample: Array<{ row: number; name: string; phone: string; email: string | null }>;
  problemCount: number;
  problems: Array<{ row: number; name: string; reason: string }>;
}

export interface ParentImportResult {
  added: number;
  codesGivenToExisting: number;
  skipped: number;
}

export interface ReferralCodeRow {
  guardianId: string;
  familyId: string;
  name: string;
  phone: string | null;
  email: string | null;
  code: string;
  link: string;
  referredFamilies: number;
  /** Why this parent must not be emailed their code, if there is a reason. */
  emailProblem: "stopped" | "bounced" | null;
  /** True while this parent exists only for their code, with no enquiry of their own. */
  canRemove: boolean;
}

export const EMAIL_PROBLEM_LABELS = {
  stopped: "Asked to stop emails",
  bounced: "Emails do not arrive",
} as const;
