import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath, hasCapability } from "@/server/auth/rbac";
import { getHrWorkspace } from "@/server/services/hr-service";
import { HrDashboardClient } from "@/components/hr/HrDashboardClient";

export const dynamic = "force-dynamic";

export default async function HrDashboardPage() {
  const user = await requirePageAuth();
  if (!hasCapability(user.role, "hr.view")) {
    redirect(getDefaultLandingPath(user.role));
  }

  const initialData = await getHrWorkspace(user);
  return <HrDashboardClient initialData={initialData} />;
}
