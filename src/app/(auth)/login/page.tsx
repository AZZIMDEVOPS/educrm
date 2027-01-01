import { LoginForm } from "@/components/auth/LoginForm";
import { DEMO_ACCOUNTS } from "@/server/auth/demo-access";
import { listDemoSignIns } from "@/server/auth/demo-sign-in";

// The demo sign-ins depend on the server's settings now, not when the app was built.
export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const open = new Set((await listDemoSignIns()).map((d) => d.email));
  const demoAccounts = DEMO_ACCOUNTS.filter((d) => open.has(d.email)).map(
    ({ email, name, about }) => ({ email, name, about })
  );
  return <LoginForm demoAccounts={demoAccounts} />;
}
