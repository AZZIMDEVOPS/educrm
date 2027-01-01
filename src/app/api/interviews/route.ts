import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { INTERVIEW_OUTCOMES } from "@/lib/interviews-constants";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import {
  addInterviewEntry,
  deleteInterviewEntry,
  getInterviewsSheetData,
  updateInterviewEntry,
} from "@/server/services/interviews-sheet-service";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const data = await getInterviewsSheetData(user);
    return NextResponse.json(data);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json({ error: "Could not load interviews sheet." }, { status: 500 });
  }
}

const createSchema = z.object({
  interviewDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD date format."),
  learnerName: z.string().trim().min(2, "Enter the learner's name.").max(140),
  parentName: z.string().max(140).optional(),
  parentPhone: z.string().max(40).nullable().optional(),
  grade: z.string().trim().min(1, "Select a grade.").max(60),
  section: z.string().max(60).optional(),
  outcome: z.enum(INTERVIEW_OUTCOMES).optional(),
  remarks: z.string().max(600).optional(),
});

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const parsed = createSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Check required fields." },
        { status: 400 }
      );
    }
    const created = await addInterviewEntry(parsed.data, user);
    const data = await getInterviewsSheetData(user);
    return NextResponse.json({ ok: true, id: created.id, data }, { status: 201 });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    const msg = err instanceof Error ? err.message : "Could not record interview.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

const patchSchema = z.object({
  id: z.string().uuid(),
  interviewDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  learnerName: z.string().trim().min(2).max(140).optional(),
  parentName: z.string().max(140).optional(),
  parentPhone: z.string().max(40).nullable().optional(),
  grade: z.string().max(60).optional(),
  section: z.string().max(60).optional(),
  outcome: z.enum(INTERVIEW_OUTCOMES).optional(),
  remarks: z.string().max(600).optional(),
});

export async function PATCH(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const parsed = patchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid update." },
        { status: 400 }
      );
    }
    await updateInterviewEntry(parsed.data.id, parsed.data, user);
    const data = await getInterviewsSheetData(user);
    return NextResponse.json({ ok: true, data });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json({ error: "Could not update interview record." }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const id = req.nextUrl.searchParams.get("id") ?? "";
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: "Valid id required." }, { status: 400 });
  }

  try {
    await deleteInterviewEntry(id, user);
    const data = await getInterviewsSheetData(user);
    return NextResponse.json({ ok: true, data });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json({ error: "Could not remove interview record." }, { status: 500 });
  }
}
