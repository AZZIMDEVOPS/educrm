import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath, hasCapability } from "@/server/auth/rbac";
import { getRequestFamily, listDataRequests } from "@/server/services/data-request-service";
import { getNairobiParts } from "@/server/services/working-time";
import { DataRequestsClient } from "@/components/data-requests/DataRequestsClient";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export default async function DataRequestsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requirePageAuth();
  if (!hasCapability(user.role, "dpa.view")) {
    redirect(getDefaultLandingPath(user.role));
  }
  const canManage = hasCapability(user.role, "dpa.manage");
  const { show, family } = await searchParams;
  const view = show === "closed" ? "closed" : "open";
  return (
    <DataRequestsClient
      key={view}
      view={view}
      list={await listDataRequests(view, user)}
      canManage={canManage}
      today={getNairobiParts(new Date()).ymd}
      startWithFamily={
        canManage && typeof family === "string" && UUID.test(family)
          ? await getRequestFamily(family, user)
          : null
      }
    />
  );
}
