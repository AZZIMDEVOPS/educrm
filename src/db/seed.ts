import "./load-env";
import { eq } from "drizzle-orm";
import { db, pool } from "./index";
import {
  users,
  sections,
  grades,
  intakes,
  capacities,
  lostReasons,
  documentTypes,
  channelSlaTargets,
  workingHours,
  publicHolidays,
  systemSettings,
  sources,
  templates,
  subProcessors,
} from "./schema";
import { hashPassword } from "../server/auth/password";

/**
 * Seeds PREMIUM EDUCATIONAL INSTITUTION CRM with baseline Kenyan school configuration.
 * Made-up test accounts are ONLY created in local development (never staging or production).
 * On staging/production, use `npm run db:create-admin` to create the first Super Admin.
 */
function isLocalDevelopment(): boolean {
  const nodeEnv = (process.env.NODE_ENV ?? "development").toLowerCase();
  const appUrl = (process.env.APP_URL ?? "http://localhost:3000").toLowerCase();
  const hasStagingDomain = Boolean(process.env.STAGING_DOMAIN?.trim());
  const isLocalUrl =
    appUrl.startsWith("http://localhost") || appUrl.startsWith("http://127.0.0.1");
  return nodeEnv === "development" && !hasStagingDomain && isLocalUrl;
}

