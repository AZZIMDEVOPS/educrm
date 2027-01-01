import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { addDays, isValidYmd, VISIT_TYPES } from "@/lib/visits";
import { requireApiPermission } from "@/server/auth/session";
import { getVisitCalendar } from "@/server/services/visit-slot-service";

const ymd = z.string().refine(isValidYmd);
const querySchema = z.object({
  from: ymd,
  to: ymd,
  host: z.string().uuid().optional(),
  type: z.enum(VISIT_TYPES).optional(),
});

export async function GET(req: NextRequest) {
  try {
    const actor = await requireApiPermission("visit.calendar");
    const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
    // Six weeks is the most one month view can show.
    if (
      !parsed.success ||
      parsed.data.to < parsed.data.from ||
      parsed.data.to > addDays(parsed.data.from, 41)
    ) {
      return NextResponse.json({ error: "Choose valid calendar dates." }, { status: 400 });
    }
    const { from, to, host, type } = parsed.data;
    return NextResponse.json(await getVisitCalendar({ from, to, hostId: host, type }, actor));
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("GET /api/visit-calendar error:", err);
    return NextResponse.json({ error: "Could not load the calendar." }, { status: 500 });
  }
}
