import { Readable } from "node:stream";
import type ExcelJS from "exceljs";
import { and, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applications,
  consents,
  emailOptOuts,
  families,
  guardians,
  outboundMessages,
} from "@/db/schema";
import { generateEnquiryCode, normaliseReferralCode, referralShortPath } from "@/lib/enquiry-links";
import { normaliseKenyanPhone } from "@/lib/format";
import {
  PARENT_IMPORT_MAX_ROWS,
  type ParentColumns,
  type ParentImportPreview,
  type ParentImportResult,
  EMAIL_PROBLEM_LABELS,
  type ReferralCodeRow,
} from "@/lib/parent-import";
import { getPublicBaseUrl } from "@/server/public-url";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import { sanitizeSpreadsheetCell } from "./dashboard-export-service";
import { CURRENT_PARENT_TAG } from "./referral-service";

/** A message that is safe and useful to show to the person importing. */
export class ParentImportError extends Error {}

interface Sheet {
  headings: string[];
  rows: Array<{ row: number; cells: string[] }>;
}

interface ParentRow {
  row: number;
  name: string;
  phone: string;
  phoneSecondary: string | null;
  email: string | null;
  group: FamilyGroup;
}

/** Parents from one row share a group, and so one family. familyId is set once it exists. */
interface FamilyGroup {
  familyId: string | null;
  /** The family is already in PREMIUM EDUCATIONAL INSTITUTION CRM because of an enquiry, so an import must not change it. */
  hasEnquiry: boolean;
}

interface ExistingGuardian {
  id: string;
  familyId: string;
  name: string;
  hasEnquiry: boolean;
  phonePrimary: string | null;
  phoneSecondary: string | null;
  email: string | null;
  referralCode: string | null;
}

interface Plan {
  toAdd: ParentRow[];
  existing: ExistingGuardian[];
  problems: ParentImportPreview["problems"];
  nameDiffers: ParentImportPreview["nameDiffers"];
}

type Detail = "name" | "phone" | "email";

const PARENT_WORDS = /parent|guardian|father|mother|\bdad|\bmum|spouse/i;
const NOT_A_PARENT = /student|pupil|child|learner|school|class|grade|stream|emergency/i;

/** What a heading says its column holds, or null when it is not about a parent. */
function detailOf(heading: string): Detail | null {
  if (NOT_A_PARENT.test(heading) && !PARENT_WORDS.test(heading)) return null;
  if (/e-?mail/i.test(heading)) return "email";
  if (/\bname/i.test(heading)) return "name";
  if (/phone|mobile|\bcell|\btel|msisdn|contact/i.test(heading)) return "phone";
  return PARENT_WORDS.test(heading) ? "name" : null;
}

/** "father", "mother", "2" and so on, to keep each parent's details together. */
function whoseColumn(heading: string): string | null {
  const word = heading.match(/father|mother|\bdad|\bmum|guardian|spouse|[12]/i)?.[0].toLowerCase();
  if (word === "dad") return "father";
  return word === "mum" ? "mother" : (word ?? null);
}

/** Excel stores 0722 000 318 as the number 722000318, so the lost zero is put back. */
function parsePhone(raw: string): string | null {
  const digits = raw.replace(/[\s().-]/g, "");
  return normaliseKenyanPhone(/^[17]\d{8}$/.test(digits) ? `0${digits}` : raw);
}

function cellText(cell: ExcelJS.Cell): string {
  try {
    return String(cell.text ?? "").replace(/\s+/g, " ").trim();
  } catch {
    // exceljs throws on a link with no text
    return "";
  }
}

/** Excel and Google Sheets save CSV files in several encodings. */
function decodeText(buffer: Buffer): string {
  const sample = buffer.subarray(0, 1000);
  const zeros = [0, 0];
  sample.forEach((byte, i) => {
    if (byte === 0) zeros[i % 2]++;
  });
  const mostly = sample.length * 0.3;
  let text: string;
  if ((sample[0] === 0xff && sample[1] === 0xfe) || (zeros[1] > mostly && zeros[0] === 0)) {
    text = new TextDecoder("utf-16le").decode(buffer);
  } else if ((sample[0] === 0xfe && sample[1] === 0xff) || (zeros[0] > mostly && zeros[1] === 0)) {
    text = new TextDecoder("utf-16be").decode(buffer);
  } else {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      text = new TextDecoder("windows-1252").decode(buffer);
    }
  }
  // Pictures and other programs' files contain characters that never appear in a CSV file.
  if (/[\u0000-\u0008\u000E-\u001F]/.test(text) || /^\s*(<|%PDF|\{\\rtf)/i.test(text)) {
    throw new ParentImportError("This is not a spreadsheet. Use an .xlsx or .csv file.");
  }
  return text;
}

