"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ShieldCheck } from "lucide-react";
import { Button, Card, Input, Skeleton } from "@/components/ui/primitives";

export default function TwoFactorSetupPage() {
  const router = useRouter();
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [secretBase32, setSecretBase32] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const res = await fetch("/api/auth/2fa/setup", { method: "POST" });
        const data = await res.json();
        if (!res.ok) {
          if (res.status === 401) {
            router.push("/login");
            return;
          }
          if (active) setError(data.error ?? "Could not start 2FA setup.");
          return;
        }
        if (active) {
          setQrDataUrl(data.qrDataUrl);
          setSecretBase32(data.secretBase32);
        }
      } catch {
        if (active) setError("Could not reach the server. Reload and try again.");
      } finally {
        if (active) setLoading(false);
      }
    }
    init();
    return () => {
      active = false;
    };
  }, [router]);

  async function handleConfirm(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/2fa/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Code did not match. Try again.");
        return;
      }
      router.push(data.nextUrl ?? "/");
      router.refresh();
    } catch {
      setError("Could not confirm 2FA right now. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-[#F5F5F7] px-4 py-10">
      <div className="w-full max-w-[460px]">
        <div className="text-center mb-5">
          <div className="text-[15px] font-bold tracking-[0.01em] text-[#1D1D1F]">
            PREMIUM EDUCATIONAL INSTITUTION CRM
          </div>
        </div>
        <Card>
          <div className="flex items-center gap-2.5 mb-2">
            <ShieldCheck className="w-5 h-5 text-[#7720E9]" aria-hidden="true" />
            <h1 className="text-[20px] leading-[28px] font-semibold text-[#1D1D1F] m-0">
              Set up two-factor sign-in
            </h1>
          </div>
          <p className="text-[13px] text-[#777777] mb-5">
            Two-factor authentication is required for your role. Scan this QR code with Google Authenticator, Microsoft Authenticator, or Authy.
          </p>

          {error && (
            <div
              role="alert"
              className="mb-4 px-3.5 py-3 rounded-[8px] bg-[#FDECEA] text-[#C4251D] text-[13px]"
            >
              {error}
            </div>
          )}

          {loading ? (
            <div className="flex flex-col items-center gap-3 py-6">
              <Skeleton className="w-[200px] h-[200px]" />
              <Skeleton className="w-48 h-4" />
            </div>
          ) : (
            qrDataUrl && (
              <div className="flex flex-col items-center bg-[#F5F5F7] border border-[#E8E8ED] rounded-[12px] p-5 mb-5">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={qrDataUrl}
                  alt="QR code for authenticator app"
                  className="w-[200px] h-[200px] rounded-[8px] bg-white p-2 border border-[#E8E8ED]"
                />
                {secretBase32 && (
                  <div className="mt-3 text-center">
                    <div className="text-[12px] text-[#777777]">
                      Or enter this key manually:
                    </div>
                    <code className="inline-block mt-1 px-2.5 py-1 rounded-[6px] bg-white border border-[#E8E8ED] text-[12px] font-mono text-[#1D1D1F] select-all">
                      {secretBase32}
                    </code>
                  </div>
                )}
              </div>
            )
          )}

          <form onSubmit={handleConfirm} className="flex flex-col gap-4">
            <div>
              <label
                htmlFor="totp-code"
                className="block text-[12px] leading-[18px] font-medium text-[#1D1D1F] mb-1.5"
              >
                6-digit code from your app
              </label>
              <Input
                id="totp-code"
                inputMode="numeric"
                pattern="[0-9\s]{6,8}"
                autoComplete="one-time-code"
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="123 456"
              />
            </div>

            <Button type="submit" disabled={submitting || loading} className="w-full">
              {submitting ? "Verifying..." : "Turn on two-factor and continue"}
            </Button>
          </form>
        </Card>
      </div>
    </div>
  );
}
