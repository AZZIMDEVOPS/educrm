import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError } from "@/server/services/family-service";
import {
  createTemplate,
  listTemplates,
  type TemplateLanguage,
} from "@/server/services/template-service";

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const sp = req.nextUrl.searchParams;
    const langParam = sp.get("language");
    const rows = await listTemplates(user, {
      activeOnly: sp.get("activeOnly") === "1",
      language: langParam === "en" || langParam === "sw" ? (langParam as TemplateLanguage) : undefined,
    });
    return NextResponse.json({ templates: rows });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json({ error: "Could not load templates." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const body = await req.json();
    const created = await createTemplate(
      {
        slug: String(body.slug ?? ""),
        name: String(body.name ?? ""),
        language: body.language === "sw" ? "sw" : "en",
        category: body.category === "marketing" ? "marketing" : "service",
        subject: String(body.subject ?? ""),
        body: String(body.body ?? ""),
      },
      user
    );
    return NextResponse.json({ template: created }, { status: 201 });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not create template." },
      { status: 400 }
    );
  }
}