function guessDelimiter(text: string): string {
  const start = text.split(/\r?\n/, 10).join("\n");
  const count = (d: string) => start.split(d).length;
  return [",", ";", "\t"].reduce((best, d) => (count(d) > count(best) ? d : best));
}

/** Where the headings are: lists often have a title or a date above them. -1 when there are none. */
function findHeadingRow(rows: Sheet["rows"]): number {
  const firstPhone = rows.findIndex((r) => r.cells.some((c) => parsePhone(c)));
  const candidates = rows.slice(0, firstPhone < 0 ? 10 : Math.min(firstPhone, 10));
  const score = (cells: string[]) =>
    cells.filter((c) => detailOf(c)).length * 100 + cells.filter(Boolean).length;
  let best = candidates.length > 0 ? 0 : -1;
  candidates.forEach((r, i) => {
    if (score(r.cells) > score(candidates[best].cells)) best = i;
  });
  return best;
}

async function readSheet(buffer: Buffer): Promise<Sheet> {
  const Excel = (await import("exceljs")).default;
  const workbook = new Excel.Workbook();
  try {
    if (buffer.subarray(0, 2).toString("latin1") === "PK") {
      await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
      if (workbook.worksheets.length === 0) throw new Error("Not a workbook");
    } else if (buffer.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) {
      throw new ParentImportError(
        "This is an older or password-protected Excel file. Save it as an unprotected .xlsx and try again."
      );
    } else {
      const text = decodeText(buffer);
      await workbook.csv.read(Readable.from([text]), {
        map: (value: string) => value,
        parserOptions: { delimiter: guessDelimiter(text) },
      });
    }
  } catch (err) {
    if (err instanceof ParentImportError) throw err;
    throw new ParentImportError("This file could not be read. Use an .xlsx or .csv file.");
  }

  const sheet = workbook.worksheets.find((w) => w.actualRowCount > 0);
  if (!sheet) throw new ParentImportError("This file is empty.");
  if (sheet.actualRowCount > PARENT_IMPORT_MAX_ROWS + 10) {
    throw new ParentImportError(
      `This file has more than ${PARENT_IMPORT_MAX_ROWS} rows. Split it into smaller files.`
    );
  }

  const width = Math.min(sheet.columnCount, 40);
  const rows: Sheet["rows"] = [];
  sheet.eachRow((row, rowNumber) => {
    const cells = Array.from({ length: width }, (_, i) => {
      const cell = row.getCell(i + 1);
      // Every cell of a merged title repeats its text, so only the first one counts.
      return cell.isMerged && cell.master !== cell ? "" : cellText(cell);
    });
    if (cells.some(Boolean)) rows.push({ row: rowNumber, cells });
  });
  if (rows.length === 0) throw new ParentImportError("This file is empty.");

  const headingRow = findHeadingRow(rows);
  const labels = headingRow < 0 ? rows[0].cells.map(() => "") : rows[headingRow].cells;
  return {
    headings: labels.map((label, i) => {
      if (!label) return `Column ${i + 1}`;
      return labels.indexOf(label) === labels.lastIndexOf(label) ? label : `${label} (column ${i + 1})`;
    }),
    rows: rows.slice(headingRow + 1),
  };
}

