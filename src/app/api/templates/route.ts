import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError } from "@/server/services/family-service";
import {
  createTemplate,
  listTemplates,
  type TemplateLanguage,
} from "@/server/services/template-service";
import { safeTextSchema } from "@/lib/validation";

const createTemplateSchema = z.object({
  slug: z
    .string()
    .trim()
    .min(2, "Template slug is required.")
    .max(80)
    .regex(/^[a-z0-9_-]+$/i, "Slug may contain letters, numbers, hyphens, and underscores only."),
  name: safeTextSchema("Template name", 2, 140),
  language: z.enum(["en", "sw"]).default("en"),
  category: z.enum(["service", "marketing"]).default("service"),
  subject: safeTextSchema("Subject", 2, 240),
  body: safeTextSchema("Message body", 2, 8000),
});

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
    const raw = await req.json().catch(() => null);
    const parsed = createTemplateSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid template data." },
        { status: 400 }
      );
    }

    const created = await createTemplate(parsed.data, user);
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
