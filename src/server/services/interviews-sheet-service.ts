import { desc, eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import { db } from "@/db";
import { interviewEntries } from "@/db/schema";
import { getCurrentCambridgeTerm, getCurrentNairobiTerm } from "@/lib/current-intake";
import {
  deriveTermLabelForInterview,
  INTERVIEW_GRADE_CATALOG,
  INTERVIEW_OUTCOMES,
  INTERVIEW_SECTIONS,
  type InterviewEntryView,
  type InterviewOutcome,
  type InterviewRollupBucket,
  type InterviewsSheetData,
} from "@/lib/interviews-constants";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import { ForbiddenError, NotFoundError } from "./family-service";
import {
  canEditInterviewTracker,
  canViewInterviewTracker,
} from "./interview-tracker-service";

function nairobiTodayYmd(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function parseYmdUtc(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y || 2027, (m || 1) - 1, d || 1));
}

function formatYmdUtc(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatShortDate(ymd: string): string {
  const dt = parseYmdUtc(ymd);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(dt);
}

function formatMonthLabel(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  const dt = new Date(Date.UTC(y || 2027, (m || 1) - 1, 1));
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    month: "long",
    year: "numeric",
  }).format(dt);
}

/** Returns Monday-based week key (YYYY-MM-DD of Monday) and readable range label. */
function weekInfo(ymd: string): { key: string; label: string; sublabel: string } {
  const dt = parseYmdUtc(ymd);
  const dow = dt.getUTCDay(); // 0=Sun..6=Sat
  const diffToMon = dow === 0 ? -6 : 1 - dow;
  const mon = new Date(dt.getTime() + diffToMon * 86400_000);
  const sun = new Date(mon.getTime() + 6 * 86400_000);
  const monStr = formatYmdUtc(mon);
  const sunStr = formatYmdUtc(sun);

  // ISO week number
  const temp = new Date(mon.getTime());
  temp.setUTCDate(temp.getUTCDate() + 3);
  const yearStart = new Date(Date.UTC(temp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((temp.getTime() - yearStart.getTime()) / 86400_000) + 1) / 7);

  return {
    key: monStr,
    label: `Week ${weekNo}, ${temp.getUTCFullYear()}`,
    sublabel: `${formatShortDate(monStr)} – ${formatShortDate(sunStr)}`,
  };
}

function addToBucket(
  map: Map<string, InterviewRollupBucket>,
  key: string,
  label: string,
  sublabel: string | undefined,
  section: string,
  outcome: string
) {
  let bucket = map.get(key);
  if (!bucket) {
    bucket = {
      key,
      label,
      sublabel,
      total: 0,
      bySection: Object.fromEntries(INTERVIEW_SECTIONS.map((s) => [s, 0])),
      byOutcome: Object.fromEntries(INTERVIEW_OUTCOMES.map((o) => [o, 0])),
    };
    map.set(key, bucket);
  }
  bucket.total += 1;
  bucket.bySection[section] = (bucket.bySection[section] ?? 0) + 1;
  bucket.byOutcome[outcome] = (bucket.byOutcome[outcome] ?? 0) + 1;
}

