import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, type SessionUser } from "@/server/auth/session";
import {
  checkPublicRateLimit,
  getRealClientIp,
  type PublicRateLimitBucket,
} from "@/server/security/rate-limit";
import { DocumentFileError, MAX_DOCUMENT_BYTES } from "@/server/services/document-service";
import { ApplicationFormError } from "@/server/services/application-link-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";

const NO_STORE = { "Cache-Control": "no-store, private" };

export const submitFormSchema = z.object({
  answers: z.record(z.string(), z.string()),
  declarationName: z.string().max(160),
  agreed: z.boolean(),
});

export const saveFormSchema = z.object({ answers: z.record(z.string(), z.string()) });

export function fail(error: string, status: number, problems?: Record<string, string>) {
  return NextResponse.json({ error, problems }, { status, headers: NO_STORE });
}

export function ok(body: object = { ok: true }) {
  return NextResponse.json(body, { headers: NO_STORE });
}

export async function readJson<T>(req: NextRequest, schema: z.ZodType<T>): Promise<T | null> {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  return parsed.success ? parsed.data : null;
}

/** Turns what a form service throws into an answer. Unexpected faults show no detail. */
export function formErrorResponse(err: unknown): NextResponse {
  if (err instanceof ApplicationFormError) return fail(err.message, err.status, err.problems);
  if (err instanceof DocumentFileError) return fail(err.message, 400);
  if (err instanceof ForbiddenError) return fail(err.message, 403);
  if (err instanceof NotFoundError) return fail(err.message, 404);
  console.error("Application form request failed", err);
  return fail("Something went wrong on our side. Please try again.", 500);
}

/** Runs a request from the public form, within the limit for its kind. */
export async function handlePublic(
  req: NextRequest,
  bucket: PublicRateLimitBucket,
  run: () => Promise<NextResponse>
): Promise<NextResponse> {
  const rl = checkPublicRateLimit(bucket, getRealClientIp(req));
  if (!rl.allowed) {
    const res = fail("Too many requests from this connection. Please wait a few minutes.", 429);
    res.headers.set("Retry-After", String(rl.retryAfterSeconds));
    return res;
  }
  try {
    return await run();
  } catch (err) {
    return formErrorResponse(err);
  }
}

/** Runs a request from a signed-in member of staff. The service checks what they may do. */
export async function handleStaff(
  run: (user: SessionUser) => Promise<NextResponse>
): Promise<NextResponse> {
  const user = await getSessionUser();
  if (!user) return fail("Unauthorised", 401);
  try {
    return await run(user);
  } catch (err) {
    return formErrorResponse(err);
  }
}

export interface UploadedFormFile {
  documentTypeId: string;
  originalFilename: string;
  buffer: Buffer;
}

/** Reads one uploaded file, refusing a large one before it is held in memory. */
export async function readUploadedFile(req: NextRequest): Promise<UploadedFormFile> {
  const length = Number(req.headers.get("content-length"));
  const tooLarge = "Files must be 10 MB or smaller.";
  if (!length) throw new ApplicationFormError("Choose a file to add.");
  // The form around the file adds a little to its size
  if (length > MAX_DOCUMENT_BYTES + 64 * 1024) throw new ApplicationFormError(tooLarge, 413);

  const formData = await req.formData().catch(() => null);
  const file = formData?.get("file");
  const documentTypeId = String(formData?.get("documentTypeId") ?? "");
  if (!(file instanceof File) || !z.string().uuid().safeParse(documentTypeId).success) {
    throw new ApplicationFormError("Choose a file to add.");
  }
  if (file.size > MAX_DOCUMENT_BYTES) throw new ApplicationFormError(tooLarge, 413);
  return {
    documentTypeId,
    originalFilename: file.name,
    buffer: Buffer.from(await file.arrayBuffer()),
  };
}
