import crypto from "node:crypto";
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applicationForms,
  applications,
  children,
  families,
  grades,
  guardians,
  inAppAlerts,
  intakes,
  leadTransferHistory,
  sections,
  tasks,
  touches,
  users,
  websiteLeads,
} from "@/db/schema";
import {
  ADMISSIONS_WEBSITE_SUBMISSION_TYPES,
  HR_WEBSITE_SUBMISSION_TYPES,
  type HrDocType,
  type TransferHistoryEntry,
  type WebsiteLeadStatus,
  type WebsiteLeadView,
  type WebsiteSubmissionType,
} from "@/lib/leads-constants";
import { pickCurrentDefaultIntake } from "@/lib/current-intake";
import { normalisePhone } from "@/lib/format";
import type { UserRole } from "@/server/auth/rbac";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import { resolveOwnerForEnquiry } from "./assign-service";
import { ForbiddenError, NotFoundError } from "./family-service";
import {
  createHrStaffApplication,
  storeHrCandidateDocument,
  upsertHrCandidate,
} from "./hr-recruitment-service";
import { generateApplicationReference } from "./reference-service";

export class WebsiteLeadError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "WebsiteLeadError";
    this.statusCode = statusCode;
  }
}

const WEBSITE_VIEW_ROLES: ReadonlySet<UserRole> = new Set([
  "super_admin",
  "head_of_admissions",
  "admissions_officer",
  "marketing",
  "leadership",
  "hr_officer",
]);

export function canViewWebsiteLeads(role: UserRole): boolean {
  return WEBSITE_VIEW_ROLES.has(role);
}

export function canManageWebsiteLeads(role: UserRole): boolean {
  return (
    role === "super_admin" ||
    role === "head_of_admissions" ||
    role === "admissions_officer" ||
    role === "marketing" ||
    role === "hr_officer"
  );
}

function allowedSubmissionTypesForRole(role: UserRole): WebsiteSubmissionType[] | null {
  if (role === "hr_officer") {
    return Array.from(HR_WEBSITE_SUBMISSION_TYPES);
  }
  if (role === "admissions_officer" || role === "marketing") {
    return Array.from(ADMISSIONS_WEBSITE_SUBMISSION_TYPES);
  }
  // super_admin, head_of_admissions, leadership see all
  return null;
}

function str(v: unknown, max = 300): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

function pickStr(obj: Record<string, unknown>, keys: string[], max = 300): string | null {
  for (const k of keys) {
    const val = str(obj[k], max);
    if (val) return val;
  }
  return null;
}

function cleanEmail(raw?: string | null): string | null {
  const s = (raw ?? "").trim().toLowerCase();
  return s && s.includes("@") ? s.slice(0, 180) : null;
}

async function generateSubmissionCode(): Promise<string> {
  const year = new Date().getFullYear();
  const prefix = `WEB-${year}-`;
  const [last] = await db
    .select({ code: websiteLeads.submissionCode })
    .from(websiteLeads)
    .where(ilike(websiteLeads.submissionCode, `${prefix}%`))
    .orderBy(desc(websiteLeads.submissionCode))
    .limit(1);
  let next = 1;
  if (last?.code) {
    const n = Number.parseInt(last.code.slice(prefix.length), 10);
    if (Number.isFinite(n) && n >= 1) next = n + 1;
  }
  return `${prefix}${String(next).padStart(4, "0")}`;
}

export interface ClassifiedWebsitePayload {
  originForm: string;
  sourceUrl: string | null;
  submissionType: WebsiteSubmissionType;
  assignedDepartment: "Admissions" | "Human Resources" | "Communications" | "Administration";
  applicantName: string;
  childName: string | null;
  email: string | null;
  phone: string | null;
  phoneNormalised: string | null;
  interestedClassOrPosition: string | null;
  preferredVisitDate: string | null;
  message: string;
  qualification: string | null;
  specialisation: string | null;
  experience: string | null;
  tscNumber: string | null;
  rawPayload: Record<string, unknown>;
}

/**
 * Parses both the official moieducentre.ac.ke `/api/submit-form.php` envelope
 * (`{ formType, subject, replyTo, senderName, data }`) and flat JSON / multipart forms,
 * then automatically classifies the submission type and department.
 */
