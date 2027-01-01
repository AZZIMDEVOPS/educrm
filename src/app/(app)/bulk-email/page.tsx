import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath } from "@/server/auth/rbac";
import { BulkEmailClient } from "@/components/bulk-email/BulkEmailClient";

export default async function BulkEmailPage() {
  const user = await requirePageAuth();
  if (user.role !== "super_admin" && user.role !== "head_of_admissions") {
    redirect(getDefaultLandingPath(user.role));
  }
  return <BulkEmailClient />;
}
