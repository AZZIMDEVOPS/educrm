import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission } from "@/server/auth/session";
import { FamilyFlagsError, updateFamilyFlags } from "@/server/services/family-flags-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";

const schema = z.object({
  flags: z.object({
    siblingAtMec: z.boolean().optional(),
    siblingDetail: z.string().max(200).optional(),
    returningFamily: z.boolean().optional(),
    staffChild: z.boolean().optional(),
    alumniParent: z.boolean().optional(),
    alumniDetail: z.string().max(200).optional(),
  }),
  tags: z.array(z.string().max(200)).max(50),
});

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireApiPermission("family.edit");
    const { id } = await context.params;
    const parsed = schema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json({ error: "Could not read those flags." }, { status: 400 });
    }
    return NextResponse.json(await updateFamilyFlags({ familyId: id, ...parsed.data }, actor));
  } catch (err) {
    if (err instanceof Response) return err;
    if (err instanceof FamilyFlagsError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    if (err instanceof ForbiddenError || err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("PUT /api/families/[id]/flags error:", err);
    return NextResponse.json({ error: "Could not save the flags." }, { status: 500 });
  }
}