export function classifyWebsiteSubmission(
  raw: Record<string, unknown>
): ClassifiedWebsitePayload {
  const nested =
    raw.data && typeof raw.data === "object" && !Array.isArray(raw.data)
      ? (raw.data as Record<string, unknown>)
      : {};
  const merged: Record<string, unknown> = { ...raw, ...nested };

  const outerSubject = str(raw.subject, 300) ?? "";
  const subject = pickStr(merged, ["subject", "_subject", "formTitle"]) ?? "";
  const formType = pickStr(merged, ["formType", "applicationType", "originForm", "formName", "activity"]) ?? "";
  const sourcePage = pickStr(merged, ["sourcePage", "sourceUrl", "landingPage", "pageUrl", "url"]);
  const enquiryType = pickStr(merged, ["enquiryType", "inquiryType", "category"]) ?? "";
  const explicitType = pickStr(merged, ["submissionType", "submission_type"]);

  const hint = `${explicitType ?? ""} ${formType} ${outerSubject} ${subject} ${sourcePage ?? ""} ${enquiryType}`.toLowerCase();

  let submissionType: WebsiteSubmissionType = "general_enquiry";
  if (
    explicitType === "talent_pool" ||
    hint.includes("talent pool") ||
    hint.includes("talent_pool") ||
    (Boolean(merged.preferredDepartment || merged.highestQualification) &&
      !merged.jobPosition &&
      !merged.positionApplied &&
      !hint.includes("vacancy") &&
      !hint.includes("job application"))
  ) {
    submissionType = "talent_pool";
  } else if (
    explicitType === "staff_application" ||
    hint.includes("staff application") ||
    hint.includes("job application") ||
    hint.includes("vacancy") ||
    hint.includes("career") ||
    Boolean(merged.jobPosition || merged.positionApplied || merged.vacancyTitle)
  ) {
    submissionType = "staff_application";
  } else if (
    explicitType === "student_application" ||
    hint.includes("senior school application") ||
    hint.includes("primary application") ||
    hint.includes("mec primary & junior school") ||
    hint.includes("mec senior school") ||
    hint.includes("student application") ||
    hint.includes("admission application") ||
    hint.includes("/admissions/apply") ||
    Boolean(merged.studentFullName || merged.primaryGrade || merged.seniorGrade)
  ) {
    submissionType = "student_application";
  } else if (
    explicitType === "school_visit" ||
    hint.includes("school visit") ||
    hint.includes("campus tour") ||
    hint.includes("book a visit") ||
    hint.includes("book visit") ||
    Boolean(merged.preferredVisitDate || merged.visitDate || merged.preferred_visit_date)
  ) {
    submissionType = "school_visit";
  } else if (
    explicitType === "contact_form" ||
    hint.includes("mec contact") ||
    hint.includes("/contact")
  ) {
    submissionType = "contact_form";
  } else if (
    explicitType === "other_enquiry" ||
    hint.includes("newsletter") ||
    hint.includes("alumni") ||
    hint.includes("activity signup") ||
    hint.includes("robotics club") ||
    hint.includes("soccer academy") ||
    hint.includes("club") ||
    hint.includes("academy") ||
    hint.includes("podcast") ||
    hint.includes("lms portal") ||
    Boolean(merged.subscriptionSource || merged.portalType)
  ) {
    submissionType = "other_enquiry";
  } else {
    submissionType = "general_enquiry";
  }

  let assignedDepartment: ClassifiedWebsitePayload["assignedDepartment"] = "Admissions";
  if (submissionType === "staff_application" || submissionType === "talent_pool") {
    assignedDepartment = "Human Resources";
  } else if (submissionType === "other_enquiry") {
    assignedDepartment = "Communications";
  } else if (
    submissionType === "contact_form" &&
    !hint.includes("admission") &&
    !hint.includes("enrol") &&
    !hint.includes("fee") &&
    !hint.includes("grade")
  ) {
    assignedDepartment = "Communications";
  }

  const email = cleanEmail(
    pickStr(merged, [
      "email",
      "replyTo",
      "_replyto",
      "candidateEmail",
      "parentEmail",
      "fatherEmail",
      "motherEmail",
      "guardianEmail",
    ])
  );

  const applicantName =
    pickStr(merged, [
      "applicantName",
      "candidateName",
      "parentName",
      "fullName",
      "senderName",
      "fatherName",
      "motherName",
      "guardianName",
      "name",
      "studentFullName",
      "studentName",
    ]) ??
    (email ? email.split("@")[0] : null) ??
    "Website Visitor";

  const childName = pickStr(merged, [
    "childName",
    "studentFullName",
    "studentName",
    "learnerName",
  ]);

  const phone = pickStr(
    merged,
    [
      "phone",
      "candidatePhone",
      "parentPhone",
      "fatherPhone",
      "motherPhone",
      "phoneNumber",
      "mobile",
    ],
    40
  );
  const phoneNormalised = phone ? normalisePhone(phone) : null;

  const interestedClassOrPosition =
    submissionType === "staff_application" || submissionType === "talent_pool"
      ? pickStr(merged, [
          "jobPosition",
          "positionApplied",
          "vacancyTitle",
          "position",
          "roleTitle",
          "preferredDepartment",
          "specialisation",
          "department",
        ])
      : pickStr(merged, [
          "interestedClass",
          "interestedClassOrPosition",
          "primaryGrade",
          "seniorGrade",
          "childGrade",
          "gradeLevel",
          "grade",
          "class",
          "program",
          "enquiryType",
        ]);

  const preferredVisitDate = pickStr(
    merged,
    ["preferredVisitDate", "visitDate", "preferred_visit_date", "tourDate"],
    80
  );

  const message =
    pickStr(
      merged,
      ["message", "coverSummary", "summary", "enquiryMessage", "notes", "additionalMessage", "memory"],
      2000
    ) ??
    subject ??
    "";

  const originForm =
    formType ||
    (submissionType === "student_application"
      ? "MEC Website Student Application Form"
      : submissionType === "school_visit"
        ? "MEC Website School Visit Request"
        : submissionType === "staff_application"
          ? "MEC Careers Staff Application Form"
          : submissionType === "talent_pool"
            ? "MEC Careers Talent Pool Form"
            : submissionType === "contact_form"
              ? "MEC Website Contact Form"
              : submissionType === "other_enquiry"
                ? subject || "MEC Website Enquiry Form"
                : "MEC Website General Enquiry Form");

  return {
    originForm: originForm.slice(0, 180),
    sourceUrl: sourcePage,
    submissionType,
    assignedDepartment,
    applicantName: applicantName.slice(0, 160),
    childName: childName ? childName.slice(0, 140) : null,
    email,
    phone,
    phoneNormalised,
    interestedClassOrPosition: interestedClassOrPosition
      ? interestedClassOrPosition.slice(0, 160)
      : null,
    preferredVisitDate,
    message,
    qualification: pickStr(merged, ["highestQualification", "qualification", "education"]),
    specialisation: pickStr(merged, ["specialisation", "specialization", "preferredDepartment", "subjectArea"]),
    experience: pickStr(merged, ["experienceLevel", "yearsExperience", "experience"]),
    tscNumber: pickStr(merged, ["tscNumber", "tsc_number"], 60),
    rawPayload: raw,
  };
}

