import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath } from "@/server/auth/rbac";
import {
  canViewWebsiteLeads,
  getWebsiteLeadsDashboard,
} from "@/server/services/website-leads-service";
import { WebsiteLeadsClient } from "@/components/leads/WebsiteLeadsClient";

export const dynamic = "force-dynamic";

export default async function WebsiteLeadsPage() {
  const user = await requirePageAuth();
  if (!canViewWebsiteLeads(user.role)) {
    redirect(getDefaultLandingPath(user.role));
  }

  const initialData = await getWebsiteLeadsDashboard(user);
  return <WebsiteLeadsClient initialData={initialData} />;
}
