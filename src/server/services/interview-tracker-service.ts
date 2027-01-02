import { eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import { db } from "@/db";
import { systemSettings } from "@/db/schema";
import type { SessionUser } from "@/server/auth/session";
import type { UserRole } from "@/server/auth/rbac";
import { ForbiddenError } from "./family-service";

const TRACKER_KEY = "interview_tracker_v1";

export interface InterviewPeriod {
  id: string;
  label: string;
}

export interface InterviewGradeRow {
  id: string;
  section: string;
  grade: string;
  /** periodId -> count of learners interviewed */
  counts: Record<string, number>;
}

export interface InterviewTrackerData {
  title: string;
  intakeLabel: string;
  periods: InterviewPeriod[];
  rows: InterviewGradeRow[];
  updatedAt: string;
  updatedByName: string | null;
}

const VIEW_ROLES: ReadonlySet<UserRole> = new Set([
  "admissions_officer",
  "leadership",
  "head_of_admissions",
  "marketing",
  "super_admin",
]);

const EDIT_ROLES: ReadonlySet<UserRole> = new Set(["admissions_officer"]);

export function canViewInterviewTracker(role: UserRole): boolean {
  return VIEW_ROLES.has(role);
}

export function canEditInterviewTracker(role: UserRole): boolean {
  return EDIT_ROLES.has(role);
}

const DEFAULT_PERIODS: InterviewPeriod[] = [
  { id: "p1", label: "7TH - 20TH NOV" },
  { id: "p2", label: "21ST - 30TH NOV" },
  { id: "p3", label: "1ST - 8TH DEC" },
  { id: "p4", label: "9TH - 18TH DEC" },
  { id: "p5", label: "21ST - 31ST DEC" },
];

const DEFAULT_ROWS: InterviewGradeRow[] = [
  { id: "reception", section: "PRESCHOOL", grade: "RECEPTION", counts: { p1: 23, p2: 5, p3: 2, p4: 0, p5: 0 } },
  { id: "pp1", section: "PRESCHOOL", grade: "PP1", counts: { p1: 9, p2: 5, p3: 1, p4: 2, p5: 2 } },
  { id: "pp2", section: "PRESCHOOL", grade: "PP2", counts: { p1: 14, p2: 1, p3: 3, p4: 1, p5: 2 } },
  { id: "g1", section: "LOWER PRIMARY", grade: "GRADE 1", counts: { p1: 21, p2: 3, p3: 1, p4: 4, p5: 1 } },
  { id: "g2", section: "LOWER PRIMARY", grade: "GRADE 2", counts: { p1: 15, p2: 5, p3: 2, p4: 2, p5: 1 } },
  { id: "g3", section: "LOWER PRIMARY", grade: "GRADE 3", counts: { p1: 6, p2: 2, p3: 1, p4: 4, p5: 0 } },
  { id: "g4", section: "UPPER PRIMARY", grade: "GRADE 4", counts: { p1: 9, p2: 3, p3: 1, p4: 3, p5: 2 } },
  { id: "g5", section: "UPPER PRIMARY", grade: "GRADE 5", counts: { p1: 16, p2: 9, p3: 1, p4: 4, p5: 0 } },
  { id: "g6", section: "UPPER PRIMARY", grade: "GRADE 6", counts: { p1: 10, p2: 3, p3: 2, p4: 2, p5: 4 } },
  { id: "g7", section: "JUNIOR SCHOOL", grade: "GRADE 7", counts: { p1: 11, p2: 10, p3: 2, p4: 4, p5: 4 } },
  { id: "g8", section: "JUNIOR SCHOOL", grade: "GRADE 8", counts: { p1: 4, p2: 3, p3: 0, p4: 2, p5: 2 } },
  { id: "g9", section: "JUNIOR SCHOOL", grade: "GRADE 9", counts: { p1: 5, p2: 4, p3: 0, p4: 1, p5: 1 } },
  { id: "g10", section: "SENIOR SCHOOL", grade: "GRADE 10", counts: { p1: 0, p2: 0, p3: 0, p4: 0, p5: 0 } },
  { id: "g11", section: "SENIOR SCHOOL", grade: "GRADE 11", counts: { p1: 0, p2: 0, p3: 0, p4: 0, p5: 0 } },
  { id: "g12", section: "SENIOR SCHOOL", grade: "GRADE 12", counts: { p1: 0, p2: 0, p3: 0, p4: 0, p5: 0 } },
];

function createDefaultTracker(): InterviewTrackerData {
  return {
    title: "2027 INTAKE | INTERVIEW TRACKER",
    intakeLabel: "2027 INTAKE",
    periods: structuredClone(DEFAULT_PERIODS),
    rows: structuredClone(DEFAULT_ROWS),
    updatedAt: new Date().toISOString(),
    updatedByName: null,
  };
}

export async function getInterviewTracker(user: SessionUser): Promise<InterviewTrackerData> {
  if (!canViewInterviewTracker(user.role)) {
    throw new ForbiddenError("You do not have access to the Admissions Interview Tracker.");
  }
  const [row] = await db
    .select({ value: systemSettings.value })
    .from(systemSettings)
    .where(eq(systemSettings.key, TRACKER_KEY))
    .limit(1);

  if (!row?.value || typeof row.value !== "object") {
    return createDefaultTracker();
  }
  const v = row.value as Partial<InterviewTrackerData>;
  return {
    title: typeof v.title === "string" && v.title.trim() ? v.title : "2027 INTAKE | INTERVIEW TRACKER",
    intakeLabel: typeof v.intakeLabel === "string" ? v.intakeLabel : "2027 INTAKE",
    periods: Array.isArray(v.periods) && v.periods.length > 0 ? v.periods : structuredClone(DEFAULT_PERIODS),
    rows: Array.isArray(v.rows) && v.rows.length > 0 ? v.rows : structuredClone(DEFAULT_ROWS),
    updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : new Date().toISOString(),
    updatedByName: typeof v.updatedByName === "string" ? v.updatedByName : null,
  };
}

export async function saveInterviewTracker(
  next: InterviewTrackerData,
  actor: SessionUser
): Promise<InterviewTrackerData> {
  if (!canEditInterviewTracker(actor.role)) {
    throw new ForbiddenError(
      "Only the Admissions Liaison Officer can update the Admissions Interview Tracker."
    );
  }

  const sanitized: InterviewTrackerData = {
    title: next.title.trim() || "2027 INTAKE | INTERVIEW TRACKER",
    intakeLabel: next.intakeLabel.trim() || "2027 INTAKE",
    periods: next.periods.map((p) => ({
      id: String(p.id),
      label: String(p.label).trim().toUpperCase().slice(0, 40),
    })),
    rows: next.rows.map((r) => {
      const cleanCounts: Record<string, number> = {};
      for (const p of next.periods) {
        const raw = Number(r.counts?.[p.id] ?? 0);
        cleanCounts[p.id] = Number.isFinite(raw) && raw > 0 ? Math.min(9999, Math.floor(raw)) : 0;
      }
      return {
        id: String(r.id),
        section: String(r.section),
        grade: String(r.grade),
        counts: cleanCounts,
      };
    }),
    updatedAt: new Date().toISOString(),
    updatedByName: actor.name,
  };

  await db
    .insert(systemSettings)
    .values({
      key: TRACKER_KEY,
      value: sanitized,
      description: "Admissions Interview Tracker by section, grade and period",
      updatedBy: actor.id,
    })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: {
        value: sanitized,
        updatedBy: actor.id,
        updatedAt: new Date(),
      },
    });

  return sanitized;
}

