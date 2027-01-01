"use client";

import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { formatDateTimeNairobi } from "@/lib/format";
import { SOCIAL_PLATFORM_LABELS, type SocialPlatform } from "@/lib/social";

/** Under a social media comment or message in a family's history. Replies are made on the page itself. */
export function SocialReplyRow({
  item,
  canReply,
  onReplied,
}: {
  item: {
    id: string;
    platform: string;
    permalink: string | null;
    postText: string | null;
    repliedAt: string | Date | null;
  };
  canReply: boolean;
  onReplied: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const platform = SOCIAL_PLATFORM_LABELS[item.platform as SocialPlatform] ?? item.platform;

  async function recordReply() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/social/${item.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "replied" }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? "Could not record the reply.");
        return;
      }
      await onReplied();
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-1 text-[13px] text-[#777777]">
      {item.postText && <div className="line-clamp-1">On: {item.postText}</div>}
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
        {item.permalink && (
          <a
            href={item.permalink}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[36px] items-center gap-1.5 font-medium"
          >
            Reply on {platform}
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
          </a>
        )}
        {item.repliedAt ? (
          <span>Replied {formatDateTimeNairobi(item.repliedAt)}</span>
        ) : (
          canReply && (
            <button
              type="button"
              disabled={busy}
              onClick={recordReply}
              className="min-h-[36px] cursor-pointer rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[13px] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] disabled:opacity-50"
            >
              {busy ? "Saving..." : "I have replied"}
            </button>
          )
        )}
      </div>
      {error && (
        <p role="alert" className="m-0 mt-1 text-[#C4251D]">
          {error}
        </p>
      )}
    </div>
  );
}
