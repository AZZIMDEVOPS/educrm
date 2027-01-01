import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath } from "@/server/auth/rbac";
import {
  canAccessHrRecruitment,
  getHrRecruitmentOverview,
} from "@/server/services/hr-recruitment-service";
import { HrRecruitmentOverviewClient } from "@/components/hr/HrRecruitmentOverviewClient";

export const dynamic = "force-dynamic";

export default async function HrRecruitmentOverviewPage() {
  const user = await requirePageAuth();
  if (!canAccessHrRecruitment(user.role)) {
    redirect(getDefaultLandingPath(user.role));
  }

  const data = await getHrRecruitmentOverview(user);
  return <HrRecruitmentOverviewClient data={data} />;
}
