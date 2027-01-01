"use client";

import React from "react";
import Link from "next/link";
import {
  ArrowRight,
  Briefcase,
  FileText,
  Globe,
  History,
  UserSearch,
} from "lucide-react";
import {
  Card,
  CardHeader,
  EmptyState,
  MetricCard,
  PageHeader,
  StatusPill,
} from "@/components/ui/primitives";
import { formatDateTimeNairobi } from "@/lib/format";
import type {
  HrApplicationStatus,
  HrRecruitmentOverviewData,
} from "@/lib/leads-constants";

function appStatusTone(st: HrApplicationStatus) {
  if (st === "Selected" || st === "Shortlisted") return "done" as const;
  if (st === "Unsuccessful" || st === "Withdrawn") return "overdue" as const;
  if (st === "Interview Stage" || st === "Under Review") return "due_soon" as const;
  return "purple" as const;
}

export function HrRecruitmentOverviewClient({
  data,
}: {
  data: HrRecruitmentOverviewData;
}) {
  const maxStage = Math.max(1, ...data.byStatus.map((s) => s.count));

  return (
    <div className="flex flex-col gap-6 max-w-[1280px] mx-auto">
      <PageHeader
        eyebrow="Human Resources · Recruitment & Talent Intelligence"
        title="Recruitment Overview"
        subtitle="Live overview of staff job applications, talent pool profiles, encrypted CVs, and website recruitment submissions."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/hr/staff-applications"
              className="inline-flex items-center gap-1.5 min-h-[38px] px-4 rounded-[10px] bg-[#7720E9] text-white text-[13px] font-medium no-underline hover:bg-[#6216C7] hover:text-white"
            >
              <Briefcase className="w-4 h-4" />
              Staff Applications
            </Link>
            <Link
              href="/hr/talent-pool"
              className="inline-flex items-center gap-1.5 min-h-[38px] px-4 rounded-[10px] bg-[#2457C5] text-white text-[13px] font-medium no-underline hover:bg-[#1B469F] hover:text-white"
            >
              <UserSearch className="w-4 h-4" />
              Talent Pool
            </Link>
          </div>
        }
      />

      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          label="Staff Applications"
          value={String(data.totalApplications)}
          caption="Active vacancy applications"
          icon={<Briefcase className="w-4 h-4" aria-hidden="true" />}
          accent="purple"
        />
        <MetricCard
          label="Talent Pool Candidates"
          value={String(data.talentPoolCount)}
          caption="Searchable candidate database"
          icon={<UserSearch className="w-4 h-4" aria-hidden="true" />}
          accent="blue"
        />
        <MetricCard
          label="Website Sourced"
          value={String(data.websiteSourcedCount)}
          caption="Captured from MEC website"
          icon={<Globe className="w-4 h-4" aria-hidden="true" />}
          accent="green"
        />
        <MetricCard
          label="Encrypted Candidate Docs"
          value={String(data.documentsStored)}
          caption="CVs & certificates in vault"
          icon={<FileText className="w-4 h-4" aria-hidden="true" />}
          accent="purple"
        />
      </div>

      {/* Recruitment Funnel + Department Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <Card>
          <CardHeader
            title="Applications by Recruitment Stage"
            subtitle="Live counts across all 7 staff application statuses."
          />
          <div className="flex flex-col gap-3">
            {data.byStatus.map((row) => {
              const pct = Math.round((row.count / maxStage) * 100);
              return (
                <div key={row.status} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between text-[13px]">
                    <span className="font-medium text-[var(--mec-ink)]">{row.status}</span>
                    <strong className="tabular-nums text-[var(--mec-ink)]">{row.count}</strong>
                  </div>
                  <div className="h-2 w-full rounded-full bg-[var(--mec-purple-tint)] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#7720E9] transition-all"
                      style={{ width: `${row.count > 0 ? Math.max(6, pct) : 0}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </Card>

        <Card>
          <CardHeader
            title="Applications by Department"
            subtitle="Distribution of incoming candidates across MEC departments."
          />
          {data.byDepartment.length === 0 ? (
            <EmptyState
              icon={<Briefcase className="w-5 h-5" />}
              title="No department data yet"
              description="Staff applications received from the MEC website or logged by HR will appear here."
              className="border-0 bg-transparent py-6"
            />
          ) : (
            <div className="flex flex-col gap-2.5">
              {data.byDepartment.map((d) => (
                <div
                  key={d.department}
                  className="flex items-center justify-between rounded-[10px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] px-3.5 py-2.5 text-[13px]"
                >
                  <span className="font-medium text-[var(--mec-ink)]">{d.department}</span>
                  <span className="inline-flex items-center rounded-full bg-[var(--mec-blue-tint)] px-2.5 py-0.5 text-[12px] font-semibold text-[#2457C5]">
                    {d.count}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Recent Staff Applications & Recent Talent Pool */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <Card>
          <CardHeader
            title="Recent Staff Applications"
            action={
              <Link
                href="/hr/staff-applications"
                className="inline-flex items-center gap-1 text-[12.5px] font-medium text-[#7720E9] no-underline"
              >
                View all <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            }
          />
          {data.recentApplications.length === 0 ? (
            <EmptyState
              icon={<Briefcase className="w-5 h-5" />}
              title="No staff applications yet"
              description="Website career applications sync here automatically."
              className="border-0 bg-transparent py-6"
            />
          ) : (
            <div className="divide-y divide-[var(--mec-line)]">
              {data.recentApplications.map((app) => (
                <div key={app.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-[var(--mec-ink)] truncate">
                      {app.fullName} — {app.jobPosition}
                    </div>
                    <div className="text-[11.5px] text-[var(--mec-muted)]">
                      {app.applicationCode} · {app.department} · {app.documents.length} doc(s)
                    </div>
                  </div>
                  <StatusPill tone={appStatusTone(app.status)} label={app.status} />
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card>
          <CardHeader
            title="Recent Talent Pool Submissions"
            action={
              <Link
                href="/hr/talent-pool"
                className="inline-flex items-center gap-1 text-[12.5px] font-medium text-[#2457C5] no-underline"
              >
                Open Talent Pool <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            }
          />
          {data.recentTalentPool.length === 0 ? (
            <EmptyState
              icon={<UserSearch className="w-5 h-5" />}
              title="Talent Pool is empty"
              description="General submissions from the MEC website Talent Pool form sync here automatically."
              className="border-0 bg-transparent py-6"
            />
          ) : (
            <div className="divide-y divide-[var(--mec-line)]">
              {data.recentTalentPool.map((c) => (
                <div key={c.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-[var(--mec-ink)] truncate">
                      {c.fullName}
                    </div>
                    <div className="text-[11.5px] text-[var(--mec-muted)] truncate">
                      {c.highestQualification || "Qualification TBC"} ·{" "}
                      {c.specialisation || c.departmentInterest || "General"}
                    </div>
                  </div>
                  <span className="text-[11.5px] font-medium text-[#2457C5] shrink-0">
                    {c.linkedApplications.length} linked app(s)
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Recent Website-to-HR Sync History */}
      {data.recentTransfers.length > 0 && (
        <Card>
          <CardHeader
            title="Website → HR Automatic Capture Activity"
            subtitle="Traceable transfer history of recruitment records synced from Website Leads."
          />
          <div className="divide-y divide-[var(--mec-line)]">
            {data.recentTransfers.map((h) => (
              <div
                key={h.id}
                className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12.5px]"
              >
                <div className="flex items-center gap-2">
                  <History className="w-3.5 h-3.5 text-[#7720E9]" />
                  <span className="font-medium text-[var(--mec-ink)]">{h.notes}</span>
                </div>
                <span className="text-[11.5px] text-[var(--mec-muted)]">
                  {formatDateTimeNairobi(h.createdAt)}
                </span>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