async function resolveAdmissionsGradeAndIntake(classHint: string | null) {
  const [gradeRows, intakeRows] = await Promise.all([
    db
      .select({
        id: grades.id,
        name: grades.name,
        sectionId: sections.id,
        sectionSlug: sections.slug,
        sectionName: sections.name,
      })
      .from(grades)
      .innerJoin(sections, eq(grades.sectionId, sections.id))
      .where(and(eq(grades.isActive, true), eq(sections.isActive, true)))
      .orderBy(asc(sections.sortOrder), asc(grades.sortOrder)),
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
      .orderBy(asc(intakes.year), asc(intakes.term)),
  ]);

  const q = (classHint ?? "").trim().toLowerCase();
  let matched = gradeRows.find((g) => g.name.toLowerCase() === q) ?? null;
  if (!matched && q) {
    matched =
      gradeRows.find(
        (g) => g.name.toLowerCase().includes(q) || q.includes(g.name.toLowerCase())
      ) ?? null;
  }
  const chosenGrade = matched ?? gradeRows[0] ?? null;
  const isCambridge =
    q.includes("cambridge") ||
    q.includes("year ") ||
    q.includes("british") ||
    (chosenGrade?.name.toLowerCase().includes("cambridge") ?? false);

  const chosenIntake =
    pickCurrentDefaultIntake(intakeRows, new Date(), isCambridge ? "cambridge" : "cbc") ??
    intakeRows[0] ??
    null;

  return { chosenGrade, chosenIntake, isCambridge };
}

