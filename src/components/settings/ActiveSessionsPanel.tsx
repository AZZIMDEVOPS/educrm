"use client";

import React, { useEffect, useState } from "react";
import { LogOut, RefreshCw, ShieldCheck } from "lucide-react";
import { Button, Card, StatusPill } from "@/components/ui/primitives";
import { formatDateTimeNairobi } from "@/lib/format";
import { formatRoleLabel, type UserRole } from "@/server/auth/rbac";

interface ActiveSessionRow {
  sessionId: string;
  userId: string;
  userName: string;
  userEmail: string;
  userRole: UserRole;
  ipAddress: string | null;
  userAgent: string | null;
  twoFactorVerified: boolean;
  lastActiveAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

function summarizeDevice(ua: string | null): string {
  if (!ua) return "Unknown browser";
  const browser = ua.includes("Edg/")
    ? "Edge"
    : ua.includes("Chrome/")
      ? "Chrome"
      : ua.includes("Firefox/")
        ? "Firefox"
        : ua.includes("Safari/")
          ? "Safari"
          : "Browser";
  const os = ua.includes("Windows")
    ? "Windows"
    : ua.includes("Mac OS")
      ? "macOS"
      : ua.includes("Android")
        ? "Android"
        : ua.includes("iPhone") || ua.includes("iPad")
          ? "iOS"
          : ua.includes("Linux")
            ? "Linux"
            : "Device";
  return `${browser} · ${os}`;
}

export function ActiveSessionsPanel() {
  const [rows, setRows] = useState<ActiveSessionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  async function loadSessions() {
    setLoading(true);
    try {
      const res = await fetch("/api/settings/sessions", { cache: "no-store" });
      if (res.ok) {
        const json = await res.json();
        setRows(json.sessions ?? []);
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadSessions();
  }, []);

  async function handleRevoke(session: ActiveSessionRow) {
    const confirmed = window.confirm(
      `Revoke active session for ${session.userName} (${session.userEmail})? They will be signed out immediately.`
    );
    if (!confirmed) return;

    setBusyId(session.sessionId);
    setNotice(null);
    try {
      const res = await fetch("/api/settings/sessions", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: session.sessionId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice({ type: "err", text: json.error ?? "Could not revoke session." });
        return;
      }
      setRows((prev) => prev.filter((r) => r.sessionId !== session.sessionId));
      setNotice({ type: "ok", text: `Revoked session for ${session.userEmail}.` });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card className="mt-5">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#2457C5]" aria-hidden="true" />
            <h2 className="text-[17px] leading-[24px] font-semibold m-0">
              Active staff sessions ({rows.length})
            </h2>
          </div>
          <p className="text-[13px] text-[#777777] mt-0.5 mb-0">
            Monitor signed-in devices and immediately revoke suspicious or stale sessions.
          </p>
        </div>
        <Button type="button" variant="secondary" size="sm" loading={loading} onClick={() => void loadSessions()}>
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          Refresh
        </Button>
      </div>

      {notice && (
        <div
          role="status"
          className={`mb-4 px-3.5 py-2.5 rounded-[8px] text-[13px] ${
            notice.type === "ok"
              ? "bg-[#E6F4EC] text-[#17613F]"
              : "bg-[#FDECEA] text-[#C4251D]"
          }`}
        >
          {notice.text}
        </div>
      )}

      {loading ? (
        <p className="text-[13px] text-[#777777] py-4 m-0">Loading active sessions...</p>
      ) : rows.length === 0 ? (
        <p className="text-[13px] text-[#777777] py-4 m-0">No active sessions found.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-[#E8E8ED] text-[12px] text-[#777777]">
                <th className="py-2.5 pr-4 font-medium">Staff user</th>
                <th className="py-2.5 pr-4 font-medium">Device &amp; IP</th>
                <th className="py-2.5 pr-4 font-medium">Last active</th>
                <th className="py-2.5 pr-4 font-medium">Security</th>
                <th className="py-2.5 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.sessionId} className="border-b border-[#E8E8ED] last:border-b-0">
                  <td className="py-2.5 pr-4">
                    <div className="font-medium text-[#1D1D1F]">
                      {s.userName}
                      {s.isCurrent && (
                        <span className="ml-2 rounded-full bg-[#EDF2FC] px-2 py-0.5 text-[11px] font-semibold text-[#2457C5]">
                          This session
                        </span>
                      )}
                    </div>
                    <div className="text-[12px] text-[#777777]">
                      {s.userEmail} · {formatRoleLabel(s.userRole)}
                    </div>
                  </td>
                  <td className="py-2.5 pr-4 text-[#777777]">
                    <div className="text-[#1D1D1F]">{summarizeDevice(s.userAgent)}</div>
                    <div className="text-[12px] font-mono">{s.ipAddress ?? "—"}</div>
                  </td>
                  <td className="py-2.5 pr-4 whitespace-nowrap text-[#777777]">
                    {formatDateTimeNairobi(s.lastActiveAt)}
                  </td>
                  <td className="py-2.5 pr-4">
                    <StatusPill
                      tone={s.twoFactorVerified ? "done" : "on_track"}
                      label={s.twoFactorVerified ? "Verified" : "Standard"}
                      showIcon={false}
                    />
                  </td>
                  <td className="py-2.5 text-right">
                    {s.isCurrent ? (
                      <span className="text-[12px] text-[#777777]">Current</span>
                    ) : (
                      <Button
                        type="button"
                        variant="danger"
                        size="sm"
                        loading={busyId === s.sessionId}
                        onClick={() => void handleRevoke(s)}
                      >
                        <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                        Revoke
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
