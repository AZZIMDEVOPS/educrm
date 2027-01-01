import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath, hasCapability } from "@/server/auth/rbac";
import { getMyDayData } from "@/server/services/my-day-service";
import { MyDayClient } from "@/components/my-day/MyDayClient";

export default async function MyDayPage() {
  const user = await requirePageAuth();
  if (!hasCapability(user.role, "my_day.view")) {
    redirect(getDefaultLandingPath(user.role));
  }

  const initialData = await getMyDayData(user, {});
  return <MyDayClient initialData={initialData} userRole={user.role} />;
}
