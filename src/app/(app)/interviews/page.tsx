import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath } from "@/server/auth/rbac";
import {
  canEditInterviewTracker,
  canViewInterviewTracker,
  getInterviewTracker,
} from "@/server/services/interview-tracker-service";
import { getInterviewsSheetData } from "@/server/services/interviews-sheet-service";
import { InterviewsSheetClient } from "@/components/interviews/InterviewsSheetClient";

export const dynamic = "force-dynamic";

export default async function InterviewsPage() {
  const user = await requirePageAuth();
  if (!canViewInterviewTracker(user.role)) {
    redirect(getDefaultLandingPath(user.role));
  }

  const [sheetData, trackerData] = await Promise.all([
    getInterviewsSheetData(user),
    getInterviewTracker(user),
  ]);

  return (
    <InterviewsSheetClient
      initialSheet={sheetData}
      initialTracker={trackerData}
      canEdit={canEditInterviewTracker(user.role)}
    />
  );
}
