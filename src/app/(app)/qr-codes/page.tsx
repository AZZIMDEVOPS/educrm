import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath, hasCapability } from "@/server/auth/rbac";
import { getPublicBaseUrl, isFinalPublicAddress } from "@/server/public-url";
import { listQrPlacements } from "@/server/services/qr-placement-service";
import { QrCodesClient } from "@/components/qr/QrCodesClient";

export const dynamic = "force-dynamic";

export default async function QrCodesPage() {
  const user = await requirePageAuth();
  if (!hasCapability(user.role, "settings.sources_qr")) {
    redirect(getDefaultLandingPath(user.role));
  }

  return (
    <QrCodesClient
      initialPlacements={await listQrPlacements(user)}
      testAddress={isFinalPublicAddress() ? null : getPublicBaseUrl()}
    />
  );
}
