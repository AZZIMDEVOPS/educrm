import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import {
  previewBulkEmail,
  type BulkEmailFilters,
} from "@/server/services/bulk-email-service";
import { ForbiddenError } from "@/server/services/family-service";

export async function POST(req: NextRequest) {
  try {
    const actor = await getSessionUser();
    if (!actor) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
    const body = (await req.json()) as {
      templateKey?: string;
      filters?: BulkEmailFilters;
    };
    if (!body.templateKey?.trim()) {
      return NextResponse.json({ error: "Choose an email template first." }, { status: 400 });
    }
    const preview = await previewBulkEmail(
      { templateKey: body.templateKey.trim(), filters: body.filters ?? {} },
      actor
    );
    return NextResponse.json({ preview });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    const status = (err as { status?: number })?.status ?? 400;
    const message = err instanceof Error ? err.message : "Could not preview bulk email.";
    return NextResponse.json({ error: message }, { status });
  }
}
