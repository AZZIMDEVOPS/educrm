import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import {
  createBulkEmailBatch,
  getBulkEmailMeta,
  listBulkEmailBatches,
  setBulkEmailBatchSize,
  type BulkEmailFilters,
} from "@/server/services/bulk-email-service";
import { ForbiddenError } from "@/server/services/family-service";

export async function GET() {
  try {
    const actor = await getSessionUser();
    if (!actor) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
    const [meta, batches] = await Promise.all([
      getBulkEmailMeta(actor),
      listBulkEmailBatches(actor),
    ]);
    return NextResponse.json({ meta, batches });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    const status = (err as { status?: number })?.status ?? 500;
    const message = err instanceof Error ? err.message : "Could not load bulk emails.";
    return NextResponse.json({ error: message }, { status });
  }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await getSessionUser();
    if (!actor) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
    const body = (await req.json()) as {
      title?: string;
      templateKey?: string;
      filters?: BulkEmailFilters;
    };
    if (!body.templateKey?.trim()) {
      return NextResponse.json({ error: "Choose an email template." }, { status: 400 });
    }
    const batch = await createBulkEmailBatch(
      {
        title: body.title,
        templateKey: body.templateKey.trim(),
        filters: body.filters ?? {},
      },
      actor
    );
    return NextResponse.json({ batch }, { status: 201 });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    const status = (err as { status?: number })?.status ?? 400;
    const message = err instanceof Error ? err.message : "Could not create bulk email draft.";
    return NextResponse.json({ error: message }, { status });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const actor = await getSessionUser();
    if (!actor) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
    const body = (await req.json()) as { batchSize?: number };
    const batchSize = await setBulkEmailBatchSize(Number(body.batchSize), actor);
    return NextResponse.json({ batchSize });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    const status = (err as { status?: number })?.status ?? 400;
    const message = err instanceof Error ? err.message : "Could not update batch size.";
    return NextResponse.json({ error: message }, { status });
  }
}
