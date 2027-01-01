import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath, hasCapability } from "@/server/auth/rbac";
import { listReferralCodes } from "@/server/services/parent-import-service";
import { ReferralCodesClient } from "@/components/referrals/ReferralCodesClient";

export const dynamic = "force-dynamic";

export default async function ReferralCodesPage() {
  const user = await requirePageAuth();
  if (!hasCapability(user.role, "family.view_all")) {
    redirect(getDefaultLandingPath(user.role));
  }
  return <ReferralCodesClient initial={await listReferralCodes()} />;
}
