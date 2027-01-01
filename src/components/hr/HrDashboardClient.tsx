"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Award,
  BarChart3,
  Bot,
  Briefcase,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Globe,
  Plus,
  ShieldAlert,
  UserCheck,
  UserSearch,
  Users,
} from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  Input,
  MetricCard,
  Select,
  StatusPill,
} from "@/components/ui/primitives";
import { DashboardHeroBanner } from "@/components/dashboard/DashboardHeroBanner";
import type {
  CandidateStage,
  HrWorkspaceData,
} from "@/server/services/hr-service";

type HrTab =
  | "hiring"
  | "onboarding"
  | "directory"
  | "leave"
  | "performance"
  | "compliance"
  | "analytics";

const TABS: Array<{ id: HrTab; label: string }> = [
  { id: "hiring", label: "Hiring & Pipeline" },
  { id: "onboarding", label: "Onboarding" },
  { id: "directory", label: "Directory & Org Chart" },
  { id: "leave", label: "Self-Service & Leave" },
  { id: "performance", label: "Performance & Feedback" },
  { id: "compliance", label: "Compliance Vault" },
  { id: "analytics", label: "Analytics & Policy AI" },
];

const STAGES: Array<{ key: CandidateStage; label: string }> = [
  { key: "applied", label: "Applied" },
  { key: "screening", label: "Screening" },
  { key: "interview", label: "Interview" },
  { key: "offer", label: "Offer" },
  { key: "hired", label: "Hired" },
];

