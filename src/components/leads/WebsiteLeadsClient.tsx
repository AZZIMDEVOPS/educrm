"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Briefcase,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  Code2,
  ExternalLink,
  Globe,
  History,
  Inbox,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  FieldLabel,
  MetricCard,
  NotificationBanner,
  PageHeader,
  Select,
  StatusPill,
} from "@/components/ui/primitives";
import { formatDateTimeNairobi } from "@/lib/format";
import {
  WEBSITE_LEAD_STATUSES,
  WEBSITE_SUBMISSION_TYPE_LABELS,
  WEBSITE_SUBMISSION_TYPES,
  type WebsiteLeadStatus,
  type WebsiteLeadView,
  type WebsiteSubmissionType,
} from "@/lib/leads-constants";

interface WebsiteLeadsDashboardPayload {
  summary: {
    total: number;
    admissions: number;
    enquiries: number;
    visits: number;
    hrRecruitment: number;
    pendingRetry: number;
    duplicates: number;
  };
  submissions: WebsiteLeadView[];
  canManage: boolean;
  canSeeHr: boolean;
  canSeeAdmissions: boolean;
  staff: Array<{ id: string; name: string; role: string }>;
}

function statusTone(status: WebsiteLeadStatus) {
  if (status === "Synced") return "done" as const;
  if (status === "Pending Retry" || status === "Duplicate") return "overdue" as const;
  if (status === "Processing" || status === "Received") return "due_soon" as const;
  return "neutral" as const;
}

function destinationLink(sub: WebsiteLeadView): { label: string; href: string } | null {
  if (sub.destinationModule === "hr_staff_applications") {
    return { label: "Open in HR Staff Applications", href: "/hr/staff-applications" };
  }
  if (sub.destinationModule === "hr_talent_pool") {
    return { label: "Open in HR Talent Pool", href: "/hr/talent-pool" };
  }
  if (
    sub.destinationModule === "applications" &&
    sub.destinationFamilyId &&
    sub.destinationApplicationId
  ) {
    return {
      label: "Open in Applications",
      href: `/families/${sub.destinationFamilyId}/application-form/${sub.destinationApplicationId}`,
    };
  }
  if (sub.destinationFamilyId) {
    return {
      label: sub.destinationModule === "visits" ? "Open Visit / Family" : "Open in Inquiries",
      href: `/families/${sub.destinationFamilyId}`,
    };
  }
  return null;
}

