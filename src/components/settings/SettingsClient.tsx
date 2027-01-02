"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Download, Plus, Search, ShieldCheck } from "lucide-react";
import {
  Button,
  Card,
  Input,
  Select,
  Skeleton,
  StatusPill,
} from "@/components/ui/primitives";
import { formatDateTimeNairobi } from "@/lib/format";
import { formatRoleLabel, type UserRole } from "@/server/auth/rbac";
import { ApplicationFormRulesCard } from "./ApplicationFormRulesCard";
import { DocumentRulesCard } from "./DocumentRulesCard";
import { ClocksAndTemplatesCards } from "./ClocksAndTemplatesCards";
import { MailboxSettingsPanel } from "./MailboxSettingsPanel";
import { SocialSettingsPanel } from "./SocialSettingsPanel";
import { ActiveSessionsPanel } from "./ActiveSessionsPanel";
import { MessagingSettingsPanel } from "@/components/messaging/MessagingSettingsPanel";
import { formatWorkingHoursSummary } from "@/lib/format";

interface SettingsClientProps {
  canManageUsers: boolean;
  canManagePipeline: boolean;
  canReadAudit: boolean;
  canExportAudit: boolean;
}

type TabKey = "users" | "capacity" | "rules" | "messaging" | "mailbox" | "social" | "audit";

interface StaffRow {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  status: "active" | "invited" | "deactivated";
  sectionSlugs: string[];
  totpEnabled: boolean;
  lastLoginAt: string | null;
  ownedFamiliesCount?: number;
  openApplicationsCount?: number;
}

interface CapacityResponse {
  intakes: Array<{ id: string; name: string; isDefault: boolean }>;
  activeIntakeId: string | null;
  sections: Array<{
    sectionId: string;
    sectionName: string;
    grades: Array<{
      gradeId: string;
      gradeName: string;
      places: number;
      reserved: number;
      enrolled: number;
    }>;
  }>;
}

interface AuditEntry {
  id: string;
  userEmail: string | null;
  userRole: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  ipAddress: string | null;
  createdAt: string;
}

const CHANNEL_LABELS: Record<string, string> = {
  website: "Website form",
  email: "Email",
  telephone: "Telephone",
  walk_in: "Walk-in",
  open_day: "Open day",
  qr_code: "QR code",
  referral: "Parent referral",
  social_media: "Social media",
  other_manual: "Another way (manual)",
};

