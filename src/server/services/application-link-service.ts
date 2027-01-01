import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { applicationForms, applications, families } from "@/db/schema";
import { decryptString, encryptString } from "@/server/crypto/file-crypto";
import { getPublicBaseUrl } from "@/server/public-url";
import { FORM_CLOSED_STAGES } from "@/lib/application-form";

/** Counted from the last time the family saved, or staff gave out the link. */
export const APPLICATION_LINK_DAYS = 30;

export class ApplicationFormError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    /** Problems by question, when the answers cannot be sent yet. */
    readonly problems?: Record<string, string>
  ) {
    super(message);
    this.name = "ApplicationFormError";
  }
}

export function linkExpiryFrom(now: Date): Date {
  return new Date(now.getTime() + APPLICATION_LINK_DAYS * 24 * 60 * 60 * 1000);
}

export function hashApplicationToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function applicationLinkPath(rawToken: string): string {
  return `/apply/${rawToken}`;
}

/** Why this application cannot take a form now, or null when it can. */
export function whyFormUnavailable(app: {
  stage: string;
  gradeId: string | null;
  intakeId: string | null;
  gradeNotSure: boolean;
  intakeNotSure: boolean;
}): string | null {
  if (FORM_CLOSED_STAGES.includes(app.stage)) return "This application is closed.";
  if (!app.gradeId || !app.intakeId || app.gradeNotSure || app.intakeNotSure) {
    return "Choose the grade and intake for this child first.";
  }
  return null;
}

/**
 * Returns the family's private link, making one if there is none, and restarts its 30 days.
 * The caller checks permission. The link must not be written to history, audit or drafts.
 *
 * A form begun on the website for a family already on record gets a new link the first time staff
 * give it out. The visitor who began it may not be that parent, and must not read their answers.
 */
export async function issueApplicationLink(
  applicationId: string,
  to: { givenBy: "staff" | "visitor"; actorId: string | null },
  now = new Date()
): Promise<{ url: string; path: string; expiresAt: Date; replacedVisitorLink: boolean }> {
  return db.transaction(async (tx) => {
    const [app] = await tx
      .select({
        stage: applications.stage,
        gradeId: applications.gradeId,
        intakeId: applications.intakeId,
        gradeNotSure: applications.gradeNotSure,
        intakeNotSure: applications.intakeNotSure,
        familyStatus: families.status,
      })
      .from(applications)
      .innerJoin(families, eq(families.id, applications.familyId))
      .where(eq(applications.id, applicationId))
      .limit(1);
    if (!app || app.familyStatus !== "active") {
      throw new ApplicationFormError("Application not found.", 404);
    }
    const unavailable = whyFormUnavailable(app);
    if (unavailable) throw new ApplicationFormError(unavailable);

    await tx
      .insert(applicationForms)
      .values({ applicationId, createdBy: to.actorId })
      .onConflictDoNothing({ target: applicationForms.applicationId });
    const [form] = await tx
      .select()
      .from(applicationForms)
      .where(eq(applicationForms.applicationId, applicationId))
      .limit(1)
      .for("update");

    const replaceVisitorLink =
      to.givenBy === "staff" && form.websiteStart === "known_family" && !form.linkFromStaff;
    let token: string | null = null;
    if (form.tokenHash && form.tokenEncrypted && !replaceVisitorLink) {
      try {
        token = decryptString(form.tokenEncrypted);
      } catch {
        // The encryption key changed. The old link stops working and a new one replaces it.
      }
    }
    token ??= crypto.randomBytes(32).toString("base64url");

    const expiresAt = linkExpiryFrom(now);
    await tx
      .update(applicationForms)
      .set({
        tokenHash: hashApplicationToken(token),
        tokenEncrypted: encryptString(token),
        linkExpiresAt: expiresAt,
        linkFromStaff: form.linkFromStaff || to.givenBy === "staff",
        updatedAt: now,
      })
      .where(eq(applicationForms.id, form.id));

    const path = applicationLinkPath(token);
    return { url: `${getPublicBaseUrl()}${path}`, path, expiresAt, replacedVisitorLink: replaceVisitorLink && Boolean(form.tokenHash) };
  });
}
