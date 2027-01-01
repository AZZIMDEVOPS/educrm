import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { templates } from "@/db/schema";
import { APPLICATION_LINK_MARKER } from "@/lib/application-form";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import { ForbiddenError, NotFoundError } from "./family-service";
import { getNairobiParts } from "./working-time";

export type TemplateLanguage = "en" | "sw";
export type TemplateApprovalStatus = "awaiting_approval" | "approved" | "archived";

/**
 * Strips CR/LF and control characters from email subjects and headers (Item 11).
 */
export function sanitiseEmailHeader(value: string): string {
  return value.replace(/[\r\n\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Escapes HTML special characters on every merged value before HTML rendering (Item 11).
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const ALLOWED_MERGE_FIELDS = new Set<string>([
  "guardian_name",
  "child_name",
  "grade",
  "intake",
  "reference",
  "officer_name",
  "visit_type",
  "visit_date",
  "visit_time",
  "missing_documents",
  "offer_expiry",
  "application_link",
]);

/** Only allowed in the message itself: a subject cannot hold a link. */
const BODY_ONLY_MERGE_FIELDS = ["application_link"];

/**
 * Extracts {{merge_field}} keys from subject and body.
 */
export function extractMergeFields(subject: string, body: string): string[] {
  const found = new Set<string>();
  const re = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
  for (const text of [subject, body]) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      found.add(m[1]);
    }
  }
  return Array.from(found);
}

/**
 * Item 7: Validates that every {{...}} placeholder in a template is a known merge field.
 * Refuses unknown or malformed fields on both save and approval, naming the wrong field(s).
 */
export function validateTemplateMergeFields(subject: string, body: string): void {
  const unknown = new Set<string>();
  const re = /\{\{([^{}]+)\}\}/g;
  for (const text of [subject, body]) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const key = m[1].trim();
      if (!ALLOWED_MERGE_FIELDS.has(key)) {
        unknown.add(key);
      }
    }
  }
  const misplaced = extractMergeFields(subject, "").find((f) => BODY_ONLY_MERGE_FIELDS.includes(f));
  if (misplaced) {
    throw new Error(`Put {{${misplaced}}} in the message, not in the subject.`);
  }
  if (unknown.size > 0) {
    const list = Array.from(unknown)
      .map((k) => `{{${k}}}`)
      .join(", ");
    throw new Error(
      `Unknown merge field${unknown.size > 1 ? "s" : ""}: ${list}. Allowed fields: ${Array.from(ALLOWED_MERGE_FIELDS)
        .map((f) => `{{${f}}}`)
        .join(", ")}.`
    );
  }
}

/**
 * Finds any unresolved {{...}} placeholders left in rendered subject or body (Rule 4).
 */
export function findUnresolvedPlaceholders(subject: string, body: string): string[] {
  return extractMergeFields(subject, body);
}

const SW_DAYS = ["Jumapili", "Jumatatu", "Jumanne", "Jumatano", "Alhamisi", "Ijumaa", "Jumamosi"];
const SW_MONTHS = [
  "Januari",
  "Februari",
  "Machi",
  "Aprili",
  "Mei",
  "Juni",
  "Julai",
  "Agosti",
  "Septemba",
  "Oktoba",
  "Novemba",
  "Desemba",
];
const EN_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const EN_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * Item 12: Localised visit type in English or Kiswahili.
 */
export function formatVisitTypeForLanguage(visitType: string, lang: TemplateLanguage): string {
  if (lang === "sw") {
    switch (visitType) {
      case "tour":
        return "ziara ya shule";
      case "meeting":
        return "mkutano";
      case "assessment":
        return "tathmini";
      default:
        return "ziara";
    }
  }
  switch (visitType) {
    case "tour":
      return "campus tour";
    case "meeting":
      return "meeting";
    case "assessment":
      return "assessment";
    default:
      return "visit";
  }
}

/**
 * Item 12: Localised grade label in English or Kiswahili.
 */
