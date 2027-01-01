import { NextResponse } from "next/server";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import { DuplicateMatchError } from "@/server/services/inbound-email-service";

export function socialErrorResponse(err: unknown, fallback: string) {
  if (err instanceof Response) return err;
  if (err instanceof DuplicateMatchError) {
    return NextResponse.json({ error: err.message, matches: err.matches }, { status: 409 });
  }
  if (err instanceof ForbiddenError) {
    return NextResponse.json({ error: err.message }, { status: 403 });
  }
  if (err instanceof NotFoundError) {
    return NextResponse.json({ error: err.message }, { status: 404 });
  }
  return NextResponse.json(
    { error: err instanceof Error ? err.message : fallback },
    { status: 400 }
  );
}
