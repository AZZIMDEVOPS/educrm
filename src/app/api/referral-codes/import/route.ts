import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { PARENT_IMPORT_MAX_BYTES } from "@/lib/parent-import";
import { requireApiPermission } from "@/server/auth/session";
import {
  commitParentImport,
  ParentImportError,
  previewParentImport,
} from "@/server/services/parent-import-service";

const column = z.number().int().min(0).max(39).nullable();
const columnsSchema = z.object({
  name: column,
  phone: column,
  email: column,
  name2: column,
  phone2: column,
  email2: column,
});

/**
 * Checks a file, or adds its parents when `commit` is "1". The file is sent both times and is
 * never stored.
 */
export async function POST(request: NextRequest) {
  try {
    const actor = await requireApiPermission("family.view_all");
    if (Number(request.headers.get("content-length") ?? 0) > PARENT_IMPORT_MAX_BYTES + 10_000) {
      return NextResponse.json({ error: "Files must be 2 MB or smaller." }, { status: 413 });
    }

    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    if (!form || !(file instanceof File)) {
      return NextResponse.json({ error: "Choose a file to import." }, { status: 400 });
    }
    if (file.size > PARENT_IMPORT_MAX_BYTES) {
      return NextResponse.json({ error: "Files must be 2 MB or smaller." }, { status: 413 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const rawColumns = form.get("columns");
    let columns: z.infer<typeof columnsSchema> | undefined;
    if (typeof rawColumns === "string") {
      try {
        columns = columnsSchema.parse(JSON.parse(rawColumns));
      } catch {
        return NextResponse.json({ error: "Choose the columns again." }, { status: 400 });
      }
    }

    if (form.get("commit") !== "1") {
      return NextResponse.json({ preview: await previewParentImport(buffer, columns) });
    }
    if (!columns) {
      return NextResponse.json({ error: "Check the file before importing it." }, { status: 400 });
    }
    return NextResponse.json({ result: await commitParentImport(buffer, columns, actor) });
  } catch (err) {
    if (err instanceof Response) return err;
    if (err instanceof ParentImportError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error("POST /api/referral-codes/import error:", err);
    return NextResponse.json({ error: "Could not import this file. Nobody was added." }, { status: 500 });
  }
}