async function createAdmissionsRecordForWebsiteLead(params: {
  leadId: string;
  submissionCode: string;
  classified: ClassifiedWebsitePayload;
  asApplication: boolean;
  isSchoolVisit: boolean;
  actorId?: string | null;
}): Promise<{ familyId: string; applicationId: string; reference: string; ownerId: string | null }> {
  const { classified } = params;
  const { chosenGrade, chosenIntake, isCambridge } = await resolveAdmissionsGradeAndIntake(
    classified.interestedClassOrPosition
  );

  // Find or create family (deduplicating by normalised phone or email)
  let familyId: string | null = null;
  if (classified.phoneNormalised || classified.email) {
    const conds = [];
    if (classified.phoneNormalised) conds.push(eq(guardians.phonePrimary, classified.phoneNormalised));
    if (classified.email) conds.push(sql`lower(${guardians.email}) = ${classified.email}`);
    const [existingG] = await db
      .select({ familyId: guardians.familyId })
      .from(guardians)
      .where(or(...conds))
      .limit(1);
    if (existingG) familyId = existingG.familyId;
  }

  const owner = await resolveOwnerForEnquiry({
    existingFamilyId: familyId,
    sectionSlug: chosenGrade?.sectionSlug ?? "primary",
    sectionName: chosenGrade?.sectionName ?? "Primary",
  });
  const ownerId = owner?.userId ?? null;

  const now = new Date();
  if (!familyId) {
    const parts = classified.applicantName.trim().split(/\s+/).filter(Boolean);
    const surname = parts[parts.length - 1] ?? classified.applicantName;
    const [fam] = await db
      .insert(families)
      .values({
        displayName: `${surname} family`,
        ownerId,
        status: "active",
      })
      .returning({ id: families.id });
    familyId = fam.id;

    const [g] = await db
      .insert(guardians)
      .values({
        familyId,
        name: classified.applicantName,
        relationship: "Parent / Guardian",
        phonePrimary: classified.phoneNormalised,
        email: classified.email,
      })
      .returning({ id: guardians.id });

    await db
      .update(families)
      .set({ primaryGuardianId: g.id, updatedAt: now })
      .where(eq(families.id, familyId));
  }

  const childName =
    classified.childName ||
    `${classified.applicantName.split(/\s+/)[0] ?? "Prospective"}'s Child (TBC)`;

  const [child] = await db
    .insert(children)
    .values({
      familyId,
      name: childName,
    })
    .returning({ id: children.id });

  const reference = await db.transaction((tx) => generateApplicationReference(tx));
  const stage = params.asApplication ? "application_started" : "new";
  const sourceLabel = params.isSchoolVisit
    ? `Website School Visit (${classified.originForm})`
    : params.asApplication
      ? `Website Admission Application (${classified.originForm})`
      : `Website (${classified.originForm})`;

  const [app] = await db
    .insert(applications)
    .values({
      reference,
      familyId,
      childId: child.id,
      sectionId: chosenGrade?.sectionId ?? null,
      gradeId: chosenGrade?.id ?? null,
      intakeId: chosenIntake?.id ?? null,
      stage,
      curriculum: isCambridge ? "bic" : null,
      ownerId,
      firstChannel: "website",
      firstSourceLabel: sourceLabel.slice(0, 180),
      createdBy: params.actorId ?? null,
    })
    .returning({ id: applications.id });

  await db.insert(touches).values({
    applicationId: app.id,
    channel: "website",
    sourceLabel: sourceLabel.slice(0, 180),
    isFirstTouch: true,
    landingPage: classified.sourceUrl?.slice(0, 200) ?? null,
  });

  if (params.asApplication) {
    await db
      .insert(applicationForms)
      .values({
        applicationId: app.id,
        status: "in_progress",
        answers: {},
        websiteStart: "new_family",
        startedAt: now,
        createdBy: params.actorId ?? null,
      })
      .onConflictDoNothing({ target: applicationForms.applicationId });
  }

  const visitNote = params.isSchoolVisit
    ? `Preferred visit date: ${classified.preferredVisitDate || "Not specified"}\nInterested class: ${classified.interestedClassOrPosition || "Not specified"}\n`
    : "";

  await db.insert(activities).values({
    familyId,
    applicationId: app.id,
    type: params.isSchoolVisit ? "visit" : "note",
    direction: "inbound",
    summary: params.isSchoolVisit
      ? `School visit requested via Website (${params.submissionCode})`
      : params.asApplication
        ? `Online application received via Website (${params.submissionCode})`
        : `Website enquiry received (${params.submissionCode})`,
    body: `${visitNote}${classified.message}`.trim() || classified.originForm,
    createdBy: params.actorId ?? null,
  });

  if (ownerId) {
    const dueAt = new Date(now.getTime() + 4 * 60 * 60 * 1000);
    await db.insert(tasks).values({
      familyId,
      applicationId: app.id,
      ownerId,
      type: params.isSchoolVisit ? "meeting" : "call",
      title: params.isSchoolVisit
        ? `Confirm campus visit (${classified.preferredVisitDate || "date TBC"}) — ${classified.applicantName}`
        : params.asApplication
          ? `Review website application (${reference}) — ${childName}`
          : `Respond to website enquiry (${reference}) — ${classified.applicantName}`,
      dueAt,
      status: "open",
    });
  }

  return { familyId, applicationId: app.id, reference, ownerId };
}