function guessColumns(sheet: Sheet): ParentColumns {
  const taken = new Set<number>();
  const labelled = (detail: Detail) =>
    sheet.headings.flatMap((h, i) => (!taken.has(i) && detailOf(h) === detail ? [i] : []));
  const take = (index: number | undefined) => {
    if (index === undefined) return null;
    taken.add(index);
    return index;
  };
  /** The column for the same parent as the name, else one that does not say whose it is. */
  const forParent = (detail: Detail, name: number) => {
    const who = whoseColumn(sheet.headings[name].replace(/ \(column \d+\)$/, ""));
    const options = labelled(detail).map((i) => ({
      i,
      who: whoseColumn(sheet.headings[i].replace(/ \(column \d+\)$/, "")),
    }));
    return (options.find((o) => o.who === who) ?? options.find((o) => !o.who || !who))?.i;
  };
  const byContent = (looksRight: (value: string) => boolean) =>
    sheet.headings.findIndex(
      (h, i) =>
        !taken.has(i) &&
        !NOT_A_PARENT.test(h) &&
        sheet.rows.slice(0, 5).some((r) => looksRight(r.cells[i]))
    );

  const parents: Array<Record<Detail, number | null>> = [];
  const names = labelled("name");
  // Next to "Parent name", a plain "Name" is most likely the child's.
  const parentNames = names.filter((i) => PARENT_WORDS.test(sheet.headings[i]));
  for (const name of parentNames.length > 0 ? parentNames : names) {
    if (parents.length === 2) break;
    const phone = forParent("phone", name);
    if (phone === undefined) continue;
    take(name);
    take(phone);
    parents.push({ name, phone, email: null });
  }
  // Emails go last, so that one shared address goes to the first parent.
  for (const parent of parents) parent.email = take(forParent("email", parent.name!));

  let [first] = parents;
  const second = parents[1];
  if (!first) {
    const pick = (detail: Detail, looksRight: (value: string) => boolean) => {
      const index = (detail === "name" ? parentNames[0] : undefined) ?? labelled(detail)[0] ?? byContent(looksRight);
      return take(index < 0 ? undefined : index);
    };
    const email = pick("email", (v) => v.includes("@"));
    const phone = pick("phone", (v) => parsePhone(v) !== null);
    first = { email, phone, name: pick("name", (v) => /[a-z]{2}/i.test(v)) };
  }
  return {
    name: first.name,
    phone: first.phone,
    email: first.email,
    name2: second?.name ?? null,
    phone2: second?.phone ?? null,
    email2: second?.email ?? null,
  };
}

/** For a third parent, or a second one whose columns could not be paired. */
function findUnusedColumns(sheet: Sheet, columns: ParentColumns): string[] {
  const used = Object.values(columns);
  const usesParentName = columns.name !== null && PARENT_WORDS.test(sheet.headings[columns.name]);
  return sheet.headings.filter((heading, i) => {
    const detail = detailOf(heading);
    if (!detail || used.includes(i)) return false;
    return detail !== "name" || !usesParentName || PARENT_WORDS.test(heading);
  });
}

/** Both columns are needed before a second parent can be read. */
const hasSecondParent = (c: ParentColumns) => c.name2 !== null && c.phone2 !== null;

