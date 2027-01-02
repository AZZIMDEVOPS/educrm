import type { Metadata } from "next";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { grades, sections } from "@/db/schema";
import { LinkedInCaptureFormClient } from "@/components/leads/LinkedInCaptureFormClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Admissions Enquiry · LinkedIn | Moi Educational Centre",
  description:
    "Connect with Moi Educational Centre admissions directly from our official LinkedIn page.",
};

export default async function LinkedInCapturePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const campaign = typeof sp.campaign === "string" ? sp.campaign : undefined;

  const sectionRows = await db
    .select({
      id: sections.id,
      slug: sections.slug,
      name: sections.name,
      sortOrder: sections.sortOrder,
    })
    .from(sections)
    .where(eq(sections.isActive, true))
    .orderBy(asc(sections.sortOrder));

  const gradeRows = await db
    .select({
      id: grades.id,
      name: grades.name,
      sectionId: grades.sectionId,
      sortOrder: grades.sortOrder,
    })
    .from(grades)
    .where(eq(grades.isActive, true))
    .orderBy(asc(grades.sortOrder));

  const grouped = sectionRows.map((s) => ({
    id: s.id,
    slug: s.slug,
    name: s.name,
    grades: gradeRows
      .filter((g) => g.sectionId === s.id)
      .map((g) => ({ id: g.id, name: g.name })),
  }));

  return <LinkedInCaptureFormClient sections={grouped} campaign={campaign} />;
}
