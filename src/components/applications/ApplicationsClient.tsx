"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  BookOpen,
  ClipboardList,
  Globe,
  GraduationCap,
  Search,
} from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  FieldLabel,
  Input,
  NotificationBanner,
  PageHeader,
  Select,
  StatusPill,
} from "@/components/ui/primitives";
import { formatDateNairobi } from "@/lib/format";
import { pickCurrentDefaultIntake } from "@/lib/current-intake";
import {
  validateEmailField,
  validateNameField,
  validatePhoneField,
} from "@/lib/validation";
import { InterviewTrackerPanel } from "@/components/applications/InterviewTrackerPanel";
import { ConvertToApplicationButton } from "@/components/applications/ConvertToApplicationButton";
import type { InterviewTrackerData } from "@/server/services/interview-tracker-service";

export interface ApplicationListItem {
  applicationId: string;
  familyId: string;
  reference: string;
  guardianName: string;
  guardianPhone: string;
  childName: string | null;
  stage: string;
  sectionSlug: string;
  sectionName: string;
  gradeName: string;
  intakeName: string;
  formStatus: "not_started" | "in_progress" | "submitted";
  submittedAt: string | null;
}

export interface ApplicationMetaOption {
  grades: Array<{
    id: string;
    name: string;
    sectionSlug: string;
    sectionName: string;
  }>;
  intakes: Array<{
    id: string;
    name: string;
    curriculum: string;
    year: number;
    term: number;
    isDefault: boolean;
  }>;
}

const STATUS_META = {
  not_started: { tone: "on_track", label: "Not started" },
  in_progress: { tone: "info", label: "In progress" },
  submitted: { tone: "done", label: "Submitted" },
} as const;

const SECTION_TABS = [
  { id: "all", label: "All sections" },
  { id: "cambridge", label: "Cambridge Education" },
  { id: "senior", label: "Senior School" },
  { id: "junior", label: "Junior School" },
  { id: "primary", label: "Primary" },
  { id: "pre-school", label: "Pre-School" },
] as const;

type PdfFormType = "general" | "cambridge" | "senior";

function isCambridgeGrade(name: string): boolean {
  return name.toLowerCase().startsWith("cambridge");
}