/** True unless a word in the shorter name is missing from the longer one. Initials are ignored. */
function sameName(a: string, b: string): boolean {
  const words = (name: string) =>
    name
      .toLowerCase()
      .normalize("NFD")
      .replace(/\p{M}|['\u2019]/gu, "")
      .split(/[^\p{L}]+/u)
      .filter((w) => w.length > 1 && !/^(mr|mrs|ms|miss|dr|prof|rev|eng|hon)$/.test(w));
  const [shorter, longer] = [words(a), words(b)].sort((x, y) => x.length - y.length);
  return shorter.length > 0 && shorter.every((w) => longer.includes(w));
}

async function planImport(sheet: Sheet, columns: ParentColumns): Promise<Plan> {
  const plan: Plan = { toAdd: [], existing: [], problems: [], nameDiffers: [] };
  if (columns.name === null || columns.phone === null) return plan;

  const parsed: ParentRow[] = [];
  const parentByPhone = new Map<string, ParentRow>();
  for (const { row, cells } of sheet.rows) {
    const text = (column: number | null) => (column === null ? "" : (cells[column] ?? ""));
    const inRow = [
      { name: text(columns.name), phone: text(columns.phone), email: text(columns.email) },
      ...(hasSecondParent(columns)
        ? [{ name: text(columns.name2), phone: text(columns.phone2), email: text(columns.email2) }]
        : []),
    ];
    // An empty second parent is normal, and so is a row with only the second one filled in.
    const filled = inRow.filter((p) => p.name || p.phone);
    let group: FamilyGroup = { familyId: null, hasEnquiry: false };
    const accepted: ParentRow[] = [];

    for (const { name, phone: rawPhone, email: rawEmail } of filled.length ? filled : [inRow[0]]) {
      const email = rawEmail.toLowerCase();
      const phones = rawPhone
        .split(/[/,;]/)
        .map(parsePhone)
        .filter((p): p is string => p !== null);
      const problem = (reason: string) => plan.problems.push({ row, name, reason });
      const earlier = parentByPhone.get(phones[0]);

      if (name.length < 2) problem("No name.");
      else if (name.length > 120) problem("The name is too long.");
      else if (phones.length === 0) problem("No valid phone number.");
      else if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        problem("The email address is not valid.");
      } else if (earlier) {
        problem(
          earlier.row === row
            ? `Same phone number as ${earlier.name} in this row.`
            : `Same phone number as row ${earlier.row}.`
        );
        // The same parent again, for another child: the other parent belongs with them.
        if (sameName(earlier.name, name)) group = earlier.group;
      } else {
        const parent: ParentRow = {
          row,
          name,
          phone: phones[0],
          phoneSecondary: phones[1] && phones[1] !== phones[0] ? phones[1] : null,
          email: email || null,
          group,
        };
        parentByPhone.set(parent.phone, parent);
        accepted.push(parent);
      }
    }
    for (const parent of accepted) parent.group = group;
    parsed.push(...accepted);
  }
  if (parsed.length === 0) return plan;

  const phones = parsed.map((p) => p.phone);
  const emails = parsed.flatMap((p) => (p.email ? [p.email] : []));
  const matches: SQL[] = [
    inArray(guardians.phonePrimary, phones),
    inArray(guardians.phoneSecondary, phones),
  ];
  if (emails.length > 0) matches.push(inArray(sql`lower(${guardians.email})`, emails));

  const found: ExistingGuardian[] = await db
    .select({
      id: guardians.id,
      familyId: guardians.familyId,
      name: guardians.name,
      hasEnquiry: sql<boolean>`(NOT ${CURRENT_PARENT_TAG} = ANY(${families.tags}) OR EXISTS (
        SELECT 1 FROM applications a WHERE a.family_id = ${families.id}
      ))`,
      phonePrimary: guardians.phonePrimary,
      phoneSecondary: guardians.phoneSecondary,
      email: guardians.email,
      referralCode: guardians.referralCode,
    })
    .from(guardians)
    .innerJoin(families, eq(families.id, guardians.familyId))
    .where(
      and(eq(families.status, "active"), isNull(guardians.mergedIntoGuardianId), or(...matches))
    )
    .orderBy(guardians.createdAt);

  const byPhone = new Map<string, ExistingGuardian>();
  const byEmail = new Map<string, ExistingGuardian>();
  for (const g of found) {
    if (g.phonePrimary && !byPhone.has(g.phonePrimary)) byPhone.set(g.phonePrimary, g);
    if (g.email) byEmail.set(g.email.toLowerCase(), g);
  }
  for (const g of found) {
    if (g.phoneSecondary && !byPhone.has(g.phoneSecondary)) byPhone.set(g.phoneSecondary, g);
  }

  const seenExisting = new Set<string>();
  const isNew: ParentRow[] = [];
  for (const parent of parsed) {
    const samePhone = byPhone.get(parent.phone);
    if (!samePhone) {
      isNew.push(parent);
    } else if (!sameName(samePhone.name, parent.name)) {
      plan.nameDiffers.push({
        row: parent.row,
        name: parent.name,
        recordName: samePhone.name,
        familyId: samePhone.familyId,
      });
    } else {
      if (!seenExisting.has(samePhone.id)) plan.existing.push(samePhone);
      seenExisting.add(samePhone.id);
      parent.group.familyId ??= samePhone.familyId;
      parent.group.hasEnquiry ||= samePhone.hasEnquiry;
    }
  }
  for (const parent of isNew) {
    if (parent.group.hasEnquiry) {
      plan.problems.push({
        row: parent.row,
        name: parent.name,
        reason: "The other parent in this row already has a Family record. Add this parent there.",
      });
    } else if (
      parent.email &&
      byEmail.has(parent.email) &&
      byEmail.get(parent.email)!.familyId !== parent.group.familyId
    ) {
      plan.problems.push({
        row: parent.row,
        name: parent.name,
        reason: "This email is already in PREMIUM EDUCATIONAL INSTITUTION CRM without this phone number. Check it is the same parent.",
      });
    } else {
      plan.toAdd.push(parent);
    }
  }
  plan.problems.sort((a, b) => a.row - b.row);
  return plan;
}

function checkColumns(columns: ParentColumns, sheet: Sheet): ParentColumns {
  const chosen = Object.values(columns).filter((c): c is number => c !== null);
  if (new Set(chosen).size !== chosen.length || chosen.some((c) => c >= sheet.headings.length)) {
    throw new ParentImportError("Choose a different column for each detail.");
  }
  return columns;
}

export async function previewParentImport(
  buffer: Buffer,
  chosen?: ParentColumns
): Promise<ParentImportPreview> {
  const sheet = await readSheet(buffer);
  const columns = chosen ? checkColumns(chosen, sheet) : guessColumns(sheet);
  const plan = await planImport(sheet, columns);
  return {
    headings: sheet.headings,
    columns,
    newParents: plan.toAdd.length,
    alreadyInMecOne: plan.existing.length,
    unusedColumns: findUnusedColumns(sheet, columns),
    nameDiffers: plan.nameDiffers.slice(0, 200),
    nameDiffersCount: plan.nameDiffers.length,
    sample: plan.toAdd.slice(0, 5).map(({ row, name, phone, email }) => ({ row, name, phone, email })),
    problemCount: plan.problems.length,
    problems: plan.problems.slice(0, 200),
  };
}

/** Codes that no guardian has and that do not repeat within the batch. */
async function reserveCodes(howMany: number): Promise<string[]> {
  const codes = new Set<string>();
  while (codes.size < howMany) {
    const batch = Array.from({ length: howMany - codes.size }, generateEnquiryCode);
    const taken = await db
      .select({ code: guardians.referralCode })
      .from(guardians)
      .where(inArray(guardians.referralCode, batch));
    const takenCodes = new Set(taken.map((t) => t.code));
    for (const code of batch) if (!takenCodes.has(code)) codes.add(code);
  }
  return [...codes];
}

/**
 * Adds current parents so that they can refer others. They get a family with no child and no
 * enquiry, so nothing appears in the pipeline, My day or the dashboard. Importing the same
 * file twice adds nobody twice.
 */
export async function commitParentImport(
  buffer: Buffer,
  columns: ParentColumns,
  actor: SessionUser
): Promise<ParentImportResult> {
  const sheet = await readSheet(buffer);
  checkColumns(columns, sheet);
  if (columns.name === null || columns.phone === null) {
    throw new ParentImportError("Choose the name and phone columns.");
  }
  if (!hasSecondParent(columns) && (columns.name2 ?? columns.phone2 ?? columns.email2) !== null) {
    throw new ParentImportError("Choose both the name and phone columns for the second parent, or neither.");
  }

  const result = await db.transaction(async (tx) => {
    // One import at a time, so the check for existing parents below stays true.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('parent_import'))`);
    const plan = await planImport(sheet, columns);
    const needCode = plan.existing.filter((g) => !g.referralCode);
    const codes = await reserveCodes(plan.toAdd.length + needCode.length);

    const emails = plan.toAdd.flatMap((p) => (p.email ? [p.email] : []));
    const optOuts = emails.length
      ? await tx.select().from(emailOptOuts).where(inArray(emailOptOuts.emailNormalised, emails))
      : [];
    const stoppedAt = new Map(optOuts.map((o) => [o.emailNormalised, o.optedOutAt]));

    const newFamilies: Array<typeof families.$inferInsert> = [];
    const newGuardians: Array<typeof guardians.$inferInsert> = [];
    for (const [i, parent] of plan.toAdd.entries()) {
      const guardianId = crypto.randomUUID();
      if (!parent.group.familyId) {
        parent.group.familyId = crypto.randomUUID();
        newFamilies.push({
          id: parent.group.familyId,
          displayName: `${parent.name.split(" ").pop()} family`,
          primaryGuardianId: guardianId,
          flags: { siblingAtMec: true },
          tags: [CURRENT_PARENT_TAG],
          createdBy: actor.id,
        });
      }
      const optedOutAt = parent.email ? stoppedAt.get(parent.email) : undefined;
      newGuardians.push({
        id: guardianId,
        familyId: parent.group.familyId,
        name: parent.name,
        phonePrimary: parent.phone,
        phoneSecondary: parent.phoneSecondary,
        email: parent.email,
        referralCode: codes[i],
        optedOutAll: Boolean(optedOutAt),
        optedOutAt: optedOutAt ?? null,
      });
    }
    for (let start = 0; start < newFamilies.length; start += 500) {
      await tx.insert(families).values(newFamilies.slice(start, start + 500));
    }
    for (let start = 0; start < newGuardians.length; start += 500) {
      await tx.insert(guardians).values(newGuardians.slice(start, start + 500));
    }

    let codesGivenToExisting = 0;
    for (const [i, g] of needCode.entries()) {
      const updated = await tx
        .update(guardians)
        .set({ referralCode: codes[plan.toAdd.length + i], updatedAt: new Date() })
        .where(and(eq(guardians.id, g.id), isNull(guardians.referralCode)))
        .returning({ id: guardians.id });
      codesGivenToExisting += updated.length;
    }
    return {
      counts: {
        added: plan.toAdd.length,
        codesGivenToExisting,
        skipped: plan.problems.length + plan.nameDiffers.length,
      },
      existingGuardianIds: needCode.map((g) => g.id),
    };
  });

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "referral_parents.import",
    entityType: "guardian",
    afterJson: { ...result.counts, existingGuardianIds: result.existingGuardianIds },
  });
  return result.counts;
}

