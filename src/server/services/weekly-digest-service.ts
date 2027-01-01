import { and, asc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { applications, digestDeliveries, digestRuns, families, users } from "@/db/schema";
import type { DigestDeliveryStatus } from "@/db/schema/digest";
import { EmailSendError, generateRfcMessageId } from "@/server/adapters/email-adapter";
import { getPublicBaseUrl } from "@/server/public-url";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import {
  computeSuppressionMap,
  getDashboardData,
  type SuppressionReason,
} from "./dashboard-service";
import { resolveEmailProviderForRecipientAsync } from "./mailbox-connection-service";
import { renderWeeklyDigest } from "./weekly-digest-email";
import { getNairobiParts, nairobiDateAtMins } from "./working-time";

/** Staff who get the digest. Super Admin can only preview it in Settings. */
const RECIPIENT_ROLES = ["head_of_admissions", "leadership"] as const;

const SEND_FROM_MINS = 7 * 60;
const SEND_UNTIL_MINS = 21 * 60;
/** If the server was down on Monday, the digest still goes out late, up to and including Wednesday. */
const LAST_LATE_DAY_OFFSET = 2;
const MAX_ATTEMPTS = 5;
/** A send that never reported back may have been delivered, so it is not tried again. */
const STUCK_SEND_MS = 10 * 60 * 1000;

const FUNNEL_STAGES_SHOWN = [
  "new",
  "application_started",
  "offer_issued",
  "accepted",
  "enrolled",
];

export interface DigestFigures {
  calculatedAt: string;
  lastWeekStart: string;
  lastWeekEnd: string;
  intakeName: string;
  enquiriesLastWeek: number;
  enquiriesWeekBefore: number;
  enquiriesTotal: number;
  noIntakeCount: number;
  funnel: Array<{ label: string; count: number; pctOfEnquiries: number | null }>;
  answeredWithinTarget: string;
  medianFirstReply: string;
  targetsMissed: string;
  overdueFollowUps: number;
  offersOutstanding: string;
  offersEndingThisWeek: string;
  places: Array<{ name: string; left: string }>;
  hasHiddenCounts: boolean;
}

function addDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function mondayOf(date: Date): { monday: string; dayOffset: number; minsOfDay: number } {
  const parts = getNairobiParts(date);
  const dayOffset = (parts.dow + 6) % 7;
  return { monday: addDays(parts.ymd, -dayOffset), dayOffset, minsOfDay: parts.minsOfDay };
}

function displayCount(count: number, hidden: SuppressionReason): string {
  if (hidden === "under_5") return "Fewer than 5";
  return hidden === "complementary" ? "Hidden" : String(count);
}

/** The Dashboard as Leadership sees it. Only officers' figures depend on who the viewer is. */
const LEADERSHIP_VIEWER: SessionUser = {
  id: "00000000-0000-0000-0000-000000000000",
  name: "Monday digest",
  email: "",
  role: "leadership",
  sectionSlugs: [],
  totpEnabled: false,
  sessionId: "weekly-digest",
  twoFactorVerified: true,
};

/**
 * Figures for the digest, read from the Dashboard as Leadership sees it when they open it
 * (default intake, all sections). Two figures are not on that Dashboard, missed reply targets
 * and offers waiting for an answer, so small counts of those are hidden.
 */
export async function buildDigestFigures(
  now = new Date(),
  opts: { skipMaintenance?: boolean } = {}
): Promise<DigestFigures> {
  const data = await getDashboardData(LEADERSHIP_VIEWER, {
    now,
    skipMaintenance: opts.skipMaintenance,
  });
  const { monday } = mondayOf(now);
  const lastWeekStart = addDays(monday, -7);
  const countForWeek = (weekStart: string) =>
    data.weeklyEnquiries.weeks.find((w) => w.weekStart === weekStart)?.count ?? 0;

  const repliesDue = data.summary.repliesDue ?? 0;
  const missed = repliesDue - (data.summary.repliesOnTarget ?? 0);

  const offers = (data.placesLeft?.rows ?? []).reduce(
    (sum, r) => sum + r.held + r.untrackedHeld,
    0
  );
  const [ending] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(applications)
    .innerJoin(families, eq(families.id, applications.familyId))
    .where(
      and(
        eq(families.status, "active"),
        eq(applications.stage, "offer_issued"),
        isNull(applications.offerLapsedAt),
        isNotNull(applications.sectionId),
        lt(applications.offerExpiresAt, nairobiDateAtMins(addDays(monday, 7), 0)),
        data.selectedIntakeId === "all"
          ? undefined
          : eq(applications.intakeId, data.selectedIntakeId)
      )
    );
  const offersEnding = Number(ending.count);
  // Next to an exact total, the offers that are not ending could be worked out by subtraction.
  const endingHidden = computeSuppressionMap([offersEnding, offers - offersEnding])[0];
  const [missedHidden] = computeSuppressionMap([missed]);
  const [offersHidden] = computeSuppressionMap([offers]);

  return {
    calculatedAt: now.toISOString(),
    lastWeekStart,
    lastWeekEnd: addDays(monday, -1),
    intakeName: data.selectedIntakeName,
    enquiriesLastWeek: countForWeek(lastWeekStart),
    enquiriesWeekBefore: countForWeek(addDays(monday, -14)),
    enquiriesTotal: data.summary.enquiries,
    noIntakeCount: data.selectedIntakeId === "all" ? 0 : data.summary.noIntakeCount,
    funnel: (data.funnel?.rows ?? [])
      .filter((r) => FUNNEL_STAGES_SHOWN.includes(r.stage))
      .map(({ label, count, pctOfEnquiries }) => ({ label, count, pctOfEnquiries })),
    answeredWithinTarget: data.summary.answeredWithinTargetLabel,
    medianFirstReply: data.summary.medianFirstReplyLabel,
    targetsMissed: repliesDue === 0 ? "No replies due yet" : displayCount(missed, missedHidden),
    overdueFollowUps: data.summary.overdueFollowUps ?? 0,
    offersOutstanding: displayCount(offers, offersHidden),
    offersEndingThisWeek: displayCount(offersEnding, endingHidden),
    places: (data.placesLeft?.rows ?? []).map((r) => ({
      name: r.name,
      left: r.shortDisplayLeft,
    })),
    hasHiddenCounts: Boolean(missedHidden || offersHidden || endingHidden),
  };
}

function activeRecipients() {
  return db
    .select({ id: users.id, name: users.name, email: users.email, role: users.role })
    .from(users)
    .where(and(eq(users.status, "active"), inArray(users.role, [...RECIPIENT_ROLES])))
    .orderBy(asc(users.name));
}

export interface DigestRunResult {
  outcome: "not_due" | "no_recipients" | "processed";
  weekStart: string;
  sent: number;
  failed: number;
  uncertain: number;
}

/**
 * Sends this week's digest if it is due. Safe to call as often as you like, and from two
 * processes at once: the week and each person are claimed in the database before sending.
 * This is internal, so it is the only email that leaves without a person releasing it.
 */
export async function sendDueWeeklyDigest(
  now = new Date(),
  opts: { skipMaintenance?: boolean } = {}
): Promise<DigestRunResult> {
  const { monday, dayOffset, minsOfDay } = mondayOf(now);
  const result: DigestRunResult = {
    outcome: "not_due",
    weekStart: monday,
    sent: 0,
    failed: 0,
    uncertain: 0,
  };
  if (
    dayOffset > LAST_LATE_DAY_OFFSET ||
    minsOfDay < SEND_FROM_MINS ||
    minsOfDay >= SEND_UNTIL_MINS
  ) {
    return result;
  }

  let [run] = await db.select().from(digestRuns).where(eq(digestRuns.weekStart, monday));
  if (!run) {
    const recipients = await activeRecipients();
    if (recipients.length === 0) return { ...result, outcome: "no_recipients" };

    const figures = await buildDigestFigures(now, opts);
    await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(digestRuns)
        .values({ weekStart: monday, figuresJson: figures, calculatedAt: now })
        .onConflictDoNothing()
        .returning();
      if (!created) return;
      await tx
        .insert(digestDeliveries)
        .values(recipients.map((r) => ({ weekStart: monday, userId: r.id })));
    });
    [run] = await db.select().from(digestRuns).where(eq(digestRuns.weekStart, monday));
  }
  result.outcome = "processed";

  const stuck = await db
    .update(digestDeliveries)
    .set({ status: "uncertain", errorMessage: "The job stopped while sending." })
    .where(
      and(
        eq(digestDeliveries.weekStart, monday),
        eq(digestDeliveries.status, "sending"),
        lt(digestDeliveries.claimedAt, new Date(Date.now() - STUCK_SEND_MS))
      )
    )
    .returning({ id: digestDeliveries.id });
  result.uncertain += stuck.length;

  const waiting = and(
    or(eq(digestDeliveries.status, "pending"), eq(digestDeliveries.status, "failed")),
    lt(digestDeliveries.attemptCount, MAX_ATTEMPTS)
  );
  const due = await db
    .select({
      id: digestDeliveries.id,
      email: users.email,
      role: users.role,
      userStatus: users.status,
    })
    .from(digestDeliveries)
    .innerJoin(users, eq(users.id, digestDeliveries.userId))
    .where(and(eq(digestDeliveries.weekStart, monday), waiting));

  const email = renderWeeklyDigest(run.figuresJson, getPublicBaseUrl());

  for (const d of due) {
    const stillRecipient =
      d.userStatus === "active" && (RECIPIENT_ROLES as readonly string[]).includes(d.role);
    const [claimed] = await db
      .update(digestDeliveries)
      .set(
        stillRecipient
          ? {
              status: "sending",
              toEmail: d.email,
              claimedAt: new Date(),
              attemptCount: sql`${digestDeliveries.attemptCount} + 1`,
            }
          : { status: "skipped", errorMessage: "No longer an active recipient." }
      )
      .where(and(eq(digestDeliveries.id, d.id), waiting))
      .returning({ id: digestDeliveries.id });
    if (!claimed || !stillRecipient) continue;

    let outcome: Partial<typeof digestDeliveries.$inferInsert> & { status: DigestDeliveryStatus };
    try {
      const { provider } = await resolveEmailProviderForRecipientAsync(d.email).catch((err) => {
        // Nothing was sent yet, so it is safe to try again once the mailbox settings are fixed.
        throw new EmailSendError(
          err instanceof Error ? err.message : "The mailbox settings could not be read.",
          "rejected_before_accept"
        );
      });
      const sent = await provider.sendEmail({
        rfcMessageId: generateRfcMessageId(),
        to: d.email,
        subject: email.subject,
        bodyText: email.text,
        bodyHtml: email.html,
      });
      outcome = {
        status: "sent",
        sentAt: sent.sentAt,
        deliveryMode: sent.deliveryMode,
        externalMessageId: sent.externalMessageId,
        errorMessage: null,
      };
      result.sent += 1;
    } catch (err) {
      const refused = err instanceof EmailSendError && err.kind === "rejected_before_accept";
      outcome = {
        status: refused ? "failed" : "uncertain",
        errorMessage: err instanceof Error ? err.message : "Unknown error",
      };
      result[refused ? "failed" : "uncertain"] += 1;
    }
    await db.update(digestDeliveries).set(outcome).where(eq(digestDeliveries.id, d.id));
  }

  if (result.sent + result.failed + result.uncertain > 0) {
    await logAudit({
      action: "digest.weekly_processed",
      entityType: "weekly_digest",
      entityId: monday,
      afterJson: { sent: result.sent, failed: result.failed, uncertain: result.uncertain },
    });
  }
  return result;
}

