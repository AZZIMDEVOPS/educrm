import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath } from "@/server/auth/rbac";
import { getCurrentCambridgeTerm, getCurrentNairobiTerm } from "@/lib/current-intake";
import {
  getBudgetPermissions,
  getBudgetWorkspace,
} from "@/server/services/budget-service";
import { BudgetClient } from "@/components/budget/BudgetClient";

export const dynamic = "force-dynamic";

export default async function BudgetPage() {
  const user = await requirePageAuth();
  if (!getBudgetPermissions(user.role).canView) {
    redirect(getDefaultLandingPath(user.role));
  }

  const { data, permissions } = await getBudgetWorkspace(user);
  const cbc = getCurrentNairobiTerm();
  const cam = getCurrentCambridgeTerm();
  const dualCalendarLabel = `CBC Term ${cbc.term}, ${cbc.year} · ${cam.label}`;

  return (
    <BudgetClient
      initialData={data}
      permissions={permissions}
      dualCalendarLabel={dualCalendarLabel}
    />
  );
}
