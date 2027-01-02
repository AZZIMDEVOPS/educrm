"use client";

import { useEffect, useState } from "react";
import { formatDateNairobi, formatDateTimeNairobi } from "@/lib/format";
import type { DigestOverview } from "@/server/services/weekly-digest-service";

const ROLE_LABEL: Record<string, string> = {
  head_of_admissions: "Head of Admissions",
  leadership: "Leadership",
};

function deliveryText(d: NonNullable<DigestOverview["lastRun"]>["deliveries"][number]): string {
  switch (d.status) {
    case "sent":
      return `${d.deliveryMode === "live" ? "Sent" : "Captured in the test outbox"}${
        d.sentAt ? `, ${formatDateTimeNairobi(d.sentAt)}` : ""
      }`;
    case "failed":
      return `Not sent: ${d.errorMessage ?? "unknown error"}`;
    case "uncertain":
      return "May not have arrived. It is not sent again, to avoid a second copy.";
    case "skipped":
      return "Not sent: no longer an active recipient";
    default:
      return "Waiting to be sent";
  }
}

export function WeeklyDigestCard() {
  const [overview, setOverview] = useState<DigestOverview | null>(null);
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/settings/digest")
      .then(async (res) => {
        if (!res.ok) throw new Error();
        setOverview(await res.json());
      })
      .catch(() => setError("Could not load the Monday digest."));
  }, []);

  async function showPreview() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/settings/digest?preview=1", { cache: "no-store" });
      if (!res.ok) throw new Error();
      setPreview(await res.json());
    } catch {
      setError("Could not make the preview. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-5 flex flex-col gap-4">
      <div>
        <h2 className="m-0 text-[17px] leading-[24px] font-semibold text-[#1D1D1F]">
          Monday digest
        </h2>
        <p className="m-0 mt-0.5 text-[13px] leading-[20px] text-[#777777]">
          A one-page summary of admissions, sent each Monday at 7:00 AM to every active Leadership
          and Head of Admissions account. It holds totals only, with no names, so it is the one
          email that is sent without a person releasing it.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-[8px] border border-[#F3C4C0] bg-[#FDECEA] px-4 py-2.5 text-[13px] text-[#C4251D]"
        >
          {error}
        </div>
      )}

      {overview && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-[13px] leading-[20px]">
          <div className="min-w-0">
            <h3 className="m-0 text-[13px] font-semibold text-[#1D1D1F]">Who gets it</h3>
            {overview.recipients.length === 0 ? (
              <p className="m-0 mt-1 text-[#2457C5]">
                Nobody yet. Add a Leadership or Head of Admissions account.
              </p>
            ) : (
              <ul className="m-0 mt-1 p-0 list-none flex flex-col gap-1.5">
                {overview.recipients.map((r) => (
                  <li key={r.id} className="break-words text-[#777777]">
                    <span className="font-medium text-[#1D1D1F]">{r.name}</span>,{" "}
                    {ROLE_LABEL[r.role] ?? r.role}
                    <br />
                    {r.email}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="min-w-0">
            <h3 className="m-0 text-[13px] font-semibold text-[#1D1D1F]">Last digest</h3>
            {overview.lastRun ? (
              <>
                <p className="m-0 mt-1 text-[#777777]">
                  Monday {formatDateNairobi(`${overview.lastRun.weekStart}T12:00:00Z`)}. Figures
                  from {formatDateTimeNairobi(overview.lastRun.calculatedAt)}.
                </p>
                <ul className="m-0 mt-1 p-0 list-none flex flex-col gap-1.5">
                  {overview.lastRun.deliveries.map((d, i) => (
                    <li
                      key={i}
                      className={`break-words ${
                        d.status === "failed" || d.status === "uncertain"
                          ? "text-[#C4251D]"
                          : "text-[#777777]"
                      }`}
                    >
                      <span className="font-medium text-[#1D1D1F]">{d.name}</span>: {deliveryText(d)}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="m-0 mt-1 text-[#777777]">None sent yet.</p>
            )}
          </div>
        </div>
      )}

      <div>
        <button
          type="button"
          disabled={busy}
          onClick={() => (preview ? setPreview(null) : void showPreview())}
          className="min-h-[44px] rounded-[8px] border border-[#2457C5] bg-white px-4 text-[14px] font-medium text-[#2457C5] hover:bg-[#F5F5F7] disabled:opacity-60 cursor-pointer"
        >
          {busy ? "Preparing..." : preview ? "Hide preview" : "Preview with today's figures"}
        </button>
      </div>

      {preview && (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-[13px] text-[#777777]">
            Subject: <span className="font-medium text-[#1D1D1F]">{preview.subject}</span>
          </p>
          <iframe
            title="Monday digest preview"
            sandbox=""
            srcDoc={preview.html}
            className="w-full h-[720px] rounded-[10px] border border-[#E8E8ED] bg-[#F5F5F7]"
          />
        </div>
      )}
    </section>
  );
}
