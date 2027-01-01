import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath, hasCapability } from "@/server/auth/rbac";
import { getPipelineData, InvalidFilterError } from "@/server/services/pipeline-service";
import { countSocialItemsToReview } from "@/server/services/social-feed-service";
import { PipelineClient } from "@/components/pipeline/PipelineClient";

interface PipelinePageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function PipelinePage({ searchParams }: PipelinePageProps) {
  const user = await requirePageAuth();
  if (!hasCapability(user.role, "pipeline.view")) {
    redirect(getDefaultLandingPath(user.role));
  }

  const sp = await searchParams;
  const pick = (k: string) => {
    const v = sp[k];
    return typeof v === "string" ? v : undefined;
  };

  let initialData;
  let initialFilterError: string | null = null;
  try {
    initialData = await getPipelineData(user, {
      section: pick("section"),
      intakeId: pick("intake"),
      gradeId: pick("grade"),
      ownerId: pick("owner"),
      channel: pick("source"),
      tag: pick("tag"),
      q: pick("q"),
    });
  } catch (err) {
    if (err instanceof InvalidFilterError) {
      initialFilterError = err.message;
      initialData = await getPipelineData(user, {});
    } else {
      throw err;
    }
  }

  return (
    <PipelineClient
      initialData={initialData}
      userRole={user.role}
      initialFilterError={initialFilterError}
      initialSocialToReview={
        hasCapability(user.role, "lead.assign") ? await countSocialItemsToReview() : null
      }
    />
  );
}
