import { requirePageAuth } from "@/server/auth/session";
import { isDemoAccount } from "@/server/auth/demo-access";
import { formatRoleLabel } from "@/server/auth/rbac";
import { AccountClient } from "@/components/account/AccountClient";

export default async function AccountPage() {
  const user = await requirePageAuth();
  return (
    <AccountClient
      userName={user.name}
      userEmail={user.email}
      roleLabel={formatRoleLabel(user.role)}
      totpEnabled={user.totpEnabled}
      isDemo={isDemoAccount(user)}
    />
  );
}
