import { and, asc, desc, eq, inArray, isNull, ne, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applications,
  capacities,
  children,
  families,
  grades,
  guardians,
  intakes,
  lostReasons,
  sections,
  users,
} from "@/db/schema";
import { hasCapability } from "@/server/auth/rbac";
import { markTimeConsciousDefault, pickCurrentDefaultIntake } from "@/lib/current-intake";
import type { SessionUser } from "@/server/auth/session";
import { ForbiddenError } from "./family-service";
import { getOverdueFollowUpCounts } from "./overdue-service";
import { InvalidFilterError } from "./pipeline-service";
import { processOfferMaintenance } from "./stage-service";
import { getNairobiParts } from "./working-time";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const OPEN_STAGES = [
  "new",
  "contacted",
  "qualified",
  "application_started",
  "application_complete",
  "interview_or_assessment",
  "offer_issued",
  "accepted",
] as const;

export const FUNNEL_STAGES = [
  { key: "new", label: "Enquired", rank: 0 },
  { key: "contacted", label: "Contacted", rank: 1 },
  { key: "qualified", label: "Qualified", rank: 2 },
  { key: "application_started", label: "Application started", rank: 3 },
  { key: "application_complete", label: "Application complete", rank: 4 },
  { key: "interview_or_assessment", label: "Interviewed", rank: 5 },
  { key: "offer_issued", label: "Offered", rank: 6 },
  { key: "accepted", label: "Accepted", rank: 7 },
  { key: "enrolled", label: "Enrolled", rank: 8 },
] as const;

export type SuppressionReason = null | "under_5" | "complementary";

export interface DashboardSummary {
  enquiries: number;
  enquiriesThisWeek: number;
  stillOpen: number | null;
  enrolled: number;
  enrolledPct: number | null;
  enrolledNote: string;
  answeredWithinTargetPct: number | null;
  answeredWithinTargetLabel: string;
  answeredWithinTargetNote: string;
  repliesDue: number | null;
  repliesOnTarget: number | null;
  medianFirstReplyMins: number | null;
  medianFirstReplyLabel: string;
  overdueFollowUps: number | null;
  noIntakeCount: number;
  links: {
    enquiries: string | null;
    stillOpen: string | null;
    enrolled: string | null;
    answeredWithinTarget: string | null;
    overdueFollowUps: string | null;
    noIntake: string | null;
  };
}

export interface DashboardWeekBar {
  weekStart: string; // YYYY-MM-DD (Monday in Africa/Nairobi)
  label: string; // e.g. "4 Jan" or "11"
  fullLabel: string; // e.g. "Week of 4 Jan"
  count: number;
  isCurrentWeek: boolean;
  daysSoFar: number | null;
  href: string | null;
}

export interface DashboardFunnelRow {
  stage: string;
  label: string;
  count: number;
  pctOfEnquiries: number | null;
  href: string | null;
}

export interface DashboardSourceRow {
  sourceKey: string;
  label: string;
  enquiries: number | null;
  displayEnquiries: string;
  enrolled: number | null;
  displayEnrolled: string;
  conversionPct: number | null;
  displayConversion: string;
  suppressed: SuppressionReason;
  href: string | null;
}

export interface DashboardCampaignRow {
  sourceKey: string;
  sourceLabel: string;
  label: string;
  enquiries: number | null;
  displayEnquiries: string;
  enrolled: number | null;
  displayEnrolled: string;
  conversionPct: number | null;
  displayConversion: string;
  suppressed: SuppressionReason;
}

export interface DashboardPlaceRow {
  id: string;
  name: string;
  level: "section" | "grade";
  places: number;
  taken: number;
  displayTaken: string;
  held: number;
  displayHeld: string;
  left: number | null;
  displayLeft: string;
  shortDisplayLeft: string;
  untrackedTaken: number;
  untrackedHeld: number;
  untrackedNote: string | null;
  untrackedHref: string | null;
  suppressed: SuppressionReason;
  href: string | null;
}

export interface DashboardLostReasonRow {
  reasonId: string;
  label: string;
  count: number | null;
  displayCount: string;
  suppressed: SuppressionReason;
  href: string | null;
}

export interface DashboardOfficerRow {
  ownerId: string;
  name: string;
  isDeactivated?: boolean;
  isUnassigned?: boolean;
  openCount: number;
  medianFirstReplyMins: number | null;
  medianFirstReplyLabel: string;
  targetsMissed: number;
  overdueCount: number;
  openHref: string | null;
  overdueHref: string | null;
}

export interface DashboardChannelReplyRow {
  channel: string;
  label: string;
  medianFirstReplyMins: number | null;
  medianFirstReplyLabel: string;
  repliesDue: number;
  targetsMissed: number;
}

export interface DashboardData {
  viewerRole: string;
  isAggregateOnly: boolean;
  isMarketingOnly: boolean;
  isOfficerOwnOnly: boolean;
  canViewActivity: boolean;
  canExport: boolean;
  hasSuppressedCells: boolean;
  selectedIntakeId: string; // uuid | "all" | "not_chosen"
  selectedIntakeName: string;
  selectedSectionId: string; // uuid | "all"
  selectedSectionName: string;
  baselineSubtitle: string;
  earliestEnquiryDate: string | null;
  intakes: Array<{ id: string; name: string; isDefault: boolean }>;
  sections: Array<{ id: string; name: string; slug: string }>;
  summary: DashboardSummary;
  weeklyEnquiries: {
    weeks: DashboardWeekBar[];
    currentWeekDaysSoFar: number;
  };
  funnel: {
    rows: DashboardFunnelRow[];
    biggestDropNote: string | null;
  } | null;
  sources: DashboardSourceRow[];
  campaigns: DashboardCampaignRow[] | null;
  placesLeft: {
    level: "section" | "grade";
    rows: DashboardPlaceRow[];
    noIntakeSelectedNote: string | null;
  } | null;
  lostReasons: {
    totalClosed: number | null;
    displayTotal: string;
    suppressedTotal: boolean;
    rows: DashboardLostReasonRow[];
  } | null;
  officers: DashboardOfficerRow[] | null;
  firstReplyByChannel: DashboardChannelReplyRow[] | null;
}

export interface DashboardActivityItem {
  id: string;
  familyId: string;
  applicationId: string | null;
  type: string;
  summary: string;
  body: string | null;
  outcome: string | null;
  childName: string | null;
  guardianName: string | null;
  reference: string | null;
  actorName: string;
  createdAt: string;
}

/** Formats working minutes as "1 hr 45 min", "45 min", "3 hrs", or "—" when null. */
export function formatWorkingDuration(mins: number | null): string {
  if (mins === null || Number.isNaN(mins)) return "—";
  const rounded = Math.max(0, Math.round(mins));
  const hrs = Math.floor(rounded / 60);
  const rem = rounded % 60;
  if (hrs > 0 && rem > 0) {
    return `${hrs} ${hrs === 1 ? "hr" : "hrs"} ${rem} min`;
  }
  if (hrs > 0) {
    return `${hrs} ${hrs === 1 ? "hr" : "hrs"}`;
  }
  return `${rem} min`;
}

/**
 * Applies statistical disclosure control (small-number suppression) for Leadership & Marketing:
 * - Any row with 0 < count < 5 is suppressed as "< 5".
 * - If EXACTLY ONE row in the group is under 5, also suppress the next smallest row with count >= 5
 *   ("Hidden") so the hidden value cannot be recovered by subtracting from the total.
 */
export function computeSuppressionMap(counts: number[]): SuppressionReason[] {
  const result: SuppressionReason[] = counts.map((c) =>
    c > 0 && c < 5 ? "under_5" : null
  );
  const under5Indices = result
    .map((r, i) => (r === "under_5" ? i : -1))
    .filter((i) => i >= 0);

  if (under5Indices.length === 1) {
    let minIdx = -1;
    let minVal = Infinity;
    for (let i = 0; i < counts.length; i++) {
      if (result[i] === null && counts[i] >= 5 && counts[i] < minVal) {
        minVal = counts[i];
        minIdx = i;
      }
    }
    if (minIdx >= 0) {
      result[minIdx] = "complementary";
    }
  }

  return result;
}