export async function getInterviewsSheetData(
  user: SessionUser
): Promise<InterviewsSheetData> {
  if (!canViewInterviewTracker(user.role)) {
    throw new ForbiddenError("You do not have access to Admissions Interviews.");
  }

  const rows = await db
    .select()
    .from(interviewEntries)
    .orderBy(desc(interviewEntries.interviewDate), desc(interviewEntries.createdAt))
    .limit(2000);

  const today = nairobiTodayYmd();
  const thisWeekKey = weekInfo(today).key;
  const thisMonthKey = today.slice(0, 7);
  const cbc = getCurrentNairobiTerm();
  const cam = getCurrentCambridgeTerm();
  const currentCbcTerm = `CBC Term ${cbc.term}, ${cbc.year}`;
  const currentCambridgeTerm = cam.label;

  const dailyMap = new Map<string, InterviewRollupBucket>();
  const weeklyMap = new Map<string, InterviewRollupBucket>();
  const monthlyMap = new Map<string, InterviewRollupBucket>();
  const termlyMap = new Map<string, InterviewRollupBucket>();

  let todayCount = 0;
  let thisWeekCount = 0;
  let thisMonthCount = 0;
  let thisTermCount = 0;

  let latestRow: typeof interviewEntries.$inferSelect | null = null;

  const entries: InterviewEntryView[] = rows.map((r) => {
    if (!latestRow || r.updatedAt > latestRow.updatedAt) {
      latestRow = r;
    }

    const w = weekInfo(r.interviewDate);
    const mKey = r.interviewDate.slice(0, 7);

    if (r.interviewDate === today) todayCount += 1;
    if (w.key === thisWeekKey) thisWeekCount += 1;
    if (mKey === thisMonthKey) thisMonthCount += 1;
    if (r.termLabel === currentCbcTerm || r.termLabel === currentCambridgeTerm) {
      thisTermCount += 1;
    }

    addToBucket(
      dailyMap,
      r.interviewDate,
      formatShortDate(r.interviewDate),
      r.interviewDate === today ? "Today" : undefined,
      r.section,
      r.outcome
    );
    addToBucket(weeklyMap, w.key, w.label, w.sublabel, r.section, r.outcome);
    addToBucket(monthlyMap, mKey, formatMonthLabel(mKey), undefined, r.section, r.outcome);
    addToBucket(termlyMap, r.termLabel, r.termLabel, undefined, r.section, r.outcome);

    return {
      id: r.id,
      interviewDate: r.interviewDate,
      learnerName: r.learnerName,
      parentName: r.parentName,
      parentPhone: r.parentPhone,
      section: r.section,
      grade: r.grade,
      termLabel: r.termLabel,
      outcome: (INTERVIEW_OUTCOMES as readonly string[]).includes(r.outcome)
        ? (r.outcome as InterviewOutcome)
        : "Completed",
      remarks: r.remarks,
      recordedByName: r.recordedByName,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  });

  const sortDesc = (a: InterviewRollupBucket, b: InterviewRollupBucket) =>
    b.key.localeCompare(a.key);

  const lastRow = latestRow as typeof interviewEntries.$inferSelect | null;

  return {
    canEdit: canEditInterviewTracker(user.role),
    lastUpdatedAt: lastRow ? lastRow.updatedAt.toISOString() : null,
    lastUpdatedByName: lastRow ? lastRow.recordedByName || "ADMISSIONS LIAISON OFFICER" : null,
    summary: {
      todayCount,
      thisWeekCount,
      thisMonthCount,
      thisTermCount,
      allTimeCount: rows.length,
      currentCbcTerm,
      currentCambridgeTerm,
    },
    entries,
    daily: Array.from(dailyMap.values()).sort(sortDesc),
    weekly: Array.from(weeklyMap.values()).sort(sortDesc),
    monthly: Array.from(monthlyMap.values()).sort(sortDesc),
    termly: Array.from(termlyMap.values()).sort(sortDesc),
  };
}

export async function addInterviewEntry(
  input: {
    interviewDate: string;
    learnerName: string;
    parentName?: string;
    parentPhone?: string | null;
    grade: string;
    section?: string;
    outcome?: InterviewOutcome;
    remarks?: string;
  },
  actor: SessionUser
): Promise<{ id: string }> {
  if (!canEditInterviewTracker(actor.role)) {
    throw new ForbiddenError(
      "Only the Admissions Liaison Officer can add or edit daily interview records."
    );
  }

  const interviewDate = /^\d{4}-\d{2}-\d{2}$/.test(input.interviewDate)
    ? input.interviewDate
    : nairobiTodayYmd();

  const learnerName = input.learnerName.trim().slice(0, 140);
  if (learnerName.length < 2) {
    throw new Error("Enter the learner's full name.");
  }

  const gradeNorm = input.grade.trim().toUpperCase().slice(0, 60);
  const catalogMatch = INTERVIEW_GRADE_CATALOG.find(
    (g) => g.grade.toUpperCase() === gradeNorm
  );
  const section =
    catalogMatch?.section ??
    (input.section?.trim().toUpperCase().slice(0, 60) || "LOWER PRIMARY");
  const grade = catalogMatch?.grade ?? gradeNorm;
  const termLabel = deriveTermLabelForInterview(interviewDate, section);
  const outcome: InterviewOutcome = (INTERVIEW_OUTCOMES as readonly string[]).includes(
    input.outcome ?? ""
  )
    ? (input.outcome as InterviewOutcome)
    : "Completed";

  const [created] = await db
    .insert(interviewEntries)
    .values({
      interviewDate,
      learnerName,
      parentName: (input.parentName ?? "").trim().slice(0, 140),
      parentPhone: input.parentPhone?.trim().slice(0, 40) || null,
      section,
      grade,
      termLabel,
      outcome,
      remarks: (input.remarks ?? "").trim().slice(0, 600),
      recordedBy: actor.id,
      recordedByName: actor.name,
    })
    .returning({ id: interviewEntries.id });

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "interview_entry.created",
    entityType: "interview_entry",
    entityId: created.id,
    afterJson: { interviewDate, learnerName, section, grade, termLabel, outcome },
  });

  return { id: created.id };
}

