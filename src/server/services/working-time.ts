import { db } from "@/db";
import { publicHolidays, workingHours } from "@/db/schema";

const EAT_OFFSET_MS = 3 * 60 * 60 * 1000; // Africa/Nairobi is UTC+3 year-round (no DST)

export interface DaySchedule {
  isOpen: boolean;
  openMins: number; // minutes from midnight Nairobi (e.g. 08:00 = 480)
  closeMins: number; // minutes from midnight Nairobi (e.g. 17:00 = 1020)
}

export interface WorkingCalendar {
  days: Record<number, DaySchedule>; // 0=Sun..6=Sat
  holidays: Set<string>; // YYYY-MM-DD in Africa/Nairobi
}

export const DEFAULT_WORKING_DAYS: Record<number, DaySchedule> = {
  0: { isOpen: false, openMins: 480, closeMins: 1020 }, // Sun closed
  1: { isOpen: true, openMins: 480, closeMins: 1020 }, // Mon 08:00-17:00
  2: { isOpen: true, openMins: 480, closeMins: 1020 }, // Tue
  3: { isOpen: true, openMins: 480, closeMins: 1020 }, // Wed
  4: { isOpen: true, openMins: 480, closeMins: 1020 }, // Thu
  5: { isOpen: true, openMins: 480, closeMins: 1020 }, // Fri
  6: { isOpen: true, openMins: 480, closeMins: 780 }, // Sat 08:00-13:00
};

export function parseTimeToMins(hhmm: string | null | undefined, fallback: number): number {
  if (!hhmm) return fallback;
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return fallback;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return fallback;
  return h * 60 + m;
}

export function getNairobiParts(date: Date): {
  year: number;
  month: number;
  day: number;
  dow: number;
  minsOfDay: number;
  ymd: string;
} {
  const shifted = new Date(date.getTime() + EAT_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const dow = shifted.getUTCDay();
  const minsOfDay =
    shifted.getUTCHours() * 60 +
    shifted.getUTCMinutes() +
    shifted.getUTCSeconds() / 60;
  const ymd = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { year, month, day, dow, minsOfDay, ymd };
}

export function nairobiDateAtMins(ymd: string, minsFromMidnight: number): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  const wholeMins = Math.floor(minsFromMidnight);
  const secs = Math.round((minsFromMidnight - wholeMins) * 60);
  const utcMs =
    Date.UTC(y, m - 1, d, Math.floor(wholeMins / 60), wholeMins % 60, secs) -
    EAT_OFFSET_MS;
  return new Date(utcMs);
}

function nextYmd(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")}`;
}