export async function routeWebsiteLeadToDestination(
  leadId: string,
  documents?: Array<{ originalFilename: string; buffer: Buffer; docType?: HrDocType }>,
  actor?: SessionUser | null,
  options?: { simulateDestinationFailure?: boolean }
): Promise<{
  status: WebsiteLeadStatus;
  processingStatus: string;
  destinationModule: string | null;
  destinationRecordId: string | null;
  destinationReference: string | null;
  error: string | null;
}> {
  const [lead] = await db
    .select()
    .from(websiteLeads)
    .where(eq(websiteLeads.id, leadId))
    .limit(1);
  if (!lead) throw new NotFoundError("Website submission not found.");

  if (actor) {
    const allowed = allowedSubmissionTypesForRole(actor.role);
    if (allowed && !allowed.includes(lead.submissionType as WebsiteSubmissionType)) {
      throw new ForbiddenError("You do not have access to this submission's department.");
    }
  }

  const classified = classifyWebsiteSubmission({
    ...(lead.rawPayload as Record<string, unknown>),
    submissionType: lead.submissionType,
    applicantName: lead.applicantName,
    childName: lead.childName,
    email: lead.email,
    phone: lead.phone,
    interestedClassOrPosition: lead.interestedClassOrPosition,
    preferredVisitDate: lead.preferredVisitDate,
    message: lead.message,
    originForm: lead.originForm,
  });

  const performerName = actor?.name ?? "Website Auto-Sync";
  const now = new Date();

  try {
    if (options?.simulateDestinationFailure) {
      throw new Error("Destination module temporarily unavailable (fail-safe retention active).");
    }

    if (lead.submissionType === "staff_application") {
      const res = await createHrStaffApplication({
        candidate: {
          fullName: lead.applicantName,
          email: lead.email,
          phone: lead.phone,
          highestQualification: classified.qualification,
          specialisation: classified.specialisation,
          departmentInterest: classified.specialisation || "Academic",
          yearsExperience: classified.experience,
          tscNumber: classified.tscNumber,
          summary: lead.message,
          source: `Website (${lead.originForm})`,
          sourceWebsiteLeadId: lead.id,
        },
        jobPosition: lead.interestedClassOrPosition || "General Staff Vacancy",
        department: classified.specialisation || "Academic",
        internalNotes: `Auto-captured from Website Leads (${lead.submissionCode}).`,
        sourceWebsiteLeadId: lead.id,
        documents,
        actor,
      });

      const [hrUser] = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.role, "hr_officer"), eq(users.status, "active")))
        .limit(1);

      await db
        .update(websiteLeads)
        .set({
          status: "Synced",
          processingStatus: "synced",
          processingError: null,
          destinationModule: "hr_staff_applications",
          destinationRecordId: res.applicationId,
          assignedTo: hrUser?.id ?? lead.assignedTo,
          updatedAt: now,
        })
        .where(eq(websiteLeads.id, lead.id));

      await db.insert(leadTransferHistory).values({
        leadSource: "website_lead",
        leadId: lead.id,
        destination: "hr_staff_applications",
        destinationRecordId: res.applicationId,
        destinationReference: res.applicationCode,
        status: "succeeded",
        performedBy: actor?.id ?? null,
        performedByName: performerName,
        notes: `Synced to HR Staff Applications (${res.applicationCode})`,
      });

      await db
        .insert(inAppAlerts)
        .values([
          {
            recipientRole: "hr_officer",
            recipientUserId: hrUser?.id ?? null,
            kind: "hr_staff_application",
            message: `New Staff Application: ${lead.applicantName} (${lead.interestedClassOrPosition || "Vacancy"}) — ${res.applicationCode}`,
            dedupeKey: `web_hr_app_${lead.id}_hr`,
          },
          {
            recipientRole: "head_of_admissions",
            kind: "hr_staff_application",
            message: `New Staff Application: ${lead.applicantName} (${lead.interestedClassOrPosition || "Vacancy"}) — ${res.applicationCode}`,
            dedupeKey: `web_hr_app_${lead.id}_admin`,
          },
        ])
        .onConflictDoNothing();

      return {
        status: "Synced",
        processingStatus: "synced",
        destinationModule: "hr_staff_applications",
        destinationRecordId: res.applicationId,
        destinationReference: res.applicationCode,
        error: null,
      };
    }

    if (lead.submissionType === "talent_pool") {
      const cand = await upsertHrCandidate({
        fullName: lead.applicantName,
        email: lead.email,
        phone: lead.phone,
        highestQualification: classified.qualification,
        specialisation: classified.specialisation,
        departmentInterest: lead.interestedClassOrPosition || classified.specialisation || "General",
        yearsExperience: classified.experience,
        tscNumber: classified.tscNumber,
        summary: lead.message,
        inTalentPool: true,
        source: `Website (${lead.originForm})`,
        sourceWebsiteLeadId: lead.id,
      });

      if (documents?.length) {
        for (const doc of documents) {
          await storeHrCandidateDocument({
            candidateId: cand.id,
            docType: doc.docType ?? "cv",
            originalFilename: doc.originalFilename,
            buffer: doc.buffer,
            uploadedBy: actor?.id ?? null,
          });
        }
      }

      const [hrUser] = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.role, "hr_officer"), eq(users.status, "active")))
        .limit(1);

      await db
        .update(websiteLeads)
        .set({
          status: "Synced",
          processingStatus: "synced",
          processingError: null,
          destinationModule: "hr_talent_pool",
          destinationRecordId: cand.id,
          assignedTo: hrUser?.id ?? lead.assignedTo,
          updatedAt: now,
        })
        .where(eq(websiteLeads.id, lead.id));

      await db.insert(leadTransferHistory).values({
        leadSource: "website_lead",
        leadId: lead.id,
        destination: "hr_talent_pool",
        destinationRecordId: cand.id,
        destinationReference: cand.candidateCode,
        status: "succeeded",
        performedBy: actor?.id ?? null,
        performedByName: performerName,
        notes: `Synced to HR Talent Pool (${cand.candidateCode})`,
      });

      await db
        .insert(inAppAlerts)
        .values([
          {
            recipientRole: "hr_officer",
            recipientUserId: hrUser?.id ?? null,
            kind: "hr_talent_pool",
            message: `New Talent Pool profile: ${lead.applicantName} (${lead.interestedClassOrPosition || classified.specialisation || "General"}) — ${cand.candidateCode}`,
            dedupeKey: `web_hr_tp_${lead.id}_hr`,
          },
          {
            recipientRole: "head_of_admissions",
            kind: "hr_talent_pool",
            message: `New Talent Pool profile: ${lead.applicantName} (${lead.interestedClassOrPosition || classified.specialisation || "General"}) — ${cand.candidateCode}`,
            dedupeKey: `web_hr_tp_${lead.id}_admin`,
          },
        ])
        .onConflictDoNothing();

      return {
        status: "Synced",
        processingStatus: "synced",
        destinationModule: "hr_talent_pool",
        destinationRecordId: cand.id,
        destinationReference: cand.candidateCode,
        error: null,
      };
    }

    // Admissions / Enquiries / Contact / School Visits
    const asApplication = lead.submissionType === "student_application";
    const isSchoolVisit = lead.submissionType === "school_visit";
    const created = await createAdmissionsRecordForWebsiteLead({
      leadId: lead.id,
      submissionCode: lead.submissionCode,
      classified,
      asApplication,
      isSchoolVisit,
      actorId: actor?.id ?? null,
    });

    const destinationModule = asApplication
      ? "applications"
      : isSchoolVisit
        ? "visits"
        : "inquiries";

    await db
      .update(websiteLeads)
      .set({
        status: "Synced",
        processingStatus: "synced",
        processingError: null,
        destinationModule,
        destinationRecordId: created.applicationId,
        destinationFamilyId: created.familyId,
        destinationApplicationId: created.applicationId,
        assignedTo: created.ownerId ?? lead.assignedTo,
        updatedAt: now,
      })
      .where(eq(websiteLeads.id, lead.id));

    await db.insert(leadTransferHistory).values({
      leadSource: "website_lead",
      leadId: lead.id,
      destination: destinationModule,
      destinationRecordId: created.applicationId,
      destinationReference: created.reference,
      status: "succeeded",
      performedBy: actor?.id ?? null,
      performedByName: performerName,
      notes: `Synced to ${destinationModule} (${created.reference})`,
    });

    await db
      .insert(inAppAlerts)
      .values({
        recipientRole: "admissions_officer",
        recipientUserId: created.ownerId ?? null,
        familyId: created.familyId,
        applicationId: created.applicationId,
        kind: "website_lead",
        message: `New website ${destinationModule.replace(/_/g, " ")}: ${lead.applicantName} (${created.reference})`,
        dedupeKey: `web_adm_${lead.id}`,
      })
      .onConflictDoNothing();

    return {
      status: "Synced",
      processingStatus: "synced",
      destinationModule,
      destinationRecordId: created.applicationId,
      destinationReference: created.reference,
      error: null,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Destination sync error.";
    await db
      .update(websiteLeads)
      .set({
        status: "Pending Retry",
        processingStatus: "pending_retry",
        processingError: errMsg.slice(0, 500),
        updatedAt: now,
      })
      .where(eq(websiteLeads.id, lead.id));

    await db.insert(leadTransferHistory).values({
      leadSource: "website_lead",
      leadId: lead.id,
      destination:
        lead.submissionType === "staff_application"
          ? "hr_staff_applications"
          : lead.submissionType === "talent_pool"
            ? "hr_talent_pool"
            : lead.submissionType === "student_application"
              ? "applications"
              : "inquiries",
      status: "failed",
      errorMessage: errMsg.slice(0, 500),
      performedBy: actor?.id ?? null,
      performedByName: performerName,
      notes: "Submission securely retained; queued for retry.",
    });

    return {
      status: "Pending Retry",
      processingStatus: "pending_retry",
      destinationModule: null,
      destinationRecordId: null,
      destinationReference: null,
      error: errMsg,
    };
  }
}

