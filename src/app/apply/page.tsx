import type { Metadata } from "next";
import { ApplyFrame } from "@/components/apply/ApplyFrame";
import { ApplyStartClient } from "@/components/apply/ApplyStartClient";
import { getPublicEnquireMeta } from "@/server/services/public-enquire-service";
import "../enquire/enquire.css";
import "./apply.css";

export const dynamic = "force-dynamic";

export function generateMetadata(): Metadata {
  const noindex = process.env.PUBLIC_NOINDEX !== "false";
  return {
    title: "Apply for a place | Moi Educational Centre",
    description: "Apply online for a place at Moi Educational Centre, Nairobi West.",
    robots: noindex ? { index: false, follow: false } : undefined,
  };
}

export default async function ApplyStartPage() {
  return (
    <ApplyFrame>
      <ApplyStartClient meta={await getPublicEnquireMeta()} />
    </ApplyFrame>
  );
}
