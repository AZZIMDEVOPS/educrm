"use client";

import { useState } from "react";
import {
  ArrowUpRight,
  Briefcase,
  Camera,
  Globe,
  MessageSquare,
  RefreshCw,
  Share2,
  Video,
} from "lucide-react";
import type {
  SchoolChannelId,
  SchoolMediaFeedPayload,
} from "@/server/services/school-media-feed";

function ChannelIcon({
  channel,
  className = "w-4 h-4",
}: {
  channel: SchoolChannelId;
  className?: string;
}) {
  switch (channel) {
    case "website":
      return <Globe className={className} aria-hidden="true" />;
    case "facebook":
      return <MessageSquare className={className} aria-hidden="true" />;
    case "instagram":
      return <Camera className={className} aria-hidden="true" />;
    case "tiktok":
      return <Share2 className={className} aria-hidden="true" />;
    case "youtube":
      return <Video className={className} aria-hidden="true" />;
    case "linkedin":
      return <Briefcase className={className} aria-hidden="true" />;
  }
}

export function SchoolMediaFeed({
  initialFeed,
}: {
  initialFeed: SchoolMediaFeedPayload;
}) {
  const [feed, setFeed] = useState<SchoolMediaFeedPayload>(initialFeed);
  const [selectedChannel, setSelectedChannel] = useState<"all" | SchoolChannelId>("all");
  const [refreshing, setRefreshing] = useState(false);

  const channelMap = new Map(feed.channels.map((c) => [c.id, c]));

  const visibleItems =
    selectedChannel === "all"
      ? feed.items
      : feed.items.filter((item) => item.channel === selectedChannel);

  async function handleRefresh() {
    setRefreshing(true);
    try {
      const res = await fetch("/api/dashboard/media-feed?refresh=1", {
        cache: "no-store",
      });
      if (res.ok) {
        const next: SchoolMediaFeedPayload = await res.json();
        setFeed(next);
      }
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <section
      aria-labelledby="school-media-heading"
      className="rounded-[16px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-5 sm:p-6 shadow-[var(--mec-shadow-xs)]"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-[var(--mec-line)]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--mec-purple-tint)] px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.05em] text-[#7720E9]">
              <Globe className="w-3.5 h-3.5" aria-hidden="true" />
              Official Brand Channels
            </span>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                feed.websiteLiveCount > 0
                  ? "bg-[var(--mec-done-bg)] text-[var(--mec-done-fg)]"
                  : "bg-[var(--mec-page)] text-[var(--mec-muted)]"
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  feed.websiteLiveCount > 0 ? "bg-[#17613F]" : "bg-[#777777]"
                }`}
                aria-hidden="true"
              />
              {feed.websiteLiveCount > 0
                ? `${feed.websiteLiveCount} live website articles`
                : "Official channel directory"}
            </span>
          </div>

          <h2
            id="school-media-heading"
            className="m-0 mt-2 text-[18px] leading-[24px] font-semibold tracking-[-0.01em] text-[var(--mec-ink)]"
          >
            {feed.schoolName} — Website &amp; Social Media Feed
          </h2>
          <p className="m-0 mt-0.5 text-[13px] leading-[20px] text-[var(--mec-muted)]">
            {feed.location} · Official website and connected social media accounts
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3.5 text-[13px] font-medium text-[var(--mec-ink)] hover:border-[#2457C5] hover:text-[#2457C5] cursor-pointer disabled:opacity-60 transition-colors"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            {refreshing ? "Refreshing..." : "Refresh"}
          </button>
          <a
            href={feed.websiteUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[10px] bg-[#7720E9] px-3.5 text-[13px] font-medium text-white no-underline hover:bg-[#6315CB] hover:text-white transition-colors"
          >
            Visit website
            <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
          </a>
        </div>
      </div>

      {/* Official channel quick-launch strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 mt-5">
        {feed.channels.map((ch) => (
          <a
            key={ch.id}
            href={ch.url}
            target="_blank"
            rel="noopener noreferrer"
            className="group flex flex-col justify-between rounded-[12px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] p-3.5 no-underline hover:border-[#7720E9]/45 hover:bg-[var(--mec-surface)] hover:shadow-[var(--mec-shadow-sm)] transition-all"
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className={`inline-flex w-8 h-8 items-center justify-center rounded-[9px] ${
                  ch.id === "facebook" || ch.id === "linkedin"
                    ? "bg-[var(--mec-blue-tint)] text-[#2457C5]"
                    : ch.id === "tiktok"
                      ? "bg-[var(--mec-on-track-bg)] text-[var(--mec-ink)]"
                      : "bg-[var(--mec-purple-tint)] text-[#7720E9]"
                }`}
              >
                <ChannelIcon channel={ch.id} className="w-4 h-4" />
              </span>
              <ArrowUpRight
                className="w-3.5 h-3.5 text-[var(--mec-muted)] group-hover:text-[#7720E9] transition-colors"
                aria-hidden="true"
              />
            </div>
            <div className="mt-3 min-w-0">
              <div className="text-[12.5px] font-semibold text-[var(--mec-ink)] truncate">
                {ch.name}
              </div>
              <div className="text-[11px] text-[var(--mec-muted)] truncate">{ch.handle}</div>
            </div>
          </a>
        ))}
      </div>

      {/* Channel filter pills */}
      <div
        role="tablist"
        aria-label="Filter media feed by channel"
        className="flex flex-wrap items-center gap-1.5 mt-5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={selectedChannel === "all"}
          onClick={() => setSelectedChannel("all")}
          className={`min-h-[34px] rounded-full px-3.5 text-[12px] font-medium border-0 cursor-pointer transition-colors ${
            selectedChannel === "all"
              ? "bg-[#7720E9] text-white"
              : "bg-[var(--mec-page)] text-[var(--mec-muted)] hover:text-[var(--mec-ink)]"
          }`}
        >
          All channels ({feed.items.length})
        </button>
        {feed.channels.map((ch) => {
          const count = feed.items.filter((i) => i.channel === ch.id).length;
          const active = selectedChannel === ch.id;
          return (
            <button
              key={ch.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSelectedChannel(ch.id)}
              className={`inline-flex items-center gap-1.5 min-h-[34px] rounded-full px-3.5 text-[12px] font-medium border-0 cursor-pointer transition-colors ${
                active
                  ? "bg-[#7720E9] text-white"
                  : "bg-[var(--mec-page)] text-[var(--mec-muted)] hover:text-[var(--mec-ink)]"
              }`}
            >
              <ChannelIcon channel={ch.id} className="w-3.5 h-3.5" />
              <span>
                {ch.id === "website" ? "Website" : ch.name} ({count})
              </span>
            </button>
          );
        })}
      </div>

      {/* Feed cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 mt-4">
        {visibleItems.map((item) => {
          const ch = channelMap.get(item.channel);
          const isBlue = item.channel === "facebook" || item.channel === "linkedin";
          return (
            <article
              key={item.id}
              className="flex flex-col justify-between rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-surface)] overflow-hidden hover:border-[#7720E9]/40 hover:shadow-[var(--mec-shadow-sm)] transition-all"
            >
              <div className="p-4 sm:p-5">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      isBlue
                        ? "bg-[var(--mec-blue-tint)] text-[#2457C5]"
                        : item.channel === "tiktok"
                          ? "bg-[var(--mec-on-track-bg)] text-[var(--mec-ink)]"
                          : "bg-[var(--mec-purple-tint)] text-[#7720E9]"
                    }`}
                  >
                    <ChannelIcon channel={item.channel} className="w-3 h-3" />
                    {item.channelName}
                  </span>
                  <span className="text-[11px] font-medium text-[var(--mec-muted)]">
                    {item.publishedLabel}
                  </span>
                </div>

                <h3 className="m-0 mt-3 text-[14.5px] leading-[21px] font-semibold text-[var(--mec-ink)] line-clamp-2">
                  {item.title}
                </h3>
                <p className="m-0 mt-1.5 text-[13px] leading-[19px] text-[var(--mec-muted)] line-clamp-3">
                  {item.summary}
                </p>
              </div>

              <div className="px-4 sm:px-5 py-3 bg-[var(--mec-surface-subtle)] border-t border-[var(--mec-line)] flex items-center justify-between gap-2">
                <span className="text-[12px] text-[var(--mec-muted)] truncate">
                  {ch?.handle ?? item.handle}
                </span>
                <a
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#7720E9] no-underline hover:text-[#2457C5] hover:underline shrink-0"
                >
                  Open
                  <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