export function formatGradeForLanguage(gradeName: string | null | undefined, lang: TemplateLanguage): string {
  if (!gradeName) return "";
  if (lang !== "sw") return gradeName;
  const trimmed = gradeName.trim();
  const gradeMatch = /^Grade\s+(\d+)$/i.exec(trimmed);
  if (gradeMatch) return `Gredi ya ${gradeMatch[1]}`;
  if (/^Playgroup$/i.test(trimmed)) return "Chekechea (Playgroup)";
  if (/^Reception$/i.test(trimmed)) return "Mapokezi (Reception)";
  return trimmed;
}

/**
 * Item 12: Localised intake label in English or Kiswahili.
 */
export function formatIntakeForLanguage(intakeName: string | null | undefined, lang: TemplateLanguage): string {
  if (!intakeName) return "";
  if (lang !== "sw") return intakeName;
  return intakeName.replace(/\bTerm\s+(\d)/i, "Muhula wa $1");
}

/**
 * Item 12: Localised date in Africa/Nairobi (English or Kiswahili).
 */
export function formatDateForLanguage(date: Date, lang: TemplateLanguage): string {
  const parts = getNairobiParts(date);
  const [y, mo, d] = parts.ymd.split("-").map(Number);
  if (lang === "sw") {
    return `${SW_DAYS[parts.dow]}, ${d} ${SW_MONTHS[mo - 1]} ${y}`;
  }
  return `${EN_DAYS[parts.dow]} ${d} ${EN_MONTHS[mo - 1]} ${y}`;
}

/**
 * Item 12: Always format time unambiguously (e.g. "10:00 AM" EAT) so Kiswahili 6-hour clock ambiguity never occurs.
 */
export function formatUnambiguousTime(date: Date): string {
  const parts = getNairobiParts(date);
  const hour = Math.floor(parts.minsOfDay / 60);
  const minute = parts.minsOfDay % 60;
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const ampm = hour < 12 ? "AM" : "PM";
  return `${h12}:${String(minute).padStart(2, "0")} ${ampm}`;
}

/**
 * Item 12: Localised document name for Missing documents emails.
 */
export function formatDocumentNameForLanguage(docName: string, lang: TemplateLanguage): string {
  if (lang !== "sw") return docName;
  const lower = docName.toLowerCase();
  if (lower.includes("birth certificate")) return "Cheti cha kuzaliwa";
  if (lower.includes("report")) return "Ripoti za shule";
  if (lower.includes("immunisation") || lower.includes("immunization")) return "Kadi ya chanjo";
  if (lower.includes("photo")) return "Picha za pasipoti";
  return docName;
}

/**
 * Resolves {{merge_fields}} cleanly, sanitises subject headers, and builds safe escaped HTML (Item 11).
 */
export function renderEmailTemplate(
  subjectTemplate: string,
  bodyTemplate: string,
  values: Record<string, string | null | undefined>
): {
  subject: string;
  bodyText: string;
  missingFields: string[];
} {
  const missing = new Set<string>();
  const replaceFn = (_match: string, key: string) => {
    const val = values[key];
    if (val === null || val === undefined || String(val).trim() === "") {
      missing.add(key);
      return `{{${key}}}`;
    }
    return String(val);
  };

  const rawSubject = subjectTemplate.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, replaceFn);
  const bodyText = bodyTemplate.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, replaceFn);

  return {
    subject: sanitiseEmailHeader(rawSubject),
    bodyText,
    missingFields: Array.from(missing),
  };
}

/**
 * Converts plain-text email body + footer links into clean, XSS-safe MEC-branded HTML (Item 11).
 * Every character of the body is HTML-escaped before wrapping in paragraphs.
 */