export async function listReferralCodes(
  params: { q?: string; limit?: number } = {}
): Promise<{ rows: ReferralCodeRow[]; total: number }> {
  // A guardian also keeps the code of anyone who was combined into them.
  const code = sql<string>`COALESCE(${guardians.referralCode}, (
    SELECT mg.referral_code FROM guardians mg
    WHERE mg.merged_into_guardian_id = ${guardians.id} AND mg.referral_code IS NOT NULL
    ORDER BY mg.created_at LIMIT 1
  ))`;
  const conds: SQL[] = [
    sql`${code} IS NOT NULL`,
    isNull(guardians.mergedIntoGuardianId),
    eq(families.status, "active"),
  ];
  const q = params.q?.trim();
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    const options: SQL[] = [sql`${guardians.name} ILIKE ${like}`, sql`${guardians.email} ILIKE ${like}`];
    const phone = parsePhone(q);
    if (phone) options.push(eq(guardians.phonePrimary, phone), eq(guardians.phoneSecondary, phone));
    const typedCode = normaliseReferralCode(q);
    if (typedCode) options.push(sql`${code} = ${typedCode}`);
    conds.push(or(...options)!);
  }
  const where = and(...conds);

  // Includes referrals to a guardian who was later combined into this one.
  const referred = sql<number>`(
    SELECT count(DISTINCT a.family_id)::int
    FROM applications a
    JOIN families af ON af.id = a.family_id AND af.status = 'active'
    JOIN guardians rg ON rg.id = a.referred_by_guardian_id
    WHERE NOT a.is_part_finished AND COALESCE(rg.merged_into_guardian_id, rg.id) = ${guardians.id}
  )`;
  const base = getPublicBaseUrl();

  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        guardianId: guardians.id,
        familyId: guardians.familyId,
        name: guardians.name,
        phone: guardians.phonePrimary,
        email: guardians.email,
        code,
        referredFamilies: referred,
        emailProblem: sql<ReferralCodeRow["emailProblem"]>`CASE
          WHEN ${guardians.optedOutAll} OR EXISTS (
            SELECT 1 FROM email_opt_outs eo WHERE eo.email_normalised = lower(trim(${guardians.email}))
          ) THEN 'stopped'
          WHEN EXISTS (
            SELECT 1 FROM email_address_blocks eb
            WHERE eb.email_normalised = lower(trim(${guardians.email})) AND eb.cleared_at IS NULL
          ) THEN 'bounced'
        END`,
        canRemove: sql<boolean>`(${onlyHasCode()})`,
      })
      .from(guardians)
      .innerJoin(families, eq(families.id, guardians.familyId))
      .where(where)
      .orderBy(sql`${referred} DESC`, guardians.name, guardians.id)
      .limit(params.limit ?? 100),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(guardians)
      .innerJoin(families, eq(families.id, guardians.familyId))
      .where(where),
  ]);

  return {
    rows: rows.map((r) => ({
      ...r,
      link: `${base}${referralShortPath(r.code)}`,
    })),
    total,
  };
}

