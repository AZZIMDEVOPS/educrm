import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath } from "@/server/auth/rbac";
import {
  canViewOverallEnrolment,
  getOverallEnrolmentData,
} from "@/server/services/enrolment-service";
import { EnrolmentClient } from "@/components/enrolment/EnrolmentClient";

export const dynamic = "force-dynamic";

export default async function EnrolmentPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requirePageAuth();
  if (!canViewOverallEnrolment(user.role)) {
    redirect(getDefaultLandingPath(user.role));
  }

  const sp = await searchParams;
  const pick = (k: string) => (typeof sp[k] === "string" ? sp[k] : undefined);

  const initialData = await getOverallEnrolmentData(user, {
    year: pick("year"),
    intake: pick("intake"),
    section: pick("section"),
  });

  return <EnrolmentClient initialData={initialData} />;
}
