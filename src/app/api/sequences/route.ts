import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import {
  createSequence,
  listSequences,
} from "@/server/services/sequence-service";

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  if (
    user.role !== "super_admin" &&
    user.role !== "head_of_admissions" &&
    user.role !== "admissions_officer"
  ) {
    return NextResponse.json(
      { error: "Your role cannot view follow-up sequences." },
      { status: 403 }
    );
  }

  try {
    const activeOnly = req.nextUrl.searchParams.get("activeOnly") === "1";
    const data = await listSequences(user);
    return NextResponse.json({
      sequences: activeOnly ? data.sequences.filter((s) => s.isActive) : data.sequences,
      templateOptions: data.templateOptions,
    });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not load sequences." },
      { status: 400 }
    );
  }
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  if (user.role !== "super_admin" && user.role !== "head_of_admissions") {
    return NextResponse.json(
      { error: "Only Super Admin and Head of Admissions can create follow-up sequences." },
      { status: 403 }
    );
  }

  try {
    const body = await req.json();
    const created = await createSequence(
      {
        name: String(body.name ?? ""),
        description: body.description ? String(body.description) : null,
        category: body.category === "marketing" ? "marketing" : "service",
        validStages: Array.isArray(body.validStages) ? body.validStages.map(String) : [],
        steps: Array.isArray(body.steps) ? body.steps : [],
        isActive: Boolean(body.isActive),
      },
      user
    );
    return NextResponse.json({ sequence: created }, { status: 201 });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not create sequence." },
      { status: 400 }
    );
  }
}
