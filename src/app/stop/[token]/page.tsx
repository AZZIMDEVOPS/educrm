"use client";

import { useState } from "react";
import { useParams } from "next/navigation";

export default function StopEmailsPage() {
  const params = useParams<{ token: string }>();
  const token = typeof params?.token === "string" ? params.token : "";
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleConfirm() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/public/stop/${encodeURIComponent(token)}`, {
        method: "POST",
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setError(json.error ?? "We could not process your request right now. Please try again.");
        return;
      }
      setDone(true);
    } catch {
      setError("We could not reach the server. Please check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-[#F5F5F7] flex items-center justify-center p-4">
      <div className="w-full max-w-[480px] rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-6 sm:p-8 flex flex-col gap-5">
        <div className="flex items-center gap-3">
          <div>
            <h1 className="m-0 text-[18px] leading-[24px] font-bold text-[#1D1D1F]">
              PREMIUM EDUCATIONAL INSTITUTION CRM
            </h1>
            <p className="m-0 text-[13px] text-[#777777]">Admissions emails</p>
          </div>
        </div>

        {done ? (
          <div className="rounded-[10px] border border-[#B7DEC7] bg-[#E6F4EC] p-4 text-[14px] leading-[22px] text-[#17613F]">
            <p className="m-0 font-semibold">You have been unsubscribed.</p>
            <p className="m-0 mt-1">
              We have stopped all admissions emails to this address and cancelled any waiting
              messages. If you ever want to get in touch again, you can call the admissions office
              on 0702 090 213.
            </p>
          </div>
        ) : (
          <>
            <p className="m-0 text-[14px] leading-[22px] text-[#1D1D1F]">
              Press the button below to stop all admissions emails from Moi Educational Centre to
              this email address. Any waiting messages will also be cancelled.
            </p>
            {error && (
              <div
                role="alert"
                className="rounded-[8px] border border-[#F3C4C0] bg-[#FDECEA] px-3.5 py-2.5 text-[13px] text-[#C4251D]"
              >
                {error}
              </div>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={handleConfirm}
              className="min-h-[44px] w-full rounded-[8px] bg-[#7720E9] px-4 text-[14px] font-medium text-white hover:bg-[#4A1296] disabled:opacity-60 cursor-pointer"
            >
              {busy ? "Stopping emails..." : "Yes, stop all emails"}
            </button>
          </>
        )}
      </div>
    </main>
  );
}
