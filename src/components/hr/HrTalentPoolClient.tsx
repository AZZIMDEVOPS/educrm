"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  Briefcase,
  Download,
  FileText,
  Link2,
  Lock,
  Plus,
  Search,
  Upload,
  UserSearch,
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
  HR_DOC_TYPE_LABELS,
  HR_DOC_TYPES,
  type HrDocType,
  type HrTalentPoolView,
} from "@/lib/leads-constants";

interface TalentPoolPayload {
  candidates: HrTalentPoolView[];
  canEdit: boolean;
  staff: Array<{ id: string; name: string; role: string }>;
  qualifications: string[];
  specialisations: string[];
  experiences: string[];
}

export function HrTalentPoolClient({
  initialData,
}: {
  initialData: TalentPoolPayload;
}) {
  const [data, setData] = useState<TalentPoolPayload>(initialData);
  const [q, setQ] = useState("");
  const [qualFilter, setQualFilter] = useState("all");
  const [specFilter, setSpecFilter] = useState("all");
  const [expFilter, setExpFilter] = useState("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add Candidate Modal
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newQual, setNewQual] = useState("");
  const [newSpec, setNewSpec] = useState("");
  const [newExp, setNewExp] = useState("");
  const [newTsc, setNewTsc] = useState("");
  const [newSummary, setNewSummary] = useState("");

  // Active Candidate Modal
  const [activeId, setActiveId] = useState<string | null>(null);
  const active = useMemo(
    () => data.candidates.find((c) => c.id === activeId) ?? null,
    [data.candidates, activeId]
  );

  const [editQual, setEditQual] = useState("");
  const [editSpec, setEditSpec] = useState("");
  const [editExp, setEditExp] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editAssigned, setEditAssigned] = useState("");

  // Link to Job Application (no duplicate candidate!)
  const [linkPosition, setLinkPosition] = useState("");
  const [linkDept, setLinkDept] = useState("Academic");
  const [linkNotes, setLinkNotes] = useState("");

  // Upload CV
  const [uploadDocType, setUploadDocType] = useState<HrDocType>("cv");
  const [uploadFile, setUploadFile] = useState<File | null>(null);

  function openCandidate(cand: HrTalentPoolView) {
    setActiveId(cand.id);
    setEditQual(cand.highestQualification);
    setEditSpec(cand.specialisation);
    setEditExp(cand.yearsExperience);
    setEditNotes(cand.internalNotes);
    setEditAssigned(cand.assignedTo ?? "");
    setLinkPosition("");
    setLinkDept(cand.departmentInterest || "Academic");
    setLinkNotes("");
    setUploadFile(null);
    setError(null);
  }

  async function refresh() {
    const res = await fetch("/api/hr/talent-pool", { cache: "no-store" });
    if (res.ok) setData(await res.json());
  }

  async function handleAddCandidate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/hr/talent-pool", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: newName,
          email: newEmail || null,
          phone: newPhone || null,
          highestQualification: newQual,
          specialisation: newSpec,
          departmentInterest: newSpec,
          yearsExperience: newExp,
          tscNumber: newTsc || null,
          summary: newSummary,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not add candidate to Talent Pool.");
        return;
      }
      setData({
        candidates: json.candidates,
        canEdit: json.canEdit,
        staff: json.staff,
        qualifications: json.qualifications,
        specialisations: json.specialisations,
        experiences: json.experiences,
      });
      setAddOpen(false);
      setNewName("");
      setNewEmail("");
      setNewPhone("");
      setNewQual("");
      setNewSpec("");
      setNewExp("");
      setNewTsc("");
      setNewSummary("");
      setNotice("Candidate profile saved in Talent Pool.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveCandidate() {
    if (!active) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/hr/talent-pool", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: active.id,
          highestQualification: editQual,
          specialisation: editSpec,
          yearsExperience: editExp,
          internalNotes: editNotes,
          assignedTo: editAssigned || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not save candidate changes.");
        return;
      }
      await refresh();
      setNotice(`Saved updates to ${active.fullName}.`);
    } finally {
      setBusy(false);
    }
  }

  async function handleLinkToJob(e: React.FormEvent) {
    e.preventDefault();
    if (!active) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/hr/talent-pool/${active.id}/link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobPosition: linkPosition,
          department: linkDept,
          internalNotes: linkNotes || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not link candidate to job application.");
        return;
      }
      setLinkPosition("");
      setLinkNotes("");
      await refresh();
      setNotice(
        `Linked ${active.fullName} to "${linkPosition}" (${json.applicationCode}) without duplicating their profile.`
      );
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
      fd.set("candidateId", active.id);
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
      setNotice(`Encrypted CV/document "${json.document?.originalFilename ?? ""}" attached.`);
    } finally {
      setBusy(false);
    }
  }

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    return data.candidates.filter((c) => {
      if (qualFilter !== "all" && c.highestQualification !== qualFilter) return false;
      if (specFilter !== "all" && c.specialisation !== specFilter) return false;
      if (expFilter !== "all" && c.yearsExperience !== expFilter) return false;
      if (query) {
        const hay = [
          c.candidateCode,
          c.fullName,
          c.email ?? "",
          c.phone ?? "",
          c.highestQualification,
          c.specialisation,
          c.departmentInterest,
          c.yearsExperience,
          c.tscNumber ?? "",
          c.summary,
          c.internalNotes,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [data.candidates, q, qualFilter, specFilter, expFilter]);

  const linkedCount = useMemo(
    () => data.candidates.filter((c) => c.linkedApplications.length > 0).length,
    [data.candidates]
  );

  return (
    <div className="flex flex-col gap-6 max-w-[1300px] mx-auto">
      <PageHeader
        eyebrow="Human Resources · Searchable Candidate Database"
        title="Talent Pool"
        subtitle="Prospective candidates who submitted their details via the MEC website Talent Pool. Filter by qualifications, specialisation & experience, review CVs, and link to vacancies without duplicating profiles."
        actions={
          data.canEdit ? (
            <Button type="button" size="sm" onClick={() => setAddOpen(true)}>
              <Plus className="w-4 h-4" />
              Add Talent Pool Profile
            </Button>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--mec-purple-tint)] px-3 py-1 text-[12px] font-medium text-[#7720E9]">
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
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <MetricCard
          label="Talent Pool Candidates"
          value={String(data.candidates.length)}
          caption="Searchable prospective talent"
          icon={<UserSearch className="w-4 h-4" />}
          accent="purple"
        />
        <MetricCard
          label="Linked to Vacancies"
          value={String(linkedCount)}
          caption="Matched without duplicate profiles"
          icon={<Link2 className="w-4 h-4" />}
          accent="blue"
        />
        <MetricCard
          label="With Encrypted CVs"
          value={String(data.candidates.filter((c) => c.documents.length > 0).length)}
          caption="Ready for immediate review"
          icon={<FileText className="w-4 h-4" />}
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
            placeholder="Search by name, qualification, specialisation, TSC #, summary or notes..."
            className="w-full min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] pl-9 pr-3 text-[13px] text-[var(--mec-ink)]"
          />
        </div>

        <select
          aria-label="Filter by qualification"
          value={qualFilter}
          onChange={(e) => setQualFilter(e.target.value)}
          className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px] font-medium text-[var(--mec-ink)]"
        >
          <option value="all">All qualifications</option>
          {data.qualifications.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by specialisation"
          value={specFilter}
          onChange={(e) => setSpecFilter(e.target.value)}
          className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px] font-medium text-[var(--mec-ink)]"
        >
          <option value="all">All specialisations</option>
          {data.specialisations.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by experience"
          value={expFilter}
          onChange={(e) => setExpFilter(e.target.value)}
          className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px] font-medium text-[var(--mec-ink)]"
        >
          <option value="all">All experience levels</option>
          {data.experiences.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
      </Card>

      {/* Talent Pool Table */}
      <Card>
        <CardHeader
          title={`Talent Pool Candidates (${filtered.length})`}
          subtitle="Open any candidate to inspect their CV, add HR notes, or link them directly to a specific job opening."
        />
        {filtered.length === 0 ? (
          <EmptyState
            icon={<UserSearch className="w-5 h-5" />}
            title="No Talent Pool candidates match your filters"
            description="Talent Pool submissions from moieducentre.ac.ke/about-MEC/vacancies sync here automatically."
            className="border-0 bg-transparent py-10"
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12.5px]">
              <thead>
                <tr className="border-b border-[var(--mec-line)] text-[11px] uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                  <th className="text-left font-semibold py-2.5 pr-3">Candidate ID &amp; Date</th>
                  <th className="text-left font-semibold py-2.5 px-3">Candidate</th>
                  <th className="text-left font-semibold py-2.5 px-3">Qualification</th>
                  <th className="text-left font-semibold py-2.5 px-3">Specialisation</th>
                  <th className="text-left font-semibold py-2.5 px-3">Experience</th>
                  <th className="text-left font-semibold py-2.5 px-3">CVs &amp; Linked Jobs</th>
                  <th className="text-right font-semibold py-2.5 pl-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--mec-line)]">
                {filtered.map((c) => (
                  <tr
                    key={c.id}
                    className="hover:bg-[var(--mec-surface-subtle)] transition-colors"
                  >
                    <td className="py-3 pr-3 whitespace-nowrap">
                      <div className="font-semibold text-[#7720E9]">{c.candidateCode}</div>
                      <div className="text-[11px] text-[var(--mec-muted)]">
                        {formatDateTimeNairobi(c.createdAt)}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-semibold text-[var(--mec-ink)]">{c.fullName}</div>
                      <div className="text-[11.5px] text-[var(--mec-muted)]">
                        {c.email || "No email"} {c.phone ? `· ${c.phone}` : ""}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-[var(--mec-ink)]">
                      {c.highestQualification || "—"}
                    </td>
                    <td className="py-3 px-3">
                      <span className="inline-flex items-center rounded-full bg-[var(--mec-purple-tint)] px-2.5 py-0.5 text-[11px] font-medium text-[#7720E9]">
                        {c.specialisation || "General"}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-[var(--mec-muted)] whitespace-nowrap">
                      {c.yearsExperience || "—"}
                      {c.tscNumber ? ` · TSC ${c.tscNumber}` : ""}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--mec-blue-tint)] px-2 py-0.5 text-[11px] font-semibold text-[#2457C5]">
                          <FileText className="w-3 h-3" />
                          {c.documents.length}
                        </span>
                        <span className="text-[11.5px] text-[var(--mec-muted)]">
                          {c.linkedApplications.length} job{c.linkedApplications.length === 1 ? "" : "s"}
                        </span>
                      </div>
                    </td>
                    <td className="py-3 pl-3 text-right whitespace-nowrap">
                      <Button
                        type="button"
                        size="sm"
                        variant="primary"
                        onClick={() => openCandidate(c)}
                      >
                        View &amp; Link
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Add Talent Pool Candidate Modal */}
      {addOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4"
        >
          <div className="w-full max-w-[580px] rounded-[20px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="m-0 text-[18px] font-semibold text-[var(--mec-ink)]">
                Add Talent Pool Profile
              </h2>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="w-8 h-8 rounded-[8px] border border-[var(--mec-line)] bg-[var(--mec-surface)] flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleAddCandidate} className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <FieldLabel htmlFor="tp-name" required>Full Name</FieldLabel>
                <Input id="tp-name" required value={newName} onChange={(e) => setNewName(e.target.value)} />
              </div>
              <div>
                <FieldLabel htmlFor="tp-email">Email</FieldLabel>
                <Input id="tp-email" type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} />
              </div>
              <div>
                <FieldLabel htmlFor="tp-phone">Phone</FieldLabel>
                <Input id="tp-phone" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} />
              </div>
              <div>
                <FieldLabel htmlFor="tp-qual">Highest Qualification</FieldLabel>
                <Input id="tp-qual" value={newQual} onChange={(e) => setNewQual(e.target.value)} placeholder="e.g. M.Ed / B.Ed" />
              </div>
              <div>
                <FieldLabel htmlFor="tp-spec">Specialisation / Department</FieldLabel>
                <Input id="tp-spec" value={newSpec} onChange={(e) => setNewSpec(e.target.value)} placeholder="e.g. STEM Mathematics, ICT" />
              </div>
              <div>
                <FieldLabel htmlFor="tp-exp">Years of Experience</FieldLabel>
                <Input id="tp-exp" value={newExp} onChange={(e) => setNewExp(e.target.value)} placeholder="e.g. 6 years" />
              </div>
              <div>
                <FieldLabel htmlFor="tp-tsc">TSC Number</FieldLabel>
                <Input id="tp-tsc" value={newTsc} onChange={(e) => setNewTsc(e.target.value)} />
              </div>
              <div className="sm:col-span-2">
                <FieldLabel htmlFor="tp-sum">Professional Summary</FieldLabel>
                <textarea
                  id="tp-sum"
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
                  Save Profile
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Candidate Profile, CV & Link-to-Job Modal */}
      {active && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4"
        >
          <div className="w-full max-w-[760px] rounded-[20px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-6 shadow-2xl max-h-[92vh] overflow-y-auto flex flex-col gap-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="text-[12px] font-semibold text-[#7720E9]">
                  {active.candidateCode} · Talent Pool
                </span>
                <h2 className="m-0 text-[20px] font-semibold text-[var(--mec-ink)]">
                  {active.fullName}
                </h2>
                <p className="m-0 text-[12.5px] text-[var(--mec-muted)]">
                  {active.email || "No email"} {active.phone ? `· ${active.phone}` : ""} · Source:{" "}
                  {active.source}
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

            {active.summary && (
              <div className="rounded-[12px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] p-3.5 text-[13px]">
                <div className="text-[11px] uppercase font-semibold text-[var(--mec-muted)] mb-1">
                  Professional Summary
                </div>
                <p className="m-0 whitespace-pre-wrap text-[var(--mec-ink)]">{active.summary}</p>
              </div>
            )}

            {/* Editable Profile & Notes */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <FieldLabel htmlFor="etp-qual">Qualification</FieldLabel>
                <Input
                  id="etp-qual"
                  disabled={!data.canEdit}
                  value={editQual}
                  onChange={(e) => setEditQual(e.target.value)}
                />
              </div>
              <div>
                <FieldLabel htmlFor="etp-spec">Specialisation</FieldLabel>
                <Input
                  id="etp-spec"
                  disabled={!data.canEdit}
                  value={editSpec}
                  onChange={(e) => setEditSpec(e.target.value)}
                />
              </div>
              <div>
                <FieldLabel htmlFor="etp-exp">Experience</FieldLabel>
                <Input
                  id="etp-exp"
                  disabled={!data.canEdit}
                  value={editExp}
                  onChange={(e) => setEditExp(e.target.value)}
                />
              </div>
              <div className="sm:col-span-2">
                <FieldLabel htmlFor="etp-notes">Internal HR Notes</FieldLabel>
                <textarea
                  id="etp-notes"
                  rows={2}
                  disabled={!data.canEdit}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className="w-full rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] p-2.5 text-[13px]"
                />
              </div>
              <div>
                <FieldLabel htmlFor="etp-assign">Assigned HR Staff</FieldLabel>
                <Select
                  id="etp-assign"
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
                {data.canEdit && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    loading={busy}
                    className="mt-2 w-full"
                    onClick={() => void handleSaveCandidate()}
                  >
                    Save Profile
                  </Button>
                )}
              </div>
            </div>

            {/* Link Existing Candidate to a Specific Job Application (Zero Duplicate Profile) */}
            <div className="rounded-[14px] border border-[#D8C2FA] bg-[var(--mec-purple-tint)]/40 p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[#7720E9]">
                  <Link2 className="w-4 h-4" />
                  Linked Job Applications ({active.linkedApplications.length})
                </div>
                <Link
                  href="/hr/staff-applications"
                  className="text-[12px] font-medium text-[#2457C5] no-underline"
                >
                  Open Staff Applications →
                </Link>
              </div>

              {active.linkedApplications.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  {active.linkedApplications.map((la) => (
                    <div
                      key={la.id}
                      className="flex items-center justify-between rounded-[10px] border border-[var(--mec-line)] bg-[var(--mec-surface)] px-3 py-2 text-[12.5px]"
                    >
                      <div>
                        <strong className="text-[var(--mec-ink)]">{la.jobPosition}</strong>
                        <span className="ml-2 text-[11px] text-[var(--mec-muted)]">
                          {la.applicationCode} · {la.department}
                        </span>
                      </div>
                      <StatusPill tone="purple" label={la.status} />
                    </div>
                  ))}
                </div>
              )}

              {data.canEdit && (
                <form
                  onSubmit={handleLinkToJob}
                  className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-[var(--mec-line)]"
                >
                  <Input
                    required
                    value={linkPosition}
                    onChange={(e) => setLinkPosition(e.target.value)}
                    placeholder="Target job position (e.g. Grade 7 Math Teacher)"
                  />
                  <Input
                    value={linkDept}
                    onChange={(e) => setLinkDept(e.target.value)}
                    placeholder="Department"
                  />
                  <Button type="submit" size="sm" variant="primary" loading={busy}>
                    <Briefcase className="w-3.5 h-3.5" />
                    Link to Vacancy
                  </Button>
                </form>
              )}
            </div>

            {/* Encrypted CV & Documents */}
            <div className="rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-page)] p-4 flex flex-col gap-3">
              <div className="text-[13px] font-semibold text-[var(--mec-ink)]">
                Candidate CVs &amp; Certificates ({active.documents.length})
              </div>
              {active.documents.length === 0 ? (
                <div className="text-[12.5px] text-[var(--mec-muted)]">No files uploaded yet.</div>
              ) : (
                <div className="flex flex-col gap-2">
                  {active.documents.map((doc) => (
                    <div
                      key={doc.id}
                      className="flex items-center justify-between rounded-[10px] border border-[var(--mec-line)] bg-[var(--mec-surface)] px-3 py-2 text-[12.5px]"
                    >
                      <div>
                        <strong className="text-[var(--mec-ink)]">{doc.originalFilename}</strong>
                        <span className="ml-2 text-[11px] text-[#7720E9]">
                          {HR_DOC_TYPE_LABELS[doc.docType]}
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
                    Upload CV / Doc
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
