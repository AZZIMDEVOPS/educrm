import { requirePageAuth } from "@/server/auth/session";
import { GuideClient } from "@/components/guide/GuideClient";

export default async function GuidePage() {
  const user = await requirePageAuth();
  return <GuideClient role={user.role} />;
}