export async function updateInterviewEntry(
  id: string,
  patch: {
    interviewDate?: string;
    learnerName?: string;
    parentName?: string;
    parentPhone?: string | null;
    grade?: string;
    section?: string;
    outcome?: InterviewOutcome;
    remarks?: string;
  },
  actor: SessionUser
): Promise<{ id: string }> {
  if (!canEditInterviewTracker(actor.role)) {
    throw new ForbiddenError(
      "Only the Admissions Liaison Officer can update daily interview records."
    );
  }

  const [existing] = await db
    .select()
    .from(interviewEntries)
    .where(eq(interviewEntries.id, id))
    .limit(1);
  if (!existing) throw new NotFoundError("Interview record not found.");

  const nextDate =
    patch.interviewDate && /^\d{4}-\d{2}-\d{2}$/.test(patch.interviewDate)
      ? patch.interviewDate
      : existing.interviewDate;
  const gradeNorm = patch.grade ? patch.grade.trim().toUpperCase() : existing.grade;
  const catalogMatch = INTERVIEW_GRADE_CATALOG.find((g) => g.grade === gradeNorm);
  const nextSection = catalogMatch?.section ?? (patch.section?.trim().toUpperCase() || existing.section);
  const nextGrade = catalogMatch?.grade ?? gradeNorm;
  const nextTerm = deriveTermLabelForInterview(nextDate, nextSection);

  await db
    .update(interviewEntries)
    .set({
      interviewDate: nextDate,
      learnerName: patch.learnerName?.trim().slice(0, 140) || existing.learnerName,
      parentName:
        patch.parentName !== undefined ? patch.parentName.trim().slice(0, 140) : existing.parentName,
      parentPhone:
        patch.parentPhone !== undefined
          ? patch.parentPhone?.trim().slice(0, 40) || null
          : existing.parentPhone,
      section: nextSection,
      grade: nextGrade,
      termLabel: nextTerm,
      outcome: patch.outcome ?? existing.outcome,
      remarks: patch.remarks !== undefined ? patch.remarks.trim().slice(0, 600) : existing.remarks,
      recordedBy: actor.id,
      recordedByName: actor.name,
      updatedAt: new Date(),
    })
    .where(eq(interviewEntries.id, id));

  return { id };
}

export async function deleteInterviewEntry(id: string, actor: SessionUser): Promise<void> {
  if (!canEditInterviewTracker(actor.role)) {
    throw new ForbiddenError(
      "Only the Admissions Liaison Officer can remove daily interview records."
    );
  }
  const [deleted] = await db
    .delete(interviewEntries)
    .where(eq(interviewEntries.id, id))
    .returning({ id: interviewEntries.id });
  if (!deleted) throw new NotFoundError("Interview record not found.");
}

