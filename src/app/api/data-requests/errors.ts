import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { DataRequestError } from "@/server/services/data-request-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";

export function dataRequestErrorResponse(err: unknown, fallback: string): Response {
  if (err instanceof Response) return err;
  if (err instanceof ZodError) {
    return NextResponse.json({ error: err.issues[0]?.message ?? fallback }, { status: 400 });
  }
  if (err instanceof DataRequestError) {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }
  if (err instanceof ForbiddenError || err instanceof NotFoundError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  console.error("Data request error:", err);
  return NextResponse.json({ error: fallback }, { status: 500 });
}
