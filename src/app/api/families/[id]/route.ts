import { NextResponse } from "next/server";
import { requireApiPermission } from "@/server/auth/session";
import {
  type ActivityFilter,
  ForbiddenError,
  getFamilyActivities,
  getFamilyRecord,
  NotFoundError,
} from "@/server/services/family-service";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const actor = await requireApiPermission();
    const { id } = await context.params;
    const { searchParams } = new URL(request.url);

    if (searchParams.get("activitiesOnly") === "1") {
      const filter = (searchParams.get("filter") ?? "all") as ActivityFilter;
      const offset = Number(searchParams.get("offset") ?? 0);
      const limit = Number(searchParams.get("limit") ?? 20);
      const data = await getFamilyActivities({
        familyId: id,
        actor,
        filter,
        offset,
        limit,
      });
      return NextResponse.json(data);
    }

    const skipAudit = searchParams.get("refresh") === "1";
    const record = await getFamilyRecord(id, actor, { skipAudit });
    return NextResponse.json(record);
  } catch (err) {
    if (err instanceof Response) return err;
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    console.error("GET /api/families/[id] error:", err);
    return NextResponse.json({ error: "Failed to load family record." }, { status: 500 });
  }
}
