export const VISIT_TYPES = ["tour", "meeting", "assessment"] as const;
export type VisitType = (typeof VISIT_TYPES)[number];

export const VISIT_TYPE_LABELS: Record<string, string> = {
  tour: "Campus tour",
  meeting: "Admissions meeting",
  assessment: "Child assessment",
};

/** Tours and meetings take a family together; assessments take one child at a time. */
export function placeUnit(type: string, count: number): string {
  if (type === "assessment") return count === 1 ? "child" : "children";
  return count === 1 ? "family" : "families";
}

/** A visiting time as offered when booking or rescheduling. */
export interface BookableSlot {
  id: string;
  type: VisitType;
  startsAt: string;
  endsAt: string;
  capacity: number;
  placesLeft: number;
  hostId: string | null;
  hostName: string | null;
  note: string | null;
  /** This family has a place already, so another child can join them. */
  familyHasPlace: boolean;
}

export interface CalendarBooking {
  visitId: string;
  slotId: string | null;
  type: VisitType;
  startsAt: string;
  endsAt: string;
  status: string;
  hostId: string | null;
  hostName: string | null;
  /** Null when the family is looked after by another officer. */
  family: { id: string; guardianName: string; childName: string; notes: string | null } | null;
  canOpenFamily: boolean;
  canMark: boolean;
}

export interface CalendarSlot {
  id: string;
  type: VisitType;
  startsAt: string;
  endsAt: string;
  capacity: number;
  taken: number;
  isOpen: boolean;
  hostId: string | null;
  hostName: string | null;
  note: string | null;
  bookings: CalendarBooking[];
}

export interface CalendarDay {
  ymd: string;
  isClosed: boolean;
  holidayName: string | null;
}

export interface VisitCalendarData {
  days: CalendarDay[];
  slots: CalendarSlot[];
  /** Visits booked at a time of their own, outside any visiting time. */
  otherVisits: CalendarBooking[];
}

// Calendar dates are plain "YYYY-MM-DD" strings in Nairobi, which is UTC+3 all year.

export function toNairobiYmd(date: Date | string): string {
  return new Date(new Date(date).getTime() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function isValidYmd(ymd: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return false;
  const d = new Date(`${ymd}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === ymd;
}

export function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** First day of the month `months` away from the month of `ymd`. */
export function addMonths(ymd: string, months: number): string {
  const [y, m] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + months, 1)).toISOString().slice(0, 10);
}

/** Monday of the week that `ymd` falls in. */
export function startOfWeek(ymd: string): string {
  const dow = new Date(`${ymd}T00:00:00Z`).getUTCDay();
  return addDays(ymd, -((dow + 6) % 7));
}

export function nairobiDateTime(ymd: string, hhmm: string): Date {
  return new Date(`${ymd}T${hhmm}:00+03:00`);
}

export type CalendarView = "day" | "week" | "month";

/** First and last day shown. A month includes the whole weeks it starts and ends in. */
export function calendarRange(view: CalendarView, ymd: string): { from: string; to: string } {
  if (view === "day") return { from: ymd, to: ymd };
  if (view === "week") {
    const from = startOfWeek(ymd);
    return { from, to: addDays(from, 6) };
  }
  const first = addMonths(ymd, 0);
  const last = addDays(addMonths(ymd, 1), -1);
  return { from: startOfWeek(first), to: addDays(startOfWeek(last), 6) };
}