export async function buildInterviewTrackerWorkbook(
  data: InterviewTrackerData
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "PREMIUM EDUCATIONAL INSTITUTION CRM";
  wb.created = new Date();

  const ws = wb.addWorksheet("Interview Tracker");
  const totalCols = 2 + data.periods.length + 2; // Section, Grade, ...periods, Grade Total, Section Total

  // Row 1: Title banner
  ws.mergeCells(1, 1, 1, totalCols);
  const titleCell = ws.getCell(1, 1);
  titleCell.value = data.title;
  titleCell.font = { name: "Poppins", size: 13, bold: true, color: { argb: "FFFFFFFF" } };
  titleCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2457C5" } };
  titleCell.alignment = { vertical: "middle", horizontal: "center" };
  ws.getRow(1).height = 28;

  // Row 2: spacer
  ws.getRow(2).height = 10;

  // Row 3: Column headers
  const headers = [
    "SECTION",
    "GRADE",
    ...data.periods.map((p) => p.label),
    "GRADE TOTAL",
    "SECTION TOTAL",
  ];
  const headerRow = ws.getRow(3);
  headerRow.height = 24;
  headers.forEach((h, idx) => {
    const c = headerRow.getCell(idx + 1);
    c.value = h;
    c.font = { name: "Poppins", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2457C5" } };
    c.alignment = { vertical: "middle", horizontal: idx < 2 ? "left" : "center" };
  });

  // Group rows by section preserving order
  const sections: Array<{ name: string; rows: InterviewGradeRow[] }> = [];
  for (const r of data.rows) {
    let grp = sections.find((s) => s.name === r.section);
    if (!grp) {
      grp = { name: r.section, rows: [] };
      sections.push(grp);
    }
    grp.rows.push(r);
  }

  let rowCursor = 4;
  const firstDataRow = rowCursor;
  const periodStartCol = 3;
  const periodEndCol = 2 + data.periods.length;
  const gradeTotalCol = periodEndCol + 1;
  const sectionTotalCol = periodEndCol + 2;

  for (const sec of sections) {
    const secStartRow = rowCursor;
    for (const r of sec.rows) {
      const excelRow = ws.getRow(rowCursor);
      excelRow.height = 20;
      excelRow.getCell(1).value = sec.name;
      excelRow.getCell(2).value = r.grade;

      let rowSum = 0;
      data.periods.forEach((p, i) => {
        const val = r.counts[p.id] ?? 0;
        rowSum += val;
        const cell = excelRow.getCell(periodStartCol + i);
        cell.value = val > 0 ? val : 0;
        cell.alignment = { horizontal: "center", vertical: "middle" };
        cell.font = { name: "Poppins", size: 10, color: { argb: "FF1D1D1F" } };
      });

      const startLetter = ws.getColumn(periodStartCol).letter;
      const endLetter = ws.getColumn(periodEndCol).letter;
      const gtCell = excelRow.getCell(gradeTotalCol);
      gtCell.value = { formula: `SUM(${startLetter}${rowCursor}:${endLetter}${rowCursor})`, result: rowSum };
      gtCell.font = { name: "Poppins", size: 10, bold: true, color: { argb: "FF2457C5" } };
      gtCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEDF2FC" } };
      gtCell.alignment = { horizontal: "center", vertical: "middle" };

      excelRow.getCell(1).font = { name: "Poppins", size: 10, bold: true, color: { argb: "FF1D1D1F" } };
      excelRow.getCell(2).font = { name: "Poppins", size: 10, color: { argb: "FF1D1D1F" } };
      rowCursor++;
    }
    const secEndRow = rowCursor - 1;
    if (secEndRow > secStartRow) {
      ws.mergeCells(secStartRow, 1, secEndRow, 1);
      ws.mergeCells(secStartRow, sectionTotalCol, secEndRow, sectionTotalCol);
    }
    ws.getCell(secStartRow, 1).alignment = { vertical: "middle", horizontal: "left" };

    const secSum = sec.rows.reduce(
      (acc, r) => acc + data.periods.reduce((s, p) => s + (r.counts[p.id] ?? 0), 0),
      0
    );
    const gtLetter = ws.getColumn(gradeTotalCol).letter;
    const stCell = ws.getCell(secStartRow, sectionTotalCol);
    stCell.value = {
      formula: `SUM(${gtLetter}${secStartRow}:${gtLetter}${secEndRow})`,
      result: secSum,
    };
    stCell.font = { name: "Poppins", size: 11, bold: true, color: { argb: "FF2457C5" } };
    stCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEDF2FC" } };
    stCell.alignment = { vertical: "middle", horizontal: "center" };
  }

  const lastDataRow = rowCursor - 1;

  // Grand total row
  const grandRow = ws.getRow(rowCursor);
  grandRow.height = 24;
  grandRow.getCell(1).value = "GRAND TOTAL";
  let grandTotal = 0;

  data.periods.forEach((p, i) => {
    const colIdx = periodStartCol + i;
    const letter = ws.getColumn(colIdx).letter;
    const pSum = data.rows.reduce((acc, r) => acc + (r.counts[p.id] ?? 0), 0);
    grandTotal += pSum;
    const c = grandRow.getCell(colIdx);
    c.value = { formula: `SUM(${letter}${firstDataRow}:${letter}${lastDataRow})`, result: pSum };
  });

  const gtLetter = ws.getColumn(gradeTotalCol).letter;
  grandRow.getCell(gradeTotalCol).value = {
    formula: `SUM(${gtLetter}${firstDataRow}:${gtLetter}${lastDataRow})`,
    result: grandTotal,
  };
  grandRow.getCell(sectionTotalCol).value = grandTotal;

  for (let col = 1; col <= totalCols; col++) {
    const c = grandRow.getCell(col);
    c.font = { name: "Poppins", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2457C5" } };
    c.alignment = { vertical: "middle", horizontal: col <= 2 ? "left" : "center" };
  }

  ws.getColumn(1).width = 18;
  ws.getColumn(2).width = 14;
  for (let i = 0; i < data.periods.length; i++) {
    ws.getColumn(periodStartCol + i).width = 16;
  }
  ws.getColumn(gradeTotalCol).width = 14;
  ws.getColumn(sectionTotalCol).width = 16;

  const arr = await wb.xlsx.writeBuffer();
  return Buffer.from(arr);
}
