import Link from "next/link";
import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath, hasCapability } from "@/server/auth/rbac";
import { SettingsClient } from "@/components/settings/SettingsClient";

export default async function SettingsPage() {
  const user = await requirePageAuth();

  const canManageUsers = hasCapability(user.role, "settings.users_and_system");
  const canManagePipeline = hasCapability(user.role, "settings.pipeline_templates_sla");
  const canReadAudit = hasCapability(user.role, "audit.read");
  const canExportAudit = hasCapability(user.role, "audit.export");

  if (!canManageUsers && !canManagePipeline && !canReadAudit) {
    redirect(getDefaultLandingPath(user.role));
  }

  return (
    <>
      {/* The phone menu holds five items, so QR codes is reached from here on small screens. */}
      {hasCapability(user.role, "settings.sources_qr") && (
        <Link
          href="/qr-codes"
          className="md:hidden inline-flex items-center min-h-[44px] mb-2 text-[14px] font-medium"
        >
          Go to QR codes
        </Link>
      )}
      <SettingsClient
        canManageUsers={canManageUsers}
        canManagePipeline={canManagePipeline}
        canReadAudit={canReadAudit}
        canExportAudit={canExportAudit}
      />
    </>
  );
}