export function buildSafeEmailHtml(params: {
  bodyText: string;
  language: TemplateLanguage;
  stopUrl: string;
  privacyUrl?: string | null;
  /** Takes the place of APPLICATION_LINK_MARKER in the body. */
  applicationUrl?: string | null;
}): { textWithFooter: string; htmlWithFooter: string } {
  const isSw = params.language === "sw";
  const stopLabel = isSw
    ? "Acha kupokea barua pepe zote za udahili"
    : "Stop all admissions emails";
  const privacyLabel = isSw ? "Sera ya faragha" : "Privacy notice";
  const officeLabel = isSw
    ? "Ofisi ya Udahili, Moi Educational Centre"
    : "Moi Educational Centre — Admissions Office";
  const headerLabel = isSw
    ? "Moi Educational Centre — Udahili"
    : "Moi Educational Centre — Admissions";

  const textFooterLines = [
    "---",
    officeLabel,
    params.privacyUrl ? `${privacyLabel}: ${params.privacyUrl}` : null,
    `${stopLabel}: ${params.stopUrl}`,
  ].filter(Boolean);

  const bodyText = params.applicationUrl
    ? params.bodyText.replaceAll(APPLICATION_LINK_MARKER, params.applicationUrl)
    : params.bodyText;
  const textWithFooter = `${bodyText.trim()}\n\n${textFooterLines.join("\n")}`;

  const linkHtml = params.applicationUrl
    ? `<a href="${escapeHtml(params.applicationUrl)}" style="color:#7720E9;font-weight:600;text-decoration:underline;">${isSw ? "Fungua fomu ya maombi" : "Open the application form"}</a>`
    : null;
  const withLink = (html: string) =>
    linkHtml ? html.replaceAll(escapeHtml(APPLICATION_LINK_MARKER), linkHtml) : html;

  const paragraphsHtml = params.bodyText
    .trim()
    .split(/\n{2,}/)
    .map(
      (para) =>
        `<p style="margin:0 0 14px;color:#1D1D1F;font-size:14px;line-height:22px;">${withLink(escapeHtml(para)).replace(/\n/g, "<br/>")}</p>`
    )
    .join("");

  const htmlWithFooter = `<!doctype html>
<html lang="${params.language}">
<body style="margin:0;padding:24px;background:#F5F5F7;font-family:Poppins,Arial,sans-serif;">
  <div style="max-width:600px;margin:0 auto;background:#FFFFFF;border:1px solid #E8E8ED;border-radius:12px;overflow:hidden;">
    <div style="background:#7720E9;padding:16px 24px;color:#FFFFFF;font-size:16px;font-weight:600;">
      ${escapeHtml(headerLabel)}
    </div>
    <div style="padding:24px;">
      ${paragraphsHtml}
    </div>
    <div style="padding:16px 24px;background:#FAFAFC;border-top:1px solid #E8E8ED;font-size:12px;line-height:18px;color:#777777;">
      <div>${escapeHtml(officeLabel)}</div>
      <div style="margin-top:6px;">
        ${params.privacyUrl ? `<a href="${escapeHtml(params.privacyUrl)}" style="color:#7720E9;text-decoration:underline;margin-right:16px;">${escapeHtml(privacyLabel)}</a>` : ""}
        <a href="${escapeHtml(params.stopUrl)}" style="color:#7720E9;text-decoration:underline;">${escapeHtml(stopLabel)}</a>
      </div>
    </div>
  </div>
</body>
</html>`;

  return { textWithFooter, htmlWithFooter };
}

function assertCanManageTemplates(actor: SessionUser) {
  if (actor.role !== "super_admin" && actor.role !== "head_of_admissions") {
    throw new ForbiddenError("Only Super Admin and Head of Admissions can manage templates.");
  }
}

export async function listTemplates(
  actor: SessionUser,
  opts?: { activeOnly?: boolean; language?: TemplateLanguage }
) {
  if (actor.role === "front_office" || actor.role === "leadership") {
    throw new ForbiddenError("Your role cannot access message templates.");
  }

  const conds = [];
  if (opts?.activeOnly) conds.push(eq(templates.isActive, true));
  if (opts?.language) conds.push(eq(templates.language, opts.language));
  if (actor.role === "marketing") {
    conds.push(eq(templates.category, "marketing"));
  }

  return db
    .select()
    .from(templates)
    .where(conds.length > 0 ? and(...conds) : undefined)
    .orderBy(templates.slug, templates.language, desc(templates.version));
}

