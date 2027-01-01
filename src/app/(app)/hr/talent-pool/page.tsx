import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath } from "@/server/auth/rbac";
import {
  canAccessHrRecruitment,
  getHrTalentPool,
} from "@/server/services/hr-recruitment-service";
import { HrTalentPoolClient } from "@/components/hr/HrTalentPoolClient";

export const dynamic = "force-dynamic";

export default async function HrTalentPoolPage() {
  const user = await requirePageAuth();
  if (!canAccessHrRecruitment(user.role)) {
    redirect(getDefaultLandingPath(user.role));
  }

  const initialData = await getHrTalentPool(user);
  return <HrTalentPoolClient initialData={initialData} />;
}
