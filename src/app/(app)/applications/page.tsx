import { and, asc, desc, eq, isNull, notInArray, or } from "drizzle-orm";
import { redirect } from "next/navigation";
import { db } from "@/db";
import {
  applicationForms,
  applications,
  children,
  families,
  grades,
  guardians,
  intakes,
  sections,
} from "@/db/schema";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath, hasCapability } from "@/server/auth/rbac";
import {
  ApplicationsClient,
  type ApplicationListItem,
  type ApplicationMetaOption,
} from "@/components/applications/ApplicationsClient";
import {
  canEditInterviewTracker,
  canViewInterviewTracker,
  getInterviewTracker,
} from "@/server/services/interview-tracker-service";
import { markTimeConsciousDefault } from "@/lib/current-intake";

export const dynamic = "force-dynamic";

export default async function ApplicationsPage() {
  const user = await requirePageAuth();
  const canApply =
    hasCapability(user.role, "family.edit") &&
    (hasCapability(user.role, "family.view_all") ||
      hasCapability(user.role, "family.view_assigned"));

  if (!canApply) {
    redirect(getDefaultLandingPath(user.role));
  }

  const canViewAll = hasCapability(user.role, "family.view_all");
  const ownerFilter = canViewAll
    ? undefined
    : or(eq(families.ownerId, user.id), isNull(families.ownerId));

  const baseWhere = and(
    eq(applications.isPartFinished, false),
    notInArray(applications.stage, ["lost", "closed_duplicate"])
  );

  const [rows, gradeRows, intakeRows, interviewTracker] = await Promise.all([
    db
      .select({
        applicationId: applications.id,
        familyId: families.id,
        reference: applications.reference,
        familyDisplayName: families.displayName,
        guardianName: guardians.name,
        guardianPhone: guardians.phonePrimary,
        childName: children.name,
        stage: applications.stage,
        sectionSlug: sections.slug,
        sectionName: sections.name,
        gradeName: grades.name,
        intakeName: intakes.name,
        formStatus: applicationForms.status,
        submittedAt: applicationForms.submittedAt,
      })
      .from(applications)
      .innerJoin(families, eq(applications.familyId, families.id))
      .innerJoin(children, eq(applications.childId, children.id))
      .leftJoin(guardians, eq(families.primaryGuardianId, guardians.id))
      .leftJoin(sections, eq(applications.sectionId, sections.id))
      .leftJoin(grades, eq(applications.gradeId, grades.id))
      .leftJoin(intakes, eq(applications.intakeId, intakes.id))
      .leftJoin(applicationForms, eq(applicationForms.applicationId, applications.id))
      .where(ownerFilter ? and(baseWhere, ownerFilter) : baseWhere)
      .orderBy(desc(applications.updatedAt))
      .limit(250),
    db
      .select({
        id: grades.id,
        name: grades.name,
        sectionSlug: sections.slug,
        sectionName: sections.name,
      })
      .from(grades)
      .innerJoin(sections, eq(grades.sectionId, sections.id))
      .where(and(eq(sections.isActive, true), eq(grades.isActive, true)))
      .orderBy(asc(sections.sortOrder), asc(grades.sortOrder)),
    db
      .select({
        id: intakes.id,
        name: intakes.name,
        curriculum: intakes.curriculum,
        year: intakes.year,
        term: intakes.term,
        isDefault: intakes.isDefault,
      })
      .from(intakes)
      .where(eq(intakes.isActive, true))
      .orderBy(asc(intakes.curriculum), asc(intakes.year), asc(intakes.term)),
    canViewInterviewTracker(user.role)
      ? getInterviewTracker(user)
      : Promise.resolve(undefined),
  ]);

  const items: ApplicationListItem[] = rows.map((r) => ({
    applicationId: r.applicationId,
    familyId: r.familyId,
    reference: r.reference,
    guardianName: r.guardianName ?? r.familyDisplayName,
    guardianPhone: r.guardianPhone ?? "No phone",
    childName: r.childName,
    stage: r.stage,
    sectionSlug: r.sectionSlug ?? "primary",
    sectionName: r.sectionName ?? "School",
    gradeName: r.gradeName ?? "Grade TBC",
    intakeName: r.intakeName ?? "Intake TBC",
    formStatus: (r.formStatus ?? "not_started") as ApplicationListItem["formStatus"],
    submittedAt: r.submittedAt ? r.submittedAt.toISOString() : null,
  }));

  const meta: ApplicationMetaOption = {
    grades: gradeRows,
    intakes: markTimeConsciousDefault(intakeRows).map(
      ({ id, name, curriculum, year, term, isDefault }) => ({
        id,
        name,
        curriculum,
        year,
        term,
        isDefault,
      })
    ),
  };

  return (
    <ApplicationsClient
      items={items}
      meta={meta}
      interviewTracker={interviewTracker}
      canEditInterviewTracker={canEditInterviewTracker(user.role)}
    />
  );
}
