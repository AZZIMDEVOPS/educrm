import { eq } from "drizzle-orm";
import { db } from "@/db";
import { publicHolidays, systemSettings } from "@/db/schema";
import { getNairobiParts } from "./working-time";

export interface QuietHoursConfig {
  /** HH:MM in Africa/Nairobi (default "21:00") */
  start: string;
  /** HH:MM in Africa/Nairobi (default "07:00") */
  end: string;
  pauseOnHolidays: boolean;
  pauseOnSundays: boolean;
}

export const DEFAULT_QUIET_HOURS: QuietHoursConfig = {
  start: "21:00",
  end: "07:00",
  pauseOnHolidays: true,
  pauseOnSundays: false,
};

function parseHm(hm: string, fallbackMins: number): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm.trim());
  if (!m) return fallbackMins;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallbackMins;
  return h * 60 + min;
}

function nairobiYmdAtMinutes(ymd: string, minsFromMidnight: number): Date {
  const [y, mo, d] = ymd.split("-").map(Number);
  const hh = Math.floor(minsFromMidnight / 60);
  const mm = minsFromMidnight % 60;
  // Africa/Nairobi is always UTC+3 (no DST)
  return new Date(Date.UTC(y, mo - 1, d, hh - 3, mm, 0, 0));
}

function addDaysToYmd(ymd: string, delta: number): string {
  const [y, mo, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d + delta));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

function dowForYmd(ymd: string): number {
  const [y, mo, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay(); // 0 = Sunday
}

export async function getQuietHoursConfig(): Promise<QuietHoursConfig> {
  const [row] = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.key, "quiet_hours"))
    .limit(1);

  if (!row || !row.value || typeof row.value !== "object") {
    return { ...DEFAULT_QUIET_HOURS };
  }
  const v = row.value as Partial<QuietHoursConfig>;
  return {
    start: typeof v.start === "string" && /^\d{2}:\d{2}$/.test(v.start) ? v.start : DEFAULT_QUIET_HOURS.start,
    end: typeof v.end === "string" && /^\d{2}:\d{2}$/.test(v.end) ? v.end : DEFAULT_QUIET_HOURS.end,
    pauseOnHolidays: typeof v.pauseOnHolidays === "boolean" ? v.pauseOnHolidays : true,
    pauseOnSundays: typeof v.pauseOnSundays === "boolean" ? v.pauseOnSundays : false,
  };
}

export async function getHolidaySet(): Promise<Set<string>> {
  const rows = await db.select({ holidayDate: publicHolidays.holidayDate }).from(publicHolidays);
  return new Set(rows.map((r) => r.holidayDate));
}

/**
 * Pure check: is `date` inside quiet hours (Africa/Nairobi), a public holiday, or a paused Sunday?
 */
export function isInQuietHours(
  date: Date,
  config: QuietHoursConfig,
  holidaySet: Set<string>
): { inQuietHours: boolean; reason: string | null } {
  const parts = getNairobiParts(date);
  if (config.pauseOnHolidays && holidaySet.has(parts.ymd)) {
    return { inQuietHours: true, reason: "Public holiday" };
  }
  if (config.pauseOnSundays && parts.dow === 0) {
    return { inQuietHours: true, reason: "Sunday pause" };
  }

  const startMins = parseHm(config.start, 21 * 60);
  const endMins = parseHm(config.end, 7 * 60);
  const curMins = parts.minsOfDay;

  // Overnight window (e.g. 21:00 to 07:00)
  if (startMins > endMins) {
    if (curMins >= startMins || curMins < endMins) {
      return { inQuietHours: true, reason: "Quiet hours (9:00 PM to 7:00 AM)" };
    }
  } else if (startMins < endMins) {
    if (curMins >= startMins && curMins < endMins) {
      return { inQuietHours: true, reason: "Quiet hours" };
    }
  }

  return { inQuietHours: false, reason: null };
}

/**
 * Pure calculation: returns the exact next allowed send Date in Africa/Nairobi.
 * If `date` is already outside quiet hours, returns `date`.
 * Otherwise advances to the next non-holiday (and non-Sunday if configured) day at `config.end` (07:00 EAT).
 */
export function getNextAllowedSendTime(
  date: Date,
  config: QuietHoursConfig,
  holidaySet: Set<string>
): Date {
  if (!isInQuietHours(date, config, holidaySet).inQuietHours) {
    return date;
  }

  const parts = getNairobiParts(date);
  const endMins = parseHm(config.end, 7 * 60);
  const curMins = parts.minsOfDay;

  // Determine the first candidate day:
  // - If today is NOT a holiday/paused-Sunday and curMins < endMins (e.g. 5:30 AM), today at 07:00 is allowed.
  // - Otherwise start checking from tomorrow at 07:00.
  const todayBlocked =
    (config.pauseOnHolidays && holidaySet.has(parts.ymd)) ||
    (config.pauseOnSundays && parts.dow === 0);

  let candidateYmd = !todayBlocked && curMins < endMins ? parts.ymd : addDaysToYmd(parts.ymd, 1);

  for (let guard = 0; guard < 30; guard++) {
    const isHol = config.pauseOnHolidays && holidaySet.has(candidateYmd);
    const isSun = config.pauseOnSundays && dowForYmd(candidateYmd) === 0;
    if (!isHol && !isSun) {
      return nairobiYmdAtMinutes(candidateYmd, endMins);
    }
    candidateYmd = addDaysToYmd(candidateYmd, 1);
  }

  return nairobiYmdAtMinutes(candidateYmd, endMins);
}
