"use client";

import { useState } from "react";
import { Copy } from "lucide-react";

export function CopyLinkButton({ link, label }: { link: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setState("copied");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 2500);
  }

  return (
    <button
      type="button"
      onClick={copy}
      aria-label={label}
      className="inline-flex items-center gap-1.5 min-h-[32px] text-[13px] font-medium text-[#2457C5] hover:text-[#2457C5] bg-transparent border-0 p-0 cursor-pointer"
    >
      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
      <span role="status">
        {state === "copied" ? "Copied" : state === "failed" ? "Select the link to copy it" : "Copy link"}
      </span>
    </button>
  );
}
