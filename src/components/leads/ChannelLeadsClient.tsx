"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  Edit3,
  ExternalLink,
  Footprints,
  Megaphone,
  PhoneCall,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Signpost,
  Sparkles,
  Tv,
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
import { ConvertToApplicationButton } from "@/components/applications/ConvertToApplicationButton";
import {
  CHANNEL_CONFIGS,
  CHANNEL_SLUGS,
  type ChannelLeadView,
  type ChannelLeadsSummary,
  type ChannelSlug,
} from "@/lib/channel-leads-constants";
import { pickCurrentDefaultIntake } from "@/lib/current-intake";
import { formatDateTimeNairobi } from "@/lib/format";

interface ChannelLeadsDashboardPayload {
  channel: ChannelSlug;
  summary: ChannelLeadsSummary;
  leads: ChannelLeadView[];
  canInput: boolean;
  canConvertToApplication: boolean;
  meta: {
    sections: Array<{ id: string; slug: string; name: string }>;
    grades: Array<{ id: string; name: string; sectionId: string; sectionName: string }>;
    intakes: Array<{
      id: string;
      name: string;
      curriculum: string;
      year: number;
      term: number;
      isDefault: boolean;
    }>;
    qrPlacements: Array<{ id: string; code: string; name: string }>;
  };
}

const SLUG_ICONS: Record<ChannelSlug, React.ComponentType<{ className?: string }>> = {
  activations: Megaphone,
  billboards: Signpost,
  "qr-promos": QrCode,
  "walk-ins": Footprints,
  calls: PhoneCall,
  influencers: Sparkles,
  "mass-media": Tv,
};

function formatAutoTimestampHint(): string {
  return "Auto-recorded by system on submit";
}