export function WebsiteLeadsClient({
  initialData,
}: {
  initialData: WebsiteLeadsDashboardPayload;
}) {
  const [data, setData] = useState<WebsiteLeadsDashboardPayload>(initialData);
  const [q, setQ] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [deptFilter, setDeptFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [showIntegration, setShowIntegration] = useState(false);
  const [connInfo, setConnInfo] = useState<{
    websiteUrl: string;
    cpanelEndpoint: string;
    crmWebhookUrl: string;
    webhookSecretConfigured: boolean;
    websiteReachable: boolean;
    websiteStatus: number | null;
    phpEndpointReachable: boolean;
    phpStatus: number | null;
    checkedAt: string;
  } | null>(null);
  const [checkingConn, setCheckingConn] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function checkConnection() {
    setCheckingConn(true);
    try {
      const res = await fetch("/api/website-leads/connection", { cache: "no-store" });
      if (res.ok) {
        setConnInfo(await res.json());
      }
    } finally {
      setCheckingConn(false);
    }
  }

  const active = useMemo(
    () => data.submissions.find((s) => s.id === activeId) ?? null,
    [data.submissions, activeId]
  );

  async function refresh() {
    const res = await fetch("/api/website-leads", { cache: "no-store" });
    if (res.ok) {
      setData(await res.json());
    }
  }

  async function handleRetry(id: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/website-leads/${id}/retry`, { method: "POST" });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Retry failed.");
        return;
      }
      await refresh();
      setNotice(
        json.status === "Synced"
          ? `Submission synced successfully to ${json.destinationModule}.`
          : `Retry queued: ${json.error ?? "destination still unavailable."}`
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleAssign(id: string, assignedTo: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/website-leads/${id}/retry`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assignedTo: assignedTo || null }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setError(json.error ?? "Could not update assignment.");
        return;
      }
      await refresh();
      setNotice("Assigned staff member updated.");
    } finally {
      setBusy(false);
    }
  }

  const availableTypes = useMemo(() => {
    return WEBSITE_SUBMISSION_TYPES.filter((t) => {
      if (t === "staff_application" || t === "talent_pool") return data.canSeeHr;
      return data.canSeeAdmissions;
    });
  }, [data.canSeeAdmissions, data.canSeeHr]);

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    return data.submissions.filter((s) => {
      if (typeFilter !== "all" && s.submissionType !== typeFilter) return false;
      if (deptFilter !== "all" && s.assignedDepartment !== deptFilter) return false;
      if (statusFilter !== "all" && s.status !== statusFilter) return false;
      if (query) {
        const hay = [
          s.submissionCode,
          s.applicantName,
          s.childName ?? "",
          s.email ?? "",
          s.phone ?? "",
          s.originForm,
          WEBSITE_SUBMISSION_TYPE_LABELS[s.submissionType],
          s.interestedClassOrPosition ?? "",
          s.assignedDepartment,
          s.assignedToName ?? "",
          s.message,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [data.submissions, q, typeFilter, deptFilter, statusFilter]);

  return (
    <div className="flex flex-col gap-6 max-w-[1320px] mx-auto">
      <PageHeader
        eyebrow="Lead Capture · Official MEC Website (moieducentre.ac.ke)"
        title="Website Leads"
        subtitle={
          !data.canSeeAdmissions
            ? "Automatic capture of MEC website Staff Job Applications and Talent Pool submissions routed directly to HR."
            : "Centralised real-time capture of admissions applications, general enquiries, contact forms, school visit requests and website submissions."
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                const next = !showIntegration;
                setShowIntegration(next);
                if (next && !connInfo) void checkConnection();
              }}
            >
              <Code2 className="w-4 h-4" aria-hidden="true" />
              Website Connection (moieducentre.ac.ke)
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={busy}
              onClick={() => void refresh()}
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              Refresh Live Feed
            </Button>
          </div>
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

      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3.5">
        <MetricCard
          label="Total Submissions"
          value={String(data.summary.total)}
          caption="Captured from website"
          icon={<Globe className="w-4 h-4" aria-hidden="true" />}
          accent="purple"
        />
        {data.canSeeAdmissions && (
          <>
            <MetricCard
              label="Applications"
              value={String(data.summary.admissions)}
              caption="Auto-routed to Applications"
              icon={<ClipboardList className="w-4 h-4" aria-hidden="true" />}
              accent="blue"
            />
            <MetricCard
              label="Enquiries & Contact"
              value={String(data.summary.enquiries)}
              caption="Auto-routed to Inquiries"
              icon={<Inbox className="w-4 h-4" aria-hidden="true" />}
              accent="purple"
            />
            <MetricCard
              label="School Visits"
              value={String(data.summary.visits)}
              caption="Campus tour requests"
              icon={<CalendarDays className="w-4 h-4" aria-hidden="true" />}
              accent="green"
            />
          </>
        )}
        {data.canSeeHr && (
          <MetricCard
            label="HR Careers & Pool"
            value={String(data.summary.hrRecruitment)}
            caption="Routed to HR module"
            icon={<Briefcase className="w-4 h-4" aria-hidden="true" />}
            accent="blue"
          />
        )}
        <MetricCard
          label="Pending Retry"
          value={String(data.summary.pendingRetry)}
          caption="Retained safely if busy"
          icon={<AlertTriangle className="w-4 h-4" aria-hidden="true" />}
          accent={data.summary.pendingRetry > 0 ? "red" : "green"}
        />
      </div>

      {/* Connected MEC Website Endpoints & submit-form.php Bridge */}
      {showIntegration && (
        <Card>
          <CardHeader
            title="Live Connection — www.moieducentre.ac.ke"
            subtitle="Connected to www.moieducentre.ac.ke's cPanel /api/submit-form.php envelope, multipart CV uploads, and built-in CRM portals."
            action={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={checkingConn}
                onClick={() => void checkConnection()}
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                Check Live Status
              </Button>
            }
          />

          {connInfo && (
            <div className="mb-4 flex flex-wrap items-center gap-2 rounded-[12px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] px-4 py-3 text-[12px]">
              <StatusPill
                tone={connInfo.websiteReachable ? "done" : "overdue"}
                label={`www.moieducentre.ac.ke (${connInfo.websiteStatus ?? "offline"})`}
              />
              <StatusPill
                tone={connInfo.phpEndpointReachable ? "done" : "overdue"}
                label={`/api/submit-form.php (${connInfo.phpStatus ?? "unreachable"})`}
              />
              <StatusPill
                tone={connInfo.webhookSecretConfigured ? "done" : "due_soon"}
                label={
                  connInfo.webhookSecretConfigured
                    ? "Webhook Secret Active"
                    : "Webhook Secret Not Set"
                }
              />
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-[12.5px]">
            <div className="rounded-[12px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] p-4">
              <div className="font-semibold text-[var(--mec-ink)] mb-2">
                Active Connected Endpoints
              </div>
              <ul className="m-0 pl-4 flex flex-col gap-1.5 text-[var(--mec-muted)]">
                <li>
                  <code className="text-[#2457C5] break-all">
                    POST {connInfo?.crmWebhookUrl ?? "https://educrm-snowy.vercel.app/api/webhooks/website"}
                  </code>{" "}
                  — Central capture for <strong>www.moieducentre.ac.ke</strong> Contact, Primary/Cambridge/Senior Applications, School Visits, AI Assistant Callbacks, Careers &amp; Talent Pool (JSON &amp; <code>multipart/form-data</code> CVs)
                </li>
                <li>
                  <code className="text-[#2457C5]">POST /api/public/enquire/submit</code> — CRM Online Admissions Enquiry (auto-logged &amp; synced to Inquiries)
                </li>
                <li>
                  <code className="text-[#2457C5]">POST /api/public/apply/start</code> — CRM Online Student Application (auto-logged &amp; synced to Applications)
                </li>
              </ul>
            </div>
            <div className="rounded-[12px] border border-[var(--mec-line)] bg-[var(--mec-page)] p-4">
              <div className="font-semibold text-[var(--mec-ink)] mb-1.5">
                cPanel <code>public_html/api/submit-form.php</code> Bridge
              </div>
              <pre className="m-0 rounded-[8px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-2.5 text-[11px] text-[#2457C5] overflow-x-auto">{`POST ${connInfo?.crmWebhookUrl ?? "https://educrm-snowy.vercel.app/api/webhooks/website"}
Header: X-MEC-Webhook-Secret: <WEBSITE_WEBHOOK_SECRET>
Body:   { recipient, formType, subject, replyTo, senderName, data }`}</pre>
            </div>
          </div>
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
            placeholder="Search by Submission ID, applicant, email, phone, form, class or job position..."
            className="w-full min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] pl-9 pr-3 text-[13px] text-[var(--mec-ink)]"
          />
        </div>

        <select
          aria-label="Filter by submission type"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px] font-medium text-[var(--mec-ink)]"
        >
          <option value="all">All submission types</option>
          {availableTypes.map((t) => (
            <option key={t} value={t}>
              {WEBSITE_SUBMISSION_TYPE_LABELS[t]}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by assigned department"
          value={deptFilter}
          onChange={(e) => setDeptFilter(e.target.value)}
          className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px] font-medium text-[var(--mec-ink)]"
        >
          <option value="all">All departments</option>
          {data.canSeeAdmissions && (
            <>
              <option value="Admissions">Admissions</option>
              <option value="Communications">Communications</option>
            </>
          )}
          {data.canSeeHr && <option value="Human Resources">Human Resources</option>}
          <option value="Administration">Administration</option>
        </select>

        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px] font-medium text-[var(--mec-ink)]"
        >
          <option value="all">All statuses</option>
          {WEBSITE_LEAD_STATUSES.map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </select>
      </Card>

      {/* Submissions Table */}
      <Card>
        <CardHeader
          title={`Website Submissions (${filtered.length})`}
          subtitle="Automatically classified by originating MEC website form and routed to Admissions, Inquiries, Visits, or HR."
        />
        {filtered.length === 0 ? (
          <EmptyState
            icon={<Globe className="w-5 h-5" aria-hidden="true" />}
            title="No website submissions recorded yet"
            description="Submissions from moieducentre.ac.ke forms and the CRM online portals appear here automatically with full routing traceability."
            className="border-0 bg-transparent py-10"
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12.5px]">
              <thead>
                <tr className="border-b border-[var(--mec-line)] text-[11px] uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                  <th className="text-left font-semibold py-2.5 pr-3">Submission ID &amp; Date</th>
                  <th className="text-left font-semibold py-2.5 px-3">Applicant &amp; Contact</th>
                  <th className="text-left font-semibold py-2.5 px-3">Submission Type</th>
                  <th className="text-left font-semibold py-2.5 px-3">Class / Job Position</th>
                  <th className="text-left font-semibold py-2.5 px-3">Department &amp; Staff</th>
                  <th className="text-left font-semibold py-2.5 px-3">Status</th>
                  <th className="text-right font-semibold py-2.5 pl-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--mec-line)]">
                {filtered.map((sub) => {
                  const dest = destinationLink(sub);
                  return (
                    <tr
                      key={sub.id}
                      className="hover:bg-[var(--mec-surface-subtle)] transition-colors"
                    >
                      <td className="py-3 pr-3 whitespace-nowrap">
                        <div className="font-semibold text-[#2457C5]">{sub.submissionCode}</div>
                        <div className="text-[11px] text-[var(--mec-muted)]">
                          {formatDateTimeNairobi(sub.receivedAt)}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-semibold text-[var(--mec-ink)]">
                          {sub.applicantName}
                        </div>
                        <div className="text-[11.5px] text-[var(--mec-muted)]">
                          {sub.email || "No email"} {sub.phone ? `· ${sub.phone}` : ""}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <span className="inline-flex items-center rounded-full bg-[var(--mec-blue-tint)] px-2.5 py-0.5 text-[11px] font-semibold text-[#2457C5]">
                          {WEBSITE_SUBMISSION_TYPE_LABELS[sub.submissionType]}
                        </span>
                        <div className="text-[11px] text-[var(--mec-muted)] mt-1 max-w-[190px] truncate">
                          {sub.originForm}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-medium text-[var(--mec-ink)]">
                          {sub.interestedClassOrPosition || "—"}
                        </div>
                        {sub.preferredVisitDate && (
                          <div className="text-[11px] text-[#2457C5] font-medium">
                            Preferred visit: {sub.preferredVisitDate}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="font-medium text-[var(--mec-ink)]">
                          {sub.assignedDepartment}
                        </div>
                        <div className="text-[11.5px] text-[var(--mec-muted)]">
                          {sub.assignedToName || "Auto-assigned"}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <StatusPill tone={statusTone(sub.status)} label={sub.status} />
                        {sub.processingError && (
                          <div className="text-[10.5px] text-[var(--mec-overdue-fg)] mt-1 max-w-[160px] truncate">
                            {sub.processingError}
                          </div>
                        )}
                      </td>
                      <td className="py-3 pl-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {sub.status === "Pending Retry" && data.canManage && (
                            <Button
                              type="button"
                              size="sm"
                              variant="primary"
                              loading={busy}
                              onClick={() => void handleRetry(sub.id)}
                            >
                              Retry Sync
                            </Button>
                          )}
                          {dest && (
                            <Link
                              href={dest.href}
                              className="inline-flex items-center gap-1 min-h-[32px] px-2.5 rounded-[8px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] text-[12px] font-medium text-[#2457C5] no-underline hover:border-[#2457C5]"
                            >
                              Open
                              <ExternalLink className="w-3 h-3" />
                            </Link>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() => setActiveId(sub.id)}
                          >
                            Details
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Submission Details Modal */}
      {active && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Submission ${active.submissionCode}`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4"
        >
          <div className="w-full max-w-[700px] rounded-[20px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-6 shadow-2xl max-h-[92vh] overflow-y-auto flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  <span className="text-[12px] font-semibold text-[#2457C5]">
                    {active.submissionCode}
                  </span>
                  <span className="inline-flex items-center rounded-full bg-[var(--mec-blue-tint)] px-2.5 py-0.5 text-[11px] font-semibold text-[#2457C5]">
                    {WEBSITE_SUBMISSION_TYPE_LABELS[active.submissionType]}
                  </span>
                  <StatusPill tone={statusTone(active.status)} label={active.status} />
                </div>
                <h2 className="m-0 text-[19px] font-semibold text-[var(--mec-ink)]">
                  {active.applicantName}
                </h2>
                <p className="m-0 text-[12px] text-[var(--mec-muted)]">
                  Form: {active.originForm} · Received {formatDateTimeNairobi(active.receivedAt)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveId(null)}
                className="w-8 h-8 rounded-[8px] border border-[var(--mec-line)] bg-[var(--mec-surface)] flex items-center justify-center text-[var(--mec-muted)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {active.processingError && (
              <NotificationBanner tone="error">
                Retained safely while destination was unavailable: {active.processingError}
              </NotificationBanner>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[13px] rounded-[12px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] p-4">
              <div>
                <div className="text-[11px] uppercase text-[var(--mec-muted)]">Email</div>
                <div className="font-medium text-[var(--mec-ink)]">{active.email || "—"}</div>
              </div>
              <div>
                <div className="text-[11px] uppercase text-[var(--mec-muted)]">Phone</div>
                <div className="font-medium text-[var(--mec-ink)]">{active.phone || "—"}</div>
              </div>
              <div>
                <div className="text-[11px] uppercase text-[var(--mec-muted)]">
                  Interested Class / Job Position
                </div>
                <div className="font-medium text-[var(--mec-ink)]">
                  {active.interestedClassOrPosition || "—"}
                </div>
              </div>
              <div>
                <div className="text-[11px] uppercase text-[var(--mec-muted)]">
                  Assigned Department
                </div>
                <div className="font-medium text-[var(--mec-ink)]">
                  {active.assignedDepartment}
                </div>
              </div>
              {active.childName && (
                <div>
                  <div className="text-[11px] uppercase text-[var(--mec-muted)]">Learner Name</div>
                  <div className="font-medium text-[var(--mec-ink)]">{active.childName}</div>
                </div>
              )}
              {active.preferredVisitDate && (
                <div>
                  <div className="text-[11px] uppercase text-[var(--mec-muted)]">
                    Preferred School Visit Date
                  </div>
                  <div className="font-semibold text-[#2457C5]">{active.preferredVisitDate}</div>
                </div>
              )}
            </div>

            {active.message && (
              <div className="rounded-[12px] border border-[var(--mec-line)] bg-[var(--mec-page)] p-3.5">
                <div className="text-[11px] uppercase font-semibold text-[var(--mec-muted)] mb-1">
                  Submitted Message / Cover Summary
                </div>
                <p className="m-0 text-[13px] leading-[20px] text-[var(--mec-ink)] whitespace-pre-wrap">
                  {active.message}
                </p>
              </div>
            )}

            {data.canManage && (
              <div className="flex flex-wrap items-end justify-between gap-3 pt-2 border-t border-[var(--mec-line)]">
                <div className="min-w-[220px] flex-1">
                  <FieldLabel htmlFor="web-assign">Assigned Staff Member</FieldLabel>
                  <Select
                    id="web-assign"
                    value={active.assignedTo ?? ""}
                    onChange={(e) => void handleAssign(active.id, e.target.value)}
                  >
                    <option value="">Unassigned</option>
                    {data.staff.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="flex items-center gap-2">
                  {active.status === "Pending Retry" && (
                    <Button
                      type="button"
                      variant="primary"
                      loading={busy}
                      onClick={() => void handleRetry(active.id)}
                    >
                      <RefreshCw className="w-4 h-4" />
                      Retry Sync Now
                    </Button>
                  )}
                  {destinationLink(active) && (
                    <Link
                      href={destinationLink(active)!.href}
                      className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-[10px] bg-[#2457C5] text-white text-[13px] font-medium no-underline"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      {destinationLink(active)!.label}
                    </Link>
                  )}
                </div>
              </div>
            )}

            {active.history.length > 0 && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                  <History className="w-3.5 h-3.5" />
                  Routing &amp; Processing History
                </div>
                <div className="rounded-[12px] border border-[var(--mec-line)] divide-y divide-[var(--mec-line)]">
                  {active.history.map((h) => (
                    <div
                      key={h.id}
                      className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]"
                    >
                      <div>
                        <strong className="text-[var(--mec-ink)]">{h.notes}</strong>
                        <div className="text-[var(--mec-muted)]">
                          {h.performedByName} · {h.destination}
                          {h.destinationReference ? ` (${h.destinationReference})` : ""}
                          {h.errorMessage ? ` · Error: ${h.errorMessage}` : ""}
                        </div>
                      </div>
                      <span className="text-[11px] text-[var(--mec-muted)]">
                        {formatDateTimeNairobi(h.createdAt)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
