"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { ShieldCheck } from "lucide-react";
import { Button, Card, Input } from "@/components/ui/primitives";

export default function TwoFactorVerifyPage() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/2fa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 401 && data.error === "Authentication required.") {
          router.push("/login");
          return;
        }
        setError(data.error ?? "Code did not match. Try again.");
        return;
      }
      router.push(data.nextUrl ?? "/");
      router.refresh();
    } catch {
      setError("Could not reach the server. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-[#F5F5F7] px-4 py-10">
      <div className="w-full max-w-[420px]">
        <div className="text-center mb-5">
          <div className="text-[15px] font-bold tracking-[0.01em] text-[#1D1D1F]">
            PREMIUM EDUCATIONAL INSTITUTION CRM
          </div>
        </div>
        <Card>
          <div className="flex items-center gap-2.5 mb-2">
            <ShieldCheck className="w-5 h-5 text-[#2457C5]" aria-hidden="true" />
            <h1 className="text-[20px] leading-[28px] font-semibold text-[#1D1D1F] m-0">
              Enter your 6-digit code
            </h1>
          </div>
          <p className="text-[13px] text-[#777777] mb-5">
            Open your authenticator app and type the current code for PREMIUM EDUCATIONAL INSTITUTION CRM.
          </p>

          {error && (
            <div
              role="alert"
              className="mb-4 px-3.5 py-3 rounded-[8px] bg-[#FDECEA] text-[#C4251D] text-[13px]"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <div>
              <label
                htmlFor="code"
                className="block text-[12px] leading-[18px] font-medium text-[#1D1D1F] mb-1.5"
              >
                Authenticator code
              </label>
              <Input
                id="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="123 456"
              />
            </div>
            <Button type="submit" disabled={submitting} className="w-full">
              {submitting ? "Checking..." : "Verify and sign in"}
            </Button>
          </form>
        </Card>
      </div>
    </div>
  );
}
