import { asc, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { users } from "@/db/schema";
import { VisitCalendarClient } from "@/components/visits/VisitCalendarClient";
import { isValidYmd, toNairobiYmd, type CalendarView } from "@/lib/visits";
import { getDefaultLandingPath, hasCapability } from "@/server/auth/rbac";
import { requirePageAuth } from "@/server/auth/session";

export const dynamic = "force-dynamic";

export default async function VisitsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requirePageAuth();
  if (!hasCapability(user.role, "visit.calendar")) {
    redirect(getDefaultLandingPath(user.role));
  }

  const sp = await searchParams;
  const today = toNairobiYmd(new Date());
  const view: CalendarView = sp.view === "day" || sp.view === "month" ? sp.view : "week";
  const staff = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(eq(users.status, "active"))
    .orderBy(asc(users.name));

  return (
    <VisitCalendarClient
      today={today}
      initialView={view}
      initialDate={typeof sp.date === "string" && isValidYmd(sp.date) ? sp.date : today}
      staff={staff}
      canManageSlots={hasCapability(user.role, "visit.manage_slots")}
    />
  );
}
