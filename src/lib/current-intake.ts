/**
 * Time-conscious dual academic calendar resolution for Moi Educational Centre (Africa/Nairobi).
 *
 * 1. Kenyan CBC Calendar (Jan – Dec):
 *    - Term 1: January – April (months 1..4)
 *    - Term 2: May – August (months 5..8)
 *    - Term 3: September – December (months 9..12)
 *
 * 2. Cambridge / British International Calendar (Sep – Aug, e.g. Academic Year 2026-2027):
 *    - Term 1 (Autumn): September – December (months 9..12) -> startYear = year
 *    - Term 2 (Spring): January – April (months 1..4)       -> startYear = year - 1 (e.g. Jan 2027 = 2026-2027 Term 2)
 *    - Term 3 (Summer): May – August (months 5..8)          -> startYear = year - 1
 */

export interface IntakeCandidate {
  id: string;
  name: string;
  curriculum?: string | null;
  year: number;
  term: number;
  isDefault: boolean;
}

function getNairobiYearMonth(now = new Date()): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);

  const year = Number(parts.find((p) => p.type === "year")?.value ?? now.getUTCFullYear());
  const month = Number(parts.find((p) => p.type === "month")?.value ?? now.getUTCMonth() + 1);
  return { year, month };
}

export function getCurrentNairobiTerm(now = new Date()): { year: number; term: 1 | 2 | 3 } {
  const { year, month } = getNairobiYearMonth(now);
  const term: 1 | 2 | 3 = month <= 4 ? 1 : month <= 8 ? 2 : 3;
  return { year, term };
}

export function getCurrentCambridgeTerm(now = new Date()): {
  startYear: number;
  academicYear: string;
  term: 1 | 2 | 3;
  label: string;
} {
  const { year, month } = getNairobiYearMonth(now);
  if (month >= 9) {
    return {
      startYear: year,
      academicYear: `${year}-${year + 1}`,
      term: 1,
      label: `Cambridge Term 1, ${year}-${year + 1}`,
    };
  }
  const startYear = year - 1;
  const term: 2 | 3 = month <= 4 ? 2 : 3;
  return {
    startYear,
    academicYear: `${startYear}-${year}`,
    term,
    label: `Cambridge Term ${term}, ${startYear}-${year}`,
  };
}

function isCambridgeRow(row: IntakeCandidate): boolean {
  return (
    row.curriculum === "cambridge" ||
    row.name.toLowerCase().startsWith("cambridge")
  );
}

/**
 * Picks the active intake matching today's real Nairobi calendar for the requested track (`cbc` or `cambridge`).
 */
export function pickCurrentDefaultIntake<T extends IntakeCandidate>(
  rows: readonly T[],
  now = new Date(),
  track: "cbc" | "cambridge" = "cbc"
): T | undefined {
  if (rows.length === 0) return undefined;

  if (track === "cambridge") {
    const camRows = rows.filter(isCambridgeRow);
    const cam = getCurrentCambridgeTerm(now);
    const exact = camRows.find((r) => r.year === cam.startYear && r.term === cam.term);
    if (exact) return exact;
    const ord = cam.startYear * 10 + cam.term;
    const upcoming = [...camRows]
      .filter((r) => r.year * 10 + r.term >= ord)
      .sort((a, b) => a.year * 10 + a.term - (b.year * 10 + b.term))[0];
    if (upcoming) return upcoming;
    return camRows[0] ?? rows[0];
  }

  const cbcRows = rows.filter((r) => !isCambridgeRow(r));
  const pool = cbcRows.length > 0 ? cbcRows : rows;
  const current = getCurrentNairobiTerm(now);

  const exact = pool.find((r) => r.year === current.year && r.term === current.term);
  if (exact) return exact;

  const currentOrd = current.year * 10 + current.term;
  const upcoming = [...pool]
    .filter((r) => r.year * 10 + r.term >= currentOrd)
    .sort((a, b) => a.year * 10 + a.term - (b.year * 10 + b.term))[0];
  if (upcoming) return upcoming;

  return pool.find((r) => r.isDefault) ?? pool[0];
}

/** Marks the time-conscious current CBC intake as `isDefault: true` for client selectors. */
export function markTimeConsciousDefault<T extends IntakeCandidate>(
  rows: readonly T[],
  now = new Date()
): T[] {
  const chosen = pickCurrentDefaultIntake(rows, now, "cbc");
  if (!chosen) return [...rows];
  return rows.map((r) => ({ ...r, isDefault: r.id === chosen.id }));
}