export interface DigestOverview {
  recipients: Array<{ id: string; name: string; email: string; role: string }>;
  lastRun: {
    weekStart: string;
    calculatedAt: string;
    deliveries: Array<{
      name: string;
      status: DigestDeliveryStatus;
      sentAt: string | null;
      deliveryMode: string | null;
      errorMessage: string | null;
    }>;
  } | null;
}

/** Who gets the digest and how the last one went, for Settings. */
export async function getDigestOverview(): Promise<DigestOverview> {
  const recipients = await activeRecipients();
  const [run] = await db
    .select({ weekStart: digestRuns.weekStart, calculatedAt: digestRuns.calculatedAt })
    .from(digestRuns)
    .orderBy(sql`${digestRuns.weekStart} DESC`)
    .limit(1);
  if (!run) return { recipients, lastRun: null };

  const deliveries = await db
    .select({
      name: users.name,
      status: digestDeliveries.status,
      sentAt: digestDeliveries.sentAt,
      deliveryMode: digestDeliveries.deliveryMode,
      errorMessage: digestDeliveries.errorMessage,
    })
    .from(digestDeliveries)
    .innerJoin(users, eq(users.id, digestDeliveries.userId))
    .where(eq(digestDeliveries.weekStart, run.weekStart))
    .orderBy(asc(users.name));

  return {
    recipients,
    lastRun: {
      weekStart: run.weekStart,
      calculatedAt: run.calculatedAt.toISOString(),
      deliveries: deliveries.map((d) => ({ ...d, sentAt: d.sentAt?.toISOString() ?? null })),
    },
  };
}

/** What the digest would say if it were sent now. */
export async function previewWeeklyDigest(now = new Date()) {
  return renderWeeklyDigest(await buildDigestFigures(now), getPublicBaseUrl());
}
