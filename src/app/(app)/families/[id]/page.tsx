import { notFound, redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath } from "@/server/auth/rbac";
import {
  ForbiddenError,
  getFamilyRecord,
  getMergedFamilyRedirectTarget,
  NotFoundError,
} from "@/server/services/family-service";
import { FamilyRecordClient } from "@/components/families/FamilyRecordClient";

export default async function FamilyRecordPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await requirePageAuth();
  const { id } = await params;

  let redirectTo: string | null = null;
  let data: Awaited<ReturnType<typeof getFamilyRecord>> | null = null;

  try {
    data = await getFamilyRecord(id, user);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      redirectTo = getDefaultLandingPath(user.role);
    } else if (err instanceof NotFoundError) {
      const survivingId = await getMergedFamilyRedirectTarget(id, user);
      if (survivingId) {
        redirectTo = `/families/${survivingId}`;
      } else {
        notFound();
      }
    } else {
      throw err;
    }
  }

  if (redirectTo) {
    redirect(redirectTo);
  }

  return <FamilyRecordClient initialData={data!} />;
}
