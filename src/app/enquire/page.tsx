import type { Metadata } from "next";
import { getPublicEnquireMeta } from "@/server/services/public-enquire-service";
import { PublicEnquireClient } from "@/components/enquire/PublicEnquireClient";
import "./enquire.css";

export const dynamic = "force-dynamic";

export function generateMetadata(): Metadata {
  const noindex = process.env.PUBLIC_NOINDEX !== "false";
  return {
    title: "Enquire about a place | Moi Educational Centre",
    description:
      "Ask about a place at Moi Educational Centre, a day school in Nairobi West, from pre-school to senior school.",
    robots: noindex ? { index: false, follow: false } : undefined,
  };
}

export default async function PublicEnquirePage() {
  const meta = await getPublicEnquireMeta();
  return <PublicEnquireClient initialMeta={meta} />;
}