function nairobiMondayYmd(date: Date): { mondayYmd: string; daysSoFar: number } {
  const parts = getNairobiParts(date);
  // dow: 0=Sun..6=Sat -> Monday offset: Mon=0, Tue=1, ..., Sun=6
  const daysSinceMonday = (parts.dow + 6) % 7;
  const [y, m, d] = parts.ymd.split("-").map(Number);
  const monUtc = new Date(Date.UTC(y, m - 1, d - daysSinceMonday));
  const mondayYmd = `${monUtc.getUTCFullYear()}-${String(monUtc.getUTCMonth() + 1).padStart(2, "0")}-${String(monUtc.getUTCDate()).padStart(2, "0")}`;
  return { mondayYmd, daysSoFar: daysSinceMonday + 1 };
}

function addDaysYmd(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function formatShortDayMonth(ymd: string, showMonth: boolean): string {
  const [, m, d] = ymd.split("-").map(Number);
  return showMonth ? `${d} ${SHORT_MONTHS[m - 1]}` : `${d}`;
}

function formatLongDayMonth(ymd: string): string {
  const [, m, d] = ymd.split("-").map(Number);
  const months = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  return `${d} ${months[m - 1]}`;
}

const SOURCE_GROUP_ORDER = [
  { key: "website", label: "Website" },
  { key: "telephone", label: "Telephone" },
  { key: "walk_in_or_open_day", label: "Walk-in or open day" },
  { key: "referral", label: "Referral" },
  { key: "email", label: "Email" },
  { key: "qr_code", label: "QR code" },
  { key: "social_media", label: "Social media" },
  { key: "other_manual", label: "Other" },
] as const;

/** Older referral enquiries stored the referring parent's name, which Marketing must not see. */
const campaignLabel = sql<string>`CASE WHEN ${applications.firstChannel} = 'referral' THEN 'Parent referral' ELSE ${applications.firstSourceLabel} END`;

function mapChannelToSourceKey(channel: string): string {
  if (channel === "walk_in" || channel === "open_day") return "walk_in_or_open_day";
  return channel;
}

function buildDrillHref(
  canDrill: boolean,
  basePath: "/families" | "/my-day",
  params: Record<string, string | undefined | null>
): string | null {
  if (!canDrill) return null;
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v && v !== "all") sp.set(k, v);
  }
  const qs = sp.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

