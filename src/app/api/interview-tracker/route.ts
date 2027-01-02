import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError } from "@/server/services/family-service";
import {
  canEditInterviewTracker,
  getInterviewTracker,
  saveInterviewTracker,
} from "@/server/services/interview-tracker-service";
import { safeTextSchema } from "@/lib/validation";

const trackerActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("set_cell"),
    rowId: safeTextSchema("Row ID", 1, 60),
    periodId: safeTextSchema("Period ID", 1, 60),
    value: z.coerce.number().int().min(0, "Count cannot be negative.").max(9999),
  }),
  z.object({
    action: z.literal("increment"),
    rowId: safeTextSchema("Row ID", 1, 60),
    periodId: safeTextSchema("Period ID", 1, 60),
    delta: z.coerce.number().int().min(1).max(500).default(1),
  }),
  z.object({
    action: z.literal("add_period"),
    label: safeTextSchema("Date period label", 2, 60),
  }),
  z.object({
    action: z.literal("update_title"),
    title: safeTextSchema("Report title", 3, 140),
  }),
]);

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const data = await getInterviewTracker(user);
    return NextResponse.json({
      data,
      canEdit: canEditInterviewTracker(user.role),
    });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json({ error: "Could not load interview tracker." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const raw = await req.json().catch(() => null);
    const parsed = trackerActionSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid interview tracker request." },
        { status: 400 }
      );
    }

    const current = await getInterviewTracker(user);
    const body = parsed.data;

    if (body.action === "set_cell") {
      const nextRows = current.rows.map((r) =>
        r.id === body.rowId ? { ...r, counts: { ...r.counts, [body.periodId]: body.value } } : r
      );
      const saved = await saveInterviewTracker({ ...current, rows: nextRows }, user);
      return NextResponse.json({ data: saved, canEdit: true });
    }

    if (body.action === "increment") {
      const nextRows = current.rows.map((r) =>
        r.id === body.rowId
          ? {
              ...r,
              counts: {
                ...r.counts,
                [body.periodId]: Math.min(9999, (r.counts[body.periodId] ?? 0) + body.delta),
              },
            }
          : r
      );
      const saved = await saveInterviewTracker({ ...current, rows: nextRows }, user);
      return NextResponse.json({ data: saved, canEdit: true });
    }

    if (body.action === "add_period") {
      const label = body.label.toUpperCase();
      const id = `p${Date.now()}`;
      const nextPeriods = [...current.periods, { id, label }];
      const nextRows = current.rows.map((r) => ({
        ...r,
        counts: { ...r.counts, [id]: 0 },
      }));
      const saved = await saveInterviewTracker(
        { ...current, periods: nextPeriods, rows: nextRows },
        user
      );
      return NextResponse.json({ data: saved, canEdit: true });
    }

    const saved = await saveInterviewTracker({ ...current, title: body.title }, user);
    return NextResponse.json({ data: saved, canEdit: true });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json({ error: "Could not save interview tracker." }, { status: 500 });
  }
}
