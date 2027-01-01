import { asc } from "drizzle-orm";
import { db } from "@/db";
import { publicHolidays, workingHours } from "@/db/schema";

const NAIROBI_OFFSET_MS = 3 * 60 * 60 * 1000; // Africa/Nairobi is UTC+3 year-round (no DST)

interface DaySchedule {
  isOpen: boolean;
  openMin: number;
  closeMin: number;
}

function parseHm(hm: string | null): number {
  if (!hm) return 0;
  const [h, m] = hm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

function toNairobiDateParts(utcDate: Date) {
  const shifted = new Date(utcDate.getTime() + NAIROBI_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const dayOfWeek = shifted.getUTCDay();
  const minutesOfDay = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
  const isoDate = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { year, month, day, dayOfWeek, minutesOfDay, isoDate };
}

function fromNairobiParts(year: number, month: number, day: number, minutesOfDay: number): Date {
  const h = Math.floor(minutesOfDay / 60);
  const m = minutesOfDay % 60;
  const utcMs = Date.UTC(year, month - 1, day, h, m, 0, 0) - NAIROBI_OFFSET_MS;
  return new Date(utcMs);
}

async function loadCalendarConfig() {
  const [hoursRows, holidayRows] = await Promise.all([
    db.select().from(workingHours).orderBy(asc(workingHours.dayOfWeek)),
    db.select().from(publicHolidays),
  ]);

  const schedule = new Map<number, DaySchedule>();
  for (const h of hoursRows) {
    schedule.set(h.dayOfWeek, {
      isOpen: h.isOpen,
      openMin: parseHm(h.openTime),
      closeMin: parseHm(h.closeTime),
    });
  }
  // Fallback Mon-Fri 8-17, Sat 8-13 if table empty
  if (schedule.size === 0) {
    for (let d = 1; d <= 5; d++) schedule.set(d, { isOpen: true, openMin: 480, closeMin: 1020 });
    schedule.set(6, { isOpen: true, openMin: 480, closeMin: 780 });
    schedule.set(0, { isOpen: false, openMin: 0, closeMin: 0 });
  }

  const holidaySet = new Set(holidayRows.map((h) => h.holidayDate));
  return { schedule, holidaySet };
}

/**
 * Adds working minutes in Africa/Nairobi time, pausing outside working hours and on Kenyan public holidays.
 */
export async function addWorkingMinutes(startUtc: Date, workingMins: number): Promise<Date> {
  const { schedule, holidaySet } = await loadCalendarConfig();
  let remaining = Math.max(0, Math.round(workingMins));
  let cursor = new Date(startUtc.getTime());

  for (let guard = 0; guard < 60 && remaining > 0; guard++) {
    const p = toNairobiDateParts(cursor);
    const dayCfg = schedule.get(p.dayOfWeek);

    if (!dayCfg?.isOpen || holidaySet.has(p.isoDate) || p.minutesOfDay >= dayCfg.closeMin) {
      // Advance to next day's midnight Nairobi time
      cursor = fromNairobiParts(p.year, p.month, p.day + 1, 0);
      continue;
    }

    const startMin = Math.max(p.minutesOfDay, dayCfg.openMin);
    const available = dayCfg.closeMin - startMin;

    if (remaining <= available) {
      return fromNairobiParts(p.year, p.month, p.day, startMin + remaining);
    }

    remaining -= available;
    cursor = fromNairobiParts(p.year, p.month, p.day + 1, 0);
  }

  return cursor;
}

/**
 * Returns the next working day at a given Nairobi hour (default 10:00 AM EAT)
 * for automatic default follow-up scheduling.
 */
export async function nextWorkingDayAt(startUtc: Date, hourNairobi = 10): Promise<Date> {
  const { schedule, holidaySet } = await loadCalendarConfig();
  const base = toNairobiDateParts(startUtc);

  for (let offset = 1; offset <= 14; offset++) {
    const candidate = fromNairobiParts(base.year, base.month, base.day + offset, hourNairobi * 60);
    const p = toNairobiDateParts(candidate);
    const dayCfg = schedule.get(p.dayOfWeek);
    if (dayCfg?.isOpen && !holidaySet.has(p.isoDate)) {
      return candidate;
    }
  }
  return fromNairobiParts(base.year, base.month, base.day + 1, hourNairobi * 60);
}