export function SettingsClient({
  canManageUsers,
  canManagePipeline,
  canReadAudit,
  canExportAudit,
}: SettingsClientProps) {
  const defaultTab: TabKey = canManageUsers
    ? "users"
    : canManagePipeline
      ? "capacity"
      : "audit";
  const [tab, setTab] = useState<TabKey>(defaultTab);
  const [mailboxOAuthNotice, setMailboxOAuthNotice] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const requestedTab = params.get("tab") as TabKey | null;
    if ((requestedTab === "mailbox" || requestedTab === "social") && canManageUsers) {
      setTab(requestedTab);
    }
    const gOk = params.get("google");
    const gErr = params.get("googleError");
    if (gOk === "connected") {
      setMailboxOAuthNotice({
        type: "ok",
        text: "Google Workspace mailbox connected. Run Test connection to verify sending and receiving.",
      });
    } else if (gErr) {
      setMailboxOAuthNotice({ type: "err", text: gErr });
    }
  }, [canManageUsers]);

  // Users state
  const [usersList, setUsersList] = useState<StaffRow[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [showAddUser, setShowAddUser] = useState(false);
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newRole, setNewRole] = useState<UserRole>("admissions_officer");
  const [newPassword, setNewPassword] = useState("");
  const [userMsg, setUserMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [reassignTarget, setReassignTarget] = useState<{
    user: StaffRow;
    deactivate: boolean;
  } | null>(null);
  const [reassignToId, setReassignToId] = useState("");

  // Capacity state
  const [capData, setCapData] = useState<CapacityResponse | null>(null);
  const [capLoading, setCapLoading] = useState(false);
  const [capDraft, setCapDraft] = useState<Record<string, number>>({});
  const [capMsg, setCapMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Rules & clocks state
  const [admissionPattern, setAdmissionPattern] = useState("");
  const [retentionEnabled, setRetentionEnabled] = useState(false);
  const [retentionMonths, setRetentionMonths] = useState(24);
  const [stalledDays, setStalledDays] = useState(7);
  const [warningThreshold, setWarningThreshold] = useState(75);
  const [slaTargets, setSlaTargets] = useState<
    Array<{ channel: string; targetWorkingMinutes: number }>
  >([]);
  const [savedWorkingHours, setSavedWorkingHours] = useState<
    Array<{ dayOfWeek: number; isOpen: boolean; openTime: string | null; closeTime: string | null }>
  >([]);
  const [rulesLoading, setRulesLoading] = useState(false);
  const [rulesMsg, setRulesMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Audit state
  const [auditRows, setAuditRows] = useState<AuditEntry[]>([]);
  const [auditQuery, setAuditQuery] = useState("");
  const [auditLoading, setAuditLoading] = useState(false);

  const loadUsers = useCallback(async () => {
    if (!canManageUsers) return;
    setUsersLoading(true);
    try {
      const res = await fetch("/api/settings/users");
      if (res.ok) {
        const data = await res.json();
        setUsersList(data.users ?? []);
      }
    } finally {
      setUsersLoading(false);
    }
  }, [canManageUsers]);

  const loadCapacity = useCallback(
    async (intakeId?: string) => {
      if (!canManagePipeline) return;
      setCapLoading(true);
      try {
        const qs = intakeId ? `?intakeId=${encodeURIComponent(intakeId)}` : "";
        const res = await fetch(`/api/settings/capacity${qs}`);
        if (res.ok) {
          const data: CapacityResponse = await res.json();
          setCapData(data);
          const draft: Record<string, number> = {};
          for (const s of data.sections) {
            for (const g of s.grades) draft[g.gradeId] = g.places;
          }
          setCapDraft(draft);
        }
      } finally {
        setCapLoading(false);
      }
    },
    [canManagePipeline]
  );

  const loadRules = useCallback(async () => {
    if (!canManagePipeline) return;
    setRulesLoading(true);
    try {
      const res = await fetch("/api/settings/system");
      if (res.ok) {
        const data = await res.json();
        setAdmissionPattern(String(data.settings?.admission_number_pattern ?? ""));
        setRetentionEnabled(Boolean(data.settings?.retention_cleanup_enabled ?? false));
        setRetentionMonths(Number(data.settings?.retention_months ?? 24));
        setStalledDays(Number(data.settings?.stalled_lead_days ?? 7));
        setWarningThreshold(
          Number(data.slaTargets?.[0]?.warningThresholdPercent ?? 75)
        );
        setSlaTargets(data.slaTargets ?? []);
        setSavedWorkingHours(data.workingHours ?? []);
      }
    } finally {
      setRulesLoading(false);
    }
  }, [canManagePipeline]);

  const loadAudit = useCallback(
    async (q = "") => {
      if (!canReadAudit) return;
      setAuditLoading(true);
      try {
        const qs = q ? `?q=${encodeURIComponent(q)}` : "";
        const res = await fetch(`/api/settings/audit${qs}`);
        if (res.ok) {
          const data = await res.json();
          setAuditRows(data.entries ?? []);
        }
      } finally {
        setAuditLoading(false);
      }
    },
    [canReadAudit]
  );

  useEffect(() => {
    if (tab === "users") loadUsers();
    if (tab === "capacity") loadCapacity();
    if (tab === "rules") loadRules();
    if (tab === "audit") loadAudit(auditQuery);
  }, [tab, loadUsers, loadCapacity, loadRules, loadAudit, auditQuery]);

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    setUserMsg(null);
    const res = await fetch("/api/settings/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newName,
        email: newEmail,
        role: newRole,
        password: newPassword,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setUserMsg({ type: "err", text: data.error ?? "Could not add user." });
      return;
    }
    setUserMsg({ type: "ok", text: `Added ${data.user.name}.` });
    setNewName("");
    setNewEmail("");
    setNewPassword("");
    setShowAddUser(false);
    loadUsers();
  }

  async function handleToggleUserStatus(row: StaffRow) {
    setUserMsg(null);
    const nextStatus = row.status === "active" ? "deactivated" : "active";
    const hasRecords =
      (row.ownedFamiliesCount ?? 0) > 0 || (row.openApplicationsCount ?? 0) > 0;

    if (nextStatus === "deactivated" && hasRecords) {
      setReassignTarget({ user: row, deactivate: true });
      setReassignToId("");
      return;
    }

    const res = await fetch("/api/settings/users", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: row.id, status: nextStatus }),
    });
    const data = await res.json();
    if (!res.ok) {
      setUserMsg({ type: "err", text: data.error ?? "Could not update user." });
      return;
    }
    setUserMsg({
      type: "ok",
      text: `${row.name} is now ${nextStatus}.`,
    });
    loadUsers();
  }

  async function handleConfirmReassign(e: React.FormEvent) {
    e.preventDefault();
    if (!reassignTarget) return;
    setUserMsg(null);
    if (!reassignToId) {
      setUserMsg({
        type: "err",
        text: "Choose an active staff member to take over these records.",
      });
      return;
    }

    const res = await fetch("/api/settings/users", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: reassignTarget.user.id,
        ...(reassignTarget.deactivate ? { status: "deactivated" } : {}),
        reassignToUserId: reassignToId,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setUserMsg({ type: "err", text: data.error ?? "Could not reassign records." });
      return;
    }

    const r = data.reassignment;
    setUserMsg({
      type: "ok",
      text: reassignTarget.deactivate
        ? `Reassigned ${r?.reassignedFamilies ?? 0} family record(s) and deactivated ${reassignTarget.user.name}.`
        : `Reassigned ${r?.reassignedFamilies ?? 0} family record(s) from ${reassignTarget.user.name}.`,
    });
    setReassignTarget(null);
    setReassignToId("");
    loadUsers();
  }

  async function handleSaveCapacity(gradeId: string) {
    if (!capData?.activeIntakeId) return;
    setCapMsg(null);
    const places = Number(capDraft[gradeId] ?? 0);
    const res = await fetch("/api/settings/capacity", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        intakeId: capData.activeIntakeId,
        gradeId,
        places,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setCapMsg({ type: "err", text: data.error ?? "Could not save places." });
      return;
    }
    setCapMsg({
      type: data.warning ? "err" : "ok",
      text: data.warning ?? "Places updated and logged.",
    });
    loadCapacity(capData.activeIntakeId);
  }

  async function handleSaveRules(e: React.FormEvent) {
    e.preventDefault();
    setRulesMsg(null);
    const res = await fetch("/api/settings/system", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        admissionNumberPattern: admissionPattern,
        ...(canManageUsers ? { retentionCleanupEnabled: retentionEnabled } : {}),
        retentionMonths: Number(retentionMonths),
        stalledLeadDays: Number(stalledDays),
        warningThresholdPercent: Number(warningThreshold),
        slaUpdates: slaTargets.map((s) => ({
          channel: s.channel,
          targetWorkingMinutes: Number(s.targetWorkingMinutes),
        })),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setRulesMsg({ type: "err", text: data.error ?? "Could not save settings." });
      return;
    }
    setRulesMsg({ type: "ok", text: "Settings saved and recorded in the audit log." });
  }

  const tabs: Array<{ key: TabKey; label: string; visible: boolean }> = [
    { key: "users", label: "Users and roles", visible: canManageUsers },
    { key: "capacity", label: "Places per grade", visible: canManagePipeline },
    { key: "rules", label: "Clocks and rules", visible: canManagePipeline },
    { key: "messaging", label: "Messaging & templates", visible: canManagePipeline },
    { key: "mailbox", label: "Mailbox", visible: canManageUsers },
    { key: "social", label: "Social media", visible: canManageUsers },
    { key: "audit", label: "Audit log", visible: canReadAudit },
  ];

  return (
    <div className="flex flex-col gap-5 max-w-[1180px]">
      <div>
        <h1 className="text-[26px] sm:text-[28px] leading-[34px] tracking-[-0.02em] font-semibold text-[#1D1D1F] m-0">
          Settings
        </h1>
        <p className="text-[13px] text-[#777777] mt-1">
          Every change is recorded in the append-only audit log.
        </p>
      </div>

      {/* macOS-style segmented tab strip */}
      <div
        role="tablist"
        aria-label="Settings sections"
        className="flex flex-wrap gap-1.5 rounded-[14px] border border-[#E8E8ED] bg-white p-1.5 shadow-[var(--mec-shadow-xs)]"
      >
        {tabs
          .filter((t) => t.visible)
          .map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => setTab(t.key)}
              className={`min-h-[38px] px-4 rounded-[10px] text-[13.5px] font-medium border-0 cursor-pointer transition-all ${
                tab === t.key
                  ? "bg-[#2457C5] text-white shadow-[0_2px_8px_rgba(36,87,197,0.24)]"
                  : "bg-transparent text-[#777777] hover:bg-[#F5F5F7] hover:text-[#1D1D1F]"
              }`}
            >
              {t.label}
            </button>
          ))}
      </div>

      {/* TAB 1: USERS */}
      {tab === "messaging" && canManagePipeline && <MessagingSettingsPanel />}
      {tab === "mailbox" && canManageUsers && (
        <MailboxSettingsPanel oauthNotice={mailboxOAuthNotice} />
      )}
      {tab === "social" && canManageUsers && <SocialSettingsPanel />}

      {tab === "users" && canManageUsers && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-[17px] leading-[24px] font-semibold m-0">
                Staff accounts
              </h2>
              <p className="text-[13px] text-[#777777] mt-0.5">
                Deactivated accounts are never deleted so history stays intact.
              </p>
            </div>
            <Button onClick={() => setShowAddUser((v) => !v)}>
              <Plus className="w-4 h-4" />
              Add staff member
            </Button>
          </div>

          {userMsg && (
            <div
              className={`mb-4 px-3.5 py-2.5 rounded-[8px] text-[13px] ${
                userMsg.type === "ok"
                  ? "bg-[#E6F4EC] text-[#17613F]"
                  : "bg-[#FDECEA] text-[#C4251D]"
              }`}
            >
              {userMsg.text}
            </div>
          )}

          {reassignTarget && (
            <form
              onSubmit={handleConfirmReassign}
              className="mb-5 p-4 rounded-[10px] bg-[#EDF2FC] border-2 border-[#2457C5] flex flex-col gap-3"
            >
              <div className="text-[14px] font-semibold text-[#1D1D1F]">
                {reassignTarget.deactivate
                  ? `Reassign ${reassignTarget.user.name}'s records before deactivating`
                  : `Reassign ${reassignTarget.user.name}'s records`}
              </div>
              <p className="text-[13px] text-[#1D1D1F] m-0">
                {reassignTarget.user.name} currently owns{" "}
                <strong>{reassignTarget.user.ownedFamiliesCount ?? 0}</strong>{" "}
                famil{(reassignTarget.user.ownedFamiliesCount ?? 0) === 1 ? "y" : "ies"} and{" "}
                <strong>{reassignTarget.user.openApplicationsCount ?? 0}</strong> open
                application{(reassignTarget.user.openApplicationsCount ?? 0) === 1 ? "" : "s"}.
                Choose who takes over. This reassignment is recorded in the audit log.
              </p>
              <div className="max-w-[360px]">
                <label className="block text-[13px] font-medium mb-1">
                  New owner
                </label>
                <Select
                  required
                  value={reassignToId}
                  onChange={(e) => setReassignToId(e.target.value)}
                >
                  <option value="">Choose an active staff member</option>
                  {usersList
                    .filter(
                      (u) =>
                        u.status === "active" && u.id !== reassignTarget.user.id
                    )
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({formatRoleLabel(u.role)})
                      </option>
                    ))}
                </Select>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="submit">
                  {reassignTarget.deactivate
                    ? "Reassign and deactivate"
                    : "Reassign records"}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setReassignTarget(null);
                    setReassignToId("");
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          )}

          {showAddUser && (
            <form
              onSubmit={handleCreateUser}
              className="mb-5 p-4 rounded-[10px] bg-[#F5F5F7] border border-[#E8E8ED] grid grid-cols-1 md:grid-cols-2 gap-4"
            >
              <div>
                <label className="block text-[12px] font-medium mb-1">Full name</label>
                <Input
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Esther Wambua"
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium mb-1">Email</label>
                <Input
                  type="email"
                  required
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="esther@mec.ac.ke"
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium mb-1">Role</label>
                <Select
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as UserRole)}
                >
                  <option value="admissions_officer">ADMISSIONS LIAISON OFFICER</option>
                  <option value="head_of_admissions">ADMIN</option>
                  <option value="marketing">COMMUNICATIONS/ICT OFFICER</option>
                  <option value="leadership">COO</option>
                  <option value="hr_officer">HR OFFICER</option>
                  <option value="super_admin">SUPER ADMIN - ICT Officer</option>
                </Select>
              </div>
              <div>
                <label className="block text-[12px] font-medium mb-1">
                  Temporary password (min 10 chars)
                </label>
                <Input
                  type="password"
                  required
                  minLength={10}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="At least 10 characters"
                />
              </div>
              <div className="md:col-span-2 flex gap-2">
                <Button type="submit">Create account</Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setShowAddUser(false)}
                >
                  Cancel
                </Button>
              </div>
            </form>
          )}

          {usersLoading ? (
            <div className="flex flex-col gap-3">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : (
            <>
              {/* Mobile stacked cards (<640px) */}
              <div className="sm:hidden flex flex-col gap-3">
                {usersList.map((u) => (
                  <div
                    key={u.id}
                    className="p-4 rounded-[10px] border border-[#E8E8ED] bg-white flex flex-col gap-2.5"
                  >
                    <div>
                      <div className="text-[14px] font-semibold text-[#1D1D1F]">
                        {u.name}
                      </div>
                      <div className="text-[12px] text-[#777777] break-all">
                        {u.email}
                      </div>
                    </div>
                    <div className="text-[13px] text-[#1D1D1F]">
                      {formatRoleLabel(u.role)}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {u.totpEnabled ? (
                        <StatusPill tone="done" label="2FA on" />
                      ) : (
                        <StatusPill tone="on_track" label="Not set" showIcon={false} />
                      )}
                      <StatusPill
                        tone={u.status === "active" ? "done" : "overdue"}
                        label={u.status === "active" ? "Active" : "Deactivated"}
                        showIcon={false}
                      />
                    </div>
                    <div className="pt-1 flex flex-col gap-2">
                      {u.status === "deactivated" &&
                        ((u.ownedFamiliesCount ?? 0) > 0 ||
                          (u.openApplicationsCount ?? 0) > 0) && (
                          <Button
                            variant="primary"
                            className="w-full"
                            onClick={() => {
                              setReassignTarget({ user: u, deactivate: false });
                              setReassignToId("");
                            }}
                          >
                            Reassign {u.ownedFamiliesCount ?? 0} record(s)
                          </Button>
                        )}
                      <Button
                        variant="secondary"
                        className="w-full"
                        onClick={() => handleToggleUserStatus(u)}
                      >
                        {u.status === "active" ? "Deactivate" : "Reactivate"}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop table (>=640px) */}
              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-[#E8E8ED] text-[12px] text-[#777777]">
                      <th className="py-2.5 pr-4 font-medium">Name</th>
                      <th className="py-2.5 pr-4 font-medium">Role</th>
                      <th className="py-2.5 pr-4 font-medium">2FA</th>
                      <th className="py-2.5 pr-4 font-medium">Status</th>
                      <th className="py-2.5 text-right font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usersList.map((u) => (
                      <tr key={u.id} className="border-b border-[#E8E8ED] last:border-b-0">
                        <td className="py-3 pr-4">
                          <div className="text-[14px] font-semibold text-[#1D1D1F]">
                            {u.name}
                          </div>
                          <div className="text-[12px] text-[#777777]">{u.email}</div>
                        </td>
                        <td className="py-3 pr-4 text-[13px]">
                          {formatRoleLabel(u.role)}
                        </td>
                        <td className="py-3 pr-4">
                          {u.totpEnabled ? (
                            <StatusPill tone="done" label="2FA on" />
                          ) : (
                            <StatusPill tone="on_track" label="Not set" showIcon={false} />
                          )}
                        </td>
                        <td className="py-3 pr-4">
                          <StatusPill
                            tone={u.status === "active" ? "done" : "overdue"}
                            label={u.status === "active" ? "Active" : "Deactivated"}
                            showIcon={false}
                          />
                        </td>
                        <td className="py-3 text-right">
                          <div className="inline-flex items-center gap-2">
                            {u.status === "deactivated" &&
                              ((u.ownedFamiliesCount ?? 0) > 0 ||
                                (u.openApplicationsCount ?? 0) > 0) && (
                                <Button
                                  variant="primary"
                                  onClick={() => {
                                    setReassignTarget({ user: u, deactivate: false });
                                    setReassignToId("");
                                  }}
                                >
                                  Reassign ({u.ownedFamiliesCount ?? 0})
                                </Button>
                              )}
                            <Button
                              variant="secondary"
                              onClick={() => handleToggleUserStatus(u)}
                            >
                              {u.status === "active" ? "Deactivate" : "Reactivate"}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Card>
      )}

      {tab === "users" && canManageUsers && <ActiveSessionsPanel />}

      {/* TAB 2: CAPACITY */}
      {tab === "capacity" && canManagePipeline && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-[17px] leading-[24px] font-semibold m-0">
                Places per grade
              </h2>
              <p className="text-[13px] text-[#777777] mt-0.5">
                Entered by hand each term. Issuing an offer holds one place until accepted or expired.
              </p>
            </div>
            {capData && (
              <div className="w-[220px]">
                <Select
                  value={capData.activeIntakeId ?? ""}
                  onChange={(e) => loadCapacity(e.target.value)}
                >
                  {capData.intakes.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </Select>
              </div>
            )}
          </div>

          {capMsg && (
            <div
              className={`mb-4 px-3.5 py-2.5 rounded-[8px] text-[13px] ${
                capMsg.type === "ok"
                  ? "bg-[#E6F4EC] text-[#17613F]"
                  : "bg-[#FDECEA] text-[#C4251D]"
              }`}
            >
              {capMsg.text}
            </div>
          )}

          {capLoading || !capData ? (
            <div className="flex flex-col gap-3">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {capData.sections.map((sec) => (
                <div
                  key={sec.sectionId}
                  className="border border-[#E8E8ED] rounded-[10px] p-4"
                >
                  <h3 className="text-[14px] font-semibold mb-3 mt-0">
                    {sec.sectionName}
                  </h3>
                  <div className="flex flex-col gap-2.5">
                    {sec.grades.map((g) => (
                      <div
                        key={g.gradeId}
                        className="flex items-center justify-between gap-3"
                      >
                        <div>
                          <div className="text-[13px] font-medium flex flex-wrap items-center gap-1.5">
                            <span>{g.gradeName}</span>
                            {g.reserved + g.enrolled > g.places && (
                              <StatusPill
                                tone="overdue"
                                label="Over capacity · offers blocked"
                                showIcon={false}
                              />
                            )}
                          </div>
                          <div className="text-[12px] text-[#777777]">
                            {g.enrolled} enrolled · {g.reserved} held ·{" "}
                            {Math.max(0, g.places - g.reserved - g.enrolled)} left
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <Input
                            type="number"
                            min={0}
                            max={500}
                            className="!w-[92px] !min-h-[40px]"
                            value={capDraft[g.gradeId] ?? g.places}
                            onChange={(e) =>
                              setCapDraft((prev) => ({
                                ...prev,
                                [g.gradeId]: Number(e.target.value),
                              }))
                            }
                          />
                          <Button
                            variant="secondary"
                            className="!min-h-[40px]"
                            onClick={() => handleSaveCapacity(g.gradeId)}
                          >
                            Save
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* TAB 3: RULES & CLOCKS */}
      {tab === "rules" && canManagePipeline && (
        <div>
        <Card>
          <h2 className="text-[17px] leading-[24px] font-semibold m-0">
            Clocks, admission numbers and retention
          </h2>
          <p className="text-[13px] text-[#777777] mt-0.5 mb-5">
            Response clocks count Nairobi working hours only (
            {savedWorkingHours.length > 0
              ? formatWorkingHoursSummary(savedWorkingHours)
              : "Mon–Fri 8:00 AM–5:00 PM, Sat 8:00 AM–1:00 PM"}
            , excluding Kenyan public holidays). Changing targets recalculates all open enquiries immediately.
          </p>

          {rulesMsg && (
            <div
              className={`mb-4 px-3.5 py-2.5 rounded-[8px] text-[13px] ${
                rulesMsg.type === "ok"
                  ? "bg-[#E6F4EC] text-[#17613F]"
                  : "bg-[#FDECEA] text-[#C4251D]"
              }`}
            >
              {rulesMsg.text}
            </div>
          )}

          {rulesLoading ? (
            <div className="flex flex-col gap-3">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : (
            <form onSubmit={handleSaveRules} className="flex flex-col gap-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[12px] font-medium mb-1">
                    OnlineSMIS admission number pattern (regex, optional)
                  </label>
                  <Input
                    value={admissionPattern}
                    onChange={(e) => setAdmissionPattern(e.target.value)}
                    placeholder="Leave blank to allow any non-empty number"
                  />
                  <p className="text-[12px] text-[#777777] mt-1">
                    PREMIUM EDUCATIONAL INSTITUTION CRM never invents admission numbers. Leave empty until the school confirms its OnlineSMIS format.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="settings-stalled-days"
                    className="block text-[12px] font-medium mb-1"
                  >
                    Stalled lead threshold (days untouched)
                  </label>
                  <Input
                    id="settings-stalled-days"
                    type="number"
                    min={1}
                    max={90}
                    value={stalledDays}
                    onChange={(e) => setStalledDays(Number(e.target.value))}
                  />
                </div>

                <div>
                  <label
                    htmlFor="settings-warning-threshold"
                    className="block text-[12px] font-medium mb-1"
                  >
                    Response clock warning threshold (% elapsed)
                  </label>
                  <Input
                    id="settings-warning-threshold"
                    type="number"
                    min={10}
                    max={95}
                    value={warningThreshold}
                    onChange={(e) => setWarningThreshold(Number(e.target.value))}
                  />
                  <p className="text-[12px] text-[#777777] mt-1">
                    Default 75% (last quarter of the target) turns the clock amber and warns Head of Admissions in-app.
                  </p>
                </div>
              </div>

              <div>
                <h3 className="text-[14px] font-semibold mb-3">
                  First-response targets (per channel)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {slaTargets.map((sla) => {
                    const isSameDay = sla.targetWorkingMinutes === 0;
                    return (
                      <div
                        key={sla.channel}
                        className="p-3 rounded-[8px] border border-[#E8E8ED] flex flex-col gap-2"
                      >
                        <label
                          htmlFor={`sla-mode-${sla.channel}`}
                          className="block text-[12px] font-medium"
                        >
                          {CHANNEL_LABELS[sla.channel] ?? sla.channel}
                        </label>
                        <Select
                          id={`sla-mode-${sla.channel}`}
                          className="!min-h-[40px] text-[13px]"
                          value={isSameDay ? "same_day" : "minutes"}
                          onChange={(e) => {
                            const nextMode = e.target.value;
                            setSlaTargets((prev) =>
                              prev.map((item) =>
                                item.channel === sla.channel
                                  ? {
                                      ...item,
                                      targetWorkingMinutes:
                                        nextMode === "same_day"
                                          ? 0
                                          : item.targetWorkingMinutes > 0
                                            ? item.targetWorkingMinutes
                                            : 240,
                                    }
                                  : item
                              )
                            );
                          }}
                        >
                          <option value="same_day">Same working day</option>
                          <option value="minutes">Working minutes</option>
                        </Select>
                        {!isSameDay && (
                          <Input
                            aria-label={`${CHANNEL_LABELS[sla.channel] ?? sla.channel} working minutes`}
                            type="number"
                            min={15}
                            max={4800}
                            className="!min-h-[40px]"
                            value={sla.targetWorkingMinutes}
                            onChange={(e) =>
                              setSlaTargets((prev) =>
                                prev.map((item) =>
                                  item.channel === sla.channel
                                    ? {
                                        ...item,
                                        targetWorkingMinutes: Math.max(15, Number(e.target.value) || 15),
                                      }
                                    : item
                                )
                              )
                            }
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="p-4 rounded-[10px] bg-[#F5F5F7] border border-[#E8E8ED]">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="w-5 h-5 text-[#2457C5] shrink-0 mt-0.5" />
                  <div className="flex-1">
                    <div className="text-[14px] font-semibold">
                      Automatic retention cleanup (Kenya DPA 2019)
                    </div>
                    <p className="text-[12px] text-[#777777] mt-0.5 mb-3">
                      Switched off by default until Moi Educational Centre confirms its retention period.
                    </p>
                    <div className="flex flex-wrap items-center gap-4">
                      <label className="inline-flex items-center gap-2 text-[13px] font-medium">
                        <input
                          type="checkbox"
                          checked={retentionEnabled}
                          disabled={!canManageUsers}
                          onChange={(e) => setRetentionEnabled(e.target.checked)}
                          className="w-4 h-4 accent-[#2457C5]"
                        />
                        Enable automatic deletion of unsuccessful enquiries
                      </label>
                      <div className="flex items-center gap-2">
                        <span className="text-[12px] text-[#777777]">After</span>
                        <Input
                          type="number"
                          min={1}
                          max={120}
                          className="!w-[80px] !min-h-[38px]"
                          value={retentionMonths}
                          onChange={(e) => setRetentionMonths(Number(e.target.value))}
                        />
                        <span className="text-[12px] text-[#777777]">months</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <Button type="submit">Save rules and clocks</Button>
              </div>
            </form>
          )}
        </Card>
        <ApplicationFormRulesCard />
        <DocumentRulesCard />
        <ClocksAndTemplatesCards onWorkingHoursSaved={setSavedWorkingHours} />
        </div>
      )}

      {/* TAB 4: AUDIT LOG */}
      {tab === "audit" && canReadAudit && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-[17px] leading-[24px] font-semibold m-0">
                Audit log
              </h2>
              <p className="text-[13px] text-[#777777] mt-0.5">
                Append-only record of sign-ins, family record reads, document views, and changes.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex flex-wrap items-center gap-1 mr-1">
                {[
                  { label: "All", value: "" },
                  { label: "Auth & Logins", value: "auth." },
                  { label: "Users & Roles", value: "user." },
                  { label: "Exports", value: "export" },
                  { label: "HR", value: "hr." },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setAuditQuery(preset.value)}
                    className={`min-h-[34px] px-2.5 rounded-[8px] text-[12px] font-medium border cursor-pointer transition-colors ${
                      auditQuery === preset.value
                        ? "bg-[#2457C5] text-white border-[#2457C5]"
                        : "bg-white text-[#777777] border-[#E8E8ED] hover:border-[#2457C5]/40 hover:text-[#1D1D1F]"
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <div className="relative">
                <Search className="w-4 h-4 text-[#777777] absolute left-3 top-1/2 -translate-y-1/2" />
                <Input
                  value={auditQuery}
                  onChange={(e) => setAuditQuery(e.target.value)}
                  placeholder="Filter by email or action"
                  className="!pl-9 !min-h-[44px] !w-[240px]"
                />
              </div>
              {canExportAudit && (
                <a
                  href={`/api/settings/audit?export=csv${auditQuery ? `&q=${encodeURIComponent(auditQuery)}` : ""}`}
                  className="inline-flex items-center gap-2 min-h-[44px] px-4 rounded-[8px] border border-[#E8E8ED] bg-white text-[14px] font-medium text-[#1D1D1F] no-underline hover:bg-[#F5F5F7]"
                >
                  <Download className="w-4 h-4" />
                  Export CSV
                </a>
              )}
            </div>
          </div>

          {auditLoading ? (
            <div className="flex flex-col gap-2.5">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : auditRows.length === 0 ? (
            <p className="text-[13px] text-[#777777] py-6 text-center">
              No matching audit entries.
            </p>
          ) : (
            <>
              {/* Mobile stacked cards (<640px) */}
              <div className="sm:hidden flex flex-col gap-3">
                {auditRows.map((entry) => (
                  <div
                    key={entry.id}
                    className="p-3.5 rounded-[10px] border border-[#E8E8ED] bg-white flex flex-col gap-1.5 text-[13px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[12px] font-semibold text-[#1D1D1F]">
                        {entry.action}
                      </span>
                      <span className="text-[12px] text-[#777777] whitespace-nowrap">
                        {formatDateTimeNairobi(entry.createdAt)}
                      </span>
                    </div>
                    <div className="text-[13px] text-[#1D1D1F] break-all">
                      {entry.userEmail ?? "System"}
                      {entry.userRole ? ` · ${entry.userRole}` : ""}
                    </div>
                    <div className="text-[12px] text-[#777777]">
                      {entry.entityType}
                      {entry.entityId ? ` · ${entry.entityId.slice(0, 12)}` : ""}
                      {entry.ipAddress ? ` · ${entry.ipAddress}` : ""}
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop table (>=640px) */}
              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-[#E8E8ED] text-[12px] text-[#777777]">
                      <th className="py-2.5 pr-4 font-medium">When (Nairobi)</th>
                      <th className="py-2.5 pr-4 font-medium">User</th>
                      <th className="py-2.5 pr-4 font-medium">Action</th>
                      <th className="py-2.5 pr-4 font-medium">Record</th>
                      <th className="py-2.5 font-medium">IP</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditRows.map((entry) => (
                      <tr
                        key={entry.id}
                        className="border-b border-[#E8E8ED] last:border-b-0 text-[13px]"
                      >
                        <td className="py-2.5 pr-4 whitespace-nowrap text-[#777777]">
                          {formatDateTimeNairobi(entry.createdAt)}
                        </td>
                        <td className="py-2.5 pr-4">
                          <div className="font-medium text-[#1D1D1F]">
                            {entry.userEmail ?? "System"}
                          </div>
                          {entry.userRole && (
                            <div className="text-[12px] text-[#777777]">
                              {entry.userRole}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 pr-4 font-mono text-[12px]">
                          {entry.action}
                        </td>
                        <td className="py-2.5 pr-4 text-[#777777]">
                          {entry.entityType}
                          {entry.entityId ? ` · ${entry.entityId.slice(0, 12)}` : ""}
                        </td>
                        <td className="py-2.5 text-[12px] text-[#777777]">
                          {entry.ipAddress ?? "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Card>
      )}
    </div>
  );
}