export async function getDashboardData(
  actor: SessionUser,
  params: {
    intakeId?: string;
    sectionId?: string;
    now?: Date;
    skipMaintenance?: boolean;
  } = {}
): Promise<DashboardData> {
  const canViewAll = hasCapability(actor.role, "dashboard.view_all");
  const canViewOwn = hasCapability(actor.role, "dashboard.view_own");
  const canViewMarketing = hasCapability(actor.role, "dashboard.view_source_campaign");

  if (!canViewAll && !canViewOwn && !canViewMarketing) {
    throw new ForbiddenError("You do not have permission to view the Dashboard.");
  }

  const isAggregateOnly = hasCapability(actor.role, "dashboard.view_aggregate_only");
  const isMarketingOnly = actor.role === "marketing";
  const isOfficerOwnOnly = actor.role === "admissions_officer";
  const canDrill = !isAggregateOnly;
  const canViewActivity =
    actor.role === "super_admin" || actor.role === "head_of_admissions";
  const canExport =
    hasCapability(actor.role, "report.export_detailed") ||
    hasCapability(actor.role, "report.export_aggregate");

  if (!params.skipMaintenance) {
    await processOfferMaintenance(params.now);
  }

  const now = params.now ?? new Date();

  const [rawIntakeRows, sectionRows] = await Promise.all([
    db
      .select({
        id: intakes.id,
        name: intakes.name,
        curriculum: intakes.curriculum,
        year: intakes.year,
        term: intakes.term,
        isDefault: intakes.isDefault,
      })
      .from(intakes)
      .where(eq(intakes.isActive, true))
      .orderBy(asc(intakes.curriculum), asc(intakes.year), asc(intakes.term)),
    db
      .select({ id: sections.id, name: sections.name, slug: sections.slug })
      .from(sections)
      .where(eq(sections.isActive, true))
      .orderBy(asc(sections.sortOrder)),
  ]);
  const intakeRows = markTimeConsciousDefault(rawIntakeRows, now);

  // Resolve intake filter (time-conscious current Kenyan term by default)
  let selectedIntakeId: string;
  let selectedIntakeName: string;
  if (!params.intakeId) {
    const def = pickCurrentDefaultIntake(intakeRows, now);
    selectedIntakeId = def ? def.id : "all";
    selectedIntakeName = def ? def.name : "All intakes";
  } else if (params.intakeId === "all") {
    selectedIntakeId = "all";
    selectedIntakeName = "All intakes";
  } else if (params.intakeId === "not_chosen") {
    selectedIntakeId = "not_chosen";
    selectedIntakeName = "No intake chosen";
  } else {
    if (!UUID_REGEX.test(params.intakeId)) {
      throw new InvalidFilterError("Invalid intake filter.");
    }
    const found = intakeRows.find((i) => i.id === params.intakeId);
    if (!found) throw new InvalidFilterError("Intake not found.");
    selectedIntakeId = found.id;
    selectedIntakeName = found.name;
  }

  // Resolve section filter
  let selectedSectionId = "all";
  let selectedSectionName = "All sections";
  if (params.sectionId && params.sectionId !== "all") {
    if (!UUID_REGEX.test(params.sectionId)) {
      throw new InvalidFilterError("Invalid section filter.");
    }
    const found = sectionRows.find((s) => s.id === params.sectionId);
    if (!found) throw new InvalidFilterError("Section not found.");
    selectedSectionId = found.id;
    selectedSectionName = found.name;
  }

  // Build shared SQL WHERE clause for applications in scope
  const scopeConds: SQL[] = [
    eq(families.status, "active"),
    ne(applications.stage, "closed_duplicate"),
  ];
  if (selectedIntakeId === "not_chosen") {
    scopeConds.push(isNull(applications.intakeId));
  } else if (selectedIntakeId !== "all") {
    scopeConds.push(eq(applications.intakeId, selectedIntakeId));
  }
  if (selectedSectionId !== "all") {
    scopeConds.push(eq(applications.sectionId, selectedSectionId));
  }
  if (isOfficerOwnOnly) {
    scopeConds.push(eq(applications.ownerId, actor.id));
  }

  const scopeWhere = and(...scopeConds);

  // Also build SQL fragment for raw queries (funnel, medians, weekly)
  const rawParts: SQL[] = [
    sql`f.status = 'active'`,
    sql`a.stage <> 'closed_duplicate'`,
  ];
  if (selectedIntakeId === "not_chosen") {
    rawParts.push(sql`a.intake_id IS NULL`);
  } else if (selectedIntakeId !== "all") {
    rawParts.push(sql`a.intake_id = ${selectedIntakeId}::uuid`);
  }
  if (selectedSectionId !== "all") {
    rawParts.push(sql`a.section_id = ${selectedSectionId}::uuid`);
  }
  if (isOfficerOwnOnly) {
    rawParts.push(sql`a.owner_id = ${actor.id}::uuid`);
  }
  const rawWhere = sql.join(rawParts, sql` AND `);

  // Count no-intake applications (within current section & owner scope) so they're never silently hidden
  const noIntakeConds: SQL[] = [
    eq(families.status, "active"),
    ne(applications.stage, "closed_duplicate"),
    isNull(applications.intakeId),
  ];
  if (selectedSectionId !== "all") {
    noIntakeConds.push(eq(applications.sectionId, selectedSectionId));
  }
  if (isOfficerOwnOnly) {
    noIntakeConds.push(eq(applications.ownerId, actor.id));
  }

  const { mondayYmd: currentMondayYmd, daysSoFar: currentWeekDaysSoFar } =
    nairobiMondayYmd(now);
  const nowIso = now.toISOString();

  // Run all aggregations in parallel SQL queries (fast at 5,000+ rows)
  const [
    summaryRes,
    noIntakeRes,
    weeklyRes,
    funnelRes,
    sourceRes,
    campaignRes,
    lostRes,
    officerRes,
    channelReplyRes,
    overdueRes,
    unassignedOverdueRes,
  ] = await Promise.all([
    // 1. Summary totals + overall median first reply + answered within target
    db.execute(sql`
      SELECT
        count(*)::int AS enquiries,
        count(*) FILTER (
          WHERE date_trunc('week', a.created_at AT TIME ZONE 'Africa/Nairobi')::date = ${currentMondayYmd}::date
        )::int AS enquiries_this_week,
        count(*) FILTER (
          WHERE a.stage IN ('new','contacted','qualified','application_started','application_complete','interview_or_assessment','offer_issued','accepted')
        )::int AS still_open,
        count(*) FILTER (WHERE a.stage = 'enrolled')::int AS enrolled,
        count(*) FILTER (
          WHERE a.first_response_status = 'measured'
            AND (
              a.first_responded_at IS NOT NULL
              OR (a.first_response_due_at IS NOT NULL AND a.first_response_due_at < ${nowIso}::timestamptz)
            )
        )::int AS replies_due,
        count(*) FILTER (
          WHERE a.first_response_status = 'measured'
            AND a.first_responded_at IS NOT NULL
            AND (a.first_response_due_at IS NULL OR a.first_responded_at <= a.first_response_due_at)
        )::int AS replies_on_target,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY a.first_response_working_mins)
          FILTER (WHERE a.first_response_status = 'measured' AND a.first_responded_at IS NOT NULL AND a.first_response_working_mins IS NOT NULL)
          AS median_first_reply_mins,
        MIN((a.created_at AT TIME ZONE 'Africa/Nairobi')::date)::text AS earliest_date
      FROM applications a
      INNER JOIN families f ON f.id = a.family_id
      WHERE ${rawWhere}
    `),

    // 2. No-intake count
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(applications)
      .innerJoin(families, eq(families.id, applications.familyId))
      .where(and(...noIntakeConds)),

    // 3. Weekly enquiries (Monday start in Africa/Nairobi)
    db.execute(sql`
      SELECT
        to_char(date_trunc('week', a.created_at AT TIME ZONE 'Africa/Nairobi')::date, 'YYYY-MM-DD') AS week_start,
        count(*)::int AS cnt
      FROM applications a
      INNER JOIN families f ON f.id = a.family_id
      WHERE ${rawWhere}
      GROUP BY 1
      ORDER BY 1 ASC
    `),

    // 4. Funnel: furthest stage ever reached (deduplicated per application)
    isMarketingOnly
      ? Promise.resolve({ rows: [] })
      : db.execute(sql`
          WITH app_max_rank AS (
            SELECT
              a.id,
              GREATEST(
                CASE a.stage
                  WHEN 'new' THEN 0
                  WHEN 'contacted' THEN 1
                  WHEN 'qualified' THEN 2
                  WHEN 'application_started' THEN 3
                  WHEN 'application_complete' THEN 4
                  WHEN 'interview_or_assessment' THEN 5
                  WHEN 'offer_issued' THEN 6
                  WHEN 'accepted' THEN 7
                  WHEN 'enrolled' THEN 8
                  ELSE 0
                END,
                COALESCE((
                  SELECT MAX(
                    CASE sc.to_stage
                      WHEN 'new' THEN 0
                      WHEN 'contacted' THEN 1
                      WHEN 'qualified' THEN 2
                      WHEN 'application_started' THEN 3
                      WHEN 'application_complete' THEN 4
                      WHEN 'interview_or_assessment' THEN 5
                      WHEN 'offer_issued' THEN 6
                      WHEN 'accepted' THEN 7
                      WHEN 'enrolled' THEN 8
                      ELSE 0
                    END
                  )
                  FROM stage_changes sc
                  WHERE sc.application_id = a.id
                ), 0)
              ) AS max_rank
            FROM applications a
            INNER JOIN families f ON f.id = a.family_id
            WHERE ${rawWhere}
          )
          SELECT max_rank::int AS max_rank, count(*)::int AS cnt
          FROM app_max_rank
          GROUP BY max_rank
        `),

    // 5. Sources (by immutable firstChannel)
    db
      .select({
        firstChannel: applications.firstChannel,
        enquiries: sql<number>`count(*)::int`,
        enrolled: sql<number>`count(*) FILTER (WHERE ${applications.stage} = 'enrolled')::int`,
      })
      .from(applications)
      .innerJoin(families, eq(families.id, applications.familyId))
      .where(scopeWhere)
      .groupBy(applications.firstChannel),

    // 6. Campaign / source label breakdown (for Marketing + Admin/HoA), grouped with firstChannel
    isMarketingOnly || canViewActivity
      ? db
          .select({
            firstChannel: applications.firstChannel,
            label: campaignLabel,
            enquiries: sql<number>`count(*)::int`,
            enrolled: sql<number>`count(*) FILTER (WHERE ${applications.stage} = 'enrolled')::int`,
          })
          .from(applications)
          .innerJoin(families, eq(families.id, applications.familyId))
          .where(scopeWhere)
          .groupBy(applications.firstChannel, campaignLabel)
          .orderBy(desc(sql`count(*)`))
          .limit(40)
      : Promise.resolve([]),

    // 7. Lost reasons (currently stage = 'lost')
    isMarketingOnly
      ? Promise.resolve([])
      : db
          .select({
            reasonId: lostReasons.id,
            label: lostReasons.label,
            sortOrder: lostReasons.sortOrder,
            cnt: sql<number>`count(*)::int`,
          })
          .from(applications)
          .innerJoin(families, eq(families.id, applications.familyId))
          .innerJoin(lostReasons, eq(lostReasons.id, applications.lostReasonId))
          .where(and(scopeWhere, eq(applications.stage, "lost")))
          .groupBy(lostReasons.id, lostReasons.label, lostReasons.sortOrder)
          .orderBy(desc(sql`count(*)`), asc(lostReasons.sortOrder)),

    // 8. Officers (Super Admin, HoA, and Officer own single row only; includes Unassigned & deactivated status + Missed)
    isAggregateOnly
      ? Promise.resolve({ rows: [] })
      : db.execute(sql`
          SELECT
            a.owner_id AS owner_id,
            u.name AS name,
            u.status AS user_status,
            count(*) FILTER (
              WHERE a.stage IN ('new','contacted','qualified','application_started','application_complete','interview_or_assessment','offer_issued','accepted')
            )::int AS open_count,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY a.first_response_working_mins)
              FILTER (WHERE a.first_response_status = 'measured' AND a.first_responded_at IS NOT NULL AND a.first_response_working_mins IS NOT NULL)
              AS median_first_reply_mins,
            count(*) FILTER (
              WHERE a.first_response_status = 'measured'
                AND (
                  (a.first_responded_at IS NOT NULL AND a.first_response_due_at IS NOT NULL AND a.first_responded_at > a.first_response_due_at)
                  OR (a.first_responded_at IS NULL AND a.first_response_due_at IS NOT NULL AND a.first_response_due_at < ${nowIso}::timestamptz)
                )
            )::int AS targets_missed
          FROM applications a
          INNER JOIN families f ON f.id = a.family_id
          LEFT JOIN users u ON u.id = a.owner_id
          WHERE ${rawWhere}
          GROUP BY a.owner_id, u.name, u.status
          ORDER BY open_count DESC, u.name ASC NULLS LAST
        `),

    // 8b. First reply by channel (RPT-05, Super Admin & Head of Admissions ONLY)
    canViewActivity
      ? db.execute(sql`
          SELECT
            a.first_channel::text AS channel,
            count(*) FILTER (
              WHERE a.first_response_status = 'measured'
                AND (
                  a.first_responded_at IS NOT NULL
                  OR (a.first_response_due_at IS NOT NULL AND a.first_response_due_at < ${nowIso}::timestamptz)
                )
            )::int AS replies_due,
            count(*) FILTER (
              WHERE a.first_response_status = 'measured'
                AND (
                  (a.first_responded_at IS NOT NULL AND a.first_response_due_at IS NOT NULL AND a.first_responded_at > a.first_response_due_at)
                  OR (a.first_responded_at IS NULL AND a.first_response_due_at IS NOT NULL AND a.first_response_due_at < ${nowIso}::timestamptz)
                )
            )::int AS targets_missed,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY a.first_response_working_mins)
              FILTER (WHERE a.first_response_status = 'measured' AND a.first_responded_at IS NOT NULL AND a.first_response_working_mins IS NOT NULL)
              AS median_first_reply_mins
          FROM applications a
          INNER JOIN families f ON f.id = a.family_id
          WHERE ${rawWhere}
          GROUP BY a.first_channel
        `)
      : Promise.resolve({ rows: [] }),

    // 9. Shared overdue follow-up counts (matches My day identically!)
    isMarketingOnly
      ? Promise.resolve({ total: 0, byOwner: new Map<string, number>() })
      : getOverdueFollowUpCounts({
          intakeId: selectedIntakeId,
          sectionId: selectedSectionId,
          ownerId: isOfficerOwnOnly ? actor.id : "all",
          now,
        }),

    // 9b. Unassigned overdue count for the Unassigned officer row
    isAggregateOnly || isOfficerOwnOnly
      ? Promise.resolve({ total: 0, byOwner: new Map<string, number>() })
      : getOverdueFollowUpCounts({
          intakeId: selectedIntakeId,
          sectionId: selectedSectionId,
          ownerId: "unassigned",
          now,
        }),
  ]);

  let hasSuppressedCells = false;

  // --- Summary ---
  const sRow = (summaryRes.rows[0] ?? {}) as {
    enquiries?: number;
    enquiries_this_week?: number;
    still_open?: number;
    enrolled?: number;
    replies_due?: number;
    replies_on_target?: number;
    median_first_reply_mins?: number | null;
    earliest_date?: string | null;
  };
  const enquiries = Number(sRow.enquiries ?? 0);
  const enquiriesThisWeek = Number(sRow.enquiries_this_week ?? 0);
  const stillOpen = Number(sRow.still_open ?? 0);
  const enrolled = Number(sRow.enrolled ?? 0);
  const repliesDue = Number(sRow.replies_due ?? 0);
  const repliesOnTarget = Number(sRow.replies_on_target ?? 0);
  const medianFirstReplyMins =
    sRow.median_first_reply_mins !== null && sRow.median_first_reply_mins !== undefined
      ? Math.round(Number(sRow.median_first_reply_mins))
      : null;
  const earliestEnquiryDate = sRow.earliest_date ?? null;

  const enrolledPct = enquiries > 0 ? Math.round((enrolled / enquiries) * 100) : null;
  const enrolledNote =
    enquiries > 0
      ? `enrolled, ${enrolledPct}% of enquiries`
      : "enrolled — no enquiries yet";

  const answeredWithinTargetPct =
    repliesDue > 0 ? Math.round((repliesOnTarget / repliesDue) * 100) : null;
  const answeredWithinTargetLabel =
    answeredWithinTargetPct !== null ? `${answeredWithinTargetPct}%` : "—";
  const answeredWithinTargetNote =
    repliesDue > 0
      ? medianFirstReplyMins !== null
        ? `answered within target · median ${formatWorkingDuration(medianFirstReplyMins)}`
        : "answered within target"
      : "answered within target — no replies due yet";

  const noIntakeCount = Number(noIntakeRes[0]?.cnt ?? 0);

  const commonDrill = {
    intake: selectedIntakeId,
    section: selectedSectionId,
    owner: isOfficerOwnOnly ? actor.id : undefined,
  };

  const summary: DashboardSummary = {
    enquiries,
    enquiriesThisWeek,
    stillOpen: isMarketingOnly ? null : stillOpen,
    enrolled,
    enrolledPct,
    enrolledNote,
    answeredWithinTargetPct: isMarketingOnly ? null : answeredWithinTargetPct,
    answeredWithinTargetLabel: isMarketingOnly ? "—" : answeredWithinTargetLabel,
    answeredWithinTargetNote: isMarketingOnly ? "" : answeredWithinTargetNote,
    repliesDue: isMarketingOnly ? null : repliesDue,
    repliesOnTarget: isMarketingOnly ? null : repliesOnTarget,
    medianFirstReplyMins: isMarketingOnly ? null : medianFirstReplyMins,
    medianFirstReplyLabel: isMarketingOnly
      ? "—"
      : formatWorkingDuration(medianFirstReplyMins),
    overdueFollowUps: isMarketingOnly ? null : overdueRes.total,
    noIntakeCount,
    links: {
      enquiries: buildDrillHref(canDrill, "/families", commonDrill),
      stillOpen: buildDrillHref(canDrill, "/families", { ...commonDrill, stage: "open" }),
      enrolled: buildDrillHref(canDrill, "/families", { ...commonDrill, stage: "enrolled" }),
      answeredWithinTarget: buildDrillHref(canDrill, "/families", {
        ...commonDrill,
        responseStatus: "due",
      }),
      overdueFollowUps: buildDrillHref(canDrill, "/families", {
        ...commonDrill,
        overdue: "1",
      }),
      noIntake: buildDrillHref(canDrill, "/families", {
        intake: "not_chosen",
        section: selectedSectionId,
        owner: isOfficerOwnOnly ? actor.id : undefined,
      }),
    },
  };

  // --- Weekly enquiries (continuous Mondays up to current week, max 12 weeks) ---
  const weekCounts = new Map<string, number>();
  for (const r of weeklyRes.rows as Array<{ week_start: string; cnt: number }>) {
    weekCounts.set(r.week_start, Number(r.cnt));
  }

  const weekKeys = Array.from(weekCounts.keys()).sort();
  let startMonday = weekKeys.length > 0 ? weekKeys[0] : currentMondayYmd;
  // Cap to at most 12 weeks ending at currentMondayYmd
  const twelveWeeksAgo = addDaysYmd(currentMondayYmd, -11 * 7);
  if (startMonday < twelveWeeksAgo) startMonday = twelveWeeksAgo;
  if (startMonday > currentMondayYmd) startMonday = currentMondayYmd;

  const weeks: DashboardWeekBar[] = [];
  let cursor = startMonday;
  let prevMonth = -1;
  for (let i = 0; i < 14 && cursor <= currentMondayYmd; i++) {
    const monthNum = Number(cursor.split("-")[1]);
    const showMonth = i === 0 || monthNum !== prevMonth;
    prevMonth = monthNum;
    const isCurrentWeek = cursor === currentMondayYmd;
    weeks.push({
      weekStart: cursor,
      label: formatShortDayMonth(cursor, showMonth),
      fullLabel: `Week of ${formatShortDayMonth(cursor, true)}`,
      count: weekCounts.get(cursor) ?? 0,
      isCurrentWeek,
      daysSoFar: isCurrentWeek ? currentWeekDaysSoFar : null,
      href: buildDrillHref(canDrill, "/families", {
        ...commonDrill,
        week: cursor,
      }),
    });
    cursor = addDaysYmd(cursor, 7);
  }

  // --- Funnel (furthest stage ever reached) ---
  let funnel: DashboardData["funnel"] = null;
  if (!isMarketingOnly) {
    const rankCounts = new Map<number, number>();
    for (const r of funnelRes.rows as Array<{ max_rank: number; cnt: number }>) {
      rankCounts.set(Number(r.max_rank), Number(r.cnt));
    }

    const funnelRows: DashboardFunnelRow[] = FUNNEL_STAGES.map((st) => {
      let count = 0;
      for (const [rk, cnt] of rankCounts.entries()) {
        if (rk >= st.rank) count += cnt;
      }
      return {
        stage: st.key,
        label: st.label,
        count,
        pctOfEnquiries: enquiries > 0 ? Math.round((count / enquiries) * 100) : null,
        href: buildDrillHref(canDrill, "/families", {
          ...commonDrill,
          everStage: st.key,
        }),
      };
    });

    // Find biggest drop between consecutive stages
    let biggestDropNote: string | null = null;
    if (enquiries > 0) {
      let maxDrop = 0;
      let maxDropAfterLabel = "";
      for (let i = 0; i < funnelRows.length - 1; i++) {
        const drop = funnelRows[i].count - funnelRows[i + 1].count;
        if (drop > maxDrop) {
          maxDrop = drop;
          maxDropAfterLabel = funnelRows[i].label.toLowerCase();
        }
      }
      if (maxDrop > 0) {
        biggestDropNote = `Everyone who reached each stage. The biggest drop is after ${maxDropAfterLabel}.`;
      } else {
        biggestDropNote = "Everyone who reached each stage.";
      }
    } else {
      biggestDropNote = "No enquiries in this selection yet.";
    }

    funnel = { rows: funnelRows, biggestDropNote };
  }

  // --- Sources ("Where they come from") ---
  const sourceAgg = new Map<string, { enquiries: number; enrolled: number }>();
  for (const r of sourceRes) {
    const k = mapChannelToSourceKey(r.firstChannel);
    const prev = sourceAgg.get(k) ?? { enquiries: 0, enrolled: 0 };
    prev.enquiries += Number(r.enquiries);
    prev.enrolled += Number(r.enrolled);
    sourceAgg.set(k, prev);
  }

  const rawSourceRows = SOURCE_GROUP_ORDER.filter(
    (g) => g.key !== "other_manual" || (sourceAgg.get("other_manual")?.enquiries ?? 0) > 0
  )
    .map((g) => {
      const agg = sourceAgg.get(g.key) ?? { enquiries: 0, enrolled: 0 };
      return {
        sourceKey: g.key,
        label: g.label,
        enquiries: agg.enquiries,
        enrolled: agg.enrolled,
      };
    })
    .sort((a, b) => b.enquiries - a.enquiries);

  const sourceEnqSup = isAggregateOnly
    ? computeSuppressionMap(rawSourceRows.map((r) => r.enquiries))
    : rawSourceRows.map(() => null as SuppressionReason);
  const sourceEnrSup = isAggregateOnly
    ? computeSuppressionMap(rawSourceRows.map((r) => r.enrolled))
    : rawSourceRows.map(() => null as SuppressionReason);

  const sourceSupByKey = new Map<string, SuppressionReason>();

  // Part A #3: when the exact total reveals every suppressed "< 5" row must be 1,
  // combine those rows into one "Other sources" row with their total.
  const suppressedSourceIndices: number[] = [];
  let suppressedSourceEnqSum = 0;
  let suppressedSourceEnrSum = 0;
  for (let i = 0; i < rawSourceRows.length; i++) {
    const sup = sourceEnqSup[i];
    sourceSupByKey.set(rawSourceRows[i].sourceKey, sup);
    if (sup) {
      suppressedSourceIndices.push(i);
      suppressedSourceEnqSum += rawSourceRows[i].enquiries;
      suppressedSourceEnrSum += rawSourceRows[i].enrolled;
    }
  }

  const collapseAllOneSources =
    isAggregateOnly &&
    suppressedSourceIndices.length >= 2 &&
    suppressedSourceEnqSum === suppressedSourceIndices.length;

  const sources: DashboardSourceRow[] = [];
  for (let i = 0; i < rawSourceRows.length; i++) {
    const r = rawSourceRows[i];
    const sup = sourceEnqSup[i];
    if (sup) {
      hasSuppressedCells = true;
      if (collapseAllOneSources) continue;
      const tag = sup === "under_5" ? "< 5" : "Hidden";
      sources.push({
        sourceKey: r.sourceKey,
        label: r.label,
        enquiries: null,
        displayEnquiries: tag,
        enrolled: null,
        displayEnrolled: "—",
        conversionPct: null,
        displayConversion: "—",
        suppressed: sup,
        href: null,
      });
      continue;
    }
    const enrSup = sourceEnrSup[i];
    if (enrSup) hasSuppressedCells = true;
    const conv = r.enquiries > 0 ? Math.round((r.enrolled / r.enquiries) * 100) : null;
    sources.push({
      sourceKey: r.sourceKey,
      label: r.label,
      enquiries: r.enquiries,
      displayEnquiries: String(r.enquiries),
      enrolled: enrSup ? null : r.enrolled,
      displayEnrolled:
        enrSup === "under_5" ? "< 5" : enrSup === "complementary" ? "Hidden" : String(r.enrolled),
      conversionPct: enrSup ? null : conv,
      displayConversion: enrSup ? "—" : conv !== null ? `${conv}%` : "—",
      suppressed: null,
      href: buildDrillHref(canDrill, "/families", {
        ...commonDrill,
        source: r.sourceKey,
      }),
    });
  }

  if (collapseAllOneSources) {
    const enrSmall = suppressedSourceEnrSum > 0 && suppressedSourceEnrSum < 5;
    const conv =
      !enrSmall && suppressedSourceEnqSum > 0
        ? Math.round((suppressedSourceEnrSum / suppressedSourceEnqSum) * 100)
        : null;
    sources.push({
      sourceKey: "other_sources",
      label: "Other sources",
      enquiries: suppressedSourceEnqSum,
      displayEnquiries: String(suppressedSourceEnqSum),
      enrolled: enrSmall ? null : suppressedSourceEnrSum,
      displayEnrolled: enrSmall ? "< 5" : String(suppressedSourceEnrSum),
      conversionPct: conv,
      displayConversion: conv !== null ? `${conv}%` : "—",
      suppressed: "under_5",
      href: null,
    });
  }

  // List hidden/suppressed rows last so their position gives nothing away (Item 8)
  sources.sort((a, b) => (a.suppressed ? 1 : 0) - (b.suppressed ? 1 : 0));

  // --- Campaign / first source label breakdown (grouped WITHIN each first source, Item 8 + Part A #3) ---
  let campaigns: DashboardCampaignRow[] | null = null;
  if (isMarketingOnly || canViewActivity) {
    const sourceLabelByKey = new Map<string, string>(
      SOURCE_GROUP_ORDER.map((g) => [g.key, g.label])
    );
    const bySourceKey = new Map<
      string,
      Array<{ label: string; enquiries: number; enrolled: number }>
    >();
    for (const c of campaignRes) {
      const sk = mapChannelToSourceKey(c.firstChannel);
      const list = bySourceKey.get(sk) ?? [];
      list.push({
        label: c.label,
        enquiries: Number(c.enquiries),
        enrolled: Number(c.enrolled),
      });
      bySourceKey.set(sk, list);
    }

    type CampaignDraft = {
      row: DashboardCampaignRow;
      rawEnquiries: number;
      rawEnrolled: number;
      groupCollapsed: boolean;
    };

    const drafts: CampaignDraft[] = [];
    let collapsedCampaignEnq = 0;
    let collapsedCampaignEnr = 0;
    let collapsedCampaignCount = 0;

    for (const [sk, group] of bySourceKey.entries()) {
      const parentSup = sourceSupByKey.get(sk) ?? null;
      const enqSup = isAggregateOnly
        ? computeSuppressionMap(group.map((g) => g.enquiries))
        : group.map(() => null as SuppressionReason);
      const enrSup = isAggregateOnly
        ? computeSuppressionMap(group.map((g) => g.enrolled))
        : group.map(() => null as SuppressionReason);

      const groupSupFlags: SuppressionReason[] = group.map((g, i) => {
        let sup: SuppressionReason = enqSup[i];
        if (isAggregateOnly && parentSup && !sup) {
          sup = g.enquiries > 0 && g.enquiries < 5 ? "under_5" : "complementary";
        }
        return sup;
      });

      // Check within this source group if suppressed rows all equal 1
      let grpSupCnt = 0;
      let grpSupEnq = 0;
      let grpSupEnr = 0;
      for (let i = 0; i < group.length; i++) {
        if (groupSupFlags[i]) {
          grpSupCnt += 1;
          grpSupEnq += group[i].enquiries;
          grpSupEnr += group[i].enrolled;
        }
      }
      const collapseGroupAllOnes =
        isAggregateOnly && grpSupCnt >= 2 && grpSupEnq === grpSupCnt;

      if (collapseGroupAllOnes) {
        hasSuppressedCells = true;
        collapsedCampaignCount += grpSupCnt;
        collapsedCampaignEnq += grpSupEnq;
        collapsedCampaignEnr += grpSupEnr;
      }

      for (let i = 0; i < group.length; i++) {
        const g = group[i];
        const sup = groupSupFlags[i];
        if (sup) {
          hasSuppressedCells = true;
          if (collapseGroupAllOnes) continue;
          const tag = sup === "under_5" ? "< 5" : "Hidden";
          drafts.push({
            rawEnquiries: g.enquiries,
            rawEnrolled: g.enrolled,
            groupCollapsed: false,
            row: {
              sourceKey: sk,
              sourceLabel: sourceLabelByKey.get(sk) ?? sk,
              label: g.label,
              enquiries: null,
              displayEnquiries: tag,
              enrolled: null,
              displayEnrolled: "—",
              conversionPct: null,
              displayConversion: "—",
              suppressed: sup,
            },
          });
        } else {
          const eSup = enrSup[i];
          if (eSup) hasSuppressedCells = true;
          const conv = g.enquiries > 0 ? Math.round((g.enrolled / g.enquiries) * 100) : null;
          drafts.push({
            rawEnquiries: g.enquiries,
            rawEnrolled: g.enrolled,
            groupCollapsed: false,
            row: {
              sourceKey: sk,
              sourceLabel: sourceLabelByKey.get(sk) ?? sk,
              label: g.label,
              enquiries: g.enquiries,
              displayEnquiries: String(g.enquiries),
              enrolled: eSup ? null : g.enrolled,
              displayEnrolled:
                eSup === "under_5" ? "< 5" : eSup === "complementary" ? "Hidden" : String(g.enrolled),
              conversionPct: eSup ? null : conv,
              displayConversion: eSup ? "—" : conv !== null ? `${conv}%` : "—",
              suppressed: null,
            },
          });
        }
      }
    }

    // Also check across ALL remaining suppressed campaign rows (e.g. when every "< 5" campaign across sources is 1)
    const remainingSupDrafts = drafts.filter((d) => d.row.suppressed !== null);
    const remainingSupEnq = remainingSupDrafts.reduce((s, d) => s + d.rawEnquiries, 0);
    const remainingSupEnr = remainingSupDrafts.reduce((s, d) => s + d.rawEnrolled, 0);
    const collapseRemainingAllOnes =
      isAggregateOnly &&
      remainingSupDrafts.length >= 2 &&
      remainingSupEnq === remainingSupDrafts.length;

    const builtCampaigns: DashboardCampaignRow[] = [];
    for (const d of drafts) {
      if (collapseRemainingAllOnes && d.row.suppressed !== null) continue;
      builtCampaigns.push(d.row);
    }

    if (collapseRemainingAllOnes) {
      collapsedCampaignCount += remainingSupDrafts.length;
      collapsedCampaignEnq += remainingSupEnq;
      collapsedCampaignEnr += remainingSupEnr;
    }

    if (collapsedCampaignCount > 0) {
      const enrSmall = collapsedCampaignEnr > 0 && collapsedCampaignEnr < 5;
      const conv =
        !enrSmall && collapsedCampaignEnq > 0
          ? Math.round((collapsedCampaignEnr / collapsedCampaignEnq) * 100)
          : null;
      builtCampaigns.push({
        sourceKey: "other_campaigns",
        sourceLabel: "Other sources",
        label: "Other campaign labels",
        enquiries: collapsedCampaignEnq,
        displayEnquiries: String(collapsedCampaignEnq),
        enrolled: enrSmall ? null : collapsedCampaignEnr,
        displayEnrolled: enrSmall ? "< 5" : String(collapsedCampaignEnr),
        conversionPct: conv,
        displayConversion: conv !== null ? `${conv}%` : "—",
        suppressed: "under_5",
      });
    }

    // Sort visible rows by enquiries DESC, and place all hidden/suppressed rows LAST alphabetically
    campaigns = builtCampaigns.sort((a, b) => {
      const aHidden = a.suppressed ? 1 : 0;
      const bHidden = b.suppressed ? 1 : 0;
      if (aHidden !== bHidden) return aHidden - bHidden;
      if (!aHidden) return (b.enquiries ?? 0) - (a.enquiries ?? 0);
      return a.label.localeCompare(b.label);
    });
  }

  // --- Places left (Item 8: exact for Leadership; Item 9: exclude no-capacity grades from section totals) ---
  let placesLeft: DashboardData["placesLeft"] = null;
  if (!isMarketingOnly) {
    const level: "section" | "grade" = selectedSectionId !== "all" ? "grade" : "section";
    if (selectedIntakeId === "not_chosen") {
      placesLeft = {
        level,
        rows: [],
        noIntakeSelectedNote:
          "Enquiries with no intake chosen do not hold a place yet. Choose an intake to view places left.",
      };
    } else {
      const capConds: SQL[] = [];
      if (selectedIntakeId !== "all") {
        capConds.push(eq(capacities.intakeId, selectedIntakeId));
      }
      if (selectedSectionId !== "all") {
        capConds.push(eq(grades.sectionId, selectedSectionId));
      }

      const appPlaceConds: SQL[] = [
        eq(families.status, "active"),
        ne(applications.stage, "closed_duplicate"),
        inArray(applications.stage, ["offer_issued", "accepted", "enrolled"]),
      ];
      if (selectedIntakeId !== "all") {
        appPlaceConds.push(eq(applications.intakeId, selectedIntakeId));
      }
      if (selectedSectionId !== "all") {
        appPlaceConds.push(eq(applications.sectionId, selectedSectionId));
      }

      const [capRows, gradeRows, appPlaceRows] = await Promise.all([
        db
          .select({
            gradeId: capacities.gradeId,
            sectionId: grades.sectionId,
            places: sql<number>`COALESCE(SUM(${capacities.places}), 0)::int`,
          })
          .from(capacities)
          .innerJoin(grades, eq(grades.id, capacities.gradeId))
          .where(capConds.length > 0 ? and(...capConds) : undefined)
          .groupBy(capacities.gradeId, grades.sectionId),
        selectedSectionId !== "all"
          ? db
              .select({ id: grades.id, name: grades.name, sectionId: grades.sectionId })
              .from(grades)
              .where(and(eq(grades.sectionId, selectedSectionId), eq(grades.isActive, true)))
              .orderBy(asc(grades.sortOrder))
          : Promise.resolve([]),
        db
          .select({
            gradeId: applications.gradeId,
            sectionId: applications.sectionId,
            taken: sql<number>`count(*) FILTER (WHERE ${applications.stage} IN ('accepted', 'enrolled'))::int`,
            held: sql<number>`count(*) FILTER (WHERE ${applications.stage} = 'offer_issued' AND ${applications.offerLapsedAt} IS NULL)::int`,
          })
          .from(applications)
          .innerJoin(families, eq(families.id, applications.familyId))
          .where(and(...appPlaceConds))
          .groupBy(applications.gradeId, applications.sectionId),
      ]);

      // Track which grades actually have places > 0 configured (Item 9)
      const placesByGrade = new Map<string, number>();
      const trackedGradeIds = new Set<string>();
      for (const c of capRows) {
        const p = Number(c.places);
        placesByGrade.set(c.gradeId, (placesByGrade.get(c.gradeId) ?? 0) + p);
      }
      for (const [gid, p] of placesByGrade.entries()) {
        if (p > 0) trackedGradeIds.add(gid);
      }

      // Officers must NOT click school-wide Taken figures (ALSO item)
      const canDrillPlaces = canDrill && !isOfficerOwnOnly;

      if (level === "section") {
        const placesBySec = new Map<string, number>();
        for (const c of capRows) {
          const p = Number(c.places);
          if (p > 0) {
            placesBySec.set(c.sectionId, (placesBySec.get(c.sectionId) ?? 0) + p);
          }
        }
        const trackedBySec = new Map<string, { taken: number; held: number }>();
        const untrackedBySec = new Map<string, { taken: number; held: number }>();

        for (const a of appPlaceRows) {
          if (!a.sectionId) continue;
          const isTracked = Boolean(a.gradeId && trackedGradeIds.has(a.gradeId));
          const map = isTracked ? trackedBySec : untrackedBySec;
          const prev = map.get(a.sectionId) ?? { taken: 0, held: 0 };
          prev.taken += Number(a.taken);
          prev.held += Number(a.held);
          map.set(a.sectionId, prev);
        }

        const secList =
          isOfficerOwnOnly && actor.sectionSlugs?.length
            ? sectionRows.filter((s) => actor.sectionSlugs.includes(s.slug))
            : sectionRows;

        const rows: DashboardPlaceRow[] = secList.map((sec) => {
          const places = placesBySec.get(sec.id) ?? 0;
          const cnt = trackedBySec.get(sec.id) ?? { taken: 0, held: 0 };
          const un = untrackedBySec.get(sec.id) ?? { taken: 0, held: 0 };
          const left = places > 0 ? Math.max(0, places - cnt.taken - cnt.held) : null;
          const untrackedParts: string[] = [];
          if (un.taken > 0) untrackedParts.push(`${un.taken} taken`);
          if (un.held > 0) untrackedParts.push(`${un.held} held`);
          const untrackedNote =
            untrackedParts.length > 0
              ? `${untrackedParts.join(", ")} in grades with no places set`
              : null;

          return {
            id: sec.id,
            name: sec.name,
            level: "section",
            places,
            taken: cnt.taken,
            displayTaken: String(cnt.taken),
            held: cnt.held,
            displayHeld: String(cnt.held),
            left,
            displayLeft: places > 0 ? `${left} of ${places}` : "— (no capacity set)",
            shortDisplayLeft: places > 0 ? `${left} of ${places}` : "Not set",
            untrackedTaken: un.taken,
            untrackedHeld: un.held,
            untrackedNote,
            untrackedHref: buildDrillHref(canDrillPlaces && un.taken > 0, "/families", {
              intake: selectedIntakeId,
              section: sec.id,
              stage: "taken",
              capacity: "untracked",
            }),
            suppressed: null,
            href: buildDrillHref(canDrillPlaces && places > 0, "/families", {
              intake: selectedIntakeId,
              section: sec.id,
              stage: "taken",
              capacity: "tracked",
            }),
          };
        });
        placesLeft = { level: "section", rows, noIntakeSelectedNote: null };
      } else {
        // Grade level: exact Taken, Held and Left for every grade (including Leadership — Item 8!)
        const countsByGrade = new Map<string, { taken: number; held: number }>();
        for (const a of appPlaceRows) {
          if (!a.gradeId) continue;
          const prev = countsByGrade.get(a.gradeId) ?? { taken: 0, held: 0 };
          prev.taken += Number(a.taken);
          prev.held += Number(a.held);
          countsByGrade.set(a.gradeId, prev);
        }

        const rows: DashboardPlaceRow[] = gradeRows.map((g) => {
          const places = placesByGrade.get(g.id) ?? 0;
          const cnt = countsByGrade.get(g.id) ?? { taken: 0, held: 0 };
          const left = places > 0 ? Math.max(0, places - cnt.taken - cnt.held) : null;
          return {
            id: g.id,
            name: g.name,
            level: "grade",
            places,
            taken: cnt.taken,
            displayTaken: String(cnt.taken),
            held: cnt.held,
            displayHeld: String(cnt.held),
            left,
            displayLeft: places > 0 ? `${left} of ${places}` : "— (no capacity set)",
            shortDisplayLeft: places > 0 ? `${left} of ${places}` : "Not set",
            untrackedTaken: places === 0 ? cnt.taken : 0,
            untrackedHeld: places === 0 ? cnt.held : 0,
            untrackedNote: null,
            untrackedHref: null,
            suppressed: null,
            href: buildDrillHref(canDrillPlaces, "/families", {
              intake: selectedIntakeId,
              section: selectedSectionId,
              grade: g.id,
              stage: "taken",
            }),
          };
        });
        placesLeft = { level: "grade", rows, noIntakeSelectedNote: null };
      }
    }
  }

  // --- Lost reasons (Item 8: if aggregate-only and 0 < totalClosed < 5, show only "Fewer than 5 closed") ---
  let lostReasonsBlock: DashboardData["lostReasons"] = null;
  if (!isMarketingOnly) {
    const totalClosed = lostRes.reduce((sum, r) => sum + Number(r.cnt), 0);
    if (isAggregateOnly && totalClosed > 0 && totalClosed < 5) {
      hasSuppressedCells = true;
      lostReasonsBlock = {
        totalClosed: null,
        displayTotal: "Fewer than 5 closed",
        suppressedTotal: true,
        rows: [],
      };
    } else {
      const lostSup = isAggregateOnly
        ? computeSuppressionMap(lostRes.map((r) => Number(r.cnt)))
        : lostRes.map(() => null as SuppressionReason);

      const rows: DashboardLostReasonRow[] = lostRes
        .map((r, i) => {
          const cnt = Number(r.cnt);
          const sup = lostSup[i];
          if (sup) {
            hasSuppressedCells = true;
            return {
              reasonId: r.reasonId,
              label: r.label,
              count: null,
              displayCount: sup === "under_5" ? "< 5" : "Hidden",
              suppressed: sup,
              href: null,
            };
          }
          return {
            reasonId: r.reasonId,
            label: r.label,
            count: cnt,
            displayCount: String(cnt),
            suppressed: null,
            href: buildDrillHref(canDrill, "/families", {
              ...commonDrill,
              stage: "lost",
              lostReason: r.reasonId,
            }),
          };
        })
        // Hidden rows listed last so their position gives nothing away (Item 8)
        .sort((a, b) => {
          const ah = a.suppressed ? 1 : 0;
          const bh = b.suppressed ? 1 : 0;
          if (ah !== bh) return ah - bh;
          if (!ah) return (b.count ?? 0) - (a.count ?? 0);
          return a.label.localeCompare(b.label);
        });

      lostReasonsBlock = {
        totalClosed,
        displayTotal: `${totalClosed} closed, each with one reason.`,
        suppressedTotal: false,
        rows,
      };
    }
  }

  // --- Officers (NEVER sent to Leadership or Marketing; includes Unassigned, deactivated flag, & Missed) ---
  let officers: DashboardOfficerRow[] | null = null;
  if (!isAggregateOnly) {
    const builtOfficers: DashboardOfficerRow[] = [];
    for (const r of officerRes.rows as Array<{
      owner_id: string | null;
      name: string | null;
      user_status: string | null;
      open_count: number;
      median_first_reply_mins: number | null;
      targets_missed: number;
    }>) {
      const openCount = Number(r.open_count ?? 0);
      const targetsMissed = Number(r.targets_missed ?? 0);
      const med =
        r.median_first_reply_mins !== null && r.median_first_reply_mins !== undefined
          ? Math.round(Number(r.median_first_reply_mins))
          : null;

      if (!r.owner_id) {
        const unOv = unassignedOverdueRes.total;
        if (openCount === 0 && unOv === 0) continue;
        builtOfficers.push({
          ownerId: "unassigned",
          name: "Unassigned",
          isUnassigned: true,
          openCount,
          medianFirstReplyMins: med,
          medianFirstReplyLabel: formatWorkingDuration(med),
          targetsMissed,
          overdueCount: unOv,
          openHref: buildDrillHref(canDrill, "/families", {
            intake: selectedIntakeId,
            section: selectedSectionId,
            owner: "unassigned",
            stage: "open",
          }),
          overdueHref: buildDrillHref(canDrill, "/families", {
            intake: selectedIntakeId,
            section: selectedSectionId,
            owner: "unassigned",
            overdue: "1",
          }),
        });
      } else {
        const isDeactivated = r.user_status !== "active";
        const displayName =
          isDeactivated && openCount > 0 ? `${r.name ?? "Staff"} (deactivated)` : r.name ?? "Staff";
        const ov = overdueRes.byOwner.get(r.owner_id) ?? 0;
        builtOfficers.push({
          ownerId: r.owner_id,
          name: displayName,
          isDeactivated,
          openCount,
          medianFirstReplyMins: med,
          medianFirstReplyLabel: formatWorkingDuration(med),
          targetsMissed,
          overdueCount: ov,
          openHref: buildDrillHref(canDrill, "/families", {
            intake: selectedIntakeId,
            section: selectedSectionId,
            owner: r.owner_id,
            stage: "open",
          }),
          overdueHref: buildDrillHref(canDrill, "/families", {
            intake: selectedIntakeId,
            section: selectedSectionId,
            owner: r.owner_id,
            overdue: "1",
          }),
        });
      }
    }
    // Keep named officers first (by openCount DESC), Unassigned at the bottom
    officers = builtOfficers.sort((a, b) => {
      if (a.isUnassigned && !b.isUnassigned) return 1;
      if (!a.isUnassigned && b.isUnassigned) return -1;
      return b.openCount - a.openCount || a.name.localeCompare(b.name);
    });
  }

  // --- First reply by channel (RPT-05, Super Admin & Head of Admissions ONLY) ---
  let firstReplyByChannel: DashboardChannelReplyRow[] | null = null;
  if (canViewActivity) {
    const CHANNEL_LABELS: Record<string, string> = {
      website: "Website",
      email: "Email",
      telephone: "Telephone",
      walk_in: "Walk-in",
      open_day: "Open day",
      qr_code: "QR code",
      referral: "Referral",
      social_media: "Social media",
      other_manual: "Other",
    };
    firstReplyByChannel = (
      channelReplyRes.rows as Array<{
        channel: string;
        replies_due: number;
        targets_missed: number;
        median_first_reply_mins: number | null;
      }>
    )
      .map((r) => {
        const med =
          r.median_first_reply_mins !== null && r.median_first_reply_mins !== undefined
            ? Math.round(Number(r.median_first_reply_mins))
            : null;
        return {
          channel: r.channel,
          label: CHANNEL_LABELS[r.channel] ?? r.channel,
          medianFirstReplyMins: med,
          medianFirstReplyLabel: formatWorkingDuration(med),
          repliesDue: Number(r.replies_due ?? 0),
          targetsMissed: Number(r.targets_missed ?? 0),
        };
      })
      .sort((a, b) => b.repliesDue - a.repliesDue || a.label.localeCompare(b.label));
  }

  const dateRangeNote = earliestEnquiryDate
    ? `${formatLongDayMonth(earliestEnquiryDate)} to today`
    : "no enquiries yet";
  const intakeLabel =
    selectedIntakeId === "all" || selectedIntakeId === "not_chosen"
      ? selectedIntakeName
      : `${selectedIntakeName} intake`;
  const scopePrefix =
    selectedSectionId !== "all"
      ? `${selectedIntakeName} · ${selectedSectionName}`
      : intakeLabel;
  const baselineSubtitle = `${scopePrefix}, ${dateRangeNote}. This is year one, so these figures set the baseline.`;

  return {
    viewerRole: actor.role,
    isAggregateOnly,
    isMarketingOnly,
    isOfficerOwnOnly,
    canViewActivity,
    canExport,
    hasSuppressedCells,
    selectedIntakeId,
    selectedIntakeName,
    selectedSectionId,
    selectedSectionName,
    baselineSubtitle,
    earliestEnquiryDate,
    intakes: intakeRows,
    sections: sectionRows,
    summary,
    weeklyEnquiries: {
      weeks,
      currentWeekDaysSoFar,
    },
    funnel,
    sources,
    campaigns,
    placesLeft,
    lostReasons: lostReasonsBlock,
    officers,
    firstReplyByChannel,
  };
}