export async function createTemplate(
  params: {
    slug: string;
    name: string;
    language: TemplateLanguage;
    category: "service" | "marketing";
    subject: string;
    body: string;
  },
  actor: SessionUser
) {
  assertCanManageTemplates(actor);

  const cleanSlug = params.slug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!cleanSlug) throw new Error("Template slug is required.");
  const cleanName = params.name.trim();
  const cleanSubject = sanitiseEmailHeader(params.subject);
  const cleanBody = params.body.trim();
  if (!cleanName || !cleanSubject || !cleanBody) {
    throw new Error("Name, subject, and body are required.");
  }

  // Item 7: Refuse unknown merge fields on save
  validateTemplateMergeFields(cleanSubject, cleanBody);

  const existing = await db
    .select()
    .from(templates)
    .where(and(eq(templates.slug, cleanSlug), eq(templates.language, params.language)))
    .orderBy(desc(templates.version))
    .limit(1);

  const nextVersion = existing[0] ? existing[0].version + 1 : 1;
  const mergeFields = extractMergeFields(cleanSubject, cleanBody);

  const created = await db.transaction(async (tx) => {
    if (existing[0]) {
      await tx
        .update(templates)
        .set({ isActive: false })
        .where(and(eq(templates.slug, cleanSlug), eq(templates.language, params.language)));
    }
    const [row] = await tx
      .insert(templates)
      .values({
        slug: cleanSlug,
        name: cleanName,
        language: params.language,
        category: params.category,
        version: nextVersion,
        subject: cleanSubject,
        body: cleanBody,
        mergeFields,
        approvalStatus: "awaiting_approval",
        isActive: true,
        createdBy: actor.id,
      })
      .returning();
    return row;
  });

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "template.created",
    entityType: "template",
    entityId: created.id,
    afterJson: {
      slug: created.slug,
      language: created.language,
      version: created.version,
      category: created.category,
      approvalStatus: created.approvalStatus,
    },
  });

  return created;
}

/**
 * Editing a template ALWAYS creates a new version (version + 1, awaiting_approval)
 * so historical sent messages keep their exact version and wording (Rule 4).
 */
export async function updateTemplateVersion(
  templateId: string,
  params: {
    name?: string;
    category?: "service" | "marketing";
    subject: string;
    body: string;
  },
  actor: SessionUser
) {
  assertCanManageTemplates(actor);

  const [existing] = await db
    .select()
    .from(templates)
    .where(eq(templates.id, templateId))
    .limit(1);
  if (!existing) throw new NotFoundError("Template not found.");

  return createTemplate(
    {
      slug: existing.slug,
      name: params.name?.trim() || existing.name,
      language: (existing.language === "sw" ? "sw" : "en") as TemplateLanguage,
      category: params.category ?? existing.category,
      subject: params.subject,
      body: params.body,
    },
    actor
  );
}

export async function setTemplateApprovalStatus(
  templateId: string,
  approvalStatus: TemplateApprovalStatus,
  actor: SessionUser
) {
  assertCanManageTemplates(actor);

  const [existing] = await db
    .select()
    .from(templates)
    .where(eq(templates.id, templateId))
    .limit(1);
  if (!existing) throw new NotFoundError("Template not found.");

  // Item 7: Refuse approving a template that contains unknown merge fields
  if (approvalStatus === "approved") {
    validateTemplateMergeFields(existing.subject, existing.body);
  }

  const now = new Date();
  const [updated] = await db
    .update(templates)
    .set({
      approvalStatus,
      approvedBy: approvalStatus === "approved" ? actor.id : null,
      approvedAt: approvalStatus === "approved" ? now : null,
      isActive: approvalStatus === "archived" ? false : existing.isActive,
    })
    .where(eq(templates.id, templateId))
    .returning();

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "template.approval_changed",
    entityType: "template",
    entityId: updated.id,
    beforeJson: { approvalStatus: existing.approvalStatus },
    afterJson: { approvalStatus: updated.approvalStatus, version: updated.version },
  });

  return updated;
}
