import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import {
  getDefaultLandingPath,
  hasCapability,
  isDataInputRole,
} from "@/server/auth/rbac";
import { FamiliesListClient } from "@/components/families/FamiliesListClient";

export default async function FamiliesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requirePageAuth();
  const canView =
    hasCapability(user.role, "family.view_all") ||
    hasCapability(user.role, "family.view_assigned") ||
    hasCapability(user.role, "family.view_own_entries");

  if (!canView) {
    redirect(getDefaultLandingPath(user.role));
  }

  const sp = await searchParams;
  const pick = (k: string) => {
    const v = sp[k];
    return typeof v === "string" ? v : undefined;
  };

  return (
    <FamiliesListClient
      isFrontOffice={user.role === "front_office"}
      canCreateEnquiry={
        isDataInputRole(user.role) && hasCapability(user.role, "enquiry.create")
      }
      canManageMerges={
        isDataInputRole(user.role) && hasCapability(user.role, "family.merge")
      }
      canSeeDataRequests={hasCapability(user.role, "dpa.view")}
      initialDrill={{
        q: pick("q") ?? "",
        intakeId: pick("intakeId") ?? pick("intake") ?? "",
        sectionId: pick("sectionId") ?? pick("section") ?? "",
        gradeId: pick("gradeId") ?? pick("grade") ?? "",
        stage: pick("stage") ?? "",
        everStage: pick("everStage") ?? "",
        week: pick("week") ?? "",
        ownerId: pick("ownerId") ?? pick("owner") ?? "",
        source: pick("source") ?? pick("channel") ?? "",
        lostReason: pick("lostReason") ?? "",
        responseStatus: pick("responseStatus") ?? "",
        overdue: pick("overdue") === "1",
        capacity: pick("capacity") ?? "",
      }}
    />
  );
}
