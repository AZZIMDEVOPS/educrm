const NAIROBI_TZ = "Africa/Nairobi";

/**
 * Normalises Kenyan and international phone numbers to E.164 (+ followed by digits).
 * Examples:
 *  "0700 000 318" -> "+254700000318"
 *  "254700000318" -> "+254700000318"
 *  "+254 700 000 318" -> "+254700000318"
 *  "0044 7700 900123" -> "+447700900123"
 *  "+44 7700 900123" -> "+447700900123"
 */
export function normaliseKenyanPhone(input: string): string | null {
  let d = input.replace(/[\s().-]/g, "");
  if (!d) return null;
  if (/^00/.test(d)) d = "+" + d.slice(2);
  const ke = d.match(/^(?:\+?254|0)([17]\d{8})$/);
  if (ke) return `+254${ke[1]}`;
  return /^\+(?!254)[1-9]\d{7,14}$/.test(d) ? d : null;
}

export const normalisePhone = normaliseKenyanPhone;

export function formatPhoneDisplay(e164: string | null | undefined): string {
  if (!e164 || !e164.trim()) return "No phone number yet";
  const match = e164.match(/^\+254(\d{3})(\d{3})(\d{3})$/);
  if (match) {
    return `+254 ${match[1]} ${match[2]} ${match[3]}`;
  }
  return e164;
}

/** Day before month, Nairobi time, e.g. "12 Jan 2027" */
export function formatDateNairobi(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: NAIROBI_TZ,
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(d);
}

/** Weekday + day + month in Nairobi time, e.g. "Mon 28 Dec" */
export function formatWeekdayDateNairobi(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: NAIROBI_TZ,
    weekday: "short",
    day: "numeric",
    month: "short",
  })
    .format(d)
    .replace(",", "");
}

/** 12-hour clock in Nairobi time, e.g. "2:10 PM" */
export function formatTimeNairobi(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: NAIROBI_TZ,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(d);
}

/** e.g. "12 Jan 2027, 2:10 PM" */
export function formatDateTimeNairobi(date: Date | string): string {
  return `${formatDateNairobi(date)}, ${formatTimeNairobi(date)}`;
}

export function getInitials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function formatHhmm12h(hhmm: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return hhmm;
  const h24 = Number(m[1]);
  const mins = Number(m[2]);
  const suffix = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(mins).padStart(2, "0")} ${suffix}`;
}

/** Summarises saved working hours, e.g. "Mon–Fri 8:00 AM–5:00 PM, Sat 8:00 AM–1:00 PM" */
export function formatWorkingHoursSummary(
  rows: Array<{
    dayOfWeek: number;
    isOpen: boolean;
    openTime: string | null;
    closeTime: string | null;
  }>
): string {
  const order = [1, 2, 3, 4, 5, 6, 0];
  const byDow = new Map(rows.map((r) => [r.dayOfWeek, r]));
  const groups: Array<{ startDow: number; endDow: number; label: string }> = [];

  for (const dow of order) {
    const r = byDow.get(dow);
    if (!r || !r.isOpen || !r.openTime || !r.closeTime) continue;
    const label = `${formatHhmm12h(r.openTime)}–${formatHhmm12h(r.closeTime)}`;
    const prev = groups[groups.length - 1];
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
        ? `${SHORT_DAYS[g.startDow]} ${g.label}`
        : `${SHORT_DAYS[g.startDow]}–${SHORT_DAYS[g.endDow]} ${g.label}`
    )
    .join(", ");
}
