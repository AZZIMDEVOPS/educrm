import { and, asc, desc, eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import { db } from "@/db";
import {
  applications,
  capacities,
  children,
  families,
  grades,
  guardians,
  intakes,
  sections,
} from "@/db/schema";
import type { SessionUser } from "@/server/auth/session";
import { hasCapability, type UserRole } from "@/server/auth/rbac";
import { ForbiddenError } from "./family-service";

const ENROLMENT_VIEW_ROLES: ReadonlySet<UserRole> = new Set([
  "super_admin",
  "head_of_admissions",
  "admissions_officer",
  "leadership",
  "marketing",
]);

export function canViewOverallEnrolment(role: UserRole): boolean {
  return ENROLMENT_VIEW_ROLES.has(role);
}

export type EnrolmentTimingKind = "standard" | "mid_term" | "odd_day_unassigned";

export interface EnrolmentGradeRow {
  gradeId: string;
  gradeName: string;
  sectionId: string;
  sectionSlug: string;
  sectionName: string;
  term1: number;
  term2: number;
  term3: number;
  midTermOdd: number;
  total: number;
  capacity: number;
}

export interface EnrolmentSectionGroup {
  sectionId: string;
  sectionSlug: string;
  sectionName: string;
  term1: number;
  term2: number;
  term3: number;
  midTermOdd: number;
  total: number;
  capacity: number;
  grades: EnrolmentGradeRow[];
}

export interface EnrolmentIntakeSummary {
  intakeId: string;
  name: string;
  curriculum: string;
  year: number | null;
  term: number | null;
  startsOn: string | null;
  standardCount: number;
  midTermCount: number;
  total: number;
}

export interface EnrolmentMonthBucket {
  monthKey: string; // YYYY-MM
  monthLabel: string;
  standardCount: number;
  midTermOddCount: number;
  total: number;
}

export interface EnrolledLearnerRow {
  applicationId: string;
  familyId: string;
  reference: string;
  admissionNumber: string | null;
  childName: string;
  guardianName: string;
  sectionName: string;
  gradeName: string;
  intakeName: string;
  termNumber: number | null;
  enrolledAt: string;
  timing: EnrolmentTimingKind;
  timingLabel: string;
}

export interface OverallEnrolmentData {
  selectedYear: string;
  selectedIntakeFilter: string;
  selectedSectionSlug: string;
  availableYears: number[];
  availableIntakes: Array<{ id: string; name: string; curriculum: string; year: number; term: number }>;
  availableSections: Array<{ id: string; slug: string; name: string }>;
  canSeeLearners: boolean;
  summary: {
    totalEnrolled: number;
    term1: number;
    term2: number;
    term3: number;
    midTermAndOddDays: number;
    totalCapacity: number;
  };
  sections: EnrolmentSectionGroup[];
  byIntake: EnrolmentIntakeSummary[];
  byMonth: EnrolmentMonthBucket[];
  learners: EnrolledLearnerRow[];
}

const MID_TERM_GRACE_DAYS = 14;

function classifyTiming(
  enrolledAt: Date,
  intakeId: string | null,
  intakeStartsOn: string | null
): { timing: EnrolmentTimingKind; label: string; isMidTermOrOdd: boolean } {
  if (!intakeId) {
    return {
      timing: "odd_day_unassigned",
      label: "Odd-day / Unscheduled",
      isMidTermOrOdd: true,
    };
  }
  if (intakeStartsOn) {
    const startMs = new Date(`${intakeStartsOn}T00:00:00Z`).getTime();
    if (Number.isFinite(startMs)) {
      const diffDays = (enrolledAt.getTime() - startMs) / (1000 * 60 * 60 * 24);
      if (diffDays > MID_TERM_GRACE_DAYS) {
        return {
          timing: "mid_term",
          label: `Mid-term (+${Math.round(diffDays)}d)`,
          isMidTermOrOdd: true,
        };
      }
    }
  }
  return {
    timing: "standard",
    label: "Standard intake",
    isMidTermOrOdd: false,
  };
}

function monthInfo(d: Date): { key: string; label: string } {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const label = d.toLocaleDateString("en-KE", {
    month: "short",
    year: "numeric",
    timeZone: "Africa/Nairobi",
  });
  return { key: `${y}-${m}`, label };
}

export async function getOverallEnrolmentData(
  user: SessionUser,
  filters?: {
    year?: string;
    intake?: string; // "all" | "term_1" | "term_2" | "term_3" | "mid_term_odd" | <intakeUuid>
    section?: string; // "all" | sectionSlug
  }
): Promise<OverallEnrolmentData> {
  if (!canViewOverallEnrolment(user.role)) {
    throw new ForbiddenError("You do not have access to Overall School Enrolment.");
  }

  const selectedYear = filters?.year && filters.year !== "all" ? filters.year : "all";
  const selectedIntakeFilter = filters?.intake && filters.intake !== "all" ? filters.intake : "all";
  const selectedSectionSlug = filters?.section && filters.section !== "all" ? filters.section : "all";

  const canSeeLearners =
    hasCapability(user.role, "family.view_all") ||
    hasCapability(user.role, "family.view_assigned");

  const [sectionRows, gradeRows, intakeRows, capRows, enrolledRows] = await Promise.all([
    db
      .select({
        id: sections.id,
        slug: sections.slug,
        name: sections.name,
        sortOrder: sections.sortOrder,
      })
      .from(sections)
      .where(eq(sections.isActive, true))
      .orderBy(asc(sections.sortOrder)),
    db
      .select({
        id: grades.id,
        sectionId: grades.sectionId,
        name: grades.name,
        sortOrder: grades.sortOrder,
      })
      .from(grades)
      .where(eq(grades.isActive, true))
      .orderBy(asc(grades.sortOrder)),
    db
      .select({
        id: intakes.id,
        name: intakes.name,
        curriculum: intakes.curriculum,
        year: intakes.year,
        term: intakes.term,
        startsOn: intakes.startsOn,
      })
      .from(intakes)
      .orderBy(asc(intakes.curriculum), asc(intakes.year), asc(intakes.term)),
    db
      .select({
        intakeId: capacities.intakeId,
        gradeId: capacities.gradeId,
        places: capacities.places,
      })
      .from(capacities),
    db
      .select({
        applicationId: applications.id,
        familyId: families.id,
        reference: applications.reference,
        admissionNumber: applications.admissionNumber,
        childName: children.name,
        familyDisplayName: families.displayName,
        guardianName: guardians.name,
        sectionId: applications.sectionId,
        gradeId: applications.gradeId,
        intakeId: applications.intakeId,
        acceptedAt: applications.acceptedAt,
        closedAt: applications.closedAt,
        updatedAt: applications.updatedAt,
      })
      .from(applications)
      .innerJoin(families, eq(applications.familyId, families.id))
      .innerJoin(children, eq(applications.childId, children.id))
      .leftJoin(guardians, eq(families.primaryGuardianId, guardians.id))
      .where(
        and(eq(applications.stage, "enrolled"), eq(applications.isPartFinished, false))
      )
      .orderBy(desc(applications.updatedAt)),
  ]);

  const intakeMap = new Map(intakeRows.map((i) => [i.id, i]));
  const sectionMap = new Map(sectionRows.map((s) => [s.id, s]));
  const gradeMap = new Map(gradeRows.map((g) => [g.id, g]));

  const yearSet = new Set<number>(intakeRows.map((i) => i.year));
  for (const i of intakeRows) {
    if (i.startsOn) {
      const startYr = Number(i.startsOn.slice(0, 4));
      if (Number.isFinite(startYr)) yearSet.add(startYr);
    }
  }

  function intakeMatchesYear(
    intake: { year: number; curriculum: string; startsOn: string | null } | null,
    fallbackYear: number,
    yr: string
  ): boolean {
    if (yr === "all") return true;
    if (!intake) return String(fallbackYear) === yr;
    if (String(intake.year) === yr) return true;
    if (intake.curriculum === "cambridge" && intake.startsOn?.startsWith(yr)) return true;
    return false;
  }

  const enriched = enrolledRows.map((row) => {
    const intake = row.intakeId ? intakeMap.get(row.intakeId) ?? null : null;
    const sec = row.sectionId ? sectionMap.get(row.sectionId) ?? null : null;
    const grd = row.gradeId ? gradeMap.get(row.gradeId) ?? null : null;
    const enrolledDate = row.closedAt ?? row.acceptedAt ?? row.updatedAt;
    const year = intake?.year ?? enrolledDate.getUTCFullYear();
    yearSet.add(year);

    const timing = classifyTiming(
      enrolledDate,
      row.intakeId,
      intake?.startsOn ?? null
    );

    return {
      ...row,
      enrolledDate,
      year,
      intake,
      section: sec,
      grade: grd,
      timing: timing.timing,
      timingLabel: timing.label,
      isMidTermOrOdd: timing.isMidTermOrOdd,
    };
  });

  // Apply active filters
  const filtered = enriched.filter((r) => {
    if (!intakeMatchesYear(r.intake, r.year, selectedYear)) return false;
    if (selectedSectionSlug !== "all" && r.section?.slug !== selectedSectionSlug) return false;
    if (selectedIntakeFilter === "term_1" && r.intake?.term !== 1) return false;
    if (selectedIntakeFilter === "term_2" && r.intake?.term !== 2) return false;
    if (selectedIntakeFilter === "term_3" && r.intake?.term !== 3) return false;
    if (selectedIntakeFilter === "mid_term_odd" && !r.isMidTermOrOdd) return false;
    if (
      selectedIntakeFilter !== "all" &&
      !["term_1", "term_2", "term_3", "mid_term_odd"].includes(selectedIntakeFilter) &&
      r.intakeId !== selectedIntakeFilter
    ) {
      return false;
    }
    return true;
  });

  // Capacity per grade matching selected year / intake filter
  const matchingIntakeIds = new Set(
    intakeRows
      .filter((i) => {
        if (!intakeMatchesYear(i, i.year, selectedYear)) return false;
        if (selectedIntakeFilter === "term_1" && i.term !== 1) return false;
        if (selectedIntakeFilter === "term_2" && i.term !== 2) return false;
        if (selectedIntakeFilter === "term_3" && i.term !== 3) return false;
        if (selectedIntakeFilter === "mid_term_odd") return false;
        if (
          selectedIntakeFilter !== "all" &&
          !["term_1", "term_2", "term_3", "mid_term_odd"].includes(selectedIntakeFilter) &&
          i.id !== selectedIntakeFilter
        ) {
          return false;
        }
        return true;
      })
      .map((i) => i.id)
  );

  const capByGrade = new Map<string, number>();
  for (const c of capRows) {
    if (matchingIntakeIds.has(c.intakeId)) {
      capByGrade.set(c.gradeId, (capByGrade.get(c.gradeId) ?? 0) + c.places);
    }
  }

  // Build section & grade breakdown
  const gradeBucket = new Map<
    string,
    { term1: number; term2: number; term3: number; midTermOdd: number; total: number }
  >();
  for (const r of filtered) {
    if (!r.gradeId) continue;
    const cur = gradeBucket.get(r.gradeId) ?? {
      term1: 0,
      term2: 0,
      term3: 0,
      midTermOdd: 0,
      total: 0,
    };
    cur.total += 1;
    if (r.isMidTermOrOdd) {
      cur.midTermOdd += 1;
    }
    if (r.intake?.term === 1) cur.term1 += 1;
    else if (r.intake?.term === 2) cur.term2 += 1;
    else if (r.intake?.term === 3) cur.term3 += 1;
    gradeBucket.set(r.gradeId, cur);
  }

  const sectionGroups: EnrolmentSectionGroup[] = sectionRows
    .filter((s) => selectedSectionSlug === "all" || s.slug === selectedSectionSlug)
    .map((sec) => {
      const secGrades: EnrolmentGradeRow[] = gradeRows
        .filter((g) => g.sectionId === sec.id)
        .map((g) => {
          const b = gradeBucket.get(g.id) ?? {
            term1: 0,
            term2: 0,
            term3: 0,
            midTermOdd: 0,
            total: 0,
          };
          return {
            gradeId: g.id,
            gradeName: g.name,
            sectionId: sec.id,
            sectionSlug: sec.slug,
            sectionName: sec.name,
            ...b,
            capacity: capByGrade.get(g.id) ?? 0,
          };
        });

      return {
        sectionId: sec.id,
        sectionSlug: sec.slug,
        sectionName: sec.name,
        term1: secGrades.reduce((a, g) => a + g.term1, 0),
        term2: secGrades.reduce((a, g) => a + g.term2, 0),
        term3: secGrades.reduce((a, g) => a + g.term3, 0),
        midTermOdd: secGrades.reduce((a, g) => a + g.midTermOdd, 0),
        total: secGrades.reduce((a, g) => a + g.total, 0),
        capacity: secGrades.reduce((a, g) => a + g.capacity, 0),
        grades: secGrades,
      };
    });

  // Build by-intake breakdown (always lists every Term 1, 2, 3 CBC & Cambridge intake + Mid-term/Odd-day row)
  const intakeSummaryMap = new Map<string, EnrolmentIntakeSummary>();
  for (const i of intakeRows) {
    if (!intakeMatchesYear(i, i.year, selectedYear)) continue;
    intakeSummaryMap.set(i.id, {
      intakeId: i.id,
      name: i.name,
      curriculum: i.curriculum,
      year: i.year,
      term: i.term,
      startsOn: i.startsOn,
      standardCount: 0,
      midTermCount: 0,
      total: 0,
    });
  }
  const unassignedSummary: EnrolmentIntakeSummary = {
    intakeId: "unassigned",
    name: "Mid-Term / Odd-Day (No standard intake)",
    curriculum: "other",
    year: null,
    term: null,
    startsOn: null,
    standardCount: 0,
    midTermCount: 0,
    total: 0,
  };

  for (const r of filtered) {
    if (r.intakeId && intakeSummaryMap.has(r.intakeId)) {
      const s = intakeSummaryMap.get(r.intakeId)!;
      s.total += 1;
      if (r.isMidTermOrOdd) s.midTermCount += 1;
      else s.standardCount += 1;
    } else {
      unassignedSummary.total += 1;
      unassignedSummary.midTermCount += 1;
    }
  }

  const byIntake: EnrolmentIntakeSummary[] = [
    ...Array.from(intakeSummaryMap.values()),
    unassignedSummary,
  ];

  // Build month-by-month enrolment timeline
  const monthMap = new Map<string, EnrolmentMonthBucket>();
  for (const r of filtered) {
    const info = monthInfo(r.enrolledDate);
    const cur = monthMap.get(info.key) ?? {
      monthKey: info.key,
      monthLabel: info.label,
      standardCount: 0,
      midTermOddCount: 0,
      total: 0,
    };
    cur.total += 1;
    if (r.isMidTermOrOdd) cur.midTermOddCount += 1;
    else cur.standardCount += 1;
    monthMap.set(info.key, cur);
  }
  const byMonth = Array.from(monthMap.values()).sort((a, b) =>
    a.monthKey.localeCompare(b.monthKey)
  );

  // Summary KPIs
  const summary = {
    totalEnrolled: filtered.length,
    term1: filtered.filter((r) => r.intake?.term === 1).length,
    term2: filtered.filter((r) => r.intake?.term === 2).length,
    term3: filtered.filter((r) => r.intake?.term === 3).length,
    midTermAndOddDays: filtered.filter((r) => r.isMidTermOrOdd).length,
    totalCapacity: sectionGroups.reduce((a, s) => a + s.capacity, 0),
  };

  const learners: EnrolledLearnerRow[] = canSeeLearners
    ? filtered.map((r) => ({
        applicationId: r.applicationId,
        familyId: r.familyId,
        reference: r.reference,
        admissionNumber: r.admissionNumber,
        childName: r.childName,
        guardianName: r.guardianName ?? r.familyDisplayName,
        sectionName: r.section?.name ?? "Unassigned",
        gradeName: r.grade?.name ?? "Unassigned",
        intakeName: r.intake?.name ?? "Mid-Term / Odd-Day",
        termNumber: r.intake?.term ?? null,
        enrolledAt: r.enrolledDate.toISOString(),
        timing: r.timing,
        timingLabel: r.timingLabel,
      }))
    : [];

  return {
    selectedYear,
    selectedIntakeFilter,
    selectedSectionSlug,
    availableYears: Array.from(yearSet).sort((a, b) => b - a),
    availableIntakes: intakeRows.map(({ id, name, curriculum, year, term }) => ({
      id,
      name,
      curriculum,
      year,
      term,
    })),
    availableSections: sectionRows.map(({ id, slug, name }) => ({ id, slug, name })),
    canSeeLearners,
    summary,
    sections: sectionGroups,
    byIntake,
    byMonth,
    learners,
  };
}

export async function buildEnrolmentWorkbook(data: OverallEnrolmentData): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "PREMIUM EDUCATIONAL INSTITUTION CRM";
  wb.created = new Date();

  const ws = wb.addWorksheet("School Enrolment");
  ws.mergeCells("A1:H1");
  const t = ws.getCell("A1");
  t.value = `MOI EDUCATIONAL CENTRE — OVERALL SCHOOL ENROLMENT (${data.selectedYear === "all" ? "ALL YEARS" : data.selectedYear})`;
  t.font = { name: "Poppins", size: 13, bold: true, color: { argb: "FFFFFFFF" } };
  t.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2457C5" } };
  t.alignment = { vertical: "middle", horizontal: "center" };
  ws.getRow(1).height = 28;

  const headers = [
    "SECTION",
    "GRADE",
    "TERM 1",
    "TERM 2",
    "TERM 3",
    "MID-TERM / ODD DAYS",
    "TOTAL ENROLLED",
    "CAPACITY",
  ];
  const hRow = ws.getRow(3);
  hRow.height = 24;
  headers.forEach((h, i) => {
    const c = hRow.getCell(i + 1);
    c.value = h;
    c.font = { name: "Poppins", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2457C5" } };
    c.alignment = { vertical: "middle", horizontal: i < 2 ? "left" : "center" };
  });

  let rowIdx = 4;
  for (const sec of data.sections) {
    for (const g of sec.grades) {
      const r = ws.getRow(rowIdx++);
      r.getCell(1).value = sec.sectionName;
      r.getCell(2).value = g.gradeName;
      r.getCell(3).value = g.term1;
      r.getCell(4).value = g.term2;
      r.getCell(5).value = g.term3;
      r.getCell(6).value = g.midTermOdd;
      r.getCell(7).value = g.total;
      r.getCell(8).value = g.capacity;
    }
  }

  const grand = ws.getRow(rowIdx);
  grand.getCell(1).value = "OVERALL TOTAL";
  grand.getCell(3).value = data.summary.term1;
  grand.getCell(4).value = data.summary.term2;
  grand.getCell(5).value = data.summary.term3;
  grand.getCell(6).value = data.summary.midTermAndOddDays;
  grand.getCell(7).value = data.summary.totalEnrolled;
  grand.getCell(8).value = data.summary.totalCapacity;
  for (let i = 1; i <= 8; i++) {
    const c = grand.getCell(i);
    c.font = { name: "Poppins", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2457C5" } };
  }

  ws.columns.forEach((col, i) => {
    col.width = i < 2 ? 18 : 16;
  });

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}
