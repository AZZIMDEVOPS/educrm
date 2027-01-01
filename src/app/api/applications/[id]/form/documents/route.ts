import { NextRequest } from "next/server";
import { handleStaff, ok, readUploadedFile } from "@/server/application-form-http";
import { uploadDocumentAsStaff } from "@/server/services/application-form-service";

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return handleStaff(async (user) => {
    const file = await readUploadedFile(req);
    return ok({ documents: await uploadDocumentAsStaff((await context.params).id, file, user) });
  });
}