function dowForYmd(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function isWorkingDay(ymd: string, cal: WorkingCalendar): boolean {
  if (cal.holidays.has(ymd)) return false;
  const sched = cal.days[dowForYmd(ymd)] ?? DEFAULT_WORKING_DAYS[dowForYmd(ymd)];
  return Boolean(sched?.isOpen && sched.closeMins > sched.openMins);
}

export function getDaySchedule(ymd: string, cal: WorkingCalendar): DaySchedule {
  const dow = dowForYmd(ymd);
  return cal.days[dow] ?? DEFAULT_WORKING_DAYS[dow];
}

/**
 * Adds `workingMinutes` to `start` counting only open working hours in Africa/Nairobi,
 * pausing outside working hours and on Kenyan public holidays.
 */
export function addWorkingMinutes(
  start: Date,
  workingMinutes: number,
  cal: WorkingCalendar
): Date {
  if (workingMinutes <= 0) return new Date(start.getTime());

  let remaining = workingMinutes;
  const parts = getNairobiParts(start);
  let ymd = parts.ymd;
  let cursorMins = parts.minsOfDay;

  for (let guard = 0; guard < 180; guard++) {
    if (isWorkingDay(ymd, cal)) {
      const sched = getDaySchedule(ymd, cal);
      const effectiveStart = Math.max(cursorMins, sched.openMins);
      if (effectiveStart < sched.closeMins) {
        const availableToday = sched.closeMins - effectiveStart;
        if (remaining <= availableToday) {
          return nairobiDateAtMins(ymd, effectiveStart + remaining);
        }
        remaining -= availableToday;
      }
    }
    ymd = nextYmd(ymd);
    cursorMins = 0;
  }

  return new Date(start.getTime() + workingMinutes * 60_000);
}

/**
 * Adds `workingDays` open non-holiday working days in Africa/Nairobi while keeping a valid
 * working-hours time of day:
 * - If `start` is during working hours, keeps the same time of day (clamped inside the target day's open window).
 * - If `start` is before opening or after closing (or on a closed day/holiday), uses the target day's opening time.
 * Always returns a Date strictly inside working hours (`isWithinWorkingHours === true`).
 */
export function addWorkingDaysKeepingTime(
  start: Date,
  workingDays: number,
  cal: WorkingCalendar
): Date {
  const parts = getNairobiParts(start);
  const startIsOpenDay = isWorkingDay(parts.ymd, cal);
  const startSched = getDaySchedule(parts.ymd, cal);
  const startedDuringHours =
    startIsOpenDay &&
    parts.minsOfDay >= startSched.openMins &&
    parts.minsOfDay < startSched.closeMins;

  let ymd = parts.ymd;
  let remaining = Math.max(1, Math.floor(workingDays));

  for (let guard = 0; guard < 120; guard++) {
    ymd = nextYmd(ymd);
    if (isWorkingDay(ymd, cal)) {
      remaining -= 1;
      if (remaining === 0) {
        const sched = getDaySchedule(ymd, cal);
        const latestSafe = Math.max(sched.openMins, sched.closeMins - 30);
        const targetMins = startedDuringHours
          ? Math.min(Math.max(Math.floor(parts.minsOfDay), sched.openMins), latestSafe)
          : sched.openMins;
        return nairobiDateAtMins(ymd, targetMins);
      }
    }
  }

  return addWorkingMinutes(start, workingDays * 9 * 60, cal);
}

/**
 * Computes "same working day" deadline (used for telephone / walk-in / open-day follow-ups):
 * - If logged on an open day with >= 60 working minutes left before close, due at today's close.
 * - If logged within the last 60 minutes before close or outside working hours, rolls to 10:00 AM
 *   (or 2 hours after open) on the next open working day.
 */
export function computeSameDayDue(
  start: Date,
  cal: WorkingCalendar,
  minGraceMinutes = 60
): Date {
  const parts = getNairobiParts(start);
  let ymd = parts.ymd;

  if (isWorkingDay(ymd, cal)) {
    const sched = getDaySchedule(ymd, cal);
    const effectiveStart = Math.max(parts.minsOfDay, sched.openMins);
    if (sched.closeMins - effectiveStart >= minGraceMinutes) {
      return nairobiDateAtMins(ymd, sched.closeMins);
    }
  }

  // Roll to 10:00 AM (open + 120m, capped at close) on next open working day
  for (let guard = 0; guard < 60; guard++) {
    ymd = nextYmd(ymd);
    if (isWorkingDay(ymd, cal)) {
      const sched = getDaySchedule(ymd, cal);
      const targetMins = Math.min(sched.closeMins, Math.max(sched.openMins + 120, 600));
      return nairobiDateAtMins(ymd, targetMins);
    }
  }

  return addWorkingMinutes(start, 120, cal);
}

export function computeChannelResponseDue(
  start: Date,
  _channel: string,
  targetWorkingMinutes: number,
  cal: WorkingCalendar
): Date {
  // targetWorkingMinutes === 0 means "Same working day" (closing time, or 10:00 AM next working day within 60m grace)
  if (targetWorkingMinutes <= 0) {
    return computeSameDayDue(start, cal, 60);
  }
  return addWorkingMinutes(start, targetWorkingMinutes, cal);
}

/**
 * Returns true if `date` falls inside open working hours in Africa/Nairobi (not a holiday or closed day).
 */
export function isWithinWorkingHours(date: Date, cal: WorkingCalendar): boolean {
  const parts = getNairobiParts(date);
  if (!isWorkingDay(parts.ymd, cal)) return false;
  const sched = getDaySchedule(parts.ymd, cal);
  return parts.minsOfDay >= sched.openMins && parts.minsOfDay < sched.closeMins;
}

/**
 * Returns `date` if currently within working hours, otherwise the exact next Nairobi open timestamp.
 */
export function getNextWorkingOpenTime(date: Date, cal: WorkingCalendar): Date {
  const parts = getNairobiParts(date);
  if (isWorkingDay(parts.ymd, cal)) {
    const sched = getDaySchedule(parts.ymd, cal);
    if (parts.minsOfDay < sched.openMins) {
      return nairobiDateAtMins(parts.ymd, sched.openMins);
    }
    if (parts.minsOfDay < sched.closeMins) {
      return new Date(date.getTime());
    }
  }
  let ymd = parts.ymd;
  for (let guard = 0; guard < 90; guard++) {
    ymd = nextYmd(ymd);
    if (isWorkingDay(ymd, cal)) {
      const sched = getDaySchedule(ymd, cal);
      return nairobiDateAtMins(ymd, sched.openMins);
    }
  }
  return new Date(date.getTime());
}

const SHORT_DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function formatMinsAs12Hour(minsFromMidnight: number): string {
  const whole = Math.round(minsFromMidnight);
  const h24 = Math.floor(whole / 60) % 24;
  const m = whole % 60;
  const suffix = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

export function formatNairobiShortDayTime(date: Date): string {
  const parts = getNairobiParts(date);
  return `${SHORT_DAY_NAMES[parts.dow]} ${formatMinsAs12Hour(parts.minsOfDay)}`;
}

export function formatWorkingHoursSummary(
  rows: Array<{
    dayOfWeek: number;
    isOpen: boolean;
    openTime: string | null;
    closeTime: string | null;
  }>
): string {
  // Display Mon..Sat, then Sun if open
  const order = [1, 2, 3, 4, 5, 6, 0];
  const byDow = new Map(rows.map((r) => [r.dayOfWeek, r]));
  const groups: Array<{ startDow: number; endDow: number; label: string }> = [];

  for (const dow of order) {
    const r = byDow.get(dow);
    if (!r || !r.isOpen || !r.openTime || !r.closeTime) continue;
    const openStr = formatMinsAs12Hour(parseTimeToMins(r.openTime, 480));
    const closeStr = formatMinsAs12Hour(parseTimeToMins(r.closeTime, 1020));
    const label = `${openStr}–${closeStr}`;
    const prev = groups[groups.length - 1];
    // Merge consecutive Mon..Sat days with the same open/close times
    if (prev && prev.label === label && dow !== 0 && prev.endDow === dow - 1) {
      prev.endDow = dow;
    } else {
      groups.push({ startDow: dow, endDow: dow, label });
    }
  }

  if (groups.length === 0) return "No open working hours configured";
  return groups
    .map((g) =>
      g.startDow === g.endDow
        ? `${SHORT_DAY_NAMES[g.startDow]} ${g.label}`
        : `${SHORT_DAY_NAMES[g.startDow]}–${SHORT_DAY_NAMES[g.endDow]} ${g.label}`
    )
    .join(", ");
}

/**
 * Returns exact working minutes elapsed between `start` and `end` (in Africa/Nairobi).
 * Returns negative if `end < start`.
 */
export function workingMinutesBetween(
  start: Date,
  end: Date,
  cal: WorkingCalendar
): number {
  if (end.getTime() === start.getTime()) return 0;
  if (end.getTime() < start.getTime()) {
    return -workingMinutesBetween(end, start, cal);
  }

  const startParts = getNairobiParts(start);
  const endParts = getNairobiParts(end);

  let total = 0;
  let ymd = startParts.ymd;

  for (let guard = 0; guard < 400; guard++) {
    if (isWorkingDay(ymd, cal)) {
      const sched = getDaySchedule(ymd, cal);
      const from = ymd === startParts.ymd ? Math.max(startParts.minsOfDay, sched.openMins) : sched.openMins;
      const to = ymd === endParts.ymd ? Math.min(endParts.minsOfDay, sched.closeMins) : sched.closeMins;
      if (to > from) {
        total += to - from;
      }
    }
    if (ymd === endParts.ymd) break;
    ymd = nextYmd(ymd);
  }

  return Math.round(total);
}

/**
 * Counts Nairobi working days between `now`'s calendar date and `target`'s calendar date:
 * 0 = same day (expires today), 1 = next working day (tomorrow / next open day), N = N working days.
 */
export function countWorkingDaysBetween(
  now: Date,
  target: Date,
  cal: WorkingCalendar
): number {
  const startYmd = getNairobiParts(now).ymd;
  const endYmd = getNairobiParts(target).ymd;
  if (endYmd <= startYmd) return 0;

  let count = 0;
  let ymd = startYmd;
  for (let guard = 0; guard < 180; guard++) {
    ymd = nextYmd(ymd);
    if (isWorkingDay(ymd, cal)) {
      count += 1;
    }
    if (ymd >= endYmd) break;
  }
  return count;
}

/**
 * Adds `workingDays` Nairobi working days and sets the time to `hourNairobi`:00 EAT.
 */
export function addWorkingDaysAtHour(
  start: Date,
  workingDays: number,
  cal: WorkingCalendar,
  hourNairobi = 9
): Date {
  let ymd = getNairobiParts(start).ymd;
  let remaining = Math.max(1, workingDays);
  for (let guard = 0; guard < 90 && remaining > 0; guard++) {
    ymd = nextYmd(ymd);
    if (isWorkingDay(ymd, cal)) {
      remaining -= 1;
    }
  }
  const sched = getDaySchedule(ymd, cal);
  const mins = Math.min(sched.closeMins, Math.max(sched.openMins, hourNairobi * 60));
  return nairobiDateAtMins(ymd, mins);
}

/**
 * Formats remaining working minutes for the UI pill (positive = left, 0 = Due now, negative = over target).
 * When `now` and `cal` are supplied and the clock is currently paused (outside working hours / holiday),
 * appends ", starts <Day Time>".
 */
export function formatWorkingClockLabel(
  minsRemaining: number,
  options?: { now?: Date; cal?: WorkingCalendar; dueAt?: Date }
): string {
  const rounded = Math.round(minsRemaining);
  if (rounded === 0) {
    if (options?.now && options?.dueAt && options.now.getTime() > options.dueAt.getTime()) {
      return "Over target";
    }
    return "Due now";
  }

  const abs = Math.abs(rounded);
  const hrs = Math.floor(abs / 60);
  const mins = abs % 60;

  if (rounded < 0) {
    const dur =
      hrs > 0 && mins > 0
        ? `${hrs} hr${hrs === 1 ? "" : "s"} ${mins} min`
        : hrs > 0
          ? `${hrs} hr${hrs === 1 ? "" : "s"}`
          : `${mins} min`;
    return `${dur} over target`;
  }

  const dur =
    hrs > 0 && mins > 0
      ? `${hrs} working hr${hrs === 1 ? "" : "s"} ${mins} min`
      : hrs > 0
        ? `${hrs} working hr${hrs === 1 ? "" : "s"}`
        : `${mins} min`;

  if (options?.now && options?.cal && !isWithinWorkingHours(options.now, options.cal)) {
    const nextOpen = getNextWorkingOpenTime(options.now, options.cal);
    return `${dur} left, starts ${formatNairobiShortDayTime(nextOpen)}`;
  }

  return `${dur} left`;
}

type DbOrTx = Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db;

export async function loadWorkingCalendarFromDb(tx: DbOrTx = db): Promise<WorkingCalendar> {
  const [whRows, holRows] = await Promise.all([
    tx.select().from(workingHours),
    tx.select().from(publicHolidays),
  ]);

  const days: Record<number, DaySchedule> = { ...DEFAULT_WORKING_DAYS };
  for (const row of whRows) {
    const def = DEFAULT_WORKING_DAYS[row.dayOfWeek] ?? {
      isOpen: false,
      openMins: 480,
      closeMins: 1020,
    };
    days[row.dayOfWeek] = {
      isOpen: row.isOpen,
      openMins: parseTimeToMins(row.openTime, def.openMins),
      closeMins: parseTimeToMins(row.closeTime, def.closeMins),
    };
  }

  const holidays = new Set<string>(holRows.map((h) => String(h.holidayDate)));
  return { days, holidays };
}
