import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath, hasCapability } from "@/server/auth/rbac";
import { NewEnquiryClient } from "@/components/enquiry/NewEnquiryClient";

export default async function NewEnquiryPage() {
  const user = await requirePageAuth();
  if (!hasCapability(user.role, "enquiry.create")) {
    redirect(getDefaultLandingPath(user.role));
  }

  return <NewEnquiryClient />;
}