export function ApplicationsClient({
  items,
  meta,
  interviewTracker,
  canEditInterviewTracker = false,
}: {
  items: ApplicationListItem[];
  meta: ApplicationMetaOption;
  interviewTracker?: InterviewTrackerData;
  canEditInterviewTracker?: boolean;
}) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<"forms" | "interviews">("forms");

  // Direct application launcher state (follows official MEC PDF forms directly — no enquiry required)
  const [pdfType, setPdfType] = useState<PdfFormType>("general");
  const defaultIntake =
    meta.intakes.find((i) => i.isDefault)?.id ?? meta.intakes[0]?.id ?? "";

  const availableGrades = useMemo(() => {
    if (pdfType === "senior") {
      return meta.grades.filter((g) => g.sectionSlug === "senior");
    }
    if (pdfType === "cambridge") {
      return meta.grades.filter((g) => isCambridgeGrade(g.name));
    }
    return meta.grades.filter(
      (g) => g.sectionSlug !== "senior" && !isCambridgeGrade(g.name)
    );
  }, [meta.grades, pdfType]);

  const [gradeId, setGradeId] = useState(
    () =>
      meta.grades.find(
        (g) => g.sectionSlug !== "senior" && !isCambridgeGrade(g.name)
      )?.id ??
      meta.grades[0]?.id ??
      ""
  );
  const [intakeId, setIntakeId] = useState(defaultIntake);
  const [childName, setChildName] = useState("");
  const [guardianName, setGuardianName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  // Existing applications list filter state
  const [query, setQuery] = useState("");
  const [sectionFilter, setSectionFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const availableIntakes = useMemo(
    () =>
      pdfType === "cambridge"
        ? meta.intakes.filter(
          (i) => i.curriculum === "cambridge" || i.name.toLowerCase().startsWith("cambridge")
        )
        : meta.intakes.filter(
          (i) => i.curriculum !== "cambridge" && !i.name.toLowerCase().startsWith("cambridge")
        ),
    [meta.intakes, pdfType]
  );

  function handleSelectPdfType(next: PdfFormType) {
    setPdfType(next);
    const matching =
      next === "senior"
        ? meta.grades.filter((g) => g.sectionSlug === "senior")
        : next === "cambridge"
          ? meta.grades.filter((g) => isCambridgeGrade(g.name))
          : meta.grades.filter(
            (g) => g.sectionSlug !== "senior" && !isCambridgeGrade(g.name)
          );
    if (matching.length > 0 && !matching.some((g) => g.id === gradeId)) {
      setGradeId(matching[0].id);
    }
    const nextIntake = pickCurrentDefaultIntake(
      meta.intakes,
      new Date(),
      next === "cambridge" ? "cambridge" : "cbc"
    );
    if (nextIntake) {
      setIntakeId(nextIntake.id);
    }
  }

  async function handleStartDirectApplication(e: React.FormEvent) {
    e.preventDefault();
    setStartError(null);
    setStarting(true);
    try {
      const res = await fetch("/api/applications/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          childName: childName.trim(),
          guardianName: guardianName.trim(),
          phone: phone.trim(),
          email: email.trim() || undefined,
          gradeId,
          intakeId,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setStartError(json.error ?? "Could not start the application form.");
        return;
      }
      router.push(json.formUrl);
    } catch {
      setStartError("Network error. Please check your connection and try again.");
    } finally {
      setStarting(false);
    }
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (sectionFilter !== "all" && item.sectionSlug !== sectionFilter) return false;
      if (statusFilter !== "all" && item.formStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        item.guardianName.toLowerCase().includes(q) ||
        (item.childName ?? "").toLowerCase().includes(q) ||
        item.reference.toLowerCase().includes(q) ||
        item.guardianPhone.toLowerCase().includes(q)
      );
    });
  }, [items, query, sectionFilter, statusFilter]);

  return (
    <div className="flex flex-col gap-6 max-w-[1180px] mx-auto">
      <PageHeader
        eyebrow="School Applications"
        title="Student Applications & Interviews"
        subtitle="Start a direct Moi Educational Centre application using the official PDF form procedure, or log completed admissions interviews in the Interview Tracker."
      />

      {interviewTracker && (
        <div
          role="tablist"
          aria-label="Applications workspace view"
          className="inline-flex flex-wrap gap-1.5 self-start rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-1.5 shadow-[var(--mec-shadow-xs)]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "forms"}
            onClick={() => setActiveTab("forms")}
            className={`min-h-[36px] rounded-[10px] px-4 text-[13px] font-medium border-0 cursor-pointer transition-all ${activeTab === "forms"
              ? "bg-[#2457C5] text-white shadow-[0_2px_8px_rgba(36,87,197,0.24)]"
              : "bg-transparent text-[var(--mec-muted)] hover:bg-[var(--mec-page)] hover:text-[var(--mec-ink)]"
              }`}
          >
            Application Forms ({items.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "interviews"}
            onClick={() => setActiveTab("interviews")}
            className={`min-h-[36px] rounded-[10px] px-4 text-[13px] font-medium border-0 cursor-pointer transition-all ${activeTab === "interviews"
              ? "bg-[#2457C5] text-white shadow-[0_2px_8px_rgba(36,87,197,0.24)]"
              : "bg-transparent text-[var(--mec-muted)] hover:bg-[var(--mec-page)] hover:text-[var(--mec-ink)]"
              }`}
          >
            Admissions Interview Tracker
          </button>
        </div>
      )}

      {activeTab === "interviews" && interviewTracker ? (
        <InterviewTrackerPanel
          initialData={interviewTracker}
          editable={canEditInterviewTracker}
        />
      ) : (
        <>

          {/* Direct Application Form Launcher (follows the two official MEC PDF forms directly) */}
          <Card>
            <CardHeader
              title="Start a direct school application"
              subtitle="Choose the official MEC application form, enter the learner and parent details, then proceed straight into the full form (biodata, parents, siblings, health, academic history, subjects, documents & M-Pesa fee)."
            />

            {/* Form Selector: Pre-School/Primary/Junior (CBC), Cambridge Year 1-6, and Senior School */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-5">
              <button
                type="button"
                onClick={() => handleSelectPdfType("general")}
                className={`text-left rounded-[14px] border p-4 transition-all cursor-pointer ${pdfType === "general"
                  ? "border-[#2457C5] bg-[var(--mec-purple-tint)] shadow-[0_0_0_1px_#2457C5]"
                  : "border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] hover:border-[#2457C5]/45"
                  }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="inline-flex w-9 h-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--mec-surface)] text-[#2457C5] border border-[var(--mec-line)]">
                      <BookOpen className="w-4 h-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-[14px] font-semibold text-[var(--mec-ink)]">
                        Pre-School, Primary &amp; Junior (CBC)
                      </div>
                      <div className="text-[11.5px] text-[var(--mec-muted)]">
                        Playgroup, Reception, PP1–PP2, Grades 1–9
                      </div>
                    </div>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold shrink-0 ${pdfType === "general"
                      ? "bg-[#2457C5] text-white"
                      : "bg-[var(--mec-on-track-bg)] text-[var(--mec-muted)]"
                      }`}
                  >
                    {pdfType === "general" ? "Selected" : "Select"}
                  </span>
                </div>
                <div className="mt-2.5 text-[11.5px] text-[var(--mec-muted)]">
                  Paybill <strong className="text-[var(--mec-ink)]">522533</strong> · Acct{" "}
                  <strong className="text-[var(--mec-ink)]">7661342#00000</strong> (KES 2,000)
                </div>
              </button>

              <button
                type="button"
                onClick={() => handleSelectPdfType("cambridge")}
                className={`text-left rounded-[14px] border p-4 transition-all cursor-pointer ${pdfType === "cambridge"
                  ? "border-[#2457C5] bg-[var(--mec-purple-tint)] shadow-[0_0_0_1px_#2457C5]"
                  : "border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] hover:border-[#2457C5]/45"
                  }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="inline-flex w-9 h-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--mec-surface)] text-[#2457C5] border border-[var(--mec-line)]">
                      <Globe className="w-4 h-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-[14px] font-semibold text-[var(--mec-ink)]">
                        Cambridge (British International)
                      </div>
                      <div className="text-[11.5px] text-[var(--mec-muted)]">
                        Cambridge Year 1 to Year 6
                      </div>
                    </div>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold shrink-0 ${pdfType === "cambridge"
                      ? "bg-[#2457C5] text-white"
                      : "bg-[var(--mec-on-track-bg)] text-[var(--mec-muted)]"
                      }`}
                  >
                    {pdfType === "cambridge" ? "Selected" : "Select"}
                  </span>
                </div>
                <div className="mt-2.5 text-[11.5px] text-[var(--mec-muted)]">
                  British International track · Paybill{" "}
                  <strong className="text-[var(--mec-ink)]">522533</strong> · Acct{" "}
                  <strong className="text-[var(--mec-ink)]">7661342#00000</strong> (KES 2,000)
                </div>
              </button>

              <button
                type="button"
                onClick={() => handleSelectPdfType("senior")}
                className={`text-left rounded-[14px] border p-4 transition-all cursor-pointer ${pdfType === "senior"
                  ? "border-[#2457C5] bg-[var(--mec-purple-tint)] shadow-[0_0_0_1px_#2457C5]"
                  : "border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] hover:border-[#2457C5]/45"
                  }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="inline-flex w-9 h-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--mec-surface)] text-[#2457C5] border border-[var(--mec-line)]">
                      <GraduationCap className="w-4 h-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-[14px] font-semibold text-[var(--mec-ink)]">
                        Senior School (High School)
                      </div>
                      <div className="text-[11.5px] text-[var(--mec-muted)]">
                        Grades 10–12 · STEM / Social / Arts
                      </div>
                    </div>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold shrink-0 ${pdfType === "senior"
                      ? "bg-[#2457C5] text-white"
                      : "bg-[var(--mec-on-track-bg)] text-[var(--mec-muted)]"
                      }`}
                  >
                    {pdfType === "senior" ? "Selected" : "Select"}
                  </span>
                </div>
                <div className="mt-2.5 text-[11.5px] text-[var(--mec-muted)]">
                  Paybill <strong className="text-[var(--mec-ink)]">522533</strong> · Acct{" "}
                  <strong className="text-[var(--mec-ink)]">7661613#00002</strong> (KES 2,000)
                </div>
              </button>
            </div>

            {startError && (
              <NotificationBanner
                tone="error"
                onDismiss={() => setStartError(null)}
                className="mb-4"
              >
                {startError}
              </NotificationBanner>
            )}

            <form
              onSubmit={handleStartDirectApplication}
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
            >
              <div>
                <FieldLabel htmlFor="app-grade" required>
                  Grade applying for
                </FieldLabel>
                <Select
                  id="app-grade"
                  required
                  value={gradeId}
                  onChange={(e) => setGradeId(e.target.value)}
                >
                  {availableGrades.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.sectionName} — {g.name}
                    </option>
                  ))}
                </Select>
              </div>

              <div>
                <FieldLabel htmlFor="app-intake" required>
                  Commencing intake
                </FieldLabel>
                <Select
                  id="app-intake"
                  required
                  value={intakeId}
                  onChange={(e) => setIntakeId(e.target.value)}
                >
                  {availableIntakes.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </Select>
              </div>

              <div>
                <FieldLabel htmlFor="app-child" required>
                  Learner&apos;s full name
                </FieldLabel>
                <Input
                  id="app-child"
                  required
                  maxLength={160}
                  aria-invalid={childName.length > 0 && Boolean(validateNameField(childName, "Learner's full name"))}
                  value={childName}
                  onChange={(e) => setChildName(e.target.value)}
                  placeholder="Surname and other names"
                />
                {childName.length > 0 && validateNameField(childName, "Learner's full name") && (
                  <p className="mt-1 mb-0 text-[12px] text-[#C4251D]">
                    {validateNameField(childName, "Learner's full name")}
                  </p>
                )}
              </div>

              <div>
                <FieldLabel htmlFor="app-guardian" required>
                  Parent / Guardian full name
                </FieldLabel>
                <Input
                  id="app-guardian"
                  required
                  maxLength={160}
                  aria-invalid={guardianName.length > 0 && Boolean(validateNameField(guardianName, "Parent / Guardian name"))}
                  value={guardianName}
                  onChange={(e) => setGuardianName(e.target.value)}
                  placeholder="Father / Mother / Guardian name"
                />
                {guardianName.length > 0 && validateNameField(guardianName, "Parent / Guardian name") && (
                  <p className="mt-1 mb-0 text-[12px] text-[#C4251D]">
                    {validateNameField(guardianName, "Parent / Guardian name")}
                  </p>
                )}
              </div>

              <div>
                <FieldLabel htmlFor="app-phone" required>
                  Cell phone number
                </FieldLabel>
                <Input
                  id="app-phone"
                  type="tel"
                  required
                  maxLength={32}
                  aria-invalid={phone.length > 0 && Boolean(validatePhoneField(phone, true))}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="e.g. 0700 000 318"
                />
                {phone.length > 0 && validatePhoneField(phone, true) && (
                  <p className="mt-1 mb-0 text-[12px] text-[#C4251D]">
                    {validatePhoneField(phone, true)}
                  </p>
                )}
              </div>

              <div>
                <FieldLabel htmlFor="app-email">Email address (optional)</FieldLabel>
                <Input
                  id="app-email"
                  type="email"
                  maxLength={180}
                  aria-invalid={email.length > 0 && Boolean(validateEmailField(email, false))}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="parent@example.com"
                />
                {email.length > 0 && validateEmailField(email, false) && (
                  <p className="mt-1 mb-0 text-[12px] text-[#C4251D]">
                    {validateEmailField(email, false)}
                  </p>
                )}
              </div>

              <div className="sm:col-span-2 lg:col-span-3 flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--mec-line)]">
                <p className="m-0 text-[12.5px] text-[var(--mec-muted)]">
                  Opens the complete multi-step official{" "}
                  <strong className="text-[var(--mec-ink)]">
                    {pdfType === "senior"
                      ? "Senior School (4-page)"
                      : pdfType === "cambridge"
                        ? "Cambridge Primary (Year 1 – Year 6)"
                        : "Pre-School, Primary & Junior (3-page)"}
                  </strong>{" "}
                  application form immediately.
                </p>
                <Button type="submit" loading={starting}>
                  Open Official Application Form
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </Button>
              </div>
            </form>
          </Card>

          {/* Existing Applications List */}
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="m-0 text-[17px] leading-[24px] font-semibold text-[var(--mec-ink)]">
                Existing &amp; In-Progress Applications ({items.length})
              </h2>
            </div>

            <Card className="!p-4 flex flex-col gap-3.5">
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative flex-1 min-w-[240px]">
                  <Search
                    className="w-4 h-4 text-[var(--mec-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search by parent name, child name, phone, or reference..."
                    aria-label="Search applications"
                    className="w-full min-h-[42px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] pl-10 pr-3.5 text-[14px] text-[var(--mec-ink)] placeholder:text-[var(--mec-muted)] focus:border-[#2457C5]"
                  />
                </div>

                <select
                  aria-label="Application status"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="min-h-[42px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3.5 text-[13px] font-medium text-[var(--mec-ink)]"
                >
                  <option value="all">All statuses ({items.length})</option>
                  <option value="not_started">
                    Not started ({items.filter((i) => i.formStatus === "not_started").length})
                  </option>
                  <option value="in_progress">
                    In progress ({items.filter((i) => i.formStatus === "in_progress").length})
                  </option>
                  <option value="submitted">
                    Submitted ({items.filter((i) => i.formStatus === "submitted").length})
                  </option>
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {SECTION_TABS.map((tab) => {
                  const active = sectionFilter === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setSectionFilter(tab.id)}
                      className={`min-h-[34px] rounded-full px-3.5 text-[12px] font-medium border-0 cursor-pointer transition-colors ${active
                        ? "bg-[#2457C5] text-white"
                        : "bg-[var(--mec-page)] text-[var(--mec-muted)] hover:text-[var(--mec-ink)]"
                        }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </Card>

            {filtered.length === 0 ? (
              <EmptyState
                icon={<ClipboardList className="w-5 h-5" aria-hidden="true" />}
                title={
                  items.length === 0
                    ? "No applications submitted yet"
                    : "No applications match your filter"
                }
                description="Use the form above to start a direct Pre-School, Primary, Junior, or Senior School application right away."
              />
            ) : (
              <div className="grid grid-cols-1 gap-3">
                {filtered.map((item) => {
                  const metaStatus = STATUS_META[item.formStatus];
                  const actionLabel =
                    item.formStatus === "submitted"
                      ? "View submitted form"
                      : item.formStatus === "in_progress"
                        ? "Continue application"
                        : "Fill in application";
                  return (
                    <div
                      key={item.applicationId}
                      className="rounded-[16px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4 shadow-[var(--mec-shadow-xs)] hover:border-[#2457C5]/40 transition-all"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[15.5px] font-semibold text-[var(--mec-ink)]">
                            {item.childName || "Learner name TBC"}
                          </span>
                          <span className="text-[12px] font-medium text-[var(--mec-muted)]">
                            · {item.reference}
                          </span>
                          <StatusPill tone={metaStatus.tone} label={metaStatus.label} />
                        </div>
                        <div className="mt-1 text-[13px] text-[var(--mec-muted)]">
                          Parent/Guardian:{" "}
                          <strong className="font-medium text-[var(--mec-ink)]">
                            {item.guardianName}
                          </strong>{" "}
                          ({item.guardianPhone})
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[12px] text-[var(--mec-muted)]">
                          <span className="rounded-full bg-[var(--mec-purple-tint)] px-2.5 py-0.5 font-medium text-[#2457C5]">
                            {item.sectionName}
                          </span>
                          <span>{item.gradeName}</span>
                          <span>· {item.intakeName}</span>
                          {item.submittedAt && (
                            <span>· Submitted {formatDateNairobi(item.submittedAt)}</span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                        <Link
                          href={`/families/${item.familyId}`}
                          className="inline-flex min-h-[38px] items-center rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3.5 text-[13px] font-medium text-[var(--mec-ink)] no-underline hover:border-[#2457C5] hover:text-[#2457C5] transition-colors"
                        >
                          Family record
                        </Link>
                        {item.formStatus === "not_started" &&
                          (item.stage === "new" ||
                            item.stage === "contacted" ||
                            item.stage === "qualified") ? (
                          <ConvertToApplicationButton
                            applicationId={item.applicationId}
                            label="Turn into Application"
                            variant="primary"
                            size="sm"
                            className="!min-h-[38px] !px-4 !text-[13px]"
                          />
                        ) : (
                          <Link
                            href={`/families/${item.familyId}/application-form/${item.applicationId}`}
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[10px] bg-[#2457C5] px-4 text-[13px] font-medium text-white no-underline hover:bg-[#1B469F] hover:text-white transition-colors"
                          >
                            {actionLabel}
                            <ArrowRight className="w-4 h-4" aria-hidden="true" />
                          </Link>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
