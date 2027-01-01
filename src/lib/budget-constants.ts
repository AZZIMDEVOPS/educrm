export type BudgetDepartment =
  | "Admissions & Enrolment"
  | "Communications & Marketing"
  | "ICT & Infrastructure"
  | "Human Resources & Training"
  | "Cambridge Programme (2026-2027)"
  | "Operations & Facilities";

export type BudgetTermLabel =
  | "CBC Term 1, 2027"
  | "CBC Term 2, 2027"
  | "CBC Term 3, 2027"
  | "Cambridge Term 2, 2026-2027"
  | "Cambridge Term 3, 2026-2027"
  | "Annual 2027";

export type BudgetItemStatus = "Draft" | "Pending Review" | "Approved" | "Returned";

export interface BudgetLineItem {
  id: string;
  department: BudgetDepartment;
  termLabel: BudgetTermLabel;
  category: string;
  description: string;
  allocatedKes: number;
  spentKes: number;
  status: BudgetItemStatus;
  notes: string;
  updatedAt: string;
  updatedByName: string;
}

export interface BudgetWorkspaceData {
  fiscalYear: string;
  currency: "KES";
  items: BudgetLineItem[];
  updatedAt: string;
}

export interface BudgetPermissions {
  canView: boolean;
  canCreate: boolean;
  canApprove: boolean;
  allowedDepartments: BudgetDepartment[];
}

export const ALL_DEPARTMENTS: readonly BudgetDepartment[] = [
  "Admissions & Enrolment",
  "Communications & Marketing",
  "ICT & Infrastructure",
  "Human Resources & Training",
  "Cambridge Programme (2026-2027)",
  "Operations & Facilities",
];

export const ALL_BUDGET_TERMS: readonly BudgetTermLabel[] = [
  "CBC Term 1, 2027",
  "Cambridge Term 2, 2026-2027",
  "CBC Term 2, 2027",
  "Cambridge Term 3, 2026-2027",
  "CBC Term 3, 2027",
  "Annual 2027",
];
