import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { activities, applications, visits } from "@/db/schema";
import { requireApiPermission } from "@/server/auth/session";
import {
  ApplicationFormError,
  getFormForStaff,
} from "@/server/services/application-form-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import { logAudit } from "@/server/services/audit-service";

const PRE_APPLICATION_STAGES = new Set(["new", "contacted", "qualified"]);

/**
 * Converts an existing enquiry or school visit into a formal school application:
 * - Advances pre-application stages (`new`, `contacted`, `qualified`) to `application_started`
 * - Ensures the official `application_forms` record is created & pre-filled
 * - Records timeline activity and immutable audit entry
 */
export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const actor = await requireApiPermission("family.edit");
    const { id: rawId } = await context.params;

    let applicationId = rawId;
    let [app] = await db
      .select({
        id: applications.id,
        familyId: applications.familyId,
        stage: applications.stage,
        reference: applications.reference,
      })
      .from(applications)
      .where(eq(applications.id, applicationId))
      .limit(1);

    // Also allow converting directly from a visitId (from Visits calendar or My day)
    if (!app) {
      const [visit] = await db
        .select({ applicationId: visits.applicationId })
        .from(visits)
        .where(eq(visits.id, rawId))
        .limit(1);
      if (visit?.applicationId) {
        applicationId = visit.applicationId;
        [app] = await db
          .select({
            id: applications.id,
            familyId: applications.familyId,
            stage: applications.stage,
            reference: applications.reference,
          })
          .from(applications)
          .where(eq(applications.id, applicationId))
          .limit(1);
      }
    }

    if (!app) {
      return NextResponse.json({ error: "Record not found." }, { status: 404 });
    }

    // Verify ownership/access and create the application_forms record if needed
    const view = await getFormForStaff(applicationId, actor);

    const movedToApplication = PRE_APPLICATION_STAGES.has(app.stage);
    if (movedToApplication) {
      const now = new Date();
      await db
        .update(applications)
        .set({ stage: "application_started", updatedAt: now })
        .where(eq(applications.id, applicationId));

      await db.insert(activities).values({
        familyId: app.familyId,
        applicationId: app.id,
        createdBy: actor.id,
        type: "stage_change",
        summary: "Converted enquiry/visit to school application",
        body: `Application ${app.reference} moved from ${app.stage} to application_started.`,
      });

      await logAudit({
        userId: actor.id,
        userEmail: actor.email,
        userRole: actor.role,
        action: "application.converted_from_enquiry_or_visit",
        entityType: "application",
        entityId: app.id,
        beforeJson: { stage: app.stage },
        afterJson: { stage: "application_started" },
      });
    }

    return NextResponse.json({
      ok: true,
      familyId: view.familyId,
      applicationId,
      movedToApplication,
      formUrl: `/families/${view.familyId}/application-form/${applicationId}`,
    });
  } catch (err) {
    if (err instanceof Response) return err;
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof ApplicationFormError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error("POST /api/applications/[id]/convert error:", err);
    return NextResponse.json(
      { error: "Could not convert this enquiry or visit into an application." },
      { status: 500 }
    );
  }
}
