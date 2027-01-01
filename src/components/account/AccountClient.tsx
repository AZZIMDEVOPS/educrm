"use client";

import React, { useState } from "react";
import Link from "next/link";
import { KeyRound, ShieldCheck } from "lucide-react";
import { Button, Card, Input, StatusPill } from "@/components/ui/primitives";

interface AccountClientProps {
  userName: string;
  userEmail: string;
  roleLabel: string;
  totpEnabled: boolean;
  isDemo: boolean;
}

export function AccountClient({
  userName,
  userEmail,
  roleLabel,
  totpEnabled,
  isDemo,
}: AccountClientProps) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setSaving(true);
    try {
      const res = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword, confirmPassword }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: "err", text: data.error ?? "Could not change password." });
        return;
      }
      setFeedback({
        type: "ok",
        text: data.message ?? "Password updated.",
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch {
      setFeedback({
        type: "err",
        text: "Could not reach the server. Check your connection and try again.",
      });
    } finally {
      setSaving(false);
    }
  }

  const heading = (
    <div>
      <h1 className="text-[26px] leading-[34px] font-semibold m-0">
        Your account
      </h1>
      <p className="text-[13px] text-[#777777] mt-1">
        {userName} · {userEmail} · {roleLabel}
      </p>
    </div>
  );

  if (isDemo) {
    return (
      <div className="flex flex-col gap-5 max-w-[680px]">
        {heading}
        <Card>
          <p className="text-[13px] m-0">
            This is a shared demo sign-in, so its password and two-factor settings
            cannot be changed here. Staff with their own account manage both on this page.
          </p>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5 max-w-[680px]">
      {heading}

      <Card>
        <div className="flex items-center gap-2 mb-1">
          <KeyRound className="w-4 h-4 text-[#7720E9]" aria-hidden="true" />
          <h2 className="text-[17px] leading-[24px] font-semibold m-0">
            Change password
          </h2>
        </div>
        <p className="text-[13px] text-[#777777] mt-0.5 mb-5">
          Minimum 10 characters. Changing your password signs out all other devices immediately.
        </p>

        {feedback && (
          <div
            role="alert"
            className={`mb-4 px-3.5 py-3 rounded-[8px] text-[13px] ${
              feedback.type === "ok"
                ? "bg-[#E6F4EC] text-[#17613F]"
                : "bg-[#FDECEA] text-[#C4251D]"
            }`}
          >
            {feedback.text}
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div>
            <label
              htmlFor="current-password"
              className="block text-[12px] font-medium mb-1.5"
            >
              Current password
            </label>
            <Input
              id="current-password"
              type="password"
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
          </div>

          <div>
            <label
              htmlFor="new-password"
              className="block text-[12px] font-medium mb-1.5"
            >
              New password
            </label>
            <Input
              id="new-password"
              type="password"
              autoComplete="new-password"
              minLength={10}
              required
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
          </div>

          <div>
            <label
              htmlFor="confirm-password"
              className="block text-[12px] font-medium mb-1.5"
            >
              Confirm new password
            </label>
            <Input
              id="confirm-password"
              type="password"
              autoComplete="new-password"
              minLength={10}
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />
          </div>

          <div>
            <Button type="submit" disabled={saving}>
              {saving ? "Updating..." : "Update password"}
            </Button>
          </div>
        </form>
      </Card>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#7720E9]" aria-hidden="true" />
              <h2 className="text-[17px] leading-[24px] font-semibold m-0">
                Two-factor sign-in
              </h2>
            </div>
            <p className="text-[13px] text-[#777777] mt-1 mb-0">
              {totpEnabled
                ? "Two-factor authentication is active on your account."
                : "Add an authenticator app for extra protection."}
            </p>
          </div>
          {totpEnabled ? (
            <StatusPill tone="done" label="2FA on" />
          ) : (
            <Link
              href="/2fa-setup"
              className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-[8px] border border-[#E8E8ED] bg-white text-[14px] font-medium text-[#1D1D1F] no-underline hover:bg-[#F5F5F7]"
            >
              Set up 2FA
            </Link>
          )}
        </div>
      </Card>
    </div>
  );
}
