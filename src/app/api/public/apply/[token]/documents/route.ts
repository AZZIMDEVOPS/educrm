import { NextRequest } from "next/server";
import { handlePublic, ok, readUploadedFile } from "@/server/application-form-http";
import {
  assertFamilyLinkWorks,
  uploadDocumentAsFamily,
} from "@/server/services/application-form-service";

export async function POST(req: NextRequest, context: { params: Promise<{ token: string }> }) {
  return handlePublic(req, "apply_upload", async () => {
    const { token } = await context.params;
    // Before reading the file, so only a working link can make the server hold one
    await assertFamilyLinkWorks(token);
    return ok({ documents: await uploadDocumentAsFamily(token, await readUploadedFile(req)) });
  });
}