export function ChannelLeadsClient({
  initialData,
  currentUserName,
}: {
  initialData: ChannelLeadsDashboardPayload;
  currentUserName: string;
}) {
  const config = CHANNEL_CONFIGS[initialData.channel];
  const ChannelIcon = SLUG_ICONS[initialData.channel];

  const [data, setData] = useState<ChannelLeadsDashboardPayload>(initialData);
  const [q, setQ] = useState("");
  const [sectionFilter, setSectionFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const defaultCbcIntake = useMemo(
    () => pickCurrentDefaultIntake(data.meta.intakes, new Date(), "cbc")?.id ?? "",
    [data.meta.intakes]
  );
  const defaultCambridgeIntake = useMemo(
    () => pickCurrentDefaultIntake(data.meta.intakes, new Date(), "cambridge")?.id ?? "",
    [data.meta.intakes]
  );

  // Capture form state
  const [parentName, setParentName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [childName, setChildName] = useState("");
  const [sectionSelect, setSectionSelect] = useState(""); // sectionId or "cambridge"
  const [gradeId, setGradeId] = useState("");
  const [intakeId, setIntakeId] = useState(defaultCbcIntake);
  const [sourceDetail, setSourceDetail] = useState(config.defaultSourceSuggestions[0] ?? "");
  const [handledByName, setHandledByName] = useState(currentUserName);
  const [notes, setNotes] = useState("");

  // Edit modal state
  const [editingLead, setEditingLead] = useState<ChannelLeadView | null>(null);
  const [editParentName, setEditParentName] = useState("");
  const [editPhone, setEditPhone] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editChildName, setEditChildName] = useState("");
  const [editSectionSelect, setEditSectionSelect] = useState("");
  const [editGradeId, setEditGradeId] = useState("");
  const [editSourceDetail, setEditSourceDetail] = useState("");
  const [editHandledBy, setEditHandledBy] = useState("");
  const [editNotes, setEditNotes] = useState("");

  const availableGradesForSection = useMemo(() => {
    if (!sectionSelect) return data.meta.grades;
    if (sectionSelect === "cambridge") {
      return data.meta.grades.filter((g) => g.name.toLowerCase().startsWith("cambridge"));
    }
    return data.meta.grades.filter(
      (g) => g.sectionId === sectionSelect && !g.name.toLowerCase().startsWith("cambridge")
    );
  }, [data.meta.grades, sectionSelect]);

  const sourceSuggestions = useMemo(() => {
    if (initialData.channel === "qr-promos" && data.meta.qrPlacements.length > 0) {
      return [
        ...data.meta.qrPlacements.map((p) => `${p.name} (${p.code})`),
        ...config.defaultSourceSuggestions,
      ].slice(0, 8);
    }
    return config.defaultSourceSuggestions;
  }, [initialData.channel, data.meta.qrPlacements, config.defaultSourceSuggestions]);

  function handleSectionChange(val: string) {
    setSectionSelect(val);
    setGradeId("");
    if (val === "cambridge") {
      if (defaultCambridgeIntake) setIntakeId(defaultCambridgeIntake);
    } else {
      if (defaultCbcIntake) setIntakeId(defaultCbcIntake);
    }
  }

  function handleGradeChange(nextGradeId: string) {
    setGradeId(nextGradeId);
    const g = data.meta.grades.find((x) => x.id === nextGradeId);
    if (!g) return;
    if (g.name.toLowerCase().startsWith("cambridge")) {
      setSectionSelect("cambridge");
      if (defaultCambridgeIntake) setIntakeId(defaultCambridgeIntake);
    } else {
      setSectionSelect(g.sectionId);
      if (defaultCbcIntake) setIntakeId(defaultCbcIntake);
    }
  }

  async function refresh() {
    const res = await fetch(`/api/channel-leads?channel=${initialData.channel}`, {
      cache: "no-store",
    });
    if (res.ok) setData(await res.json());
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const isCambridge = sectionSelect === "cambridge";
      const res = await fetch("/api/channel-leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channelType: config.type,
          parentName,
          phone,
          email: email.trim() || null,
          childName: childName.trim() || null,
          sectionId: !isCambridge && sectionSelect ? sectionSelect : null,
          sectionHint: isCambridge ? "Cambridge International" : null,
          gradeId: gradeId || null,
          intakeId: intakeId || null,
          sourceDetail,
          handledByName: handledByName.trim() || currentUserName,
          notes,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not save lead.");
        return;
      }
      if (json.data) setData(json.data);
      setParentName("");
      setPhone("");
      setEmail("");
      setChildName("");
      setNotes("");
      setNotice(
        json.created?.applicationReference
          ? `Lead ${json.created.leadCode} captured and pushed to Inquiries (${json.created.applicationReference}).`
          : `Lead ${json.created?.leadCode ?? ""} captured and retained for sync.`
      );
    } finally {
      setBusy(false);
    }
  }

  function openEdit(lead: ChannelLeadView) {
    setEditingLead(lead);
    setEditParentName(lead.parentName);
    setEditPhone(lead.phone);
    setEditEmail(lead.email ?? "");
    setEditChildName(lead.childName ?? "");
    const isCam = (lead.sectionName ?? "").toLowerCase().includes("cambridge");
    setEditSectionSelect(isCam ? "cambridge" : lead.sectionId ?? "");
    setEditGradeId(lead.gradeId ?? "");
    setEditSourceDetail(lead.sourceDetail);
    setEditHandledBy(lead.handledByName ?? "");
    setEditNotes(lead.notes);
    setError(null);
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingLead) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const isCam = editSectionSelect === "cambridge";
      const res = await fetch(`/api/channel-leads/${editingLead.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          parentName: editParentName,
          phone: editPhone,
          email: editEmail.trim() || null,
          childName: editChildName.trim() || null,
          sectionId: !isCam && editSectionSelect ? editSectionSelect : null,
          sectionHint: isCam ? "Cambridge International" : null,
          gradeId: editGradeId || null,
          sourceDetail: editSourceDetail,
          handledByName: editHandledBy.trim() || null,
          notes: editNotes,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not update lead.");
        return;
      }
      setEditingLead(null);
      await refresh();
      setNotice(`Updated ${editingLead.leadCode} and synced details to the Inquiries database.`);
    } finally {
      setBusy(false);
    }
  }

  async function handleRetry(id: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/channel-leads/${id}`, { method: "POST" });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Retry failed.");
        return;
      }
      await refresh();
      setNotice(
        json.applicationReference
          ? `Lead pushed to Inquiries (${json.applicationReference}).`
          : "Sync attempted."
      );
    } finally {
      setBusy(false);
    }
  }

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    return data.leads.filter((l) => {
      if (statusFilter !== "all" && l.status !== statusFilter) return false;
      if (sectionFilter !== "all") {
        if (sectionFilter === "cambridge") {
          if (!(l.sectionName ?? "").toLowerCase().includes("cambridge")) return false;
        } else if (l.sectionId !== sectionFilter) {
          return false;
        }
      }
      if (query) {
        const hay = [
          l.leadCode,
          l.parentName,
          l.phone,
          l.email ?? "",
          l.childName ?? "",
          l.sectionName ?? "",
          l.gradeName ?? "",
          l.sourceDetail,
          l.handledByName ?? "",
          l.notes,
          l.applicationReference ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [data.leads, q, sectionFilter, statusFilter]);

  return (
    <div className="flex flex-col gap-6 max-w-[1320px] mx-auto">
      <PageHeader
        eyebrow={config.eyebrow}
        title={config.title}
        subtitle={config.subtitle}
        actions={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={busy}
            onClick={() => void refresh()}
          >
            <RefreshCw className="w-4 h-4" />
            Refresh
          </Button>
        }
      />

      {/* Channel Switcher Strip */}
      <div className="flex flex-wrap items-center gap-2 rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-2 shadow-[var(--mec-shadow-xs)]">
        {CHANNEL_SLUGS.map((slug) => {
          const item = CHANNEL_CONFIGS[slug];
          const Icon = SLUG_ICONS[slug];
          const active = slug === initialData.channel;
          return (
            <Link
              key={slug}
              href={`/leads/${slug}`}
              className={`inline-flex items-center gap-1.5 min-h-[36px] px-3.5 rounded-[10px] text-[12.5px] font-medium no-underline transition-all ${
                active
                  ? "bg-[#7720E9] text-white hover:text-white shadow-[0_2px_8px_rgba(119,32,233,0.25)]"
                  : "text-[var(--mec-muted)] hover:bg-[var(--mec-purple-tint)] hover:text-[#7720E9]"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {item.sidebarLabel}
            </Link>
          );
        })}
      </div>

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

      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3.5">
        <MetricCard
          label="Total Captured"
          value={String(data.summary.total)}
          caption={`All ${config.sidebarLabel.toLowerCase()} leads`}
          icon={<ChannelIcon className="w-4 h-4" />}
          accent="purple"
        />
        <MetricCard
          label="Pushed to Inquiries"
          value={String(data.summary.pushedToInquiries)}
          caption="Synced to Inquiries DB"
          icon={<CheckCircle2 className="w-4 h-4" />}
          accent="green"
        />
        <MetricCard
          label="In Applications"
          value={String(data.summary.convertedToApplications)}
          caption="Converted to applications"
          icon={<ClipboardList className="w-4 h-4" />}
          accent="blue"
        />
        <MetricCard
          label="Captured Today"
          value={String(data.summary.todayCount)}
          caption="Logged today"
          icon={<CalendarClock className="w-4 h-4" />}
          accent="purple"
        />
        <MetricCard
          label="Pending Sync"
          value={String(data.summary.pendingSync)}
          caption="Retained for retry"
          icon={<AlertTriangle className="w-4 h-4" />}
          accent={data.summary.pendingSync > 0 ? "red" : "green"}
        />
      </div>

      {/* Capture Form (Operational Input Roles Only) */}
      {data.canInput && (
        <Card>
          <CardHeader
            title={`Record ${config.sidebarLabel} Lead`}
            subtitle="Fill in parent details, interested school section & grade, and date/time. Submitting automatically pushes the record into the Inquiries database."
          />
          <form onSubmit={handleSubmit} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <FieldLabel htmlFor="cl-parent" required>
                Parent / Guardian Full Name
              </FieldLabel>
              <Input
                id="cl-parent"
                required
                value={parentName}
                onChange={(e) => setParentName(e.target.value)}
                placeholder="e.g. Lydia Barasa"
              />
            </div>

            <div>
              <FieldLabel htmlFor="cl-phone" required>
                Parent Phone Number
              </FieldLabel>
              <Input
                id="cl-phone"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="0700 000 318"
              />
            </div>

            <div>
              <FieldLabel htmlFor="cl-email">Parent Email (optional)</FieldLabel>
              <Input
                id="cl-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="parent@example.com"
              />
            </div>

            <div>
              <FieldLabel htmlFor="cl-child">Learner / Child Name (optional)</FieldLabel>
              <Input
                id="cl-child"
                value={childName}
                onChange={(e) => setChildName(e.target.value)}
                placeholder="e.g. Zuri Barasa"
              />
            </div>

            <div>
              <FieldLabel htmlFor="cl-section" required>
                School Section Interested In
              </FieldLabel>
              <Select
                id="cl-section"
                required
                value={sectionSelect}
                onChange={(e) => handleSectionChange(e.target.value)}
              >
                <option value="">Choose school section...</option>
                {data.meta.sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
                <option value="cambridge">Cambridge International (Year 1 – Year 6)</option>
              </Select>
            </div>

            <div>
              <FieldLabel htmlFor="cl-grade">
                Interested School Grade {initialData.channel === "activations" ? "(recommended)" : "(optional)"}
              </FieldLabel>
              <Select
                id="cl-grade"
                value={gradeId}
                onChange={(e) => handleGradeChange(e.target.value)}
              >
                <option value="">
                  {sectionSelect ? "Any / first grade in section" : "Choose a grade..."}
                </option>
                {availableGradesForSection.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.sectionName})
                  </option>
                ))}
              </Select>
            </div>

            <div>
              <FieldLabel htmlFor="cl-intake">Academic Intake</FieldLabel>
              <Select
                id="cl-intake"
                value={intakeId}
                onChange={(e) => setIntakeId(e.target.value)}
              >
                {data.meta.intakes.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </Select>
            </div>

            <div>
              <FieldLabel htmlFor="cl-datetime">
                {config.dateTimeLabel}
              </FieldLabel>
              <div
                id="cl-datetime"
                className="min-h-[42px] flex items-center gap-2 rounded-[10px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] px-3 text-[12.5px] text-[var(--mec-muted)]"
              >
                <CalendarClock className="w-4 h-4 text-[#7720E9] shrink-0" aria-hidden="true" />
                <span>{formatAutoTimestampHint()}</span>
              </div>
            </div>

            <div>
              <FieldLabel htmlFor="cl-handled">{config.handledByLabel}</FieldLabel>
              <Input
                id="cl-handled"
                value={handledByName}
                onChange={(e) => setHandledByName(e.target.value)}
                placeholder="Staff name"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-3">
              <FieldLabel htmlFor="cl-source" required>
                {config.sourceDetailLabel}
              </FieldLabel>
              <Input
                id="cl-source"
                required
                value={sourceDetail}
                onChange={(e) => setSourceDetail(e.target.value)}
                placeholder={config.sourceDetailPlaceholder}
              />
              {sourceSuggestions.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {sourceSuggestions.map((sug) => (
                    <button
                      key={sug}
                      type="button"
                      onClick={() => setSourceDetail(sug)}
                      className={`px-2.5 py-1 rounded-full text-[11.5px] font-medium border cursor-pointer transition-colors ${
                        sourceDetail === sug
                          ? "bg-[#7720E9] text-white border-[#7720E9]"
                          : "bg-[var(--mec-surface-subtle)] text-[var(--mec-muted)] border-[var(--mec-line)] hover:border-[#7720E9] hover:text-[#7720E9]"
                      }`}
                    >
                      {sug}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="sm:col-span-2 lg:col-span-3">
              <FieldLabel htmlFor="cl-notes">Enquiry Details / Notes</FieldLabel>
              <textarea
                id="cl-notes"
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Summary of parent enquiry, fee questions, visit interest, follow-up promises..."
                className="w-full rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] p-2.5 text-[13px] text-[var(--mec-ink)]"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-3 flex justify-end pt-2 border-t border-[var(--mec-line)]">
              <Button type="submit" loading={busy}>
                <Plus className="w-4 h-4" />
                Save &amp; Push to Inquiries
              </Button>
            </div>
          </form>
        </Card>
      )}

      {/* Search & Filters */}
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
            placeholder="Search by Lead ID, parent name, phone, child, grade, location/number or Inquiry Ref..."
            className="w-full min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] pl-9 pr-3 text-[13px] text-[var(--mec-ink)]"
          />
        </div>

        <select
          aria-label="Filter by school section"
          value={sectionFilter}
          onChange={(e) => setSectionFilter(e.target.value)}
          className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px] font-medium text-[var(--mec-ink)]"
        >
          <option value="all">All school sections</option>
          {data.meta.sections.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
          <option value="cambridge">Cambridge International</option>
        </select>

        <select
          aria-label="Filter by sync status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px] font-medium text-[var(--mec-ink)]"
        >
          <option value="all">All statuses</option>
          <option value="Pushed to Inquiries">Pushed to Inquiries</option>
          <option value="Pending Sync">Pending Sync</option>
        </select>
      </Card>

      {/* Captured Leads Table */}
      <Card>
        <CardHeader
          title={`Captured ${config.sidebarLabel} Leads (${filtered.length})`}
          subtitle="All leads are linked directly to the Inquiries database with full date/time and source traceability."
        />
        {filtered.length === 0 ? (
          <EmptyState
            icon={<ChannelIcon className="w-5 h-5" />}
            title={`No ${config.sidebarLabel.toLowerCase()} leads captured yet`}
            description={
              data.canInput
                ? "Use the form above to capture a parent lead and push it directly into Inquiries."
                : "Captured leads from this channel will appear here automatically."
            }
            className="border-0 bg-transparent py-10"
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12.5px]">
              <thead>
                <tr className="border-b border-[var(--mec-line)] text-[11px] uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                  <th className="text-left font-semibold py-2.5 pr-3">Lead ID &amp; Date/Time</th>
                  <th className="text-left font-semibold py-2.5 px-3">Parent &amp; Contact</th>
                  <th className="text-left font-semibold py-2.5 px-3">Section &amp; Grade</th>
                  <th className="text-left font-semibold py-2.5 px-3">{config.sourceDetailLabel}</th>
                  <th className="text-left font-semibold py-2.5 px-3">Handled By</th>
                  <th className="text-left font-semibold py-2.5 px-3">Inquiries Sync</th>
                  <th className="text-right font-semibold py-2.5 pl-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--mec-line)]">
                {filtered.map((lead) => (
                  <tr
                    key={lead.id}
                    className="hover:bg-[var(--mec-surface-subtle)] transition-colors"
                  >
                    <td className="py-3 pr-3 whitespace-nowrap">
                      <div className="font-semibold text-[#7720E9]">{lead.leadCode}</div>
                      <div className="text-[11px] text-[var(--mec-muted)]">
                        {formatDateTimeNairobi(lead.capturedAt)}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-semibold text-[var(--mec-ink)]">{lead.parentName}</div>
                      <div className="text-[11.5px] text-[var(--mec-muted)]">
                        {lead.phone} {lead.email ? `· ${lead.email}` : ""}
                      </div>
                      {lead.childName && (
                        <div className="text-[11px] text-[#2457C5]">Learner: {lead.childName}</div>
                      )}
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-medium text-[var(--mec-ink)]">
                        {lead.sectionName || "—"}
                      </div>
                      <div className="text-[11.5px] text-[var(--mec-muted)]">
                        {lead.gradeName || "Grade TBC"}
                        {lead.intakeName ? ` · ${lead.intakeName}` : ""}
                      </div>
                    </td>
                    <td className="py-3 px-3 max-w-[220px]">
                      <div className="font-medium text-[var(--mec-ink)] truncate">
                        {lead.sourceDetail || "—"}
                      </div>
                      {lead.notes && (
                        <div className="text-[11px] text-[var(--mec-muted)] line-clamp-1">
                          {lead.notes}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap text-[var(--mec-muted)]">
                      {lead.handledByName || "—"}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <div className="flex flex-col gap-1 items-start">
                        <StatusPill
                          tone={lead.status === "Pushed to Inquiries" ? "done" : "overdue"}
                          label={lead.status}
                        />
                        {lead.applicationReference && (
                          <span className="text-[11px] font-medium text-[#2457C5]">
                            Ref: {lead.applicationReference}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 pl-3 text-right whitespace-nowrap">
                      <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                        {lead.status === "Pending Sync" && data.canInput && (
                          <Button
                            type="button"
                            size="sm"
                            variant="primary"
                            loading={busy}
                            onClick={() => void handleRetry(lead.id)}
                          >
                            Retry Sync
                          </Button>
                        )}
                        {data.canInput && (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() => openEdit(lead)}
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            Edit
                          </Button>
                        )}
                        {lead.familyId && (
                          <Link
                            href={`/families/${lead.familyId}`}
                            className="inline-flex items-center gap-1 min-h-[32px] px-2.5 rounded-[8px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] text-[12px] font-medium text-[#2457C5] no-underline hover:border-[#2457C5]"
                          >
                            Inquiry
                            <ExternalLink className="w-3 h-3" />
                          </Link>
                        )}
                        {data.canConvertToApplication &&
                          lead.applicationId &&
                          lead.applicationStage &&
                          ["new", "contacted", "qualified"].includes(lead.applicationStage) && (
                            <ConvertToApplicationButton
                              applicationId={lead.applicationId}
                              size="sm"
                              label="Apply"
                            />
                          )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Edit Modal */}
      {editingLead && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4"
        >
          <div className="w-full max-w-[600px] rounded-[20px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <div>
                <div className="text-[12px] font-semibold text-[#7720E9]">
                  {editingLead.leadCode}
                </div>
                <h2 className="m-0 text-[18px] font-semibold text-[var(--mec-ink)]">
                  Update Lead &amp; Inquiries Record
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setEditingLead(null)}
                className="w-8 h-8 rounded-[8px] border border-[var(--mec-line)] bg-[var(--mec-surface)] flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveEdit} className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <FieldLabel htmlFor="ed-parent" required>Parent Name</FieldLabel>
                <Input id="ed-parent" required value={editParentName} onChange={(e) => setEditParentName(e.target.value)} />
              </div>
              <div>
                <FieldLabel htmlFor="ed-phone" required>Phone</FieldLabel>
                <Input id="ed-phone" required value={editPhone} onChange={(e) => setEditPhone(e.target.value)} />
              </div>
              <div>
                <FieldLabel htmlFor="ed-email">Email</FieldLabel>
                <Input id="ed-email" type="email" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} />
              </div>
              <div>
                <FieldLabel htmlFor="ed-child">Child Name</FieldLabel>
                <Input id="ed-child" value={editChildName} onChange={(e) => setEditChildName(e.target.value)} />
              </div>
              <div>
                <FieldLabel htmlFor="ed-sec">School Section</FieldLabel>
                <Select id="ed-sec" value={editSectionSelect} onChange={(e) => setEditSectionSelect(e.target.value)}>
                  <option value="">Choose section...</option>
                  {data.meta.sections.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                  <option value="cambridge">Cambridge International (Year 1 – Year 6)</option>
                </Select>
              </div>
              <div>
                <FieldLabel htmlFor="ed-grade">Interested Grade</FieldLabel>
                <Select id="ed-grade" value={editGradeId} onChange={(e) => setEditGradeId(e.target.value)}>
                  <option value="">Choose grade...</option>
                  {data.meta.grades.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name} ({g.sectionName})
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <FieldLabel htmlFor="ed-dt">{config.dateTimeLabel}</FieldLabel>
                <div
                  id="ed-dt"
                  className="min-h-[42px] flex items-center gap-2 rounded-[10px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] px-3 text-[12.5px] text-[var(--mec-muted)]"
                >
                  <CalendarClock className="w-4 h-4 text-[#7720E9] shrink-0" aria-hidden="true" />
                  <span>{formatDateTimeNairobi(editingLead.capturedAt)}</span>
                </div>
              </div>
              <div>
                <FieldLabel htmlFor="ed-hand">{config.handledByLabel}</FieldLabel>
                <Input id="ed-hand" value={editHandledBy} onChange={(e) => setEditHandledBy(e.target.value)} />
              </div>
              <div className="sm:col-span-2">
                <FieldLabel htmlFor="ed-src">{config.sourceDetailLabel}</FieldLabel>
                <Input id="ed-src" value={editSourceDetail} onChange={(e) => setEditSourceDetail(e.target.value)} />
              </div>
              <div className="sm:col-span-2">
                <FieldLabel htmlFor="ed-notes">Notes</FieldLabel>
                <textarea
                  id="ed-notes"
                  rows={3}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className="w-full rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] p-2.5 text-[13px]"
                />
              </div>
              <div className="sm:col-span-2 flex justify-end gap-2 pt-3 border-t border-[var(--mec-line)]">
                <Button type="button" variant="secondary" onClick={() => setEditingLead(null)}>
                  Cancel
                </Button>
                <Button type="submit" loading={busy}>
                  Save &amp; Update Inquiries
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
