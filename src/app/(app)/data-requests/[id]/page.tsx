import { notFound, redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath, hasCapability } from "@/server/auth/rbac";
import { getDataRequest } from "@/server/services/data-request-service";
import { NotFoundError } from "@/server/services/family-service";
import { DataRequestDetailClient } from "@/components/data-requests/DataRequestDetailClient";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export default async function DataRequestPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageAuth();
  if (!hasCapability(user.role, "dpa.view")) {
    redirect(getDefaultLandingPath(user.role));
  }
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const request = await getDataRequest(id, user).catch((err) => {
    if (err instanceof NotFoundError) return null;
    throw err;
  });
  if (!request) notFound();
  return <DataRequestDetailClient request={request} />;
}
