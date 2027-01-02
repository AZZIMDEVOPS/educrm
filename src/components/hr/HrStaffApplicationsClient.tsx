"use client";

import React, { useMemo, useState } from "react";
import {
  Briefcase,
  Download,
  FileText,
  Lock,
  Plus,
  Search,
  Upload,
  X,
} from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  FieldLabel,
  Input,
  MetricCard,
  NotificationBanner,
  PageHeader,
  Select,
  StatusPill,
} from "@/components/ui/primitives";
import { formatDateTimeNairobi } from "@/lib/format";
import {
  HR_APPLICATION_STATUSES,
  HR_DOC_TYPE_LABELS,
  HR_DOC_TYPES,
  type HrApplicationStatus,
  type HrDocType,
  type HrStaffApplicationView,
} from "@/lib/leads-constants";

interface StaffAppsPayload {
  applications: HrStaffApplicationView[];
  canEdit: boolean;
  staff: Array<{ id: string; name: string; role: string }>;
  departments: string[];
}

function statusTone(st: HrApplicationStatus) {
  if (st === "Selected" || st === "Shortlisted") return "done" as const;
  if (st === "Unsuccessful" || st === "Withdrawn") return "overdue" as const;
  if (st === "Interview Stage" || st === "Under Review") return "due_soon" as const;
  return "purple" as const;
}