/**
 * RPT-07: Live activity feed (enquiries, replies, offers, enrolments).
 * Strictly Super Admin and Head of Admissions only.
 */
export async function getDashboardActivityFeed(
  actor: SessionUser,
  params: { intakeId?: string; sectionId?: string; limit?: number; offset?: number } = {}
): Promise<{ items: DashboardActivityItem[]; hasMore: boolean }> {
  if (actor.role !== "super_admin" && actor.role !== "head_of_admissions") {
    throw new ForbiddenError("Only Super Admin and Head of Admissions can view the activity feed.");
  }

  const limit = Math.min(50, Math.max(1, params.limit ?? 25));
  const offset = Math.max(0, params.offset ?? 0);

  const conds: SQL[] = [eq(families.status, "active")];
  if (params.intakeId && params.intakeId !== "all") {
    if (params.intakeId === "not_chosen") {
      conds.push(isNull(applications.intakeId));
    } else if (UUID_REGEX.test(params.intakeId)) {
      conds.push(eq(applications.intakeId, params.intakeId));
    }
  }
  if (params.sectionId && params.sectionId !== "all" && UUID_REGEX.test(params.sectionId)) {
    conds.push(eq(applications.sectionId, params.sectionId));
  }

  const rows = await db
    .select({
      id: activities.id,
      familyId: activities.familyId,
      applicationId: activities.applicationId,
      type: activities.type,
      summary: activities.summary,
      body: activities.body,
      outcome: activities.outcome,
      createdAt: activities.createdAt,
      actorName: users.name,
      childName: children.name,
      reference: applications.reference,
      familyDisplayName: families.displayName,
    })
    .from(activities)
    .innerJoin(families, eq(families.id, activities.familyId))
    .leftJoin(applications, eq(applications.id, activities.applicationId))
    .leftJoin(children, eq(children.id, applications.childId))
    .leftJoin(users, eq(users.id, activities.createdBy))
    .where(and(...conds))
    .orderBy(desc(activities.createdAt))
    .limit(limit + 1)
    .offset(offset);

  const hasMore = rows.length > limit;
  const sliced = rows.slice(0, limit);

  // Batch primary guardian names
  const famIds = Array.from(new Set(sliced.map((r) => r.familyId)));
  const guardMap = new Map<string, string>();
  if (famIds.length > 0) {
    const gRows = await db
      .select({ familyId: guardians.familyId, name: guardians.name })
      .from(guardians)
      .where(and(inArray(guardians.familyId, famIds), isNull(guardians.mergedIntoGuardianId)));
    for (const g of gRows) {
      if (!guardMap.has(g.familyId)) guardMap.set(g.familyId, g.name);
    }
  }

  return {
    items: sliced.map((r) => ({
      id: r.id,
      familyId: r.familyId,
      applicationId: r.applicationId,
      type: r.type,
      summary: r.summary,
      body: r.body,
      outcome: r.outcome,
      childName: r.childName ?? null,
      guardianName: guardMap.get(r.familyId) ?? r.familyDisplayName,
      reference: r.reference ?? null,
      actorName: r.actorName ?? "System",
      createdAt: r.createdAt.toISOString(),
    })),
    hasMore,
  };
}
