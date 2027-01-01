import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { stageTaskTemplates } from "@/db/schema";
import { hasCapability } from "@/server/auth/rbac";
import { getSessionUser } from "@/server/auth/session";
import { logAudit } from "@/server/services/audit-service";

const createSchema = z.object({
  stage: z.enum([
    "new",
    "contacted",
    "qualified",
    "application_started",
    "application_complete",
    "interview_or_assessment",
    "offer_issued",
    "accepted",
  ]),
  taskType: z.enum(["call", "email", "meeting", "other"]).default("call"),
  titleTemplate: z.string().trim().min(3, "Enter a task title.").max(200),
  dueWorkingDays: z.number().int().min(1).max(30).default(1),
  isActive: z.boolean().default(true),
});

const updateSchema = createSchema.partial().extend({
  id: z.string().uuid(),
});

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (
    !hasCapability(user.role, "settings.pipeline_templates_sla") &&
    !hasCapability(user.role, "settings.users_and_system")
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const rows = await db
    .select()
    .from(stageTaskTemplates)
    .orderBy(asc(stageTaskTemplates.sortOrder), asc(stageTaskTemplates.titleTemplate));
  return NextResponse.json({ templates: rows });
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (
    !hasCapability(user.role, "settings.pipeline_templates_sla") &&
    !hasCapability(user.role, "settings.users_and_system")
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid task template." },
      { status: 400 }
    );
  }

  const [created] = await db
    .insert(stageTaskTemplates)
    .values(parsed.data)
    .returning();

  await logAudit({
    userId: user.id,
    userEmail: user.email,
    userRole: user.role,
    action: "settings.task_template_created",
    entityType: "stage_task_template",
    entityId: created.id,
    afterJson: created,
  });

  return NextResponse.json({ ok: true, template: created }, { status: 201 });
}

export async function PUT(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (
    !hasCapability(user.role, "settings.pipeline_templates_sla") &&
    !hasCapability(user.role, "settings.users_and_system")
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid task template." },
      { status: 400 }
    );
  }

  const { id, ...rest } = parsed.data;
  const [updated] = await db
    .update(stageTaskTemplates)
    .set({ ...rest, updatedAt: new Date() })
    .where(eq(stageTaskTemplates.id, id))
    .returning();

  if (!updated) return NextResponse.json({ error: "Template not found." }, { status: 404 });

  await logAudit({
    userId: user.id,
    userEmail: user.email,
    userRole: user.role,
    action: "settings.task_template_updated",
    entityType: "stage_task_template",
    entityId: updated.id,
    afterJson: updated,
  });

  return NextResponse.json({ ok: true, template: updated });
}

export async function DELETE(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (
    !hasCapability(user.role, "settings.pipeline_templates_sla") &&
    !hasCapability(user.role, "settings.users_and_system")
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "Missing template id." }, { status: 400 });

  const [deleted] = await db
    .delete(stageTaskTemplates)
    .where(eq(stageTaskTemplates.id, id))
    .returning();

  if (!deleted) return NextResponse.json({ error: "Template not found." }, { status: 404 });

  await logAudit({
    userId: user.id,
    userEmail: user.email,
    userRole: user.role,
    action: "settings.task_template_deleted",
    entityType: "stage_task_template",
    entityId: deleted.id,
    beforeJson: deleted,
  });

  return NextResponse.json({ ok: true });
}