export async function ingestWebsiteSubmission(
  raw: Record<string, unknown>,
  options?: {
    documents?: Array<{ originalFilename: string; buffer: Buffer; docType?: HrDocType }>;
    actor?: SessionUser | null;
    simulateDestinationFailure?: boolean;
  }
): Promise<{
  id: string;
  submissionCode: string;
  submissionType: WebsiteSubmissionType;
  assignedDepartment: string;
  status: WebsiteLeadStatus;
  processingStatus: string;
  destinationModule: string | null;
  destinationRecordId: string | null;
  destinationReference: string | null;
  isDuplicate: boolean;
}> {
  const classified = classifyWebsiteSubmission(raw);

  // Duplicate check within last 7 days on same email/phone + same submissionType
  let duplicateOfId: string | null = null;
  if (classified.email || classified.phoneNormalised) {
    const conds = [];
    if (classified.email) conds.push(sql`lower(${websiteLeads.email}) = ${classified.email}`);
    if (classified.phoneNormalised) {
      conds.push(eq(websiteLeads.phoneNormalised, classified.phoneNormalised));
    }
    const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const [existing] = await db
      .select({ id: websiteLeads.id })
      .from(websiteLeads)
      .where(
        and(
          eq(websiteLeads.submissionType, classified.submissionType),
          or(...conds),
          sql`${websiteLeads.receivedAt} >= ${cutoff}`
        )
      )
      .orderBy(desc(websiteLeads.receivedAt))
      .limit(1);
    if (existing) duplicateOfId = existing.id;
  }

  const submissionCode = await generateSubmissionCode();

  // Persist raw submission FIRST so nothing is ever lost even if downstream fails
  const [inserted] = await db
    .insert(websiteLeads)
    .values({
      submissionCode,
      originForm: classified.originForm,
      sourceUrl: classified.sourceUrl,
      submissionType: classified.submissionType,
      applicantName: classified.applicantName,
      childName: classified.childName,
      email: classified.email,
      phone: classified.phone,
      phoneNormalised: classified.phoneNormalised,
      interestedClassOrPosition: classified.interestedClassOrPosition,
      preferredVisitDate: classified.preferredVisitDate,
      message: classified.message,
      assignedDepartment: classified.assignedDepartment,
      status: duplicateOfId ? "Duplicate" : "Processing",
      processingStatus: duplicateOfId ? "duplicate" : "pending",
      duplicateOfId,
      rawPayload: classified.rawPayload,
    })
    .returning();

  if (duplicateOfId) {
    return {
      id: inserted.id,
      submissionCode: inserted.submissionCode,
      submissionType: classified.submissionType,
      assignedDepartment: classified.assignedDepartment,
      status: "Duplicate",
      processingStatus: "duplicate",
      destinationModule: null,
      destinationRecordId: null,
      destinationReference: null,
      isDuplicate: true,
    };
  }

  const routed = await routeWebsiteLeadToDestination(
    inserted.id,
    options?.documents,
    options?.actor,
    { simulateDestinationFailure: options?.simulateDestinationFailure }
  );

  return {
    id: inserted.id,
    submissionCode: inserted.submissionCode,
    submissionType: classified.submissionType,
    assignedDepartment: classified.assignedDepartment,
    status: routed.status,
    processingStatus: routed.processingStatus,
    destinationModule: routed.destinationModule,
    destinationRecordId: routed.destinationRecordId,
    destinationReference: routed.destinationReference,
    isDuplicate: false,
  };
}

