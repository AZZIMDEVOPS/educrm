import { NextResponse } from "next/server";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";

export function visitSlotError(err: unknown, fallback: string): Response {
  if (err instanceof Response) return err;
  if (err instanceof ForbiddenError || err instanceof NotFoundError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  return NextResponse.json(
    { error: err instanceof Error ? err.message : fallback },
    { status: 400 }
  );
}
