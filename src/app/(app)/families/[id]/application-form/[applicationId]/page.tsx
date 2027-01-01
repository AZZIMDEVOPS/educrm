import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ApplicationFormClient } from "@/components/apply/ApplicationFormClient";
import { requirePageAuth } from "@/server/auth/session";
import {
  ApplicationFormError,
  getFormForStaff,
} from "@/server/services/application-form-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import "../../../../../enquire/enquire.css";
import "../../../../../apply/apply.css";

export const dynamic = "force-dynamic";

/** Staff fill the application form in with a parent who is on the phone or at the desk (APP-04). */
export default async function StaffApplicationFormPage({
  params,
}: {
  params: Promise<{ id: string; applicationId: string }>;
}) {
  const user = await requirePageAuth();
  const { id, applicationId } = await params;

  let view: Awaited<ReturnType<typeof getFormForStaff>> | null = null;
  try {
    view = await getFormForStaff(applicationId, user);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    if (!(err instanceof ForbiddenError) && !(err instanceof ApplicationFormError)) throw err;
  }
  // The family record explains what this person can do, and why there is no form yet
  if (!view || view.familyId !== id) redirect(`/families/${id}`);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-4">
        <Link href="/applications" className="text-[13.5px] font-medium text-[#7720E9] hover:underline no-underline">
          ← Back to Applications
        </Link>
        <span className="text-[var(--mec-line-strong)]" aria-hidden="true">|</span>
        <Link href={`/families/${id}`} className="text-[13.5px] font-medium text-[#2457C5] hover:underline no-underline">
          Open family record
        </Link>
      </div>
      <div className="enq-page apply-staff">
        <ApplicationFormClient
          view={view}
          endpoint={`/api/applications/${applicationId}/form`}
          mode={{ kind: "staff", familyId: id }}
        />
      </div>
    </div>
  );
}
