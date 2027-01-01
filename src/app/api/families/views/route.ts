import { NextResponse } from "next/server";
import { and, desc, eq, or } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { savedViews } from "@/db/schema";
import { requireApiPermission } from "@/server/auth/session";
import { hasCapability } from "@/server/auth/rbac";

const createViewSchema = z.object({
  name: z.string().trim().min(1, "Enter a name for this saved view.").max(80),
  filtersJson: z.record(z.string(), z.string()),
  columnsJson: z.array(z.string()).min(1),
});

export async function GET() {
  try {
    const actor = await requireApiPermission();
    const allowed =
      hasCapability(actor.role, "family.view_all") ||
      hasCapability(actor.role, "family.view_assigned") ||
      hasCapability(actor.role, "family.view_own_entries");
    if (!allowed) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const rows = await db
      .select()
      .from(savedViews)
      .where(
        and(
          eq(savedViews.screen, "families"),
          or(eq(savedViews.userId, actor.id), eq(savedViews.isShared, true))
        )
      )
      .orderBy(desc(savedViews.createdAt));

    return NextResponse.json({ views: rows });
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("GET /api/families/views error:", err);
    return NextResponse.json({ error: "Failed to load saved views." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireApiPermission();
    const allowed =
      hasCapability(actor.role, "family.view_all") ||
      hasCapability(actor.role, "family.view_assigned") ||
      hasCapability(actor.role, "family.view_own_entries");
    if (!allowed) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const body = await request.json();
    const parsed = createViewSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid saved view." },
        { status: 400 }
      );
    }

    const [created] = await db
      .insert(savedViews)
      .values({
        userId: actor.id,
        name: parsed.data.name,
        screen: "families",
        filtersJson: parsed.data.filtersJson,
        columnsJson: parsed.data.columnsJson,
        isShared: false,
      })
      .returning();

    return NextResponse.json({ view: created }, { status: 201 });
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("POST /api/families/views error:", err);
    return NextResponse.json({ error: "Failed to save view." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const actor = await requireApiPermission();
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ error: "Missing view id." }, { status: 400 });
    }

    await db
      .delete(savedViews)
      .where(and(eq(savedViews.id, id), eq(savedViews.userId, actor.id)));

    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("DELETE /api/families/views error:", err);
    return NextResponse.json({ error: "Failed to delete view." }, { status: 500 });
  }
}