function addSummarySheet(
  wb: ExcelJS.Workbook,
  sheetName: string,
  title: string,
  periodColHeader: string,
  buckets: InterviewRollupBucket[]
) {
  const ws = wb.addWorksheet(sheetName);
  const totalCols = 2 + INTERVIEW_SECTIONS.length; // Period, ...6 sections, Total
  ws.mergeCells(1, 1, 1, totalCols);
  const t = ws.getCell(1, 1);
  t.value = title;
  t.font = { name: "Poppins", size: 12, bold: true, color: { argb: "FFFFFFFF" } };
  t.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF7720E9" } };
  t.alignment = { vertical: "middle", horizontal: "center" };
  ws.getRow(1).height = 26;

  const headers = [periodColHeader, ...INTERVIEW_SECTIONS, "TOTAL"];
  const hRow = ws.getRow(3);
  hRow.height = 22;
  headers.forEach((h, i) => {
    const c = hRow.getCell(i + 1);
    c.value = h;
    c.font = { name: "Poppins", size: 9.5, bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF7720E9" } };
    c.alignment = { vertical: "middle", horizontal: i === 0 ? "left" : "center" };
  });

  let rowIdx = 4;
  for (const b of buckets) {
    const r = ws.getRow(rowIdx++);
    r.getCell(1).value = b.sublabel ? `${b.label} (${b.sublabel})` : b.label;
    INTERVIEW_SECTIONS.forEach((s, i) => {
      const c = r.getCell(2 + i);
      c.value = b.bySection[s] ?? 0;
      c.alignment = { horizontal: "center" };
    });
    const tot = r.getCell(totalCols);
    tot.value = b.total;
    tot.font = { name: "Poppins", size: 10, bold: true, color: { argb: "FF2457C5" } };
    tot.alignment = { horizontal: "center" };
  }

  const grand = ws.getRow(rowIdx);
  grand.getCell(1).value = "GRAND TOTAL";
  INTERVIEW_SECTIONS.forEach((s, i) => {
    grand.getCell(2 + i).value = buckets.reduce((sum, b) => sum + (b.bySection[s] ?? 0), 0);
  });
  grand.getCell(totalCols).value = buckets.reduce((sum, b) => sum + b.total, 0);
  for (let i = 1; i <= totalCols; i++) {
    const c = grand.getCell(i);
    c.font = { name: "Poppins", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF7720E9" } };
    c.alignment = { horizontal: i === 1 ? "left" : "center" };
  }

  ws.getColumn(1).width = 34;
  for (let i = 2; i <= totalCols; i++) ws.getColumn(i).width = 18;
}

export async function buildInterviewsWorkbook(data: InterviewsSheetData): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "PREMIUM EDUCATIONAL INSTITUTION CRM";
  wb.created = new Date();

  // Sheet 1: Full Daily Learner Log
  const log = wb.addWorksheet("Daily Interview Log");
  log.mergeCells("A1:I1");
  const titleCell = log.getCell("A1");
  titleCell.value = "ADMISSIONS INTERVIEWS — DAILY LEARNER REGISTER";
  titleCell.font = { name: "Poppins", size: 13, bold: true, color: { argb: "FFFFFFFF" } };
  titleCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF7720E9" } };
  titleCell.alignment = { vertical: "middle", horizontal: "center" };
  log.getRow(1).height = 28;

  const logHeaders = [
    "DATE",
    "LEARNER NAME",
    "PARENT / GUARDIAN",
    "PHONE",
    "SECTION",
    "GRADE",
    "TERM",
    "OUTCOME",
    "REMARKS",
  ];
  const lh = log.getRow(3);
  lh.height = 22;
  logHeaders.forEach((h, i) => {
    const c = lh.getCell(i + 1);
    c.value = h;
    c.font = { name: "Poppins", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF7720E9" } };
  });

  let idx = 4;
  for (const e of data.entries) {
    const r = log.getRow(idx++);
    r.getCell(1).value = e.interviewDate;
    r.getCell(2).value = e.learnerName;
    r.getCell(3).value = e.parentName;
    r.getCell(4).value = e.parentPhone ?? "";
    r.getCell(5).value = e.section;
    r.getCell(6).value = e.grade;
    r.getCell(7).value = e.termLabel;
    r.getCell(8).value = e.outcome;
    r.getCell(9).value = e.remarks;
  }
  const widths = [14, 24, 22, 16, 22, 18, 26, 16, 30];
  widths.forEach((w, i) => {
    log.getColumn(i + 1).width = w;
  });

  // Sheets 2-5: Automatic Daily, Weekly, Monthly & Termly Accumulations
  addSummarySheet(wb, "Daily Summary", "INTERVIEWS ACCUMULATION — PER DAY", "DATE", data.daily);
  addSummarySheet(wb, "Weekly Summary", "INTERVIEWS ACCUMULATION — PER WEEK", "WEEK", data.weekly);
  addSummarySheet(wb, "Monthly Summary", "INTERVIEWS ACCUMULATION — PER MONTH", "MONTH", data.monthly);
  addSummarySheet(wb, "Termly Summary", "INTERVIEWS ACCUMULATION — PER TERM", "TERM", data.termly);

  const arr = await wb.xlsx.writeBuffer();
  return Buffer.from(arr);
}