export function HrDashboardClient({
  initialData,
}: {
  initialData: HrWorkspaceData;
}) {
  const [data, setData] = useState<HrWorkspaceData>(initialData);
  const [tab, setTab] = useState<HrTab>("hiring");
  const [busy, setBusy] = useState(false);

  const [candName, setCandName] = useState("");
  const [candRole, setCandRole] = useState("");
  const [candDept, setCandDept] = useState("Academic");
  const [leaveEmp, setLeaveEmp] = useState("");
  const [leaveDates, setLeaveDates] = useState("");
  const [perfEmp, setPerfEmp] = useState("");
  const [perfSummary, setPerfSummary] = useState("");
  const [policyQ, setPolicyQ] = useState("");
  const [policyA, setPolicyA] = useState<string | null>(null);

  async function postAction(payload: Record<string, unknown>) {
    setBusy(true);
    try {
      const res = await fetch("/api/hr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const next: HrWorkspaceData = await res.json();
        setData(next);
      }
    } finally {
      setBusy(false);
    }
  }

  function handlePolicyAsk(q: string) {
    const low = q.toLowerCase();
    if (low.includes("leave") || low.includes("holiday")) {
      setPolicyA(
        "Annual leave is 21 working days per year (Kenya Employment Act). Sick leave is up to 7 days full pay and 7 days half pay with medical note. Submit requests under Self-Service & Leave."
      );
    } else if (low.includes("tsc") || low.includes("conduct") || low.includes("compliance")) {
      setPolicyA(
        "All teaching staff must maintain an active TSC registration, DCI Certificate of Good Conduct, and annual Child Safeguarding Policy e-signature in the Compliance Vault."
      );
    } else if (low.includes("onboard")) {
      setPolicyA(
        "New hires complete 3 tracks: Equipment & IT provisioning, Policy & E-Signature (Safeguarding + Code of Conduct), and HR Checklist verification."
      );
    } else {
      setPolicyA(
        "Moi Educational Centre HR Policy: Ask about annual/sick leave, TSC & compliance requirements, onboarding checklists, or shift/overtime approvals."
      );
    }
  }

  const pendingLeave = data.leaveRequests.filter((l) => l.status === "Pending").length;
  const openOnboard = data.onboarding.filter((o) => !o.done).length;
  const complianceAlerts = data.complianceDocs.filter((d) => d.status !== "Valid").length;

  return (
    <div className="flex flex-col gap-6 max-w-[1260px] mx-auto">
      <DashboardHeroBanner role="hr_officer">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <span className="inline-flex items-center rounded-full bg-[var(--mec-purple-tint)] px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.05em] text-[#7720E9] backdrop-blur-sm">
                Human Resources
              </span>
              <span className="inline-flex items-center rounded-full bg-[var(--mec-blue-tint)] px-2.5 py-0.5 text-[11px] font-medium text-[#2457C5] backdrop-blur-sm">
                HR OFFICER
              </span>
            </div>

            <h1 className="m-0 text-[26px] sm:text-[30px] leading-[34px] sm:leading-[38px] font-semibold tracking-[-0.02em] text-[var(--mec-ink)]">
              HR Dashboard
            </h1>
            <p className="m-0 mt-1 text-[14px] leading-[22px] text-[var(--mec-muted)] max-w-[680px]">
              Hiring pipelines, onboarding checklists, staff directory, leave tracking, performance, compliance vault and workforce analytics.
            </p>
          </div>
        </div>

        <div className="mt-5 pt-4 border-t border-[var(--mec-line)]/80 flex flex-wrap items-center gap-2">
          <span className="text-[11.5px] font-semibold uppercase tracking-[0.05em] text-[var(--mec-muted)] mr-1">
            HR Recruitment:
          </span>
          <Link
            href="/hr/recruitment"
            className="inline-flex items-center gap-1.5 rounded-full bg-[#7720E9] px-3.5 py-1.5 text-[12px] font-semibold !text-white no-underline hover:bg-[#6315CB] transition-colors"
          >
            <BarChart3 className="w-3.5 h-3.5" />
            Recruitment Overview
          </Link>
          <Link
            href="/hr/staff-applications"
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--mec-blue-tint)] px-3.5 py-1.5 text-[12px] font-semibold text-[#2457C5] no-underline hover:bg-[#2457C5] hover:text-white transition-colors"
          >
            <Briefcase className="w-3.5 h-3.5" />
            Staff Applications
          </Link>
          <Link
            href="/hr/talent-pool"
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--mec-line-strong)] bg-[var(--mec-surface)]/85 backdrop-blur-sm px-3.5 py-1.5 text-[12px] font-semibold text-[var(--mec-ink)] no-underline hover:border-[#7720E9] transition-colors"
          >
            <UserSearch className="w-3.5 h-3.5" />
            Talent Pool
          </Link>
          <Link
            href="/website-leads"
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--mec-line-strong)] bg-[var(--mec-surface)]/85 backdrop-blur-sm px-3.5 py-1.5 text-[12px] font-semibold text-[var(--mec-ink)] no-underline hover:border-[#2457C5] transition-colors"
          >
            <Globe className="w-3.5 h-3.5" />
            Website Careers Leads
          </Link>
        </div>
      </DashboardHeroBanner>

      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          label="Directory headcount"
          value={String(data.employees.length)}
          caption="Active staff profiles"
          icon={<Users className="w-4 h-4" aria-hidden="true" />}
          accent="purple"
        />
        <MetricCard
          label="Recruiting pipeline"
          value={String(data.candidates.length)}
          caption="Active hiring candidates"
          icon={<Briefcase className="w-4 h-4" aria-hidden="true" />}
          accent="blue"
        />
        <MetricCard
          label="Leave & onboarding"
          value={String(pendingLeave)}
          caption={`Pending leave · ${openOnboard} onboarding tasks open`}
          icon={<CalendarClock className="w-4 h-4" aria-hidden="true" />}
          accent="blue"
        />
        <MetricCard
          label="Compliance vault"
          value={String(complianceAlerts)}
          caption="Items requiring review"
          valueClassName={
            complianceAlerts > 0 ? "text-[var(--mec-overdue-fg)]" : "text-[var(--mec-ink)]"
          }
          icon={<ShieldAlert className="w-4 h-4" aria-hidden="true" />}
          accent={complianceAlerts > 0 ? "red" : "green"}
        />
      </div>

      {/* Segmented Module Tabs */}
      <div
        role="tablist"
        aria-label="HR modules"
        className="flex flex-wrap gap-1.5 rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-1.5 shadow-[var(--mec-shadow-xs)]"
      >
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`min-h-[36px] rounded-[10px] px-3.5 text-[13px] font-medium border-0 cursor-pointer transition-all ${
              tab === t.id
                ? "bg-[#7720E9] text-white shadow-[0_2px_8px_rgba(119,32,233,0.24)]"
                : "bg-transparent text-[var(--mec-muted)] hover:bg-[var(--mec-page)] hover:text-[var(--mec-ink)]"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* 1. Hiring & Candidate Pipeline */}
      {tab === "hiring" && (
        <Card className="flex flex-col gap-5">
          <CardHeader
            title="Hiring & Candidate Pipeline"
            subtitle="Track applicants by requisition, stage, and interview notes."
          />

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!candName.trim() || !candRole.trim()) return;
              void postAction({
                action: "add_candidate",
                name: candName,
                roleTitle: candRole,
                department: candDept,
              });
              setCandName("");
              setCandRole("");
            }}
            className="grid grid-cols-1 sm:grid-cols-4 gap-3 bg-[var(--mec-surface-subtle)] p-4 rounded-[12px] border border-[var(--mec-line)]"
          >
            <Input
              value={candName}
              onChange={(e) => setCandName(e.target.value)}
              placeholder="Candidate full name"
              required
            />
            <Input
              value={candRole}
              onChange={(e) => setCandRole(e.target.value)}
              placeholder="Position (e.g. Math Teacher)"
              required
            />
            <Input
              value={candDept}
              onChange={(e) => setCandDept(e.target.value)}
              placeholder="Department"
            />
            <Button type="submit" loading={busy}>
              <Plus className="w-4 h-4" aria-hidden="true" />
              Add candidate
            </Button>
          </form>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {data.candidates.map((c) => (
              <div
                key={c.id}
                className="rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-4 flex flex-col justify-between gap-3.5"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[15px] font-semibold text-[var(--mec-ink)]">
                      {c.name}
                    </span>
                    <span className="rounded-full bg-[var(--mec-purple-tint)] px-2.5 py-0.5 text-[11px] font-semibold text-[#7720E9]">
                      {c.requisitionCode}
                    </span>
                  </div>
                  <div className="text-[13px] text-[var(--mec-muted)] mt-1">
                    {c.roleTitle} · {c.department}
                  </div>
                  {c.notes && (
                    <p className="m-0 mt-2 text-[12.5px] leading-[19px] text-[var(--mec-muted)]">
                      {c.notes}
                    </p>
                  )}
                </div>
                <Select
                  aria-label={`Stage for ${c.name}`}
                  value={c.stage}
                  disabled={busy}
                  onChange={(e) =>
                    void postAction({
                      action: "move_candidate",
                      id: c.id,
                      stage: e.target.value,
                    })
                  }
                  className="!min-h-[38px] text-[13px]"
                >
                  {STAGES.map((s) => (
                    <option key={s.key} value={s.key}>
                      Stage: {s.label}
                    </option>
                  ))}
                </Select>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* 2. Onboarding Workflows */}
      {tab === "onboarding" && (
        <Card>
          <CardHeader
            title="Onboarding Workflows & Checklists"
            subtitle="Equipment/IT requests, policy acknowledgments, and e-signature readiness."
          />
          <ul className="m-0 p-0 list-none divide-y divide-[var(--mec-line)]">
            {data.onboarding.map((item) => (
              <li
                key={item.id}
                className="py-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <label className="flex items-center gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={item.done}
                    disabled={busy}
                    onChange={() =>
                      void postAction({ action: "toggle_onboarding", id: item.id })
                    }
                    className="w-4 h-4 accent-[#7720E9]"
                  />
                  <div>
                    <div
                      className={`text-[14px] font-medium ${
                        item.done
                          ? "line-through text-[var(--mec-muted)]"
                          : "text-[var(--mec-ink)]"
                      }`}
                    >
                      {item.task}
                    </div>
                    <div className="text-[12px] text-[var(--mec-muted)]">
                      {item.employeeName} ({item.roleTitle}) · {item.category}
                    </div>
                  </div>
                </label>
                <StatusPill
                  tone={item.done ? "done" : "due_soon"}
                  label={item.done ? "Completed" : "Pending"}
                />
              </li>
            ))}
          </ul>
        </Card>
      )}

      {/* 3. Employee Directory & Org Chart */}
      {tab === "directory" && (
        <Card>
          <CardHeader
            title="Employee Directory & Reporting Lines"
            subtitle="Centralized staff profiles, departments, reporting hierarchy, and skills."
          />
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {data.employees.map((emp) => (
              <div
                key={emp.id}
                className="rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[15px] font-semibold text-[var(--mec-ink)]">
                    {emp.name}
                  </span>
                  <StatusPill tone="done" label={emp.status} showIcon={false} />
                </div>
                <div className="text-[13px] font-medium text-[#7720E9] mt-1">{emp.title}</div>
                <div className="text-[12.5px] text-[var(--mec-muted)] mt-1.5">
                  Dept: {emp.department} · Reports to:{" "}
                  <strong className="text-[var(--mec-ink)]">{emp.reportsTo}</strong>
                </div>
                <div className="text-[12px] text-[var(--mec-muted)] mt-1.5">
                  Skills: {emp.skills}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* 4. Self-Service Portal & Leave / Shift Tracking */}
      {tab === "leave" && (
        <Card className="flex flex-col gap-5">
          <CardHeader
            title="Self-Service Portal, Shift & Leave Tracking"
            subtitle="Log holidays, sick leave, overtime/shifts, and approve or decline requests."
          />

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!leaveEmp.trim() || !leaveDates.trim()) return;
              void postAction({
                action: "add_leave",
                employeeName: leaveEmp,
                leaveType: "Annual",
                dates: leaveDates,
                days: 1,
              });
              setLeaveEmp("");
              setLeaveDates("");
            }}
            className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-[var(--mec-surface-subtle)] p-4 rounded-[12px] border border-[var(--mec-line)]"
          >
            <Input
              value={leaveEmp}
              onChange={(e) => setLeaveEmp(e.target.value)}
              placeholder="Staff name"
              required
            />
            <Input
              value={leaveDates}
              onChange={(e) => setLeaveDates(e.target.value)}
              placeholder="Dates (e.g. 20–22 Jan 2027)"
              required
            />
            <Button type="submit" loading={busy}>
              <Plus className="w-4 h-4" aria-hidden="true" />
              Log leave / shift
            </Button>
          </form>

          <ul className="m-0 p-0 list-none divide-y divide-[var(--mec-line)]">
            {data.leaveRequests.map((lv) => (
              <li
                key={lv.id}
                className="py-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div>
                  <div className="text-[14px] font-semibold text-[var(--mec-ink)]">
                    {lv.employeeName} · {lv.leaveType}
                  </div>
                  <div className="text-[12.5px] text-[var(--mec-muted)]">
                    {lv.dates} ({lv.days} day{lv.days === 1 ? "" : "s"})
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <StatusPill
                    tone={
                      lv.status === "Approved"
                        ? "done"
                        : lv.status === "Declined"
                          ? "overdue"
                          : "due_soon"
                    }
                    label={lv.status}
                  />
                  {lv.status === "Pending" && (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="blue"
                        disabled={busy}
                        onClick={() =>
                          void postAction({
                            action: "update_leave",
                            id: lv.id,
                            status: "Approved",
                          })
                        }
                      >
                        Approve
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() =>
                          void postAction({
                            action: "update_leave",
                            id: lv.id,
                            status: "Declined",
                          })
                        }
                      >
                        Decline
                      </Button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {/* 5. Performance & Feedback Logs */}
      {tab === "performance" && (
        <Card className="flex flex-col gap-5">
          <CardHeader
            title="Performance & Feedback Logs"
            subtitle="Goals, 360° reviews, training completions, and staff recognition."
          />

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!perfEmp.trim() || !perfSummary.trim()) return;
              void postAction({
                action: "add_performance",
                employeeName: perfEmp,
                kind: "360° Review",
                summary: perfSummary,
              });
              setPerfEmp("");
              setPerfSummary("");
            }}
            className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-[var(--mec-surface-subtle)] p-4 rounded-[12px] border border-[var(--mec-line)]"
          >
            <Input
              value={perfEmp}
              onChange={(e) => setPerfEmp(e.target.value)}
              placeholder="Staff name"
              required
            />
            <Input
              value={perfSummary}
              onChange={(e) => setPerfSummary(e.target.value)}
              placeholder="Goal, review or recognition note"
              required
            />
            <Button type="submit" loading={busy}>
              <Award className="w-4 h-4" aria-hidden="true" />
              Log feedback
            </Button>
          </form>

          <ul className="m-0 p-0 list-none divide-y divide-[var(--mec-line)]">
            {data.performanceLogs.map((p) => (
              <li
                key={p.id}
                className="py-3.5 flex flex-wrap items-baseline justify-between gap-2"
              >
                <div>
                  <span className="rounded-full bg-[var(--mec-purple-tint)] px-2.5 py-0.5 text-[11px] font-semibold text-[#7720E9] mr-2">
                    {p.kind}
                  </span>
                  <strong className="text-[14px] text-[var(--mec-ink)]">{p.employeeName}</strong>
                  <p className="m-0 mt-1 text-[13px] text-[var(--mec-muted)]">{p.summary}</p>
                </div>
                <span className="text-[12px] text-[var(--mec-muted)]">{p.date}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {/* 6. Compliance & Document Vault */}
      {tab === "compliance" && (
        <Card>
          <CardHeader
            title="Compliance & Document Vault"
            subtitle="Contracts, TSC/DCI certifications, expiration alerts, and audit readiness."
            action={
              <span className="inline-flex w-8 h-8 items-center justify-center rounded-[10px] bg-[var(--mec-purple-tint)] text-[#7720E9]">
                <ClipboardCheck className="w-4 h-4" aria-hidden="true" />
              </span>
            }
          />
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr className="border-b border-[var(--mec-line)] text-[11px] uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                  <th className="text-left py-2.5 pr-3 font-semibold">Staff / Group</th>
                  <th className="text-left py-2.5 px-3 font-semibold">Document</th>
                  <th className="text-left py-2.5 px-3 font-semibold">Expires / Due</th>
                  <th className="text-right py-2.5 pl-3 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--mec-line)]">
                {data.complianceDocs.map((d) => (
                  <tr key={d.id} className="hover:bg-[var(--mec-surface-subtle)] transition-colors">
                    <td className="py-3 pr-3 font-medium text-[var(--mec-ink)]">
                      {d.employeeName}
                    </td>
                    <td className="py-3 px-3 text-[var(--mec-muted)]">{d.docName}</td>
                    <td className="py-3 px-3 tabular-nums text-[var(--mec-muted)]">
                      {d.expiresOn}
                    </td>
                    <td className="py-3 pl-3 text-right">
                      <StatusPill
                        tone={
                          d.status === "Valid"
                            ? "done"
                            : d.status === "Expiring Soon"
                              ? "due_soon"
                              : "overdue"
                        }
                        label={d.status}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* 7. Workforce Analytics & Policy Assistant */}
      {tab === "analytics" && (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <Card>
            <CardHeader
              title="Workforce Analytics"
              subtitle="Headcount by status, retention stability, and onboarding completion."
              action={
                <span className="inline-flex w-8 h-8 items-center justify-center rounded-[10px] bg-[var(--mec-purple-tint)] text-[#7720E9]">
                  <UserCheck className="w-4 h-4" aria-hidden="true" />
                </span>
              }
            />
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between rounded-[12px] bg-[var(--mec-surface-subtle)] p-3.5 border border-[var(--mec-line)]">
                <span className="text-[13px] text-[var(--mec-muted)]">Total active headcount</span>
                <strong className="text-[16px] tabular-nums text-[var(--mec-ink)]">
                  {data.employees.length}
                </strong>
              </div>
              <div className="flex items-center justify-between rounded-[12px] bg-[var(--mec-surface-subtle)] p-3.5 border border-[var(--mec-line)]">
                <span className="text-[13px] text-[var(--mec-muted)]">Estimated turnover risk</span>
                <strong className="text-[14px] text-[var(--mec-done-fg)]">Low (0 flagged)</strong>
              </div>
              <div className="flex items-center justify-between rounded-[12px] bg-[var(--mec-surface-subtle)] p-3.5 border border-[var(--mec-line)]">
                <span className="text-[13px] text-[var(--mec-muted)]">Onboarding completion</span>
                <strong className="text-[16px] tabular-nums text-[var(--mec-ink)]">
                  {data.onboarding.filter((o) => o.done).length} / {data.onboarding.length}
                </strong>
              </div>
            </div>
          </Card>

          <Card>
            <CardHeader
              title="HR Policy Assistant"
              subtitle="Instant answers on leave, TSC compliance, and onboarding procedures."
              action={
                <span className="inline-flex w-8 h-8 items-center justify-center rounded-[10px] bg-[var(--mec-blue-tint)] text-[#2457C5]">
                  <Bot className="w-4 h-4" aria-hidden="true" />
                </span>
              }
            />
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handlePolicyAsk(policyQ);
              }}
              className="flex gap-2"
            >
              <Input
                value={policyQ}
                onChange={(e) => setPolicyQ(e.target.value)}
                placeholder="Ask e.g. How many annual leave days? Or TSC compliance?"
              />
              <Button type="submit">Ask</Button>
            </form>
            {policyA && (
              <div className="mt-3.5 rounded-[12px] bg-[var(--mec-purple-tint)] border border-[var(--mec-purple-border)] p-3.5 text-[13px] text-[var(--mec-ink)] flex items-start gap-2.5">
                <CheckCircle2
                  className="w-4 h-4 text-[#7720E9] shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <span>{policyA}</span>
              </div>
            )}
          </Card>
        </section>
      )}
    </div>
  );
}