async function seed() {
  const wantsTestUsers = process.argv.includes("--with-test-users");
  const allowTestUsers = isLocalDevelopment();

  if (wantsTestUsers && !allowTestUsers) {
    throw new Error(
      "Refusing to create made-up test accounts outside local development. Use `npm run db:create-admin` on staging or production."
    );
  }

  console.log("Seeding PREMIUM EDUCATIONAL INSTITUTION CRM baseline configuration...");

  // 1. Made-up staff users — LOCAL DEVELOPMENT ONLY
  if (allowTestUsers) {
    console.log("Local development detected: seeding made-up test accounts...");
    const defaultPassword = await hashPassword("MecOneTest!2027");

    const staffSeed = [
      {
        name: "SUPER ADMIN - ICT Officer",
        email: "ict@moieducentre.ac.ke",
        role: "super_admin" as const,
        sectionSlugs: ["pre-school", "primary", "junior", "senior", "cambridge"],
      },
      {
        name: "COO",
        email: "coo@moieducentre.ac.ke",
        role: "leadership" as const,
        sectionSlugs: ["pre-school", "primary", "junior", "senior", "cambridge"],
      },
      {
        name: "ADMIN",
        email: "admin@moieducentre.ac.ke",
        role: "head_of_admissions" as const,
        sectionSlugs: ["pre-school", "primary", "junior", "senior", "cambridge"],
      },
      {
        name: "COMMUNICATIONS/ICT OFFICER",
        email: "comms@moieducentre.ac.ke",
        role: "marketing" as const,
        sectionSlugs: ["pre-school", "primary", "junior", "senior", "cambridge"],
      },
      {
        name: "ADMISSIONS LIAISON OFFICER",
        email: "admsliaison@moieducentre.ac.ke",
        role: "admissions_officer" as const,
        sectionSlugs: ["pre-school", "primary", "junior", "senior", "cambridge"],
      },
      {
        name: "HR OFFICER",
        email: "hro@moieducentre.ac.ke",
        role: "hr_officer" as const,
        sectionSlugs: [],
      },
    ];

    for (const staff of staffSeed) {
      await db
        .insert(users)
        .values({
          name: staff.name,
          email: staff.email,
          passwordHash: defaultPassword,
          role: staff.role,
          status: "active",
          sectionSlugs: staff.sectionSlugs,
        })
        .onConflictDoNothing({ target: users.email });
    }
  } else {
    console.log(
      "Skipping made-up test accounts (non-development environment). Run `npm run db:create-admin` to create the first Super Admin."
    );
  }

  // 2. Sections & Grades
  const sectionDefs = [
    {
      slug: "pre-school",
      name: "Pre-school",
      sortOrder: 1,
      grades: ["Playgroup", "Reception", "PP1", "PP2"],
    },
    {
      slug: "primary",
      name: "Primary",
      sortOrder: 2,
      grades: [
        "Grade 1",
        "Grade 2",
        "Grade 3",
        "Grade 4",
        "Grade 5",
        "Grade 6",
      ],
    },
    {
      slug: "junior",
      name: "Junior",
      sortOrder: 3,
      grades: ["Grade 7", "Grade 8", "Grade 9"],
    },
    {
      slug: "senior",
      name: "Senior",
      sortOrder: 4,
      grades: ["Grade 10", "Grade 11", "Grade 12"],
    },
    {
      slug: "cambridge",
      name: "Cambridge Education",
      sortOrder: 5,
      grades: [
        "Cambridge Year 1",
        "Cambridge Year 2",
        "Cambridge Year 3",
        "Cambridge Year 4",
        "Cambridge Year 5",
        "Cambridge Year 6",
      ],
    },
  ];

  const gradeMap = new Map<string, string>();
  for (const sec of sectionDefs) {
    await db
      .insert(sections)
      .values({ slug: sec.slug, name: sec.name, sortOrder: sec.sortOrder })
      .onConflictDoNothing({ target: sections.slug });

    const [secRow] = await db
      .select()
      .from(sections)
      .where(eq(sections.slug, sec.slug))
      .limit(1);

    const existingGrades = await db
      .select()
      .from(grades)
      .where(eq(grades.sectionId, secRow.id));
    const existingByName = new Map(existingGrades.map((g) => [g.name, g.id]));

    for (let i = 0; i < sec.grades.length; i++) {
      const gName = sec.grades[i];
      let gId = existingByName.get(gName);
      if (!gId) {
        const [inserted] = await db
          .insert(grades)
          .values({ sectionId: secRow.id, name: gName, sortOrder: i + 1 })
          .returning();
        gId = inserted.id;
      }
      gradeMap.set(gName, gId);
    }
  }

  // 3. Intakes & Capacities (Dual Calendar: CBC Term 1, 2027 & Cambridge Term 2, 2026-2027)
  const intakeDefs = [
    { name: "Term 1, 2027", curriculum: "cbc", year: 2027, term: 1, isDefault: true, startsOn: "2027-01-05" },
    { name: "Term 2, 2027", curriculum: "cbc", year: 2027, term: 2, isDefault: false, startsOn: "2027-05-03" },
    { name: "Term 3, 2027", curriculum: "cbc", year: 2027, term: 3, isDefault: false, startsOn: "2027-09-06" },
    { name: "Term 1, 2028", curriculum: "cbc", year: 2028, term: 1, isDefault: false, startsOn: "2028-01-10" },
    { name: "Cambridge Term 1, 2026-2027", curriculum: "cambridge", year: 2026, term: 1, isDefault: false, startsOn: "2026-09-01" },
    { name: "Cambridge Term 2, 2026-2027", curriculum: "cambridge", year: 2026, term: 2, isDefault: false, startsOn: "2027-01-05" },
    { name: "Cambridge Term 3, 2026-2027", curriculum: "cambridge", year: 2026, term: 3, isDefault: false, startsOn: "2027-04-20" },
    { name: "Cambridge Term 1, 2027-2028", curriculum: "cambridge", year: 2027, term: 1, isDefault: false, startsOn: "2027-09-01" },
  ];

  for (const intake of intakeDefs) {
    await db
      .insert(intakes)
      .values(intake)
      .onConflictDoNothing({ target: [intakes.curriculum, intakes.year, intakes.term] });
  }

  const [defaultIntake] = await db
    .select()
    .from(intakes)
    .where(eq(intakes.name, "Term 1, 2027"))
    .limit(1);

  if (defaultIntake) {
    const defaultCapacityByGrade: Record<string, number> = {
      Playgroup: 10,
      Reception: 10,
      PP1: 10,
      PP2: 10,
      "Grade 1": 6,
      "Grade 2": 4,
      "Grade 3": 4,
      "Grade 4": 4,
      "Grade 5": 3,
      "Grade 6": 3,
      "Grade 7": 4,
      "Grade 8": 4,
      "Grade 9": 4,
      "Grade 10": 4,
      "Grade 11": 3,
      "Grade 12": 3,
    };
    for (const [gName, places] of Object.entries(defaultCapacityByGrade)) {
      const gradeId = gradeMap.get(gName);
      if (!gradeId) continue;
      await db
        .insert(capacities)
        .values({ intakeId: defaultIntake.id, gradeId, places, reserved: 0, enrolled: 0 })
        .onConflictDoNothing({ target: [capacities.intakeId, capacities.gradeId] });
    }
  }

  // 4. Lost Reasons (PIP-04)
  const lostReasonDefs = [
    { slug: "fees", label: "Fees", requiresNote: false, sortOrder: 1 },
    { slug: "no_response", label: "No response", requiresNote: false, sortOrder: 2 },
    { slug: "distance", label: "Distance", requiresNote: false, sortOrder: 3 },
    { slug: "place_elsewhere", label: "A place elsewhere", requiresNote: false, sortOrder: 4 },
    { slug: "not_eligible", label: "Not eligible", requiresNote: false, sortOrder: 5 },
    { slug: "other", label: "Other", requiresNote: true, sortOrder: 6 },
  ];
  for (const r of lostReasonDefs) {
    await db
      .insert(lostReasons)
      .values(r)
      .onConflictDoNothing({ target: lostReasons.slug });
  }

  // 5. Document Types (DOC-02 — includes immunisation record, no other health data)
  const docTypeDefs = [
    {
      slug: "birth_certificate",
      name: "Birth certificate",
      requiredBeforeStage: "interview_or_assessment" as const,
      sortOrder: 1,
    },
    {
      slug: "report_forms",
      name: "Report forms",
      requiredBeforeStage: "interview_or_assessment" as const,
      exemptSectionSlugs: ["pre-school"],
      sortOrder: 2,
    },
    {
      slug: "immunisation_record",
      name: "Immunisation record",
      requiredBeforeStage: "offer_issued" as const,
      sortOrder: 3,
    },
    {
      slug: "passport_photo",
      name: "Passport photo",
      requiredBeforeStage: "offer_issued" as const,
      sortOrder: 4,
    },
  ];
  for (const d of docTypeDefs) {
    await db
      .insert(documentTypes)
      .values(d)
      .onConflictDoNothing({ target: documentTypes.slug });
  }

  // 6. Channel SLA Targets (TSK-01, working minutes)
  const slaDefs = [
    { channel: "website" as const, targetWorkingMinutes: 240, warningThresholdPercent: 75 },
    { channel: "email" as const, targetWorkingMinutes: 240, warningThresholdPercent: 75 },
    { channel: "qr_code" as const, targetWorkingMinutes: 240, warningThresholdPercent: 75 },
    { channel: "referral" as const, targetWorkingMinutes: 240, warningThresholdPercent: 75 },
    { channel: "social_media" as const, targetWorkingMinutes: 240, warningThresholdPercent: 75 },
    { channel: "telephone" as const, targetWorkingMinutes: 0, warningThresholdPercent: 75 },
    { channel: "walk_in" as const, targetWorkingMinutes: 0, warningThresholdPercent: 75 },
    { channel: "open_day" as const, targetWorkingMinutes: 0, warningThresholdPercent: 75 },
    { channel: "other_manual" as const, targetWorkingMinutes: 0, warningThresholdPercent: 75 },
  ];
  for (const sla of slaDefs) {
    await db
      .insert(channelSlaTargets)
      .values(sla)
      .onConflictDoNothing({ target: channelSlaTargets.channel });
  }

  // 7. Working Hours (Mon–Fri 08:00–17:00, Sat 08:00–13:00, Sun closed)
  const hoursDefs = [
    { dayOfWeek: 0, isOpen: false, openTime: null, closeTime: null },
    { dayOfWeek: 1, isOpen: true, openTime: "08:00", closeTime: "17:00" },
    { dayOfWeek: 2, isOpen: true, openTime: "08:00", closeTime: "17:00" },
    { dayOfWeek: 3, isOpen: true, openTime: "08:00", closeTime: "17:00" },
    { dayOfWeek: 4, isOpen: true, openTime: "08:00", closeTime: "17:00" },
    { dayOfWeek: 5, isOpen: true, openTime: "08:00", closeTime: "17:00" },
    { dayOfWeek: 6, isOpen: true, openTime: "08:00", closeTime: "13:00" },
  ];
  for (const h of hoursDefs) {
    await db
      .insert(workingHours)
      .values(h)
      .onConflictDoNothing({ target: workingHours.dayOfWeek });
  }

  // 8. Kenyan Public Holidays (2026 & 2027, including observed Mondays when a holiday falls on a Sunday)
  const holidayDefs = [
    { holidayDate: "2026-01-01", name: "New Year's Day" },
    { holidayDate: "2026-04-03", name: "Good Friday" },
    { holidayDate: "2026-04-06", name: "Easter Monday" },
    { holidayDate: "2026-05-01", name: "Labour Day" },
    { holidayDate: "2026-06-01", name: "Madaraka Day" },
    { holidayDate: "2026-10-10", name: "Mazingira Day" },
    { holidayDate: "2026-10-20", name: "Mashujaa Day" },
    { holidayDate: "2026-12-12", name: "Jamhuri Day" },
    { holidayDate: "2026-12-25", name: "Christmas Day" },
    { holidayDate: "2026-12-26", name: "Boxing Day" },
    { holidayDate: "2027-01-01", name: "New Year's Day" },
    { holidayDate: "2027-03-26", name: "Good Friday" },
    { holidayDate: "2027-03-29", name: "Easter Monday" },
    { holidayDate: "2027-05-01", name: "Labour Day" },
    { holidayDate: "2027-06-01", name: "Madaraka Day" },
    { holidayDate: "2027-10-10", name: "Mazingira Day" },
    { holidayDate: "2027-10-11", name: "Mazingira Day (Observed)" },
    { holidayDate: "2027-10-20", name: "Mashujaa Day" },
    { holidayDate: "2027-12-12", name: "Jamhuri Day" },
    { holidayDate: "2027-12-13", name: "Jamhuri Day (Observed)" },
    { holidayDate: "2027-12-25", name: "Christmas Day" },
    { holidayDate: "2027-12-26", name: "Boxing Day" },
    { holidayDate: "2027-12-27", name: "Boxing Day (Observed)" },
  ];
  for (const hol of holidayDefs) {
    await db
      .insert(publicHolidays)
      .values(hol)
      .onConflictDoNothing({ target: publicHolidays.holidayDate });
  }

  // 9. System Settings (including admission_number_pattern = "" and retention_cleanup_enabled = false)
  const settingDefs = [
    {
      key: "admission_number_pattern",
      value: "",
      description:
        "Optional regex to validate OnlineSMIS admission numbers. Empty allows any non-empty value.",
    },
    {
      key: "retention_cleanup_enabled",
      value: false,
      description:
        "Switched off until Moi Educational Centre confirms the retention period.",
    },
    {
      key: "retention_months",
      value: 6,
      description:
        "Months before unsuccessful enquiries are deleted (when retention cleanup is enabled).",
    },
    {
      key: "stalled_lead_days",
      value: 7,
      description: "Days untouched before an open application is flagged as stalled.",
    },
    {
      key: "quiet_hours",
      value: { start: "21:00", end: "07:00", timezone: "Africa/Nairobi" },
      description: "Hours during which released outbound messages wait until 7:00 AM.",
    },
    {
      key: "consent_wording",
      value: {
        version: "v1-2026-12",
        admissionsText:
          "We will keep your details to answer this enquiry. You can ask us to delete them at any time.",
        marketingText:
          "I would also like to receive school news and event invitations from Moi Educational Centre.",
      },
      description: "Current consent statement read or shown to guardians.",
    },
  ];
  for (const s of settingDefs) {
    await db
      .insert(systemSettings)
      .values(s)
      .onConflictDoNothing({ target: systemSettings.key });
  }

  // 10. Default Phase 1 Sources
  const sourceDefs = [
    { channel: "website" as const, name: "School website form", shortCode: "web-main" },
    { channel: "email" as const, name: "Admissions email", shortCode: "email-main" },
    { channel: "telephone" as const, name: "Admissions telephone", shortCode: "phone-main" },
    { channel: "walk_in" as const, name: "Reception walk-in", shortCode: "walkin-main" },
    { channel: "open_day" as const, name: "Open day — Nov 2026", shortCode: "openday-nov26" },
    { channel: "qr_code" as const, name: "Banner, Ngong Road, Jan 2027", shortCode: "qr-ngong-jan27" },
    { channel: "referral" as const, name: "Parent referral", shortCode: "referral-main" },
  ];
  for (const src of sourceDefs) {
    await db
      .insert(sources)
      .values(src)
      .onConflictDoNothing({ target: sources.shortCode });
  }

  // 11. Sample Message Templates (English & Kiswahili)
  const existingTemplates = await db.select().from(templates).limit(1);
  if (existingTemplates.length === 0) {
    await db.insert(templates).values([
      {
        slug: "visit_confirmation",
        name: "Visit confirmation",
        language: "en",
        category: "service",
        version: 1,
        subject: "Your visit to Moi Educational Centre",
        body: "Thank you for booking a tour on {{visit_date}} at {{visit_time}}. Please come to the main gate and ask for admissions.",
        mergeFields: ["visit_date", "visit_time"],
      },
      {
        slug: "document_reminder",
        name: "Document reminder",
        language: "en",
        category: "service",
        version: 1,
        subject: "Documents needed for {{child_name}}'s application",
        body: "Hello {{guardian_name}}, we are waiting for {{missing_documents}} for {{child_name}} so we can proceed with the application.",
        mergeFields: ["guardian_name", "child_name", "missing_documents"],
      },
      {
        slug: "document_reminder",
        name: "Document reminder",
        language: "sw",
        category: "service",
        version: 1,
        subject: "Nyaraka zinazohitajika kwa maombi ya {{child_name}}",
        body: "Habari {{guardian_name}}. Tunasubiri {{missing_documents}} za {{child_name}} ili tuendelee na maombi yake.",
        mergeFields: ["guardian_name", "child_name", "missing_documents"],
      },
      {
        slug: "offer_reminder",
        name: "Offer reminder",
        language: "en",
        category: "service",
        version: 1,
        subject: "{{child_name}}'s place at Moi Educational Centre",
        body: "{{child_name}}'s {{grade_name}} place is held until {{offer_expiry}}. Reply to this email to accept it.",
        mergeFields: ["child_name", "grade_name", "offer_expiry"],
      },
    ]);
  }

  // 12. Sub-processors registry (DPA-11)
  const existingProcessors = await db.select().from(subProcessors).limit(1);
  if (existingProcessors.length === 0) {
    await db.insert(subProcessors).values([
      {
        name: "Contabo GmbH",
        purpose: "Self-hosted VPS (Next.js application & PostgreSQL database)",
        hostingRegion: "EU (Germany) — confirm exact region in DPIA",
        dpaSigned: false,
        notes: "No other applications run on this server.",
      },
    ]);
  }

  console.log("Seed completed successfully.");
}

seed()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await pool.end();
  });
