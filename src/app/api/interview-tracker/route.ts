import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError } from "@/server/services/family-service";
import {
  canEditInterviewTracker,
  getInterviewTracker,
  saveInterviewTracker,
} from "@/server/services/interview-tracker-service";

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
    const current = await getInterviewTracker(user);
    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action ?? "");

    if (action === "set_cell") {
      const rowId = String(body.rowId ?? "");
      const periodId = String(body.periodId ?? "");
      const value = Math.max(0, Math.min(9999, Math.floor(Number(body.value ?? 0) || 0)));
      const nextRows = current.rows.map((r) =>
        r.id === rowId ? { ...r, counts: { ...r.counts, [periodId]: value } } : r
      );
      const saved = await saveInterviewTracker({ ...current, rows: nextRows }, user);
      return NextResponse.json({ data: saved, canEdit: true });
    }

    if (action === "increment") {
      const rowId = String(body.rowId ?? "");
      const periodId = String(body.periodId ?? "");
      const delta = Math.max(1, Math.min(500, Math.floor(Number(body.delta ?? 1) || 1)));
      const nextRows = current.rows.map((r) =>
        r.id === rowId
          ? {
              ...r,
              counts: {
                ...r.counts,
                [periodId]: Math.min(9999, (r.counts[periodId] ?? 0) + delta),
              },
            }
          : r
      );
      const saved = await saveInterviewTracker({ ...current, rows: nextRows }, user);
      return NextResponse.json({ data: saved, canEdit: true });
    }

    if (action === "add_period") {
      const label = String(body.label ?? "").trim().toUpperCase();
      if (label.length < 2) {
        return NextResponse.json({ error: "Enter a date period label (e.g. 1ST - 15TH JAN)." }, { status: 400 });
      }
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

    if (action === "update_title") {
      const title = String(body.title ?? "").trim();
      if (!title) {
        return NextResponse.json({ error: "Enter a report title." }, { status: 400 });
      }
      const saved = await saveInterviewTracker({ ...current, title }, user);
      return NextResponse.json({ data: saved, canEdit: true });
    }

    return NextResponse.json({ error: "Unknown interview tracker action." }, { status: 400 });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json({ error: "Could not save interview tracker." }, { status: 500 });
  }
}
