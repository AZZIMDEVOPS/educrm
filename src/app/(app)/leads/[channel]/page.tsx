import { notFound, redirect } from "next/navigation";
import { CHANNEL_SLUGS, type ChannelSlug } from "@/lib/channel-leads-constants";
import { requirePageAuth } from "@/server/auth/session";
import { getDefaultLandingPath } from "@/server/auth/rbac";
import {
  canViewChannelLeads,
  getChannelLeadsDashboard,
} from "@/server/services/channel-leads-service";
import { ChannelLeadsClient } from "@/components/leads/ChannelLeadsClient";

export const dynamic = "force-dynamic";

export default async function ChannelLeadsPage({
  params,
}: {
  params: Promise<{ channel: string }>;
}) {
  const { channel } = await params;
  if (!(CHANNEL_SLUGS as readonly string[]).includes(channel)) {
    notFound();
  }

  const user = await requirePageAuth();
  if (!canViewChannelLeads(user.role)) {
    redirect(getDefaultLandingPath(user.role));
  }

  const slug = channel as ChannelSlug;
  const initialData = await getChannelLeadsDashboard(user, slug);
  return <ChannelLeadsClient initialData={initialData} currentUserName={user.name} />;
}
