"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, ClipboardList, Loader2 } from "lucide-react";

export function ConvertToApplicationButton({
  applicationId,
  label = "Turn into Application",
  variant = "primary",
  size = "sm",
  className = "",
}: {
  applicationId: string;
  label?: string;
  variant?: "primary" | "blue" | "subtle";
  size?: "sm" | "md";
  className?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function handleConvert() {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/applications/${applicationId}/convert`, {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) {
        setErr(json.error ?? "Could not convert to application.");
        return;
      }
      router.push(json.formUrl);
    } catch {
      setErr("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const toneClass =
    variant === "primary"
      ? "bg-[#7720E9] text-white border-[#7720E9] hover:bg-[#6315CB]"
      : variant === "blue"
        ? "bg-[#2457C5] text-white border-[#2457C5] hover:bg-[#1B469F]"
        : "bg-[var(--mec-purple-tint)] text-[#7720E9] border-[var(--mec-purple-border)] hover:bg-[#7720E9] hover:text-white";

  const sizeClass =
    size === "md"
      ? "min-h-[42px] px-4 text-[13.5px] rounded-[10px]"
      : "min-h-[36px] px-3 text-[12.5px] rounded-[10px]";

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button
        type="button"
        disabled={busy}
        onClick={() => void handleConvert()}
        className={`inline-flex items-center justify-center gap-1.5 border font-medium cursor-pointer transition-colors disabled:opacity-60 whitespace-nowrap ${toneClass} ${sizeClass} ${className}`}
      >
        {busy ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
        ) : (
          <ClipboardList className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        )}
        <span>{busy ? "Opening form..." : label}</span>
        {!busy && <ArrowRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
      </button>
      {err && <span className="text-[11.5px] text-[#C4251D]">{err}</span>}
    </span>
  );
}
