import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath } from "@/server/auth/rbac";
import {
  canAccessHrRecruitment,
  getHrStaffApplications,
} from "@/server/services/hr-recruitment-service";
import { HrStaffApplicationsClient } from "@/components/hr/HrStaffApplicationsClient";

export const dynamic = "force-dynamic";

export default async function HrStaffApplicationsPage() {
  const user = await requirePageAuth();
  if (!canAccessHrRecruitment(user.role)) {
    redirect(getDefaultLandingPath(user.role));
  }

  const initialData = await getHrStaffApplications(user);
  return <HrStaffApplicationsClient initialData={initialData} />;
}
