import { asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  applications,
  children,
  families,
  grades,
  guardians,
  intakes,
  sections,
  users,
} from "@/db/schema";
import type { SessionUser } from "@/server/auth/session";
import { hasCapability, isDataInputRole, type UserRole } from "@/server/auth/rbac";
import { getCurrentCambridgeTerm, getCurrentNairobiTerm } from "@/lib/current-intake";
import {
  formatInquiryChannel,
  formatInquiryStage,
  type InquiriesOverviewData,
  type InquiryPeriodKey,
  type InquiryRecordItem,
  type InquiryTrendBucket,
} from "@/lib/inquiries-overview-constants";
import { ForbiddenError } from "./family-service";

const INQUIRIES_VIEW_ROLES: ReadonlySet<UserRole> = new Set([
  "super_admin",
  "head_of_admissions",
  "admissions_officer",
  "marketing",
  "leadership",
  "front_office",
]);

export function canViewInquiriesOverview(role: UserRole): boolean {
  return INQUIRIES_VIEW_ROLES.has(role);
}

/** Formats a UTC Date into Nairobi (UTC+3) YYYY-MM-DD without relying on host TZ. */
function toNairobiDateParts(d: Date): { year: number; month: number; day: number; iso: string } {
  const shifted = new Date(d.getTime() + 3 * 60 * 60 * 1000);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const pad = (n: number) => String(n).padStart(2, "0");
  return { year, month, day, iso: `${year}-${pad(month)}-${pad(day)}` };
}

/** Monday YYYY-MM-DD of the ISO week containing a Nairobi date. */
function toNairobiWeekKey(d: Date): string {
  const shifted = new Date(d.getTime() + 3 * 60 * 60 * 1000);
  const dow = shifted.getUTCDay(); // 0=Sun..6=Sat
  const diffToMon = dow === 0 ? -6 : 1 - dow;
  shifted.setUTCDate(shifted.getUTCDate() + diffToMon);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
}

function toNairobiMonthKey(d: Date): string {
  const { year, month } = toNairobiDateParts(d);
  return `${year}-${String(month).padStart(2, "0")}`;
}

function formatDayShort(iso: string): string {
  const d = new Date(`${iso}T09:00:00Z`);
  return d.toLocaleDateString("en-KE", { weekday: "short", day: "numeric", month: "short" });
}

function formatWeekLabel(mondayIso: string): string {
  const d = new Date(`${mondayIso}T09:00:00Z`);
  return `Wk ${d.toLocaleDateString("en-KE", { day: "numeric", month: "short" })}`;
}

function formatMonthLabel(monthKey: string): string {
  const d = new Date(`${monthKey}-15T09:00:00Z`);
  return d.toLocaleDateString("en-KE", { month: "short", year: "numeric" });
}

function normalisePeriod(raw?: string): InquiryPeriodKey {
  if (raw === "daily" || raw === "weekly" || raw === "monthly" || raw === "termly" || raw === "all") {
    return raw;
  }
  return "termly";
}

