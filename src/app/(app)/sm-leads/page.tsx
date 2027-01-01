import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath } from "@/server/auth/rbac";
import {
  canViewSmLeads,
  getSmLeadsDashboard,
} from "@/server/services/sm-leads-service";
import { SmLeadsClient } from "@/components/leads/SmLeadsClient";

export const dynamic = "force-dynamic";

export default async function SmLeadsPage() {
  const user = await requirePageAuth();
  if (!canViewSmLeads(user.role)) {
    redirect(getDefaultLandingPath(user.role));
  }

  const initialData = await getSmLeadsDashboard(user);
  return <SmLeadsClient initialData={initialData} />;
}
