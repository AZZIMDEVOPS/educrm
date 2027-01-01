import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath } from "@/server/auth/rbac";
import {
  canViewInquiriesOverview,
  getInquiriesOverviewData,
} from "@/server/services/inquiries-overview-service";
import { InquiriesWorkspaceClient } from "@/components/enquiry/InquiriesWorkspaceClient";

export const dynamic = "force-dynamic";

export default async function NewEnquiryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requirePageAuth();
  if (!canViewInquiriesOverview(user.role)) {
    redirect(getDefaultLandingPath(user.role));
  }

  const sp = await searchParams;
  const pick = (k: string) => (typeof sp[k] === "string" ? sp[k] : undefined);

  const initialData = await getInquiriesOverviewData(user, {
    period: pick("period"),
    section: pick("section"),
    channel: pick("channel"),
    q: pick("q"),
  });

  const initialMode = pick("mode") === "new" ? "new" : "data";

  return (
    <InquiriesWorkspaceClient
      initialData={initialData}
      initialMode={initialMode}
    />
  );
}
