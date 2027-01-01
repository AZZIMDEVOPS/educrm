import { redirect } from "next/navigation";
import { getSessionUser } from "@/server/auth/session";
import {
  getDefaultLandingPath,
  requiresMandatoryTwoFactor,
} from "@/server/auth/rbac";

export default async function HomePage() {
  const user = await getSessionUser({ allowPendingTwoFactor: true });
  if (!user) {
    redirect("/login");
  }
  if (requiresMandatoryTwoFactor(user.role) && !user.totpEnabled) {
    redirect("/2fa-setup");
  }
  redirect(getDefaultLandingPath(user.role));
}
