import Link from "next/link";
import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath, hasCapability } from "@/server/auth/rbac";
import { NewEnquiryClient } from "@/components/enquiry/NewEnquiryClient";

export default async function ReceptionTabletPage() {
  const user = await requirePageAuth();
  if (!hasCapability(user.role, "enquiry.create")) {
    redirect(getDefaultLandingPath(user.role));
  }

  return (
    <div className="min-h-screen bg-[var(--mec-page)] text-[var(--mec-ink)]">
      <header className="sticky top-0 z-30 bg-[var(--mec-surface)]/90 backdrop-blur-xl border-b border-[var(--mec-line)] px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="min-w-0">
            <div className="text-[14px] sm:text-[15px] font-bold leading-[20px] text-[var(--mec-ink)] truncate">
              PREMIUM EDUCATIONAL INSTITUTION CRM
            </div>
            <div className="text-[11.5px] text-[var(--mec-muted)] truncate">
              Reception Tablet
            </div>
          </div>
        </div>
        <Link
          href={getDefaultLandingPath(user.role)}
          className="inline-flex items-center min-h-[36px] px-3.5 rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] text-[13px] font-medium text-[var(--mec-ink)] hover:border-[#7720E9] hover:text-[#7720E9] no-underline whitespace-nowrap shrink-0 transition-colors"
        >
          Exit tablet mode
        </Link>
      </header>
      <main className="px-4 py-6 md:px-8 max-w-[1240px] mx-auto">
        <NewEnquiryClient receptionMode />
      </main>
    </div>
  );
}