/**
 * Called by the existing CRM public `/api/public/enquire/submit` and `/api/public/apply/start`
 * routes so their submissions automatically appear in Website Leads with full traceability.
 */
export async function recordLinkedWebsiteSubmission(params: {
  originForm: string;
  sourceUrl?: string | null;
  submissionType: WebsiteSubmissionType;
  applicantName: string;
  childName?: string | null;
  email?: string | null;
  phone?: string | null;
  interestedClassOrPosition?: string | null;
  message?: string;
  destinationModule: "inquiries" | "applications";
  destinationRecordId?: string | null;
  destinationReference?: string | null;
  destinationFamilyId?: string | null;
  destinationApplicationId?: string | null;
  rawPayload?: Record<string, unknown>;
}): Promise<void> {
  try {
    const submissionCode = await generateSubmissionCode();
    const phoneNorm = params.phone ? normalisePhone(params.phone) : null;
    const [row] = await db
      .insert(websiteLeads)
      .values({
        submissionCode,
        originForm: params.originForm,
        sourceUrl: params.sourceUrl ?? null,
        submissionType: params.submissionType,
        applicantName: params.applicantName.trim().slice(0, 160),
        childName: params.childName?.trim().slice(0, 140) ?? null,
        email: cleanEmail(params.email),
        phone: params.phone?.trim().slice(0, 40) ?? null,
        phoneNormalised: phoneNorm,
        interestedClassOrPosition: params.interestedClassOrPosition?.trim().slice(0, 160) ?? null,
        message: (params.message ?? "").trim().slice(0, 2000),
        assignedDepartment: "Admissions",
        status: "Synced",
        processingStatus: "synced",
        destinationModule: params.destinationModule,
        destinationRecordId: params.destinationRecordId ?? params.destinationApplicationId ?? null,
        destinationFamilyId: params.destinationFamilyId ?? null,
        destinationApplicationId: params.destinationApplicationId ?? null,
        rawPayload: params.rawPayload ?? {},
      })
      .returning({ id: websiteLeads.id });

    await db.insert(leadTransferHistory).values({
      leadSource: "website_lead",
      leadId: row.id,
      destination: params.destinationModule,
      destinationRecordId: params.destinationRecordId ?? params.destinationApplicationId ?? null,
      destinationReference: params.destinationReference ?? null,
      status: "succeeded",
      performedByName: "MEC Public Portal",
      notes: `Auto-logged from ${params.originForm}`,
    });
  } catch (err) {
    console.error("Non-fatal recordLinkedWebsiteSubmission error:", err);
  }
}

