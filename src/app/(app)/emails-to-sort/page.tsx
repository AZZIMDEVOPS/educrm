import { redirect } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { grades, sections } from "@/db/schema";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath } from "@/server/auth/rbac";
import { EmailsToSortClient } from "@/components/messaging/EmailsToSortClient";

export const dynamic = "force-dynamic";

export default async function EmailsToSortPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const user = await requirePageAuth();
  if (user.role !== "super_admin" && user.role !== "head_of_admissions") {
    redirect(getDefaultLandingPath(user.role));
  }

  const sp = await searchParams;
  const initialTab =
    sp.tab === "filtered" || sp.tab === "failed" ? sp.tab : "needs_matching";

  const gradeOptions = await db
    .select({ id: grades.id, name: grades.name })
    .from(grades)
    .innerJoin(sections, eq(sections.id, grades.sectionId))
    .where(eq(grades.isActive, true))
    .orderBy(asc(sections.sortOrder), asc(grades.sortOrder));

  return <EmailsToSortClient initialTab={initialTab} gradeOptions={gradeOptions} />;
}