export async function getInquiriesOverviewData(
  user: SessionUser,
  filters?: {
    period?: string;
    section?: string;
    channel?: string;
    q?: string;
  }
): Promise<InquiriesOverviewData> {
  if (!canViewInquiriesOverview(user.role)) {
    throw new ForbiddenError("You do not have access to Inquiries data.");
  }

  const selectedPeriod = normalisePeriod(filters?.period);
  const selectedSectionSlug =
    filters?.section && filters.section !== "all" ? filters.section : "all";
  const selectedChannel =
    filters?.channel && filters.channel !== "all" ? filters.channel : "all";
  const searchQuery = (filters?.q ?? "").trim();

  // Execute sequentially in small batches to stay gentle on pooled connections
  const sectionRows = await db
    .select({
      id: sections.id,
      slug: sections.slug,
      name: sections.name,
      sortOrder: sections.sortOrder,
    })
    .from(sections)
    .where(eq(sections.isActive, true))
    .orderBy(asc(sections.sortOrder));

  const gradeRows = await db
    .select({ id: grades.id, name: grades.name, sectionId: grades.sectionId })
    .from(grades)
    .where(eq(grades.isActive, true));

  const intakeRows = await db
    .select({
      id: intakes.id,
      name: intakes.name,
      curriculum: intakes.curriculum,
      year: intakes.year,
      term: intakes.term,
      isDefault: intakes.isDefault,
    })
    .from(intakes)
    .orderBy(asc(intakes.curriculum), asc(intakes.year), asc(intakes.term));

  const userRows = await db.select({ id: users.id, name: users.name }).from(users);

  const appRows = await db
    .select({
      applicationId: applications.id,
      familyId: applications.familyId,
      reference: applications.reference,
      createdAt: applications.createdAt,
      sectionId: applications.sectionId,
      gradeId: applications.gradeId,
      intakeId: applications.intakeId,
      firstChannel: applications.firstChannel,
      firstSourceLabel: applications.firstSourceLabel,
      stage: applications.stage,
      ownerId: applications.ownerId,
      childName: children.name,
      familyDisplayName: families.displayName,
      guardianName: guardians.name,
      guardianPhone: guardians.phonePrimary,
    })
    .from(applications)
    .innerJoin(families, eq(applications.familyId, families.id))
    .innerJoin(children, eq(applications.childId, children.id))
    .leftJoin(guardians, eq(families.primaryGuardianId, guardians.id))
    .where(eq(applications.isPartFinished, false))
    .orderBy(desc(applications.createdAt));

  const sectionById = new Map(sectionRows.map((s) => [s.id, s]));
  const gradeById = new Map(gradeRows.map((g) => [g.id, g]));
  const intakeById = new Map(intakeRows.map((i) => [i.id, i]));
  const userById = new Map(userRows.map((u) => [u.id, u.name]));

  const now = new Date();
  const todayIso = toNairobiDateParts(now).iso;
  const currentWeekKey = toNairobiWeekKey(now);
  const currentMonthKey = toNairobiMonthKey(now);
  const cbcCurrent = getCurrentNairobiTerm(now);
  const camCurrent = getCurrentCambridgeTerm(now);

  const activeTermIntakeIds = new Set<string>(
    intakeRows
      .filter(
        (i) =>
          (i.curriculum === "cbc" && i.year === cbcCurrent.year && i.term === cbcCurrent.term) ||
          (i.curriculum === "cambridge" &&
            i.year === camCurrent.startYear &&
            i.term === camCurrent.term)
      )
      .map((i) => i.id)
  );

  // Date window for current term fallback (records without intake or created in current term)
  const termStartMonth = cbcCurrent.term === 1 ? 1 : cbcCurrent.term === 2 ? 5 : 9;
  const termEndMonth = cbcCurrent.term === 1 ? 4 : cbcCurrent.term === 2 ? 8 : 12;

  function isInCurrentTerm(r: { createdAt: Date; intakeId: string | null }): boolean {
    if (r.intakeId && activeTermIntakeIds.has(r.intakeId)) return true;
    const p = toNairobiDateParts(r.createdAt);
    return p.year === cbcCurrent.year && p.month >= termStartMonth && p.month <= termEndMonth;
  }

  const enriched = appRows.map((row) => {
    const sec = row.sectionId ? sectionById.get(row.sectionId) ?? null : null;
    const grd = row.gradeId ? gradeById.get(row.gradeId) ?? null : null;
    const intk = row.intakeId ? intakeById.get(row.intakeId) ?? null : null;
    const dayKey = toNairobiDateParts(row.createdAt).iso;
    const weekKey = toNairobiWeekKey(row.createdAt);
    const monthKey = toNairobiMonthKey(row.createdAt);
    const inCurrentTerm = isInCurrentTerm(row);

    return {
      ...row,
      dayKey,
      weekKey,
      monthKey,
      inCurrentTerm,
      sectionSlug: sec?.slug ?? null,
      sectionName: sec?.name ?? "Unassigned",
      gradeName: grd?.name ?? "Not chosen",
      intakeName: intk?.name ?? "Mid-Term / Unscheduled",
      ownerName: row.ownerId ? userById.get(row.ownerId) ?? "Unassigned" : "Unassigned",
    };
  });

  // Top-level counts across all non-draft inquiries (respecting section/channel filters so users see live filtered KPIs)
  const scopedBase = enriched.filter((r) => {
    if (selectedSectionSlug !== "all" && r.sectionSlug !== selectedSectionSlug) return false;
    if (selectedChannel !== "all" && r.firstChannel !== selectedChannel) return false;
    return true;
  });

  const counts = {
    daily: scopedBase.filter((r) => r.dayKey === todayIso).length,
    weekly: scopedBase.filter((r) => r.weekKey === currentWeekKey).length,
    monthly: scopedBase.filter((r) => r.monthKey === currentMonthKey).length,
    termly: scopedBase.filter((r) => r.inCurrentTerm).length,
    allTime: scopedBase.length,
  };

  // 1. Daily series — last 14 Nairobi days
  const dayCounts = new Map<string, number>();
  for (const r of scopedBase) {
    dayCounts.set(r.dayKey, (dayCounts.get(r.dayKey) ?? 0) + 1);
  }
  const dailySeries: InquiryTrendBucket[] = [];
  for (let i = 13; i >= 0; i--) {
    const dt = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
    const iso = toNairobiDateParts(dt).iso;
    dailySeries.push({
      key: iso,
      label: i === 0 ? "Today" : formatDayShort(iso),
      sublabel: iso,
      count: dayCounts.get(iso) ?? 0,
      isCurrent: i === 0,
    });
  }

  // 2. Weekly series — last 8 Nairobi ISO weeks
  const weekCounts = new Map<string, number>();
  for (const r of scopedBase) {
    weekCounts.set(r.weekKey, (weekCounts.get(r.weekKey) ?? 0) + 1);
  }
  const weeklySeries: InquiryTrendBucket[] = [];
  for (let i = 7; i >= 0; i--) {
    const dt = new Date(now.getTime() - i * 7 * 24 * 60 * 60 * 1000);
    const wk = toNairobiWeekKey(dt);
    weeklySeries.push({
      key: wk,
      label: i === 0 ? "This Week" : formatWeekLabel(wk),
      sublabel: `Week of ${wk}`,
      count: weekCounts.get(wk) ?? 0,
      isCurrent: i === 0,
    });
  }

  // 3. Monthly series — last 6 Nairobi calendar months
  const monthCounts = new Map<string, number>();
  for (const r of scopedBase) {
    monthCounts.set(r.monthKey, (monthCounts.get(r.monthKey) ?? 0) + 1);
  }
  const nowParts = toNairobiDateParts(now);
  const monthlySeries: InquiryTrendBucket[] = [];
  for (let i = 5; i >= 0; i--) {
    const mDate = new Date(Date.UTC(nowParts.year, nowParts.month - 1 - i, 15));
    const mk = `${mDate.getUTCFullYear()}-${String(mDate.getUTCMonth() + 1).padStart(2, "0")}`;
    monthlySeries.push({
      key: mk,
      label: formatMonthLabel(mk),
      sublabel: i === 0 ? "Current month" : undefined,
      count: monthCounts.get(mk) ?? 0,
      isCurrent: i === 0,
    });
  }

  // 4. Termly series — every CBC & Cambridge intake term + unassigned
  const intakeCounts = new Map<string, number>();
  let unassignedIntakeCount = 0;
  for (const r of scopedBase) {
    if (r.intakeId) {
      intakeCounts.set(r.intakeId, (intakeCounts.get(r.intakeId) ?? 0) + 1);
    } else {
      unassignedIntakeCount += 1;
    }
  }
  const termlySeries: InquiryTrendBucket[] = intakeRows.map((i) => ({
    key: i.id,
    label: i.name,
    sublabel: i.curriculum === "cambridge" ? "Cambridge Education" : "CBC",
    count: intakeCounts.get(i.id) ?? 0,
    isCurrent: activeTermIntakeIds.has(i.id),
  }));
  if (unassignedIntakeCount > 0) {
    termlySeries.push({
      key: "unassigned",
      label: "Mid-Term / Unscheduled",
      sublabel: "No term intake set",
      count: unassignedIntakeCount,
      isCurrent: false,
    });
  }

  // Filter rows to the selected period + search query
  const periodRows = scopedBase.filter((r) => {
    if (selectedPeriod === "daily") return r.dayKey === todayIso;
    if (selectedPeriod === "weekly") return r.weekKey === currentWeekKey;
    if (selectedPeriod === "monthly") return r.monthKey === currentMonthKey;
    if (selectedPeriod === "termly") return r.inCurrentTerm;
    return true;
  });

  // Section breakdown for the selected period (always shows all active sections including Cambridge Education)
  const secCountMap = new Map<string, number>();
  for (const r of periodRows) {
    const k = r.sectionSlug ?? "unassigned";
    secCountMap.set(k, (secCountMap.get(k) ?? 0) + 1);
  }
  const bySection = sectionRows.map((s) => ({
    key: s.slug,
    label: s.name,
    count: secCountMap.get(s.slug) ?? 0,
  }));

  // Channel breakdown for the selected period
  const chanCountMap = new Map<string, number>();
  for (const r of periodRows) {
    chanCountMap.set(r.firstChannel, (chanCountMap.get(r.firstChannel) ?? 0) + 1);
  }
  const byChannel = Array.from(chanCountMap.entries())
    .map(([key, count]) => ({
      key,
      label: formatInquiryChannel(key),
      count,
    }))
    .sort((a, b) => b.count - a.count);

  // Search filter
  const qLower = searchQuery.toLowerCase();
  const searchedRows = qLower
    ? periodRows.filter(
        (r) =>
          (r.guardianName ?? r.familyDisplayName).toLowerCase().includes(qLower) ||
          r.childName.toLowerCase().includes(qLower) ||
          r.reference.toLowerCase().includes(qLower) ||
          (r.guardianPhone ?? "").toLowerCase().includes(qLower) ||
          r.sectionName.toLowerCase().includes(qLower) ||
          r.gradeName.toLowerCase().includes(qLower) ||
          r.firstSourceLabel.toLowerCase().includes(qLower)
      )
    : periodRows;

  const canSeePhones =
    hasCapability(user.role, "family.view_all") ||
    hasCapability(user.role, "family.view_assigned") ||
    user.role === "marketing";

  const items: InquiryRecordItem[] = searchedRows.slice(0, 100).map((r) => ({
    applicationId: r.applicationId,
    familyId: r.familyId,
    reference: r.reference,
    createdAt: r.createdAt.toISOString(),
    guardianName: r.guardianName ?? r.familyDisplayName,
    guardianPhone: canSeePhones ? r.guardianPhone ?? null : null,
    childName: r.childName,
    sectionSlug: r.sectionSlug,
    sectionName: r.sectionName,
    gradeName: r.gradeName,
    intakeName: r.intakeName,
    channel: r.firstChannel,
    channelLabel: formatInquiryChannel(r.firstChannel),
    sourceLabel: r.firstSourceLabel,
    stage: r.stage,
    stageLabel: formatInquiryStage(r.stage),
    ownerName: r.ownerName,
  }));

  const availableChannels = [
    "website",
    "social_media",
    "telephone",
    "walk_in",
    "open_day",
    "qr_code",
    "referral",
    "email",
    "other_manual",
  ].map((key) => ({ key, label: formatInquiryChannel(key) }));

  return {
    selectedPeriod,
    selectedSectionSlug,
    selectedChannel,
    searchQuery,
    canCreate: isDataInputRole(user.role) && hasCapability(user.role, "enquiry.create"),
    canOpenFamily:
      hasCapability(user.role, "family.view_all") ||
      hasCapability(user.role, "family.view_assigned"),
    canConvertToApplication:
      isDataInputRole(user.role) && hasCapability(user.role, "family.edit"),
    contextLabels: {
      todayLabel: formatDayShort(todayIso),
      weekLabel: formatWeekLabel(currentWeekKey),
      monthLabel: formatMonthLabel(currentMonthKey),
      cbcTermLabel: `Term ${cbcCurrent.term}, ${cbcCurrent.year}`,
      cambridgeTermLabel: camCurrent.label,
    },
    counts,
    dailySeries,
    weeklySeries,
    monthlySeries,
    termlySeries,
    bySection,
    byChannel,
    availableSections: sectionRows.map(({ id, slug, name }) => ({ id, slug, name })),
    availableChannels,
    items,
    totalMatching: searchedRows.length,
  };
}