export function HrStaffApplicationsClient({
  initialData,
}: {
  initialData: StaffAppsPayload;
}) {
  const [data, setData] = useState<StaffAppsPayload>(initialData);
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [deptFilter, setDeptFilter] = useState("all");
  const [assignedFilter, setAssignedFilter] = useState("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add Application Modal
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newPosition, setNewPosition] = useState("");
  const [newDept, setNewDept] = useState("Academic");
  const [newQual, setNewQual] = useState("");
  const [newExp, setNewExp] = useState("");
  const [newTsc, setNewTsc] = useState("");
  const [newSummary, setNewSummary] = useState("");

  // Selected Application Drawer/Modal
  const [activeId, setActiveId] = useState<string | null>(null);
  const active = useMemo(
    () => data.applications.find((a) => a.id === activeId) ?? null,
    [data.applications, activeId]
  );

  const [editStatus, setEditStatus] = useState<HrApplicationStatus>("New Application");
  const [editAssigned, setEditAssigned] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [uploadDocType, setUploadDocType] = useState<HrDocType>("cv");
  const [uploadFile, setUploadFile] = useState<File | null>(null);

  function openApplication(app: HrStaffApplicationView) {
    setActiveId(app.id);
    setEditStatus(app.status);
    setEditAssigned(app.assignedTo ?? "");
    setEditNotes(app.internalNotes);
    setUploadFile(null);
    setError(null);
  }

  async function refresh() {
    const res = await fetch("/api/hr/staff-applications", { cache: "no-store" });
    if (res.ok) setData(await res.json());
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/hr/staff-applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: newName,
          email: newEmail || null,
          phone: newPhone || null,
          jobPosition: newPosition,
          department: newDept,
          highestQualification: newQual,
          yearsExperience: newExp,
          tscNumber: newTsc || null,
          summary: newSummary,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not add staff application.");
        return;
      }
      setData({
        applications: json.applications,
        canEdit: json.canEdit,
        staff: json.staff,
        departments: json.departments,
      });
      setAddOpen(false);
      setNewName("");
      setNewEmail("");
      setNewPhone("");
      setNewPosition("");
      setNewQual("");
      setNewExp("");
      setNewTsc("");
      setNewSummary("");
      setNotice("Staff application added.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveActive() {
    if (!active) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/hr/staff-applications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: active.id,
          status: editStatus,
          assignedTo: editAssigned || null,
          internalNotes: editNotes,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not update application.");
        return;
      }
      await refresh();
      setNotice(`Application ${active.applicationCode} updated to "${editStatus}".`);
    } finally {
      setBusy(false);
    }
  }

  async function handleUploadDoc(e: React.FormEvent) {
    e.preventDefault();
    if (!active || !uploadFile) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const fd = new FormData();
      fd.set("candidateId", active.candidateId);
      fd.set("jobApplicationId", active.id);
      fd.set("docType", uploadDocType);
      fd.set("file", uploadFile);
      const res = await fetch("/api/hr/documents", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not upload document.");
        return;
      }
      setUploadFile(null);
      await refresh();
      setNotice(`Encrypted document "${json.document?.originalFilename ?? ""}" stored securely.`);
    } finally {
      setBusy(false);
    }
  }

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    return data.applications.filter((a) => {
      if (statusFilter !== "all" && a.status !== statusFilter) return false;
      if (deptFilter !== "all" && a.department !== deptFilter) return false;
      if (assignedFilter !== "all") {
        if (assignedFilter === "unassigned" && a.assignedTo) return false;
        if (assignedFilter !== "unassigned" && a.assignedTo !== assignedFilter) return false;
      }
      if (query) {
        const hay = [
          a.applicationCode,
          a.candidateCode,
          a.fullName,
          a.email ?? "",
          a.phone ?? "",
          a.jobPosition,
          a.department,
          a.highestQualification,
          a.yearsExperience,
          a.tscNumber ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [data.applications, q, statusFilter, deptFilter, assignedFilter]);

  const counts = useMemo(
    () => ({
      total: data.applications.length,
      newApps: data.applications.filter((a) => a.status === "New Application").length,
      shortlisted: data.applications.filter(
        (a) => a.status === "Shortlisted" || a.status === "Interview Stage"
      ).length,
      selected: data.applications.filter((a) => a.status === "Selected").length,
    }),
    [data.applications]
  );

  return (
    <div className="flex flex-col gap-6 max-w-[1300px] mx-auto">
      <PageHeader
        eyebrow="Human Resources · Confidential Recruitment Records"
        title="Staff Applications"
        subtitle="Review website and direct staff job applications, qualifications, experience, encrypted CVs, internal notes and recruitment stages."
        actions={
          data.canEdit ? (
            <Button type="button" size="sm" onClick={() => setAddOpen(true)}>
              <Plus className="w-4 h-4" />
              Add Staff Application
            </Button>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--mec-purple-tint)] px-3 py-1 text-[12px] font-medium text-[#2457C5]">
              <Lock className="w-3.5 h-3.5" />
              Admin Oversight View
            </span>
          )
        }
      />

      {error && (
        <NotificationBanner tone="error" onDismiss={() => setError(null)}>
          {error}
        </NotificationBanner>
      )}
      {notice && (
        <NotificationBanner tone="success" onDismiss={() => setNotice(null)}>
          {notice}
        </NotificationBanner>
      )}

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          label="Total Applications"
          value={String(counts.total)}
          caption="All staff vacancy records"
          icon={<Briefcase className="w-4 h-4" />}
          accent="purple"
        />
        <MetricCard
          label="New Applications"
          value={String(counts.newApps)}
          caption="Awaiting HR screening"
          icon={<FileText className="w-4 h-4" />}
          accent="blue"
        />
        <MetricCard
          label="Shortlisted & Interview"
          value={String(counts.shortlisted)}
          caption="Active evaluation stages"
          icon={<Briefcase className="w-4 h-4" />}
          accent="purple"
        />
        <MetricCard
          label="Selected"
          value={String(counts.selected)}
          caption="Approved for hire"
          icon={<Briefcase className="w-4 h-4" />}
          accent="green"
        />
      </div>

      {/* Filters */}
      <Card className="!p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[230px]">
          <Search
            className="w-4 h-4 text-[var(--mec-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search candidate, position, qualification, TSC #, email or phone..."
            className="w-full min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] pl-9 pr-3 text-[13px] text-[var(--mec-ink)]"
          />
        </div>

        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px] font-medium text-[var(--mec-ink)]"
        >
          <option value="all">All statuses</option>
          {HR_APPLICATION_STATUSES.map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by department"
          value={deptFilter}
          onChange={(e) => setDeptFilter(e.target.value)}
          className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px] font-medium text-[var(--mec-ink)]"
        >
          <option value="all">All departments</option>
          {data.departments.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by assigned HR staff"
          value={assignedFilter}
          onChange={(e) => setAssignedFilter(e.target.value)}
          className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px] font-medium text-[var(--mec-ink)]"
        >
          <option value="all">All assigned staff</option>
          <option value="unassigned">Unassigned</option>
          {data.staff.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </Card>

      {/* Applications Table */}
      <Card>
        <CardHeader
          title={`Staff Applications (${filtered.length})`}
          subtitle="Restricted to authorised HR staff and administrators. All uploaded CVs are encrypted at rest."
        />
        {filtered.length === 0 ? (
          <EmptyState
            icon={<Briefcase className="w-5 h-5" />}
            title="No staff applications found"
            description="Career applications submitted via the MEC website appear here automatically."
            className="border-0 bg-transparent py-10"
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12.5px]">
              <thead>
                <tr className="border-b border-[var(--mec-line)] text-[11px] uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                  <th className="text-left font-semibold py-2.5 pr-3">Ref &amp; Applied</th>
                  <th className="text-left font-semibold py-2.5 px-3">Candidate Profile</th>
                  <th className="text-left font-semibold py-2.5 px-3">Job Position</th>
                  <th className="text-left font-semibold py-2.5 px-3">Qualifications &amp; Exp</th>
                  <th className="text-left font-semibold py-2.5 px-3">CVs / Docs</th>
                  <th className="text-left font-semibold py-2.5 px-3">Status</th>
                  <th className="text-left font-semibold py-2.5 px-3">Assigned</th>
                  <th className="text-right font-semibold py-2.5 pl-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--mec-line)]">
                {filtered.map((app) => (
                  <tr
                    key={app.id}
                    className="hover:bg-[var(--mec-surface-subtle)] transition-colors"
                  >
                    <td className="py-3 pr-3 whitespace-nowrap">
                      <div className="font-semibold text-[#2457C5]">{app.applicationCode}</div>
                      <div className="text-[11px] text-[var(--mec-muted)]">
                        {formatDateTimeNairobi(app.appliedAt)}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-semibold text-[var(--mec-ink)]">{app.fullName}</div>
                      <div className="text-[11.5px] text-[var(--mec-muted)]">
                        {app.email || "No email"} {app.phone ? `· ${app.phone}` : ""}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-medium text-[var(--mec-ink)]">{app.jobPosition}</div>
                      <div className="text-[11.5px] text-[var(--mec-muted)]">{app.department}</div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="text-[var(--mec-ink)]">
                        {app.highestQualification || "—"}
                      </div>
                      <div className="text-[11.5px] text-[var(--mec-muted)]">
                        {app.yearsExperience || "Exp TBC"}
                        {app.tscNumber ? ` · TSC: ${app.tscNumber}` : ""}
                      </div>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--mec-blue-tint)] px-2.5 py-0.5 text-[11px] font-semibold text-[#2457C5]">
                        <FileText className="w-3 h-3" />
                        {app.documents.length} file{app.documents.length === 1 ? "" : "s"}
                      </span>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <StatusPill tone={statusTone(app.status)} label={app.status} />
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap text-[var(--mec-muted)]">
                      {app.assignedToName || "Unassigned"}
                    </td>
                    <td className="py-3 pl-3 text-right whitespace-nowrap">
                      <Button
                        type="button"
                        size="sm"
                        variant="primary"
                        onClick={() => openApplication(app)}
                      >
                        Review Profile
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Add Staff Application Modal */}
      {addOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4"
        >
          <div className="w-full max-w-[600px] rounded-[20px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="m-0 text-[18px] font-semibold text-[var(--mec-ink)]">
                Add Staff Application
              </h2>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="w-8 h-8 rounded-[8px] border border-[var(--mec-line)] bg-[var(--mec-surface)] flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreate} className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <FieldLabel htmlFor="sa-name" required>Full Name</FieldLabel>
                <Input id="sa-name" required value={newName} onChange={(e) => setNewName(e.target.value)} />
              </div>
              <div>
                <FieldLabel htmlFor="sa-pos" required>Job Position</FieldLabel>
                <Input id="sa-pos" required value={newPosition} onChange={(e) => setNewPosition(e.target.value)} placeholder="e.g. Cambridge Year 4 Teacher" />
              </div>
              <div>
                <FieldLabel htmlFor="sa-email">Email</FieldLabel>
                <Input id="sa-email" type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} />
              </div>
              <div>
                <FieldLabel htmlFor="sa-phone">Phone</FieldLabel>
                <Input id="sa-phone" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} />
              </div>
              <div>
                <FieldLabel htmlFor="sa-dept">Department</FieldLabel>
                <Input id="sa-dept" value={newDept} onChange={(e) => setNewDept(e.target.value)} />
              </div>
              <div>
                <FieldLabel htmlFor="sa-qual">Highest Qualification</FieldLabel>
                <Input id="sa-qual" value={newQual} onChange={(e) => setNewQual(e.target.value)} placeholder="e.g. B.Ed Science" />
              </div>
              <div>
                <FieldLabel htmlFor="sa-exp">Experience</FieldLabel>
                <Input id="sa-exp" value={newExp} onChange={(e) => setNewExp(e.target.value)} placeholder="e.g. 5+ years" />
              </div>
              <div>
                <FieldLabel htmlFor="sa-tsc">TSC Number (if teacher)</FieldLabel>
                <Input id="sa-tsc" value={newTsc} onChange={(e) => setNewTsc(e.target.value)} />
              </div>
              <div className="sm:col-span-2">
                <FieldLabel htmlFor="sa-sum">Cover Summary</FieldLabel>
                <textarea
                  id="sa-sum"
                  rows={2}
                  value={newSummary}
                  onChange={(e) => setNewSummary(e.target.value)}
                  className="w-full rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] p-2.5 text-[13px]"
                />
              </div>
              <div className="sm:col-span-2 flex justify-end gap-2 pt-3 border-t border-[var(--mec-line)]">
                <Button type="button" variant="secondary" onClick={() => setAddOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" loading={busy}>
                  Save Application
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Candidate Profile & Documents Modal */}
      {active && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4"
        >
          <div className="w-full max-w-[740px] rounded-[20px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-6 shadow-2xl max-h-[92vh] overflow-y-auto flex flex-col gap-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  <span className="text-[12px] font-semibold text-[#2457C5]">
                    {active.applicationCode}
                  </span>
                  <span className="text-[11.5px] text-[var(--mec-muted)]">
                    Profile: {active.candidateCode}
                  </span>
                  <StatusPill tone={statusTone(active.status)} label={active.status} />
                </div>
                <h2 className="m-0 text-[20px] font-semibold text-[var(--mec-ink)]">
                  {active.fullName}
                </h2>
                <p className="m-0 text-[13px] text-[var(--mec-muted)]">
                  {active.jobPosition} · {active.department} · Source: {active.source}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveId(null)}
                className="w-8 h-8 rounded-[8px] border border-[var(--mec-line)] bg-[var(--mec-surface)] flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-[12px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] p-4 text-[13px]">
              <div>
                <div className="text-[11px] uppercase text-[var(--mec-muted)]">Email</div>
                <div className="font-medium text-[var(--mec-ink)]">{active.email || "—"}</div>
              </div>
              <div>
                <div className="text-[11px] uppercase text-[var(--mec-muted)]">Phone</div>
                <div className="font-medium text-[var(--mec-ink)]">{active.phone || "—"}</div>
              </div>
              <div>
                <div className="text-[11px] uppercase text-[var(--mec-muted)]">Qualifications</div>
                <div className="font-medium text-[var(--mec-ink)]">
                  {active.highestQualification || "—"}
                </div>
              </div>
              <div>
                <div className="text-[11px] uppercase text-[var(--mec-muted)]">
                  Experience &amp; TSC
                </div>
                <div className="font-medium text-[var(--mec-ink)]">
                  {active.yearsExperience || "—"}
                  {active.tscNumber ? ` · TSC ${active.tscNumber}` : ""}
                </div>
              </div>
            </div>

            {active.summary && (
              <div className="rounded-[12px] border border-[var(--mec-line)] bg-[var(--mec-page)] p-3.5 text-[13px]">
                <div className="text-[11px] uppercase font-semibold text-[var(--mec-muted)] mb-1">
                  Candidate Cover Summary
                </div>
                <p className="m-0 whitespace-pre-wrap text-[var(--mec-ink)]">{active.summary}</p>
              </div>
            )}

            {/* Recruitment Stage, Staff Assignment & Notes */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <FieldLabel htmlFor="app-status">Recruitment Status</FieldLabel>
                <Select
                  id="app-status"
                  disabled={!data.canEdit}
                  value={editStatus}
                  onChange={(e) => setEditStatus(e.target.value as HrApplicationStatus)}
                >
                  {HR_APPLICATION_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <FieldLabel htmlFor="app-assign">Assigned Staff Member</FieldLabel>
                <Select
                  id="app-assign"
                  disabled={!data.canEdit}
                  value={editAssigned}
                  onChange={(e) => setEditAssigned(e.target.value)}
                >
                  <option value="">Unassigned</option>
                  {data.staff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="sm:col-span-2">
                <FieldLabel htmlFor="app-notes">Internal HR Notes</FieldLabel>
                <textarea
                  id="app-notes"
                  rows={3}
                  disabled={!data.canEdit}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="Shortlisting rationale, interview panel notes, reference checks..."
                  className="w-full rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] p-2.5 text-[13px]"
                />
              </div>
              {data.canEdit && (
                <div className="sm:col-span-2 flex justify-end">
                  <Button type="button" size="sm" loading={busy} onClick={() => void handleSaveActive()}>
                    Save Status &amp; Notes
                  </Button>
                </div>
              )}
            </div>

            {/* Confidential Encrypted Documents (CVs & Supporting Docs) */}
            <div className="rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-page)] p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <div className="text-[13px] font-semibold text-[var(--mec-ink)]">
                  Confidential CVs &amp; Supporting Documents ({active.documents.length})
                </div>
                <span className="text-[11px] text-[var(--mec-muted)]">AES-256-GCM Encrypted</span>
              </div>

              {active.documents.length === 0 ? (
                <div className="text-[12.5px] text-[var(--mec-muted)]">
                  No CV or supporting documents attached yet.
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {active.documents.map((doc) => (
                    <div
                      key={doc.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--mec-line)] bg-[var(--mec-surface)] px-3 py-2 text-[12.5px]"
                    >
                      <div>
                        <strong className="text-[var(--mec-ink)]">{doc.originalFilename}</strong>
                        <span className="ml-2 text-[11px] text-[#2457C5] font-medium">
                          {HR_DOC_TYPE_LABELS[doc.docType]}
                        </span>
                        <span className="ml-2 text-[11px] text-[var(--mec-muted)]">
                          ({Math.max(1, Math.round(doc.sizeBytes / 1024))} KB)
                        </span>
                      </div>
                      <a
                        href={`/api/hr/documents/${doc.id}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[8px] bg-[#2457C5] text-white text-[11.5px] font-medium no-underline"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download
                      </a>
                    </div>
                  ))}
                </div>
              )}

              {data.canEdit && (
                <form
                  onSubmit={handleUploadDoc}
                  className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--mec-line)]"
                >
                  <select
                    aria-label="Document type"
                    value={uploadDocType}
                    onChange={(e) => setUploadDocType(e.target.value as HrDocType)}
                    className="min-h-[36px] rounded-[8px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-2.5 text-[12px]"
                  >
                    {HR_DOC_TYPES.map((dt) => (
                      <option key={dt} value={dt}>
                        {HR_DOC_TYPE_LABELS[dt]}
                      </option>
                    ))}
                  </select>
                  <input
                    type="file"
                    accept=".pdf,.doc,.docx,.jpg,.jpeg,.png"
                    onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
                    className="text-[12px] flex-1 min-w-[180px]"
                  />
                  <Button type="submit" size="sm" variant="blue" disabled={!uploadFile} loading={busy}>
                    <Upload className="w-3.5 h-3.5" />
                    Upload Document
                  </Button>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