/** True for an imported family that has no enquiry, history, consent or message to lose. */
function onlyHasCode(): SQL {
  return sql`${CURRENT_PARENT_TAG} = ANY(${families.tags})
    AND NOT EXISTS (SELECT 1 FROM ${applications} WHERE ${applications.familyId} = ${families.id})
    AND NOT EXISTS (SELECT 1 FROM ${activities} WHERE ${activities.familyId} = ${families.id})
    AND NOT EXISTS (SELECT 1 FROM ${outboundMessages} WHERE ${outboundMessages.familyId} = ${families.id})
    AND NOT EXISTS (
      SELECT 1 FROM ${consents} JOIN guardians cg ON cg.id = ${consents.guardianId}
      WHERE cg.family_id = ${families.id}
    )
    AND NOT EXISTS (
      SELECT 1 FROM family_merges fm
      WHERE fm.surviving_family_id = ${families.id} OR fm.merged_family_id = ${families.id}
    )
    AND NOT EXISTS (
      SELECT 1 FROM guardians og
      WHERE og.family_id = ${families.id} AND og.merged_into_guardian_id IS NOT NULL
    )`;
}

/**
 * Deletes a parent added by an import, for example one who left the school. The other parent
 * in the family stays; the family goes with its last parent.
 */
export async function removeImportedParent(guardianId: string, actor: SessionUser): Promise<void> {
  await db.transaction(async (tx) => {
    const [family] = await tx
      .select({ id: families.id, primaryGuardianId: families.primaryGuardianId })
      .from(families)
      .innerJoin(guardians, eq(guardians.familyId, families.id))
      .where(and(eq(guardians.id, guardianId), onlyHasCode()))
      .for("update", { of: families });
    if (!family) {
      throw new ParentImportError("This parent has other records in PREMIUM EDUCATIONAL INSTITUTION CRM, so they cannot be removed here.");
    }
    await tx.delete(guardians).where(eq(guardians.id, guardianId));
    const [other] = await tx
      .select({ id: guardians.id, name: guardians.name })
      .from(guardians)
      .where(eq(guardians.familyId, family.id))
      .orderBy(guardians.createdAt)
      .limit(1);
    if (!other) {
      await tx.delete(families).where(eq(families.id, family.id));
    } else if (family.primaryGuardianId === guardianId) {
      await tx
        .update(families)
        .set({
          primaryGuardianId: other.id,
          displayName: `${other.name.split(" ").pop()} family`,
          updatedAt: new Date(),
        })
        .where(eq(families.id, family.id));
    }
  });
  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "referral_parents.remove",
    entityType: "guardian",
    entityId: guardianId,
  });
}

/** One row per parent, ready for the school to send each parent their code. */
export async function exportReferralCodes(actor: SessionUser): Promise<Buffer> {
  const { rows } = await listReferralCodes({ limit: 100_000 });
  const Excel = (await import("exceljs")).default;
  const workbook = new Excel.Workbook();
  const sheet = workbook.addWorksheet("Referral codes");
  sheet.columns = [
    { header: "Name", width: 30 },
    { header: "Phone", width: 18 },
    { header: "Email", width: 32 },
    { header: "Referral code", width: 16 },
    { header: "Referral link", width: 48 },
    { header: "Families referred", width: 18 },
    { header: "Emails", width: 30 },
  ];
  sheet.getRow(1).font = { bold: true };
  for (const r of rows) {
    sheet.addRow(
      [
        r.name,
        r.phone?.replace(/^\+254/, "0"),
        r.email,
        r.code,
        r.link,
        r.referredFamilies,
        r.emailProblem && EMAIL_PROBLEM_LABELS[r.emailProblem],
      ].map(sanitizeSpreadsheetCell)
    );
  }

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "referral_codes.export",
    entityType: "guardian",
    afterJson: { rowCount: rows.length },
  });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