export async function getWebsiteLeadsDashboard(
  actor: SessionUser,
  filters?: {
    submissionType?: string;
    department?: string;
    status?: string;
    q?: string;
  }
): Promise<{
  summary: {
    total: number;
    admissions: number;
    enquiries: number;
    visits: number;
    hrRecruitment: number;
    pendingRetry: number;
    duplicates: number;
  };
  submissions: WebsiteLeadView[];
  canManage: boolean;
  canSeeHr: boolean;
  canSeeAdmissions: boolean;
  staff: Array<{ id: string; name: string; role: string }>;
}> {
  if (!canViewWebsiteLeads(actor.role)) {
    throw new ForbiddenError("You do not have access to Website Leads.");
  }

  const allowedTypes = allowedSubmissionTypesForRole(actor.role);
  const whereScope = allowedTypes
    ? inArray(websiteLeads.submissionType, allowedTypes)
    : undefined;

  const [rows, historyRows, staffRows] = await Promise.all([
    whereScope
      ? db.select().from(websiteLeads).where(whereScope).orderBy(desc(websiteLeads.receivedAt)).limit(500)
      : db.select().from(websiteLeads).orderBy(desc(websiteLeads.receivedAt)).limit(500),
    db
      .select()
      .from(leadTransferHistory)
      .where(eq(leadTransferHistory.leadSource, "website_lead"))
      .orderBy(desc(leadTransferHistory.createdAt))
      .limit(500),
    db
      .select({ id: users.id, name: users.name, role: users.role })
      .from(users)
      .where(eq(users.status, "active"))
      .orderBy(asc(users.name)),
  ]);

  const userMap = new Map(staffRows.map((u) => [u.id, u.name]));
  const historyMap = new Map<string, TransferHistoryEntry[]>();
  for (const h of historyRows) {
    const arr = historyMap.get(h.leadId) ?? [];
    arr.push({
      id: h.id,
      leadSource: h.leadSource,
      leadId: h.leadId,
      destination: h.destination,
      destinationRecordId: h.destinationRecordId,
      destinationReference: h.destinationReference,
      status: h.status,
      errorMessage: h.errorMessage,
      performedByName: h.performedByName,
      notes: h.notes,
      createdAt: h.createdAt.toISOString(),
    });
    historyMap.set(h.leadId, arr);
  }

  const summary = {
    total: rows.length,
    admissions: rows.filter((r) => r.submissionType === "student_application").length,
    enquiries: rows.filter((r) =>
      ["general_enquiry", "contact_form", "other_enquiry"].includes(r.submissionType)
    ).length,
    visits: rows.filter((r) => r.submissionType === "school_visit").length,
    hrRecruitment: rows.filter((r) =>
      ["staff_application", "talent_pool"].includes(r.submissionType)
    ).length,
    pendingRetry: rows.filter((r) => r.processingStatus === "pending_retry" || r.status === "Pending Retry").length,
    duplicates: rows.filter((r) => r.status === "Duplicate").length,
  };

  const q = (filters?.q ?? "").trim().toLowerCase();
  const filtered = rows.filter((r) => {
    if (filters?.submissionType && filters.submissionType !== "all" && r.submissionType !== filters.submissionType) {
      return false;
    }
    if (filters?.department && filters.department !== "all" && r.assignedDepartment !== filters.department) {
      return false;
    }
    if (filters?.status && filters.status !== "all" && r.status !== filters.status) {
      return false;
    }
    if (q) {
      const hay = [
        r.submissionCode,
        r.applicantName,
        r.childName ?? "",
        r.email ?? "",
        r.phone ?? "",
        r.originForm,
        r.submissionType,
        r.interestedClassOrPosition ?? "",
        r.assignedDepartment,
        r.message,
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const submissions: WebsiteLeadView[] = filtered.map((r) => ({
    id: r.id,
    submissionCode: r.submissionCode,
    receivedAt: r.receivedAt.toISOString(),
    originForm: r.originForm,
    sourceUrl: r.sourceUrl,
    submissionType: r.submissionType as WebsiteSubmissionType,
    applicantName: r.applicantName,
    childName: r.childName,
    email: r.email,
    phone: r.phone,
    interestedClassOrPosition: r.interestedClassOrPosition,
    preferredVisitDate: r.preferredVisitDate,
    message: r.message,
    assignedDepartment: r.assignedDepartment,
    assignedTo: r.assignedTo,
    assignedToName: r.assignedTo ? userMap.get(r.assignedTo) ?? null : null,
    status: r.status as WebsiteLeadStatus,
    processingStatus: r.processingStatus,
    processingError: r.processingError,
    destinationModule: r.destinationModule,
    destinationRecordId: r.destinationRecordId,
    destinationFamilyId: r.destinationFamilyId,
    destinationApplicationId: r.destinationApplicationId,
    duplicateOfId: r.duplicateOfId,
    rawPayload: (r.rawPayload ?? {}) as Record<string, unknown>,
    history: historyMap.get(r.id) ?? [],
  }));

  return {
    summary,
    submissions,
    canManage: canManageWebsiteLeads(actor.role),
    canSeeHr: actor.role === "hr_officer" || actor.role === "super_admin" || actor.role === "head_of_admissions" || actor.role === "leadership",
    canSeeAdmissions: actor.role !== "hr_officer",
    staff: staffRows,
  };
}

export async function updateWebsiteLeadAssignment(
  id: string,
  patch: { assignedTo?: string | null; status?: WebsiteLeadStatus },
  actor: SessionUser
): Promise<{ id: string }> {
  if (!canManageWebsiteLeads(actor.role)) {
    throw new ForbiddenError("You do not have permission to update Website Leads.");
  }

  const [lead] = await db.select().from(websiteLeads).where(eq(websiteLeads.id, id)).limit(1);
  if (!lead) throw new NotFoundError("Website submission not found.");

  const allowedTypes = allowedSubmissionTypesForRole(actor.role);
  if (allowedTypes && !allowedTypes.includes(lead.submissionType as WebsiteSubmissionType)) {
    throw new ForbiddenError("You do not have access to this submission's department.");
  }

  await db
    .update(websiteLeads)
    .set({
      assignedTo: patch.assignedTo !== undefined ? patch.assignedTo : lead.assignedTo,
      status: patch.status ?? lead.status,
      updatedAt: new Date(),
    })
    .where(eq(websiteLeads.id, id));

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "website_lead.updated",
    entityType: "website_lead",
    entityId: id,
    afterJson: patch,
  });

  return { id };
}

export function verifyWebsiteWebhookSecret(headerVal: string | null): boolean {
  const configured = process.env.WEBSITE_WEBHOOK_SECRET?.trim();
  if (!configured) return true;
  if (!headerVal) return false;
  const clean = headerVal.replace(/^Bearer\s+/i, "").trim();
  const a = Buffer.from(clean);
  const b = Buffer.from(configured);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
