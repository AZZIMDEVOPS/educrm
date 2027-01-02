"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  MessageReleaseCard,
  type QueueMessageItem,
} from "@/components/messaging/MessageReleaseCard";
import {
  WriteMessagePanel,
  type ReplyToInboundContext,
} from "@/components/messaging/WriteMessagePanel";
import { StartSequenceModal } from "@/components/families/StartSequenceModal";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRightLeft,
  Check,
  Clock,
  FileText,
  GitCommitHorizontal,
  Home,
  Lock,
  Mail,
  Pencil,
  Phone,
  Plus,
  ShieldAlert,
  UserCheck,
} from "lucide-react";
import {
  Button,
  Card,
  Input,
  Select,
  StatusPill,
} from "@/components/ui/primitives";
import {
  formatDateNairobi,
  formatDateTimeNairobi,
  formatPhoneDisplay,
  formatWeekdayDateNairobi,
} from "@/lib/format";
import type {
  ActivityFilter,
  FamilyRecordPermissions,
} from "@/server/services/family-service";
import type { PossibleFamilyMatch } from "@/server/services/dedup-service";
import { CopyLinkButton } from "@/components/qr/CopyLinkButton";
import { flagLabels } from "@/lib/family-flags";
import type { DataRequestRow } from "@/server/services/data-request-service";
import { FamilyDataRequestsCard } from "./FamilyDataRequestsCard";
import { FamilyFlagsCard, type FamilyFlagsView, FlagPills } from "./FamilyFlagsCard";
import { FamilyMergeModal } from "./FamilyMergeModal";
import { ApplicationFormSection } from "./ApplicationFormSection";
import type { ApplicationFormSummary } from "@/server/services/application-form-service";
import {
  ChildDocumentsSection,
  type DocumentItemView,
} from "./ChildDocumentsSection";
import {
  ChildVisitsAssessmentsSection,
  type AssessmentItemView,
  type VisitItemView,
} from "./ChildVisitsAssessmentsSection";
import {
  FamilyRecordActionPanels,
  type TopActionPanel,
} from "./FamilyRecordActionPanels";
import {
  MoveStageModal,
  type GradeSelectOption,
  type IntakeSelectOption,
  type LostReasonOption,
  type MoveStageApplicationInfo,
  type WaitlistPromptInfo,
} from "@/components/pipeline/MoveStageModal";
import type { ApplicationStage } from "@/lib/pipeline-stages";
import { SocialReplyRow } from "./SocialReplyRow";

export interface FamilyRecordData {
  family: {
    id: string;
    displayName: string;
    estate: string | null;
    ownerId: string | null;
    ownerName: string;
    ownerStatus: string | null;
    firstHeardLabel: string | null;
    firstHeardAt: string;
    laterTouches: string[];
    createdAt: string;
  };
  /** Null for Front Office. */
  flags: FamilyFlagsView | null;
  /** Null for roles that may not see data requests. */
  dataRequests: { rows: DataRequestRow[]; canRecord: boolean } | null;
  permissions: FamilyRecordPermissions;
  nextStep: {
    id: string;
    applicationId: string;
    type: string;
    title: string;
    dueAt: string;
    ownerName: string;
  } | null;
  guardians: Array<{
    id: string;
    name: string;
    relationship: string;
    isPrimary: boolean;
    phonePrimary: string | null;
    email: string | null;
    estate: string | null;
    preferredChannel: string | null;
    preferredLanguage: string;
    preferredTimeNote: string | null;
    contactBasis?: string | null;
    contactBasisAt?: string | null;
    optedOutAll: boolean;
    optedOutAt: string | null;
    referral?: { code: string | null; link: string | null; referredFamilies: number } | null;
  }>;
  consent: {
    optedOutAll: boolean;
    admissionsAgreed: boolean;
    marketingAgreed: boolean;
    pendingDraftConsent?: {
      at: string;
      wordingVersion: string;
      wordingText: string;
    } | null;
    latestSummary: {
      guardianName: string;
      channel: string;
      at: string;
      wordingVersion: string;
      wordingText: string;
    } | null;
    ledger: Array<{
      id: string;
      guardianName: string;
      purpose: string;
      channel: string;
      action: string;
      wordingVersion: string;
      wordingText: string;
      createdAt: string;
    }>;
  } | null;
  children: Array<{
    applicationId: string;
    reference: string;
    childId: string;
    childName: string;
    currentSchool?: string | null;
    gradeId?: string | null;
    gradeName: string;
    gradeNotSure?: boolean;
    sectionSlug?: string | null;
    sectionName: string;
    intakeId?: string | null;
    intakeName: string;
    intakeNotSure?: boolean;
    stage: string;
    stageLabel: string;
    offerIssuedAt?: string | null;
    offerExpiresAt?: string | null;
    offerLapsedAt?: string | null;
    acceptedAt?: string | null;
    acceptanceMethod?: string | null;
    acceptanceFeePaid?: boolean;
    admissionNumber?: string | null;
    waitlistPosition?: number | null;
    lostReasonLabel?: string | null;
    lostReasonNote?: string | null;
    isPartFinished?: boolean;
    possibleDuplicateFamilyId?: string | null;
    enquiryDetails?: {
      currentSchool: string | null;
      childAgeText: string | null;
      curriculum: string | null;
      pathway: string | null;
      referralCodeRaw: string | null;
      referralRecognised: boolean;
      referralIsOwnCode: boolean;
      referredBy?: { name: string; familyId: string | null } | null;
      qrCode: string | null;
      eventCode: string | null;
      campaignSummary: string | null;
    } | null;
    stageNumber: number | null;
    ownerName: string;
    placesLeft: number | null;
    placesTotal: number | null;
    nextStep: { title: string; dueAt: string } | null;
    applicationForm?: ApplicationFormSummary | null;
    activeSequence?: {
      enrolmentId: string;
      sequenceId: string;
      sequenceName: string;
      category: "service" | "marketing";
      guardianId: string;
      guardianName: string | null;
      completedSteps: number;
      displayStep: number;
      totalSteps: number;
      nextStepAt: string | null;
      hasWaitingDraft: boolean;
      waitingDraftStatus: string | null;
      startedAt: string;
    } | null;
    documents: DocumentItemView[];
    visits?: VisitItemView[];
    assessments?: AssessmentItemView[];
  }>;
  activities: {
    items: Array<{
      id: string;
      type: string;
      direction: string;
      summary: string;
      body: string | null;
      outcome: string | null;
      isBounced?: boolean;
      createdAt: string;
      createdByName: string | null;
    }>;
    hasMore: boolean;
  };
  socialItems?: Array<{
    id: string;
    activityId: string | null;
    platform: string;
    permalink: string | null;
    postText: string | null;
    repliedAt: string | Date | null;
  }>;
  inboundEmails?: Array<{
    id: string;
    activityId: string | null;
    fromEmail: string;
    fromName: string | null;
    subject: string;
    bodyText: string | null;
    rfcMessageId: string | null;
    referencesHeader?: string[];
    receivedAt: string;
    senderNotOnRecord: boolean;
    needsReply: boolean;
    redactedNote: string | null;
    stopWordHint?: boolean;
    stopWordTriggered?: boolean;
    applicationId: string | null;
    attachments?: Array<{
      id: string;
      originalFilename: string;
      mimeType: string;
      sizeBytes: number;
      status: string;
      blockReason: string | null;
      virusScanned: boolean;
      filedDocumentId: string | null;
    }>;
  }>;
  emailBlocks?: Array<{
    emailNormalised: string;
    smtpCode: string | null;
    reason: string;
    blockedAt: string;
    wroteAfterBounce?: boolean;
  }>;
  activeOwners: Array<{ id: string; name: string; role: string }>;
  activeStaff?: Array<{ id: string; name: string; role: string }>;
  reversibleMerges?: Array<{
    id: string;
    mergedAt: string;
    reversibleUntil: string;
    mergedByName: string;
  }>;
  pendingMergeTargetIds?: string[];
  lostReasons?: LostReasonOption[];
  gradeOptions?: GradeSelectOption[];
  intakeOptions?: IntakeSelectOption[];
  canMoveBackward?: boolean;
}

const FILTER_TABS: Array<{ key: ActivityFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "messages", label: "Messages" },
  { key: "calls", label: "Calls" },
  { key: "visits", label: "Visits" },
  { key: "notes", label: "Notes" },
  { key: "changes", label: "Changes" },
];

function docPillProps(status: string): {
  tone: "done" | "due_soon" | "overdue" | "on_track";
  label: string;
} {
  switch (status) {
    case "verified":
      return { tone: "done", label: "Verified" };
    case "pending":
      return { tone: "due_soon", label: "To check" };
    case "rejected":
      return { tone: "overdue", label: "Rejected" };
    default:
      return { tone: "overdue", label: "Missing" };
  }
}

function ActivityIcon({ type }: { type: string }) {
  switch (type) {
    case "call":
      return <Phone className="w-4 h-4" aria-hidden="true" />;
    case "email":
    case "hand_logged_message":
      return <Mail className="w-4 h-4" aria-hidden="true" />;
    case "visit":
      return <Home className="w-4 h-4" aria-hidden="true" />;
    case "stage_change":
      return <GitCommitHorizontal className="w-4 h-4" aria-hidden="true" />;
    case "handover":
      return <ArrowRightLeft className="w-4 h-4" aria-hidden="true" />;
    case "system":
      return <ShieldAlert className="w-4 h-4" aria-hidden="true" />;
    default:
      return <FileText className="w-4 h-4" aria-hidden="true" />;
  }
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
  other_manual: "Another way",
  staff_recorded: "Recorded by staff",
};

function formatChannelLabel(channel: string | null | undefined): string {
  if (!channel) return "Unknown";
  return CHANNEL_LABELS[channel] ?? channel.replace(/_/g, " ");
}

function formatLanguageLabel(lang: string | null | undefined): string {
  return lang === "sw" ? "Kiswahili" : "English";
}

function toLocalDatetimeInputValue(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const h = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${day}T${h}:${min}`;
}

function defaultTomorrowInputValue(): string {
  const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
  d.setHours(10, 0, 0, 0);
  return toLocalDatetimeInputValue(d);
}

export function FamilyRecordClient({
  initialData,
}: {
  initialData: FamilyRecordData;
}) {
  const router = useRouter();
  const [data, setData] = useState<FamilyRecordData>(initialData);
  const [mergeTargetId, setMergeTargetId] = useState<string | null>(null);
  const [confirmUndoId, setConfirmUndoId] = useState<string | null>(null);
  const [undoBusyId, setUndoBusyId] = useState<string | null>(null);
  const [dismissingAppId, setDismissingAppId] = useState<string | null>(null);
  const [moveStageTarget, setMoveStageTarget] = useState<{
    app: MoveStageApplicationInfo;
    initialMode?: "advance" | "backward" | "extend_offer" | "waitlisted" | "lost" | "reopen";
  } | null>(null);
  const [waitlistBanner, setWaitlistBanner] = useState<WaitlistPromptInfo | null>(null);
  const [sequenceTarget, setSequenceTarget] = useState<{
    applicationId: string;
    childName: string;
  } | null>(null);
  const [confirmStopSeqId, setConfirmStopSeqId] = useState<string | null>(null);
  const [stopSeqBusy, setStopSeqBusy] = useState(false);
  const [editChildTarget, setEditChildTarget] = useState<{
    applicationId: string;
    childName: string;
    currentSchool: string;
    gradeId: string;
    intakeId: string;
  } | null>(null);
  const [editChildSaving, setEditChildSaving] = useState(false);
  const [editChildError, setEditChildError] = useState<string | null>(null);
  const [topPanel, setTopPanel] = useState<TopActionPanel>(null);
  const [activeFilter, setActiveFilter] = useState<ActivityFilter>("all");
  const [loadingMore, setLoadingMore] = useState(false);

  // Modals / inline panels
  const [openModal, setOpenModal] = useState<
    | null
    | "call"
    | "note"
    | "write-message"
    | "next-step"
    | "owner"
    | "wording"
    | "stop-all"
    | "guardian"
  >(null);
  const [pendingMessages, setPendingMessages] = useState<QueueMessageItem[]>([]);
  const [redactingInboundId, setRedactingInboundId] = useState<string | null>(null);
  const [redactBody, setRedactBody] = useState("");
  const [redactBusy, setRedactBusy] = useState(false);

  const loadPendingMessages = useCallback(async () => {
    if (initialData.permissions.isFrontOfficeRestricted) return;
    try {
      const res = await fetch(`/api/messages?familyId=${initialData.family.id}`);
      if (res.ok) {
        const j = await res.json();
        setPendingMessages(j.messages ?? []);
      }
    } catch {
      // non-fatal
    }
  }, [initialData.family.id, initialData.permissions.isFrontOfficeRestricted]);

  useEffect(() => {
    void loadPendingMessages();
  }, [loadPendingMessages]);

  const [feedback, setFeedback] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);
  const [duplicateWarning, setDuplicateWarning] = useState<
    PossibleFamilyMatch[]
  >([]);
  const [submitting, setSubmitting] = useState(false);

  // Call / Note form state
  const [actSummary, setActSummary] = useState("");
  const [actBody, setActBody] = useState("");
  const [actOutcome, setActOutcome] = useState("");

  // Next step form state
  const [stepOutcome, setStepOutcome] = useState("");
  const [nextTitle, setNextTitle] = useState("");
  const [nextType, setNextType] = useState<"call" | "email" | "meeting" | "other">("call");
  const [nextDueAt, setNextDueAt] = useState(defaultTomorrowInputValue);

  // Change owner form state
  const [newOwnerId, setNewOwnerId] = useState("");
  const [handoverNote, setHandoverNote] = useState("");

  // Stop-all form state
  const [stopGuardianId, setStopGuardianId] = useState(
    initialData.guardians[0]?.id ?? ""
  );
  const [stopNote, setStopNote] = useState("");

  // Guardian edit/add state
  const [editGuardianId, setEditGuardianId] = useState<string | null>(null);
  const [gName, setGName] = useState("");
  const [gRelationship, setGRelationship] = useState("Parent");
  const [gPhone, setGPhone] = useState("");
  const [gEmail, setGEmail] = useState("");
  const [gEstate, setGEstate] = useState("");
  const [gPrefChannel, setGPrefChannel] = useState<"telephone" | "email" | "walk_in">("telephone");
  const [gPrefLang, setGPrefLang] = useState<"en" | "sw">("en");
  const [gPrefNote, setGPrefNote] = useState("");

  // 6b-1a/6b-1b: Reply context, attachment filing, and bounce block clearing
  const [replyToInbound, setReplyToInbound] = useState<ReplyToInboundContext | null>(null);
  const [filingAttId, setFilingAttId] = useState<string | null>(null);
  const [fileAppId, setFileAppId] = useState(
    initialData.children.find((c) => c.stage !== "closed_duplicate")?.applicationId ?? ""
  );
  const [fileDocTypeId, setFileDocTypeId] = useState("");
  const [fileNoHealth, setFileNoHealth] = useState(false);
  const [fileConfirmReplace, setFileConfirmReplace] = useState(false);
  const [confirmDiscardAttId, setConfirmDiscardAttId] = useState<string | null>(null);
  const [fileBusy, setFileBusy] = useState(false);
  const [clearingBlockEmail, setClearingBlockEmail] = useState<string | null>(null);
  const [clearBlockReason, setClearBlockReason] = useState("");
  const [clearBlockBusy, setClearBlockBusy] = useState(false);

  // Auto-open Reply / Write a message when navigated from My Day (?replyTo=<id> or ?compose=1)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    const replyToId = sp.get("replyTo");
    const compose = sp.get("compose");
    if (replyToId && initialData.permissions.canEdit) {
      const target = (initialData.inboundEmails ?? []).find((ie) => ie.id === replyToId);
      if (target) {
        setReplyToInbound({
          inboundEmailId: target.id,
          subject: target.subject,
          fromEmail: target.fromEmail,
          fromName: target.fromName,
          rfcMessageId: target.rfcMessageId,
          referencesHeader: target.referencesHeader ?? [],
          senderNotOnRecord: target.senderNotOnRecord,
          applicationId: target.applicationId,
        });
        setOpenModal("write-message");
      }
    } else if (compose === "1" && initialData.permissions.canEdit) {
      setReplyToInbound(null);
      setOpenModal("write-message");
    }
  }, [initialData.inboundEmails, initialData.permissions.canEdit]);

  const { family, permissions, nextStep, guardians, consent, children, activities } =
    data;

  async function refreshRecord() {
    const [res] = await Promise.all([
      fetch(`/api/families/${family.id}?refresh=1`),
      loadPendingMessages(),
    ]);
    if (res.ok) {
      const fresh: FamilyRecordData = await res.json();
      setData(fresh);
      setActiveFilter("all");
    }
  }

  async function handleFilterChange(filter: ActivityFilter) {
    setActiveFilter(filter);
    setLoadingMore(true);
    try {
      const res = await fetch(
        `/api/families/${family.id}?activitiesOnly=1&filter=${filter}&offset=0&limit=20`
      );
      if (res.ok) {
        const page = await res.json();
        setData((prev) => ({ ...prev, activities: page }));
      }
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleShowOlder() {
    setLoadingMore(true);
    try {
      const res = await fetch(
        `/api/families/${family.id}?activitiesOnly=1&filter=${activeFilter}&offset=${activities.items.length}&limit=20`
      );
      if (res.ok) {
        const page = await res.json();
        setData((prev) => ({
          ...prev,
          activities: {
            items: [...prev.activities.items, ...page.items],
            hasMore: page.hasMore,
          },
        }));
      }
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleSubmitActivity(e: React.FormEvent, type: "call" | "note") {
    e.preventDefault();
    setFeedback(null);
    setSubmitting(true);
    try {
      const res = await fetch(`/api/families/${family.id}/activities`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type,
          summary: actSummary,
          body: actBody,
          outcome: type === "call" ? actOutcome : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({ type: "err", text: json.error ?? "Could not save." });
        return;
      }
      setActSummary("");
      setActBody("");
      setOpenModal(null);
      setFeedback({
        type: "ok",
        text: type === "call" ? "Call logged." : "Note added.",
      });
      await refreshRecord();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitNextStep(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);

    const parsedDue = new Date(nextDueAt);
    if (Number.isNaN(parsedDue.getTime()) || parsedDue.getTime() < Date.now()) {
      setFeedback({
        type: "err",
        text: "Next step date and time must be in the future.",
      });
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(`/api/families/${family.id}/next-step`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          completeTaskId: nextStep?.id ?? null,
          outcome: nextStep ? stepOutcome : undefined,
          nextTitle,
          nextType,
          nextDueAt: parsedDue.toISOString(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({
          type: "err",
          text: json.error ?? "Could not save next step.",
        });
        return;
      }
      setStepOutcome("");
      setNextTitle("");
      setOpenModal(null);
      setFeedback({ type: "ok", text: "Next step updated." });
      await refreshRecord();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitOwner(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setSubmitting(true);
    try {
      const res = await fetch(`/api/families/${family.id}/owner`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newOwnerId, handoverNote }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({
          type: "err",
          text: json.error ?? "Could not change owner.",
        });
        return;
      }
      setNewOwnerId("");
      setHandoverNote("");
      setOpenModal(null);
      setFeedback({
        type: "ok",
        text: `Owner changed to ${json.newOwnerName} with handover note.`,
      });
      await refreshRecord();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitGuardian(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setDuplicateWarning([]);
    setSubmitting(true);
    try {
      const res = await fetch(`/api/families/${family.id}/guardians`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          guardianId: editGuardianId,
          name: gName,
          relationship: gRelationship,
          phonePrimary: gPhone,
          email: gEmail,
          estate: gEstate,
          preferredChannel: gPrefChannel,
          preferredLanguage: gPrefLang,
          preferredTimeNote: gPrefNote,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({
          type: "err",
          text: json.error ?? "Could not save guardian.",
        });
        return;
      }
      if (json.possibleMatches && json.possibleMatches.length > 0) {
        setDuplicateWarning(json.possibleMatches);
      }
      setOpenModal(null);
      setFeedback({
        type: "ok",
        text: editGuardianId ? "Guardian updated." : "Guardian added.",
      });
      await refreshRecord();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitStopAll(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setSubmitting(true);
    try {
      const res = await fetch(`/api/families/${family.id}/stop-all`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ guardianId: stopGuardianId, note: stopNote }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({
          type: "err",
          text: json.error ?? "Could not record stop request.",
        });
        return;
      }
      setStopNote("");
      setOpenModal(null);
      setFeedback({
        type: "ok",
        text: "Stop-all request recorded. All channels are now switched off for this guardian.",
      });
      await refreshRecord();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateReferralCode(guardianId: string) {
    setFeedback(null);
    setSubmitting(true);
    try {
      const res = await fetch(
        `/api/families/${family.id}/guardians/${guardianId}/referral-code`,
        { method: "POST" }
      );
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setFeedback({ type: "err", text: json.error ?? "Could not create a referral code." });
        return;
      }
      setFeedback({ type: "ok", text: "Referral code created." });
      await refreshRecord();
    } catch {
      setFeedback({ type: "err", text: "Could not create a referral code. Please try again." });
    } finally {
      setSubmitting(false);
    }
  }

  function openAddGuardian() {
    setEditGuardianId(null);
    setGName("");
    setGRelationship("Parent");
    setGPhone("");
    setGEmail("");
    setGEstate(family.estate ?? "");
    setGPrefChannel("telephone");
    setGPrefLang("en");
    setGPrefNote("");
    setOpenModal("guardian");
  }

  function openEditGuardian(g: FamilyRecordData["guardians"][number]) {
    setEditGuardianId(g.id);
    setGName(g.name);
    setGRelationship(g.relationship);
    setGPhone(g.phonePrimary ?? "");
    setGEmail(g.email ?? "");
    setGEstate(g.estate ?? "");
    setGPrefChannel(
      g.preferredChannel === "email" || g.preferredChannel === "walk_in"
        ? g.preferredChannel
        : "telephone"
    );
    setGPrefLang(g.preferredLanguage === "sw" ? "sw" : "en");
    setGPrefNote(g.preferredTimeNote ?? "");
    setOpenModal("guardian");
  }

  const isNextStepOverdue = Boolean(
    nextStep && new Date(nextStep.dueAt).getTime() < Date.now()
  );

  return (
    <div className="flex flex-col gap-5 max-w-[1240px]">
      {/* Breadcrumb */}
      <div>
        <Link
          href="/families"
          className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#2457C5] hover:text-[#2457C5] no-underline"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          Back to families
        </Link>
      </div>

      {/* Header */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[26px] sm:text-[28px] leading-[34px] tracking-[-0.02em] font-semibold text-[#1D1D1F] m-0">
            {family.displayName}
          </h1>
          <p className="text-[14px] leading-[22px] text-[#777777] mt-1 mb-0">
            {family.estate ? `${family.estate}. ` : ""}
            Owner: <strong className="font-semibold text-[#1D1D1F]">{family.ownerName}</strong>
            {family.ownerStatus === "deactivated" ? " (deactivated)" : ""}.
            {family.firstHeardLabel
              ? ` First heard from on ${formatDateNairobi(family.firstHeardAt)} via ${family.firstHeardLabel}.`
              : ""}
          </p>
          {data.flags && flagLabels(data.flags.flags).length > 0 && (
            <div className="flex flex-wrap gap-1.5 mt-2">
              <FlagPills labels={flagLabels(data.flags.flags)} />
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {permissions.canChangeOwner && (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setNewOwnerId("");
                setHandoverNote("");
                setOpenModal("owner");
              }}
            >
              <UserCheck className="w-4 h-4" aria-hidden="true" />
              Change owner
            </Button>
          )}
          {permissions.canLogActivity && (
            <>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setActSummary("");
                  setActBody("");
                  setOpenModal("call");
                }}
              >
                <Phone className="w-4 h-4" aria-hidden="true" />
                Log a call
              </Button>
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  setActSummary("");
                  setActBody("");
                  setOpenModal("note");
                }}
              >
                <FileText className="w-4 h-4" aria-hidden="true" />
                Add a note
              </Button>
              {permissions.canEdit && !permissions.isFrontOfficeRestricted && (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setReplyToInbound(null);
                    setOpenModal("write-message");
                  }}
                >
                  <Mail className="w-4 h-4" aria-hidden="true" />
                  Write a message
                </Button>
              )}
            </>
          )}
          {permissions.canMerge && (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setOpenModal(null);
                setMergeTargetId(null);
                setTopPanel({ kind: "find-merge" });
              }}
            >
              Compare / merge
            </Button>
          )}
        </div>
      </header>

      {/* Role restriction / feedback notices */}
      {permissions.isFrontOfficeRestricted && (
        <div className="px-4 py-3 rounded-[10px] bg-[#EDF2FC] text-[#2457C5] text-[13px]">
          Reception view: showing only the details captured at reception and the assigned owner.
        </div>
      )}

      {permissions.isUnassignedViewOnly && (
        <div className="px-4 py-3 rounded-[10px] bg-[#EDF2FC] text-[#2457C5] text-[13px]">
          This family is unassigned and is view-only until assigned by the Head of Admissions. You may still record a stop-all request if the parent asks.
        </div>
      )}

      {permissions.canMerge && (data.reversibleMerges ?? []).length > 0 && (
        <div className="px-4 py-3 rounded-[10px] border border-[#D2D2DA] bg-[#F5F5F7] text-[13px] flex flex-col gap-2">
          {(data.reversibleMerges ?? []).map((m) => (
            <div key={m.id} className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[#1D1D1F]">
                Merged by {m.mergedByName} on {formatDateNairobi(m.mergedAt)} — undo available until{" "}
                {formatDateNairobi(m.reversibleUntil)}.
              </span>
              {confirmUndoId === m.id ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[12px] font-medium text-[#C4251D]">
                    Restore original family?
                  </span>
                  <Button
                    type="button"
                    disabled={undoBusyId === m.id}
                    onClick={async () => {
                      setUndoBusyId(m.id);
                      setFeedback(null);
                      try {
                        const res = await fetch(`/api/families/merges/${m.id}/undo`, {
                          method: "POST",
                        });
                        const body = await res.json().catch(() => ({}));
                        if (!res.ok) {
                          setFeedback({ type: "err", text: body.error ?? "Could not undo merge." });
                        } else {
                          setConfirmUndoId(null);
                          setFeedback({
                            type: "ok",
                            text: "Merge undone and original family restored.",
                          });
                          await refreshRecord();
                        }
                      } finally {
                        setUndoBusyId(null);
                      }
                    }}
                  >
                    {undoBusyId === m.id ? "Undoing..." : "Confirm undo"}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => setConfirmUndoId(null)}
                  >
                    Cancel
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setConfirmUndoId(m.id)}
                >
                  Undo merge
                </Button>
              )}
            </div>
          ))}
        </div>
      )}

      {topPanel && (
        <FamilyRecordActionPanels
          familyId={family.id}
          panel={topPanel}
          activeStaff={data.activeStaff ?? []}
          onClose={() => setTopPanel(null)}
          onSuccess={async (msg) => {
            setTopPanel(null);
            setFeedback({ type: "ok", text: msg });
            await refreshRecord();
          }}
          onPickMergeTarget={(targetId) => {
            setTopPanel(null);
            setMergeTargetId(targetId);
          }}
        />
      )}

      {mergeTargetId && (
        <FamilyMergeModal
          sourceFamilyId={family.id}
          targetFamilyId={mergeTargetId}
          onClose={() => setMergeTargetId(null)}
          onMerged={(survivingId) => {
            setMergeTargetId(null);
            if (survivingId !== family.id) {
              router.push(`/families/${survivingId}`);
            } else {
              void refreshRecord();
            }
          }}
          onRequested={() => {
            setMergeTargetId(null);
            setFeedback({
              type: "ok",
              text: "Merge request sent to Head of Admissions for review.",
            });
            void refreshRecord();
          }}
        />
      )}

      {feedback && (
        <div
          role="alert"
          className={`px-4 py-3 rounded-[10px] text-[13px] ${
            feedback.type === "ok"
              ? "bg-[#E6F4EC] text-[#17613F]"
              : "bg-[#FDECEA] text-[#C4251D]"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {duplicateWarning.length > 0 && (
        <div
          role="alert"
          className="p-4 rounded-[12px] bg-[#EDF2FC] border-2 border-[#2457C5] text-[13px] text-[#1D1D1F]"
        >
          <div className="text-[14px] font-semibold">
            Possible duplicate family detected — not merged automatically
          </div>
          <p className="mt-1 mb-2 text-[#777777]">
            The phone number or email you saved also matches another family record. Nothing was merged silently:
          </p>
          <ul className="m-0 pl-5 list-disc">
            {duplicateWarning.map((m) => (
              <li key={m.familyId}>
                <Link
                  href={`/families/${m.familyId}`}
                  className="font-semibold text-[#2457C5]"
                >
                  {m.displayName ?? "Existing family"}
                </Link>{" "}
                ({m.reason} Owner: {m.ownerName})
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Pinned Next Step Bar (hidden for Front Office) */}
      {!permissions.isFrontOfficeRestricted && (
        <div
          className={`flex flex-wrap items-center gap-3 sm:gap-5 rounded-[12px] px-5 py-3.5 ${
            isNextStepOverdue
              ? "bg-[#FDECEA] text-[#C4251D]"
              : nextStep
                ? "bg-[#EDF2FC]"
                : "bg-[#EFEFF4]"
          }`}
        >
          <span
            className={`inline-flex shrink-0 ${
              isNextStepOverdue
                ? "text-[#C4251D]"
                : nextStep
                  ? "text-[#2457C5]"
                  : "text-[#777777]"
            }`}
          >
            {isNextStepOverdue ? (
              <AlertTriangle className="w-[22px] h-[22px]" aria-hidden="true" />
            ) : (
              <Clock className="w-[22px] h-[22px]" aria-hidden="true" />
            )}
          </span>

          <div className="flex-1 min-w-[240px]">
            {nextStep ? (
              <>
                <div
                  className={`flex flex-wrap items-center gap-2 text-[15px] leading-[22px] font-semibold ${
                    isNextStepOverdue ? "text-[#C4251D]" : "text-[#1D1D1F]"
                  }`}
                >
                  <span>Next: {nextStep.title}</span>
                  {isNextStepOverdue && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-[6px] bg-[#C4251D] text-white text-[12px] leading-[18px] font-medium">
                      Overdue
                    </span>
                  )}
                </div>
                <div
                  className={`text-[13px] leading-[20px] ${
                    isNextStepOverdue ? "text-[#C4251D]" : "text-[#1D1D1F]"
                  }`}
                >
                  {isNextStepOverdue ? "Overdue — was due " : "Due "}
                  {formatDateTimeNairobi(nextStep.dueAt)} · Owner:{" "}
                  {nextStep.ownerName}
                </div>
              </>
            ) : (
              <>
                <div className="text-[15px] leading-[22px] font-semibold text-[#1D1D1F]">
                  No next step set
                </div>
                <div className="text-[13px] leading-[20px] text-[#777777]">
                  {children.length === 0
                    ? "This family has no enquiry yet, so none is needed."
                    : "Every open family should have a dated next action."}
                </div>
              </>
            )}
          </div>

          {permissions.canManageTasks && (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setStepOutcome("");
                setNextTitle("");
                setNextDueAt(defaultTomorrowInputValue());
                setOpenModal("next-step");
              }}
            >
              <Check className="w-4 h-4" aria-hidden="true" />
              {nextStep ? "Done, set next step" : "Set next step"}
            </Button>
          )}
        </div>
      )}

      {/* Active Bounce Blocks (Part 2C) */}
      {(data.emailBlocks ?? []).length > 0 && (
        <section className="rounded-[12px] border border-[#F3C4C0] bg-[#FDECEA] p-4 flex flex-col gap-2">
          {(data.emailBlocks ?? []).map((blk) => (
            <div key={blk.emailNormalised} className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-[#C4251D]">
              <div>
                <strong>Email address blocked after permanent bounce:</strong> {blk.emailNormalised}
                {blk.smtpCode ? ` (${blk.smtpCode})` : ""} — {blk.reason.replace(/\.+$/, "")}. Correct the guardian&apos;s email to resume sending.
                {blk.wroteAfterBounce && (
                  <div className="mt-1 font-medium text-[#2457C5]">
                    This address wrote to us after the bounce. It may be working.
                  </div>
                )}
              </div>
              {permissions.canMerge && clearingBlockEmail !== blk.emailNormalised && (
                <button
                  type="button"
                  onClick={() => {
                    setClearingBlockEmail(blk.emailNormalised);
                    setClearBlockReason("");
                  }}
                  className="min-h-[34px] rounded-[6px] border border-[#C4251D] bg-white px-3 text-[12px] font-medium text-[#C4251D] cursor-pointer"
                >
                  Clear bounce block
                </button>
              )}
              {clearingBlockEmail === blk.emailNormalised && (
                <div className="w-full mt-2 flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    placeholder="Reason for clearing this bounce block..."
                    value={clearBlockReason}
                    onChange={(e) => setClearBlockReason(e.target.value)}
                    className="min-h-[36px] flex-1 min-w-[220px] rounded-[6px] border border-[#F3C4C0] bg-white px-2.5 text-[13px] text-[#1D1D1F]"
                  />
                  <button
                    type="button"
                    disabled={clearBlockBusy || !clearBlockReason.trim()}
                    onClick={async () => {
                      setClearBlockBusy(true);
                      try {
                        const res = await fetch("/api/email-blocks/clear", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            email: blk.emailNormalised,
                            reason: clearBlockReason.trim(),
                            familyId: family.id,
                          }),
                        });
                        const j = await res.json().catch(() => ({}));
                        if (!res.ok) {
                          setFeedback({ type: "err", text: j.error ?? "Could not clear block." });
                        } else {
                          setClearingBlockEmail(null);
                          setFeedback({ type: "ok", text: `Bounce block cleared for ${blk.emailNormalised}.` });
                          await refreshRecord();
                        }
                      } finally {
                        setClearBlockBusy(false);
                      }
                    }}
                    className="min-h-[36px] rounded-[6px] bg-[#C4251D] px-3 text-[12px] font-medium text-white disabled:opacity-60 cursor-pointer"
                  >
                    {clearBlockBusy ? "Clearing..." : "Confirm clear"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setClearingBlockEmail(null)}
                    className="min-h-[36px] rounded-[6px] border border-[#D2D2DA] bg-white px-3 text-[12px] text-[#1D1D1F] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          ))}
        </section>
      )}

      {/* INLINE MODALS */}
      {openModal === "write-message" && (
        <WriteMessagePanel
          familyId={family.id}
          replyTo={replyToInbound}
          onAddSenderAddress={(fromEmail, fromName) => {
            setOpenModal("guardian");
            setEditGuardianId(null);
            setGName(fromName ?? "");
            setGRelationship("Parent");
            setGPhone("");
            setGEmail(fromEmail);
          }}
          guardians={data.guardians.map((g) => ({
            id: g.id,
            name: g.name,
            email: g.email,
            preferredLanguage: g.preferredLanguage ?? "en",
            optedOutAll: g.optedOutAll,
            hasMarketingConsent: Boolean(
              data.consent?.ledger.some(
                (c) =>
                  c.guardianName === g.name &&
                  c.purpose === "marketing" &&
                  c.action === "given"
              )
            ),
          }))}
          applications={data.children
            .filter((c) => c.stage !== "closed_duplicate")
            .map((c) => ({
              applicationId: c.applicationId,
              childName: c.childName,
              reference: c.reference,
              stage: c.stage,
              offerExpiresAt: c.offerExpiresAt ?? null,
              offerLapsedAt: c.offerLapsedAt ?? null,
              hasOfferLetter: c.documents.some(
                (d) =>
                  d.name.toLowerCase().includes("offer letter") &&
                  d.hasFile
              ),
              hasUpcomingVisit: (c.visits ?? []).some(
                (v) =>
                  (v.status === "booked" || v.status === "rescheduled") &&
                  new Date(v.startsAt).getTime() > Date.now()
              ),
            }))}
          onClose={() => setOpenModal(null)}
          onSaved={async () => {
            setFeedback({
              type: "ok",
              text: "Draft saved to the release queue. Release it below or from My day.",
            });
            await Promise.all([refreshRecord(), loadPendingMessages()]);
          }}
        />
      )}

      {pendingMessages.length > 0 && !permissions.isFrontOfficeRestricted && (
        <section className="flex flex-col gap-2.5">
          <h2 className="m-0 text-[15px] font-semibold text-[#1D1D1F]">
            Messages waiting to release ({pendingMessages.length})
          </h2>
          {pendingMessages.map((m) => (
            <MessageReleaseCard
              key={m.id}
              msg={m}
              showFamilyLink={false}
              onChanged={async () => {
                await Promise.all([refreshRecord(), loadPendingMessages()]);
              }}
            />
          ))}
        </section>
      )}

      {openModal === "call" && (
        <Card className="!p-5 md:!p-6 border-[#2457C5]">
          <h2 className="text-[17px] leading-[24px] font-semibold m-0 mb-3">
            Log a call
          </h2>
          <form
            onSubmit={(e) => handleSubmitActivity(e, "call")}
            className="flex flex-col gap-4"
          >
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="call-summary" className="block text-[14px] font-medium mb-1.5">
                  Call summary
                </label>
                <Input
                  id="call-summary"
                  required
                  value={actSummary}
                  onChange={(e) => setActSummary(e.target.value)}
                  placeholder="e.g. Called Lydia about birth certificate"
                />
              </div>
              <div>
                <label htmlFor="call-outcome" className="block text-[14px] font-medium mb-1.5">
                  Outcome
                </label>
                <Select
                  id="call-outcome"
                  required
                  value={actOutcome}
                  onChange={(e) => setActOutcome(e.target.value)}
                >
                  <option value="">Choose outcome...</option>
                  <option value="answered">Answered</option>
                  <option value="no_answer">No answer</option>
                  <option value="busy">Busy</option>
                  <option value="wrong_number">Wrong number</option>
                </Select>
              </div>
            </div>
            <div>
              <label htmlFor="call-notes" className="block text-[14px] font-medium mb-1.5">
                Notes <span className="text-[#777777] font-normal">optional</span>
              </label>
              <textarea
                id="call-notes"
                rows={3}
                value={actBody}
                onChange={(e) => setActBody(e.target.value)}
                className="w-full px-3.5 py-3 rounded-[10px] border border-[#D2D2DA] bg-white text-[15px] text-[#1D1D1F]"
                placeholder="What was agreed?"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={submitting}>
                {submitting ? "Saving..." : "Save call"}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setOpenModal(null)}
              >
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      )}

      {openModal === "note" && (
        <Card className="!p-5 md:!p-6 border-[#2457C5]">
          <h2 className="text-[17px] leading-[24px] font-semibold m-0 mb-3">
            Add a note
          </h2>
          <form
            onSubmit={(e) => handleSubmitActivity(e, "note")}
            className="flex flex-col gap-4"
          >
            <div>
              <label htmlFor="note-summary" className="block text-[14px] font-medium mb-1.5">
                Summary
              </label>
              <Input
                id="note-summary"
                required
                value={actSummary}
                onChange={(e) => setActSummary(e.target.value)}
                placeholder="e.g. Family prefers morning tour slots"
              />
            </div>
            <div>
              <label htmlFor="note-details" className="block text-[14px] font-medium mb-1.5">
                Details <span className="text-[#777777] font-normal">optional</span>
              </label>
              <textarea
                id="note-details"
                rows={3}
                value={actBody}
                onChange={(e) => setActBody(e.target.value)}
                className="w-full px-3.5 py-3 rounded-[10px] border border-[#D2D2DA] bg-white text-[15px] text-[#1D1D1F]"
                placeholder="Do not enter health or disciplinary information."
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={submitting}>
                {submitting ? "Saving..." : "Save note"}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setOpenModal(null)}
              >
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      )}

      {openModal === "next-step" && (
        <Card className="!p-5 md:!p-6 border-[#2457C5]">
          <h2 className="text-[17px] leading-[24px] font-semibold m-0 mb-1">
            {nextStep ? "Done, set next step" : "Set next step"}
          </h2>
          <p className="text-[13px] text-[#777777] mt-0 mb-4">
            A new next step and future date are required before closing.
          </p>
          <form onSubmit={handleSubmitNextStep} className="flex flex-col gap-4">
            {nextStep && (
              <div>
                <label htmlFor="step-outcome" className="block text-[14px] font-medium mb-1.5">
                  Result of &ldquo;{nextStep.title}&rdquo;
                </label>
                <Input
                  id="step-outcome"
                  required
                  value={stepOutcome}
                  onChange={(e) => setStepOutcome(e.target.value)}
                  placeholder="e.g. Spoke to Lydia, she will send it tomorrow"
                />
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="md:col-span-2">
                <label htmlFor="next-step-title" className="block text-[14px] font-medium mb-1.5">
                  Next step
                </label>
                <Input
                  id="next-step-title"
                  required
                  value={nextTitle}
                  onChange={(e) => setNextTitle(e.target.value)}
                  placeholder="e.g. Call Lydia to confirm interview date"
                />
              </div>
              <div>
                <label htmlFor="next-step-type" className="block text-[14px] font-medium mb-1.5">
                  Type
                </label>
                <Select
                  id="next-step-type"
                  value={nextType}
                  onChange={(e) =>
                    setNextType(
                      e.target.value as "call" | "email" | "meeting" | "other"
                    )
                  }
                >
                  <option value="call">Call</option>
                  <option value="email">Email</option>
                  <option value="meeting">Meeting</option>
                  <option value="other">Other</option>
                </Select>
              </div>
            </div>
            <div className="max-w-[280px]">
              <label htmlFor="next-step-due" className="block text-[14px] font-medium mb-1.5">
                Due date and time
              </label>
              <Input
                id="next-step-due"
                type="datetime-local"
                min={toLocalDatetimeInputValue(new Date())}
                required
                value={nextDueAt}
                onChange={(e) => setNextDueAt(e.target.value)}
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={submitting}>
                {submitting ? "Saving..." : "Save next step"}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setOpenModal(null)}
              >
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      )}

      {openModal === "owner" && (
        <Card className="!p-5 md:!p-6 border-[#2457C5]">
          <h2 className="text-[17px] leading-[24px] font-semibold m-0 mb-1">
            Change owner
          </h2>
          <p className="text-[13px] text-[#777777] mt-0 mb-4">
            A handover note is required so the parent never has to explain themselves twice.
          </p>
          <form onSubmit={handleSubmitOwner} className="flex flex-col gap-4">
            <div className="max-w-[360px]">
              <label htmlFor="new-owner-select" className="block text-[14px] font-medium mb-1.5">
                New owner (admissions staff only)
              </label>
              <Select
                id="new-owner-select"
                required
                value={newOwnerId}
                onChange={(e) => setNewOwnerId(e.target.value)}
              >
                <option value="">Choose an active staff member</option>
                {data.activeOwners.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label htmlFor="handover-note" className="block text-[14px] font-medium mb-1.5">
                Handover note
              </label>
              <textarea
                id="handover-note"
                rows={3}
                required
                minLength={3}
                value={handoverNote}
                onChange={(e) => setHandoverNote(e.target.value)}
                className="w-full px-3.5 py-3 rounded-[10px] border border-[#D2D2DA] bg-white text-[15px] text-[#1D1D1F]"
                placeholder="What should the new owner know?"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={submitting}>
                {submitting ? "Saving..." : "Save handover and change owner"}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setOpenModal(null)}
              >
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      )}

      {openModal === "guardian" && (
        <Card className="!p-5 md:!p-6 border-[#2457C5]">
          <h2 className="text-[17px] leading-[24px] font-semibold m-0 mb-3">
            {editGuardianId ? "Edit guardian" : "Add a guardian"}
          </h2>
          <form onSubmit={handleSubmitGuardian} className="flex flex-col gap-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="guardian-name" className="block text-[14px] font-medium mb-1.5">
                  Full name
                </label>
                <Input
                  id="guardian-name"
                  required
                  value={gName}
                  onChange={(e) => setGName(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="guardian-rel" className="block text-[14px] font-medium mb-1.5">
                  Relationship
                </label>
                <Input
                  id="guardian-rel"
                  required
                  value={gRelationship}
                  onChange={(e) => setGRelationship(e.target.value)}
                  placeholder="Mother, Father, Guardian"
                />
              </div>
              <div>
                <label htmlFor="guardian-phone" className="block text-[14px] font-medium mb-1.5">
                  Phone number
                </label>
                <Input
                  id="guardian-phone"
                  type="tel"
                  required
                  value={gPhone}
                  onChange={(e) => setGPhone(e.target.value)}
                  placeholder="0700 000 319"
                />
              </div>
              <div>
                <label htmlFor="guardian-email" className="block text-[14px] font-medium mb-1.5">
                  Email <span className="text-[#777777] font-normal">optional</span>
                </label>
                <Input
                  id="guardian-email"
                  type="email"
                  value={gEmail}
                  onChange={(e) => setGEmail(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="guardian-estate" className="block text-[14px] font-medium mb-1.5">
                  Estate <span className="text-[#777777] font-normal">optional</span>
                </label>
                <Input
                  id="guardian-estate"
                  value={gEstate}
                  onChange={(e) => setGEstate(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="guardian-channel" className="block text-[14px] font-medium mb-1.5">
                  Preferred channel
                </label>
                <Select
                  id="guardian-channel"
                  value={gPrefChannel}
                  onChange={(e) =>
                    setGPrefChannel(
                      e.target.value as "telephone" | "email" | "walk_in"
                    )
                  }
                >
                  <option value="telephone">Telephone</option>
                  <option value="email">Email</option>
                  <option value="walk_in">Walk-in</option>
                </Select>
              </div>
              <div>
                <label htmlFor="guardian-language" className="block text-[14px] font-medium mb-1.5">
                  Preferred language
                </label>
                <Select
                  id="guardian-language"
                  value={gPrefLang}
                  onChange={(e) =>
                    setGPrefLang(e.target.value as "en" | "sw")
                  }
                >
                  <option value="en">English</option>
                  <option value="sw">Kiswahili</option>
                </Select>
              </div>
              <div>
                <label htmlFor="guardian-pref-note" className="block text-[14px] font-medium mb-1.5">
                  Preferred call time{" "}
                  <span className="text-[#777777] font-normal">optional</span>
                </label>
                <Input
                  id="guardian-pref-note"
                  value={gPrefNote}
                  onChange={(e) => setGPrefNote(e.target.value)}
                  placeholder="e.g. Prefers a call after 4 PM"
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={submitting}>
                {submitting ? "Saving..." : "Save guardian"}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setOpenModal(null)}
              >
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      )}

      {openModal === "wording" && consent && (
        <Card className="!p-5 md:!p-6 border-[#2457C5]">
          <div className="flex items-center justify-between gap-3 mb-3">
            <h2 className="text-[17px] leading-[24px] font-semibold m-0">
              Consent ledger &amp; wording
            </h2>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setOpenModal(null)}
            >
              Close
            </Button>
          </div>
          {consent.ledger.length === 0 ? (
            <p className="text-[13px] text-[#777777]">No consent entries recorded.</p>
          ) : (
            <div className="flex flex-col divide-y divide-[#E8E8ED]">
              {consent.ledger.map((c) => (
                <div key={c.id} className="py-3 first:pt-0 last:pb-0 text-[13px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong>
                      {c.guardianName} ·{" "}
                      {c.purpose === "admissions_service"
                        ? "Admissions replies"
                        : c.purpose === "child_religion_health"
                          ? "Child's religion and health"
                          : "School news and events"}
                    </strong>
                    <StatusPill
                      tone={c.action === "given" ? "done" : "overdue"}
                      label={c.action === "given" ? "Agreed" : "Withdrawn"}
                    />
                  </div>
                  <div className="text-[#777777] text-[12px] mt-0.5">
                    {formatDateTimeNairobi(c.createdAt)} ·{" "}
                    {formatChannelLabel(c.channel)} · Version: {c.wordingVersion}
                  </div>
                  <p className="mt-1.5 mb-0 text-[#1D1D1F]">
                    &ldquo;{c.wordingText}&rdquo;
                  </p>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {openModal === "stop-all" && (
        <Card className="!p-5 md:!p-6 border-[#C4251D]">
          <h2 className="text-[17px] leading-[24px] font-semibold text-[#C4251D] m-0 mb-1">
            Record stop-all request
          </h2>
          <p className="text-[13px] text-[#1D1D1F] mt-0 mb-4">
            This turns off every channel permanently for this guardian. An officer cannot undo it.
          </p>
          <form onSubmit={handleSubmitStopAll} className="flex flex-col gap-4">
            <div className="max-w-[360px]">
              <label htmlFor="stop-guardian" className="block text-[14px] font-medium mb-1.5">
                Guardian
              </label>
              <Select
                id="stop-guardian"
                required
                value={stopGuardianId}
                onChange={(e) => setStopGuardianId(e.target.value)}
              >
                {guardians.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({formatPhoneDisplay(g.phonePrimary)})
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label htmlFor="stop-note" className="block text-[14px] font-medium mb-1.5">
                How did they ask? <span className="text-[#777777] font-normal">optional</span>
              </label>
              <Input
                id="stop-note"
                value={stopNote}
                onChange={(e) => setStopNote(e.target.value)}
                placeholder="e.g. Asked on phone call to stop all messages"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="danger" disabled={submitting}>
                {submitting ? "Recording..." : "Confirm stop-all"}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setOpenModal(null)}
              >
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      )}

      {/* MAIN 3-COLUMN LAYOUT
          Phone order: Children (order-1) -> History (order-2) -> Guardians/Consent/Source (order-3)
          Desktop order: Guardians/Consent/Source (lg:order-1) | History (lg:order-2) | Children (lg:order-3) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* RIGHT ON DESKTOP / FIRST ON PHONE: Children & applications */}
        <div className="order-1 lg:order-3 lg:col-span-3 flex flex-col gap-5">
          {children
            .filter((c) => c.stage !== "closed_duplicate")
            .map((child) => (
            <Card key={child.applicationId} className="!p-5">
              <h2 className="text-[17px] leading-[24px] font-semibold text-[#1D1D1F] m-0">
                {child.childName}
              </h2>
              <div className="text-[13px] text-[#777777] mt-0.5">
                {child.gradeName}, {child.intakeName} · {child.reference}
              </div>

              {/* 9-stage progress bar */}
              <div
                className="grid grid-cols-9 gap-1 my-3.5"
                aria-label={`${child.stageLabel}, stage ${child.stageNumber ?? 0} of 9`}
              >
                {Array.from({ length: 9 }).map((_, idx) => (
                  <div
                    key={idx}
                    className={`h-[6px] rounded-full ${
                      child.stageNumber !== null && idx < child.stageNumber
                        ? "bg-[#2457C5]"
                        : "bg-[#E8E8ED]"
                    }`}
                  />
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] leading-[20px]">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="font-semibold text-[#1D1D1F]">
                    {child.stageLabel}
                  </strong>
                  {child.isPartFinished && (
                    <StatusPill tone="due_soon" label="Part finished" showIcon={false} />
                  )}
                  {child.stage === "offer_issued" && child.offerLapsedAt && (
                    <StatusPill tone="overdue" label="Offer lapsed" showIcon={false} />
                  )}
                  {child.stage === "accepted" && !child.admissionNumber && (
                    <StatusPill tone="on_track" label="Create in OnlineSMIS" showIcon={false} />
                  )}
                  {child.stage === "enrolled" && child.admissionNumber && (
                    <StatusPill
                      tone="done"
                      label={`Admission no: ${child.admissionNumber}`}
                      showIcon={false}
                    />
                  )}
                  {child.stage === "waitlisted" && (
                    <StatusPill
                      tone="info"
                      label={`Waitlist #${child.waitlistPosition ?? 1}`}
                      showIcon={false}
                    />
                  )}
                  {child.stageNumber !== null && (
                    <span className="text-[#777777]">
                      stage {child.stageNumber} of 9
                    </span>
                  )}
                </div>

                {permissions.canEdit && child.stage !== "closed_duplicate" && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditChildError(null);
                        setEditChildTarget({
                          applicationId: child.applicationId,
                          childName: child.childName,
                          currentSchool: child.currentSchool ?? "",
                          gradeId: !child.gradeNotSure && child.gradeId ? child.gradeId : "",
                          intakeId: !child.intakeNotSure && child.intakeId ? child.intakeId : "",
                        });
                      }}
                      className="min-h-[34px] rounded-[10px] border border-[#D2D2DA] bg-white px-2.5 text-[12px] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] cursor-pointer"
                    >
                      Edit child
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setMoveStageTarget({
                          app: {
                            applicationId: child.applicationId,
                            reference: child.reference,
                            childName: child.childName,
                            gradeId: child.gradeId ?? null,
                            gradeName: child.gradeName,
                            gradeNotSure: child.gradeNotSure,
                            intakeId: child.intakeId ?? null,
                            intakeName: child.intakeName,
                            intakeNotSure: child.intakeNotSure,
                            stage: child.stage as ApplicationStage,
                            offerExpiresAt: child.offerExpiresAt ?? null,
                            offerLapsedAt: child.offerLapsedAt ?? null,
                            admissionNumber: child.admissionNumber ?? null,
                          },
                        })
                      }
                      className="min-h-[34px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[12px] font-medium text-[#2457C5] hover:bg-[#EDF2FC] cursor-pointer"
                    >
                      {child.stage === "waitlisted" || child.stage === "lost"
                        ? "Reopen"
                        : child.stage === "offer_issued" && child.offerLapsedAt
                          ? "Extend / Lost"
                          : "Move stage"}
                    </button>
                  </div>
                )}
              </div>

              {child.stage === "offer_issued" && child.offerExpiresAt && !child.offerLapsedAt && (
                <div className="mt-1.5 text-[12px] text-[#777777]">
                  Offer expires {formatDateNairobi(child.offerExpiresAt)}
                </div>
              )}
              {child.stage === "accepted" && child.acceptanceMethod && (
                <div className="mt-1.5 text-[12px] text-[#777777]">
                  Accepted via {child.acceptanceMethod}
                  {child.acceptanceFeePaid ? " · Acceptance fee paid" : " · Acceptance fee not yet paid"}
                </div>
              )}
              {child.stage === "lost" && child.lostReasonLabel && (
                <div className="mt-1.5 rounded-[8px] bg-[#FDECEA] px-2.5 py-1.5 text-[12px] text-[#C4251D]">
                  Lost reason: <strong>{child.lostReasonLabel}</strong>
                  {child.lostReasonNote ? ` — ${child.lostReasonNote}` : ""}
                </div>
              )}

              {/* Milestone 6b-2 (Rule 16): Follow-up sequence status & Start / Stop */}
              {!permissions.isFrontOfficeRestricted &&
                child.stage !== "closed_duplicate" &&
                (child.activeSequence ? (
                  <div className="mt-2 rounded-[8px] border border-[#C7D7F5] bg-[#EDF2FC] px-3 py-2 text-[12px] text-[#1D1D1F] flex flex-col gap-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold text-[#2457C5]">
                          {child.activeSequence.sequenceName}:
                        </span>{" "}
                        step {child.activeSequence.displayStep} of{" "}
                        {child.activeSequence.totalSteps}
                        {child.activeSequence.hasWaitingDraft
                          ? ", draft waiting in Messages to release"
                          : child.activeSequence.nextStepAt
                            ? `, next about ${new Date(
                                child.activeSequence.nextStepAt
                              ).toLocaleDateString("en-KE", {
                                timeZone: "Africa/Nairobi",
                                day: "numeric",
                                month: "short",
                              })}`
                            : ""}
                      </div>
                      {permissions.canEdit &&
                        (confirmStopSeqId === child.activeSequence.enrolmentId ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[#C4251D] font-medium">Stop sequence?</span>
                            <button
                              type="button"
                              disabled={stopSeqBusy}
                              onClick={async () => {
                                setStopSeqBusy(true);
                                try {
                                  const res = await fetch(
                                    `/api/families/${family.id}/sequences`,
                                    {
                                      method: "POST",
                                      headers: { "Content-Type": "application/json" },
                                      body: JSON.stringify({
                                        action: "stop",
                                        enrolmentId: child.activeSequence!.enrolmentId,
                                        applicationId: child.applicationId,
                                      }),
                                    }
                                  );
                                  const json = await res.json();
                                  if (!res.ok) {
                                    setFeedback({
                                      type: "err",
                                      text: json.error ?? "Could not stop sequence.",
                                    });
                                  } else {
                                    setFeedback({
                                      type: "ok",
                                      text: `Stopped ${child.activeSequence!.sequenceName} for ${child.childName}.`,
                                    });
                                    setConfirmStopSeqId(null);
                                    await refreshRecord();
                                  }
                                } finally {
                                  setStopSeqBusy(false);
                                }
                              }}
                              className="min-h-[30px] rounded-[6px] bg-[#C4251D] px-2.5 text-[12px] font-medium text-white disabled:opacity-60 cursor-pointer"
                            >
                              {stopSeqBusy ? "Stopping..." : "Confirm stop"}
                            </button>
                            <button
                              type="button"
                              disabled={stopSeqBusy}
                              onClick={() => setConfirmStopSeqId(null)}
                              className="min-h-[30px] rounded-[6px] border border-[#D2D2DA] bg-white px-2 text-[12px] font-medium text-[#1D1D1F] cursor-pointer"
                            >
                              Keep
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmStopSeqId(child.activeSequence!.enrolmentId)
                            }
                            className="min-h-[30px] rounded-[6px] border border-[#D2D2DA] bg-white px-2.5 text-[12px] font-medium text-[#C4251D] hover:bg-[#FDECEA] cursor-pointer"
                          >
                            Stop sequence
                          </button>
                        ))}
                    </div>
                  </div>
                ) : (
                  permissions.canEdit &&
                  child.stage !== "lost" &&
                  child.stage !== "enrolled" && (
                    <div className="mt-2">
                      <button
                        type="button"
                        onClick={() =>
                          setSequenceTarget({
                            applicationId: child.applicationId,
                            childName: child.childName,
                          })
                        }
                        className="min-h-[34px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[12px] font-medium text-[#2457C5] hover:bg-[#EDF2FC] cursor-pointer"
                      >
                        Start follow-up sequence
                      </button>
                    </div>
                  )
                ))}

              {child.possibleDuplicateFamilyId && !permissions.isFrontOfficeRestricted && (
                <div className="mt-2 rounded-[8px] border border-[#C7D7F5] bg-[#EDF2FC] px-3 py-2 text-[12px] text-[#2457C5] flex flex-col gap-1.5">
                  <div>
                    Possible match with an existing family.{" "}
                    <Link
                      href={`/families/${child.possibleDuplicateFamilyId}`}
                      className="font-semibold underline text-[#2457C5]"
                    >
                      Open matched family
                    </Link>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    {(data.pendingMergeTargetIds ?? []).includes(child.possibleDuplicateFamilyId) ? (
                      <StatusPill tone="due_soon" label="Merge requested" showIcon={false} />
                    ) : (
                      (permissions.canMerge || permissions.canRequestMerge) && (
                        <button
                          type="button"
                          onClick={() => {
                            setTopPanel(null);
                            setMergeTargetId(child.possibleDuplicateFamilyId!);
                          }}
                          className="font-semibold underline text-[#2457C5] bg-transparent border-0 p-0 cursor-pointer text-[12px]"
                        >
                          {permissions.canMerge
                            ? "Compare & merge"
                            : "Compare & request merge"}
                        </button>
                      )
                    )}
                    {!permissions.isUnassignedViewOnly && (
                      <button
                        type="button"
                        disabled={dismissingAppId === child.applicationId}
                        onClick={async () => {
                          setDismissingAppId(child.applicationId);
                          try {
                            await fetch(`/api/families/${family.id}/dismiss-duplicate`, {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ applicationId: child.applicationId }),
                            });
                            await refreshRecord();
                          } finally {
                            setDismissingAppId(null);
                          }
                        }}
                        className="text-[#777777] underline bg-transparent border-0 p-0 cursor-pointer disabled:opacity-50 disabled:cursor-wait text-[12px]"
                      >
                        {dismissingAppId === child.applicationId ? "Saving..." : "Not a match"}
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="text-[12px] text-[#777777] mt-1">
                Owner: {child.ownerName}
              </div>

              {child.enquiryDetails &&
                (child.enquiryDetails.currentSchool ||
                  child.enquiryDetails.childAgeText ||
                  child.enquiryDetails.curriculum ||
                  child.enquiryDetails.pathway ||
                  child.enquiryDetails.referralCodeRaw ||
                  child.enquiryDetails.referredBy ||
                  child.enquiryDetails.qrCode ||
                  child.enquiryDetails.eventCode ||
                  child.enquiryDetails.campaignSummary) && (
                  <div className="mt-3 pt-3 border-t border-[#E8E8ED] flex flex-col gap-1.5 text-[13px]">
                    {child.enquiryDetails.childAgeText && (
                      <div className="flex justify-between gap-2">
                        <span className="text-[#777777]">Child&rsquo;s age</span>
                        <span className="text-right text-[#1D1D1F]">
                          {child.enquiryDetails.childAgeText}
                        </span>
                      </div>
                    )}
                    {child.enquiryDetails.currentSchool && (
                      <div className="flex justify-between gap-2">
                        <span className="text-[#777777]">Current school</span>
                        <span className="text-right text-[#1D1D1F]">
                          {child.enquiryDetails.currentSchool}
                        </span>
                      </div>
                    )}
                    {child.enquiryDetails.curriculum && (
                      <div className="flex justify-between gap-2">
                        <span className="text-[#777777]">Curriculum</span>
                        <span className="text-right text-[#1D1D1F]">
                          {child.enquiryDetails.curriculum === "cbc"
                            ? "CBC"
                            : child.enquiryDetails.curriculum === "bic"
                              ? "British International"
                              : "Not sure yet"}
                        </span>
                      </div>
                    )}
                    {child.enquiryDetails.pathway && (
                      <div className="flex justify-between gap-2">
                        <span className="text-[#777777]">Pathway</span>
                        <span className="text-right text-[#1D1D1F]">
                          {child.enquiryDetails.pathway}
                        </span>
                      </div>
                    )}
                    {child.enquiryDetails.referredBy && (
                      <div className="flex justify-between gap-2">
                        <span className="text-[#777777]">Referred by</span>
                        <span className="text-right text-[#1D1D1F]">
                          {child.enquiryDetails.referredBy.familyId ? (
                            <Link href={`/families/${child.enquiryDetails.referredBy.familyId}`}>
                              {child.enquiryDetails.referredBy.name}
                            </Link>
                          ) : (
                            child.enquiryDetails.referredBy.name
                          )}
                        </span>
                      </div>
                    )}
                    {child.enquiryDetails.referralCodeRaw && (
                      <div className="flex justify-between gap-2">
                        <span className="text-[#777777]">Referral code</span>
                        <span className="text-right text-[#1D1D1F]">
                          {child.enquiryDetails.referralCodeRaw}
                          {!child.enquiryDetails.referralRecognised && (
                            <span className="ml-1.5 text-[11px] font-medium text-[#2457C5]">
                              {child.enquiryDetails.referralIsOwnCode
                                ? "(own code, not credited)"
                                : "(not recognised)"}
                            </span>
                          )}
                        </span>
                      </div>
                    )}
                    {child.enquiryDetails.qrCode && (
                      <div className="flex justify-between gap-2">
                        <span className="text-[#777777]">QR code</span>
                        <span className="text-right text-[#1D1D1F]">
                          {child.enquiryDetails.qrCode}
                        </span>
                      </div>
                    )}
                    {child.enquiryDetails.eventCode && (
                      <div className="flex justify-between gap-2">
                        <span className="text-[#777777]">Event code</span>
                        <span className="text-right text-[#1D1D1F]">
                          {child.enquiryDetails.eventCode}
                        </span>
                      </div>
                    )}
                    {child.enquiryDetails.campaignSummary && (
                      <div className="flex justify-between gap-2">
                        <span className="text-[#777777]">Campaign source</span>
                        <span className="text-right text-[#1D1D1F] break-words">
                          {child.enquiryDetails.campaignSummary}
                        </span>
                      </div>
                    )}
                  </div>
                )}

              {child.applicationForm && (
                <ApplicationFormSection
                  familyId={family.id}
                  applicationId={child.applicationId}
                  childName={child.childName}
                  form={child.applicationForm}
                  canEdit={permissions.canEdit}
                  onUpdated={refreshRecord}
                />
              )}

              {/* Document checklist (Front Office: upload only; Officers/Admins: view, download, verify, history) */}
              <ChildDocumentsSection
                familyId={family.id}
                applicationId={child.applicationId}
                documents={child.documents}
                canUpload={permissions.canUploadDocuments}
                canView={permissions.canViewDocuments}
                canReview={permissions.canReviewDocuments}
                onUpdated={refreshRecord}
              />

              {/* Visits & Assessments (hidden for Front Office) */}
              {!permissions.isFrontOfficeRestricted && (
                <ChildVisitsAssessmentsSection
                  applicationId={child.applicationId}
                  childName={child.childName}
                  visits={child.visits ?? []}
                  assessments={child.assessments ?? []}
                  canManage={permissions.canManageVisits}
                  onOpenBookVisit={(appId, cName) => {
                    setOpenModal(null);
                    setMergeTargetId(null);
                    setTopPanel({ kind: "book-visit", applicationId: appId, childName: cName });
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                  onOpenRescheduleVisit={(visit, cName) => {
                    setOpenModal(null);
                    setMergeTargetId(null);
                    setTopPanel({ kind: "reschedule-visit", visit, childName: cName });
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                  onOpenCancelVisit={(visit, cName) => {
                    setOpenModal(null);
                    setMergeTargetId(null);
                    setTopPanel({ kind: "cancel-visit", visit, childName: cName });
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                  onOpenRecordAssessment={(appId, cName) => {
                    setOpenModal(null);
                    setMergeTargetId(null);
                    setTopPanel({ kind: "record-assessment", applicationId: appId, childName: cName });
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                  onUpdated={refreshRecord}
                />
              )}

              {/* Child next step & places left */}
              {(child.nextStep || child.placesTotal !== null) && (
                <div className="mt-3 pt-3 border-t border-[#E8E8ED] flex flex-col gap-1.5 text-[13px]">
                  {child.nextStep && (
                    <div className="flex justify-between gap-2">
                      <span className="text-[#777777]">Next step</span>
                      <span className="text-right text-[#1D1D1F]">
                        {formatWeekdayDateNairobi(child.nextStep.dueAt)}
                      </span>
                    </div>
                  )}
                  {child.placesTotal !== null && child.placesLeft !== null && (
                    <div className="flex justify-between gap-2">
                      <span className="text-[#777777]">
                        {child.gradeName} places left
                      </span>
                      <span className="text-right text-[#1D1D1F]">
                        {child.placesLeft} of {child.placesTotal}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </Card>
          ))}

          {/* Collapsed closed-as-duplicate applications (kept in history) */}
          {children.some((c) => c.stage === "closed_duplicate") && (
            <details className="rounded-[12px] border border-[#E8E8ED] bg-[#F5F5F7] p-4">
              <summary className="cursor-pointer text-[13px] font-medium text-[#777777]">
                Closed as duplicate ({children.filter((c) => c.stage === "closed_duplicate").length})
              </summary>
              <div className="mt-3 flex flex-col gap-2.5">
                {children
                  .filter((c) => c.stage === "closed_duplicate")
                  .map((dup) => (
                    <div
                      key={dup.applicationId}
                      className="rounded-[8px] border border-[#E8E8ED] bg-white p-3 text-[12px]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <strong className="text-[#1D1D1F]">{dup.childName}</strong>
                        <StatusPill tone="on_track" label="Closed as duplicate" showIcon={false} />
                      </div>
                      <div className="text-[#777777] mt-0.5">
                        {dup.gradeName} · {dup.intakeName} · {dup.reference}
                      </div>
                    </div>
                  ))}
              </div>
            </details>
          )}
        </div>

        {/* MIDDLE ON DESKTOP / SECOND ON PHONE: Unified history */}
        <div className="order-2 lg:order-2 lg:col-span-6 min-w-0">
          <Card className="!p-5">
            <h2 className="text-[17px] leading-[24px] font-semibold text-[#1D1D1F] m-0">
              {permissions.isFrontOfficeRestricted
                ? "Reception entry"
                : "Everything so far"}
            </h2>
            <p className="text-[13px] text-[#777777] mt-0.5 mb-3">
              {permissions.isFrontOfficeRestricted
                ? "Details recorded when this family arrived."
                : "One history for the whole family, newest first."}
            </p>

            {/* Filter pills */}
            {!permissions.isFrontOfficeRestricted && (
              <div className="flex flex-wrap gap-2 mb-4">
                {FILTER_TABS.map((t) => {
                  const active = activeFilter === t.key;
                  return (
                    <button
                      key={t.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => handleFilterChange(t.key)}
                      className={`min-h-[40px] px-3.5 rounded-[8px] text-[13px] font-medium border cursor-pointer transition-colors ${
                        active
                          ? "border-[#2457C5] bg-[#EDF2FC] text-[#2457C5]"
                          : "border-[#D2D2DA] bg-white text-[#1D1D1F] hover:bg-[#F5F5F7]"
                      }`}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            )}

            {activities.items.length === 0 ? (
              <p className="text-[13px] text-[#777777] py-6 text-center m-0">
                No entries in this view yet.
              </p>
            ) : (
              <ul className="list-none m-0 p-0">
                {activities.items.map((item) => {
                  const matchedInbound = (data.inboundEmails ?? []).find(
                    (ie) => ie.activityId === item.id
                  );
                  const socialItem = (data.socialItems ?? []).find(
                    (si) => si.activityId === item.id
                  );
                  return (
                  <li
                    key={item.id}
                    className="flex gap-3.5 py-3.5 border-t border-[#E8E8ED]"
                  >
                    <span className="inline-flex items-center justify-center w-[34px] h-[34px] rounded-full bg-[#EDF2FC] text-[#2457C5] shrink-0">
                      <ActivityIcon type={item.type} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <strong className="text-[14px] leading-[22px] font-semibold text-[#1D1D1F]">
                            {item.summary}
                          </strong>
                          {item.isBounced && (
                            <span className="inline-flex items-center rounded-[5px] bg-[#FDECEA] px-2 py-0.5 text-[11px] font-semibold text-[#C4251D]">
                              Bounced
                            </span>
                          )}
                        </div>
                        <span className="text-[12px] text-[#777777] whitespace-nowrap">
                          {formatDateTimeNairobi(item.createdAt)}
                        </span>
                      </div>
                      {matchedInbound?.senderNotOnRecord && (
                        <div className="mt-1 inline-block rounded-[6px] bg-[#EDF2FC] px-2 py-0.5 text-[12px] font-medium text-[#2457C5]">
                          Sent from an address not on this record ({matchedInbound.fromEmail})
                        </div>
                      )}
                      {matchedInbound?.stopWordHint && (
                        <div className="mt-1 rounded-[6px] border border-[#C7D7F5] bg-[#EDF2FC] px-2.5 py-1 text-[12px] text-[#2457C5]">
                          This parent may want to stop emails. Check before you reply.
                        </div>
                      )}
                      {item.outcome && (
                        <div className="text-[12px] text-[#777777] mt-0.5">
                          Outcome: {item.outcome}
                        </div>
                      )}
                      {item.body && (
                        <p className="text-[13px] leading-[21px] text-[#1D1D1F] mt-1 mb-0 whitespace-pre-line">
                          {item.body}
                        </p>
                      )}
                      {socialItem && (
                        <SocialReplyRow
                          item={socialItem}
                          canReply={permissions.canLogActivity}
                          onReplied={refreshRecord}
                        />
                      )}
                      {matchedInbound?.redactedNote && (
                        <div className="text-[12px] text-[#777777] italic mt-1">
                          {matchedInbound.redactedNote}
                        </div>
                      )}

                      {/* Part 2A: Incoming email attachments (never auto-filed) */}
                      {matchedInbound && (matchedInbound.attachments ?? []).length > 0 && (
                        <div className="mt-2 rounded-[8px] border border-[#E8E8ED] bg-[#FAFAFC] p-2.5 flex flex-col gap-2">
                          <div className="text-[11px] font-semibold uppercase tracking-wide text-[#777777]">
                            Email attachments ({matchedInbound.attachments!.length})
                          </div>
                          {matchedInbound.attachments!.map((att) => {
                            const activeApps = children.filter((c) => c.stage !== "closed_duplicate");
                            const selectedChildForFile = activeApps.find(
                              (c) => c.applicationId === fileAppId
                            ) ?? activeApps[0];
                            const docTypesForChild = selectedChildForFile?.documents ?? [];
                            return (
                              <div
                                key={att.id}
                                className="rounded-[6px] border border-[#E8E8ED] bg-white p-2.5 flex flex-col gap-2 text-[12px]"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div>
                                    <span className="font-medium text-[#1D1D1F]">
                                      {att.originalFilename}
                                    </span>{" "}
                                    <span className="text-[#777777]">
                                      ({att.sizeBytes < 1024 * 1024 ? `${Math.max(1, Math.round(att.sizeBytes / 1024))} KB` : `${(att.sizeBytes / (1024 * 1024)).toFixed(1)} MB`})
                                    </span>
                                    {!att.virusScanned && att.status === "unfiled" && (
                                      <span className="ml-2 rounded-[4px] bg-[#EDF2FC] px-1.5 py-0.5 text-[11px] font-medium text-[#2457C5]">
                                        Not virus-scanned
                                      </span>
                                    )}
                                    {att.status === "filed" && (
                                      <span className="ml-2 rounded-[4px] bg-[#E6F4EC] px-1.5 py-0.5 text-[11px] font-medium text-[#17613F]">
                                        Filed (To check)
                                      </span>
                                    )}
                                    {(att.status === "discarded" || att.status === "deleted") && (
                                      <span className="ml-2 rounded-[4px] bg-[#EFEFF4] px-1.5 py-0.5 text-[11px] text-[#777777]">
                                        {att.status === "discarded" ? "Discarded" : "Deleted"}
                                      </span>
                                    )}
                                  </div>
                                  {att.status === "unfiled" && (
                                    <div className="flex flex-wrap items-center gap-2">
                                      <a
                                        href={`/api/inbound-attachments/${att.id}/file`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="font-medium text-[#2457C5] underline"
                                      >
                                        Preview
                                      </a>
                                      <a
                                        href={`/api/inbound-attachments/${att.id}/file?download=1`}
                                        className="font-medium text-[#2457C5] underline"
                                      >
                                        Download
                                      </a>
                                      {permissions.canEdit && filingAttId !== att.id && (
                                        <>
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setFilingAttId(att.id);
                                              setConfirmDiscardAttId(null);
                                              setFileNoHealth(false);
                                              setFileConfirmReplace(false);
                                              const firstApp = activeApps[0];
                                              setFileAppId(firstApp?.applicationId ?? "");
                                              setFileDocTypeId(firstApp?.documents[0]?.documentTypeId ?? "");
                                            }}
                                            className="rounded-[6px] bg-[#2457C5] px-2.5 py-1 text-[12px] font-medium text-white cursor-pointer"
                                          >
                                            File as document
                                          </button>
                                          {confirmDiscardAttId === att.id ? (
                                            <span className="inline-flex flex-wrap items-center gap-1.5 rounded-[6px] border border-[#F3C4C0] bg-[#FDECEA] px-2 py-1 text-[11px] text-[#C4251D]">
                                              <span>Discard this file?</span>
                                              <button
                                                type="button"
                                                onClick={async () => {
                                                  const res = await fetch(`/api/inbound-attachments/${att.id}`, {
                                                    method: "POST",
                                                    headers: { "Content-Type": "application/json" },
                                                    body: JSON.stringify({ action: "discard" }),
                                                  });
                                                  if (res.ok) {
                                                    setConfirmDiscardAttId(null);
                                                    setFeedback({
                                                      type: "ok",
                                                      text: `Discarded "${att.originalFilename}".`,
                                                    });
                                                    await refreshRecord();
                                                  }
                                                }}
                                                className="rounded-[4px] bg-[#C4251D] px-2 py-0.5 text-[11px] font-medium text-white cursor-pointer"
                                              >
                                                Confirm discard
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => setConfirmDiscardAttId(null)}
                                                className="rounded-[4px] border border-[#D2D2DA] bg-white px-2 py-0.5 text-[11px] text-[#1D1D1F] cursor-pointer"
                                              >
                                                Cancel
                                              </button>
                                            </span>
                                          ) : (
                                            <button
                                              type="button"
                                              onClick={() => setConfirmDiscardAttId(att.id)}
                                              className="rounded-[6px] border border-[#D2D2DA] bg-white px-2.5 py-1 text-[12px] text-[#777777] cursor-pointer"
                                            >
                                              Discard
                                            </button>
                                          )}
                                        </>
                                      )}
                                    </div>
                                  )}
                                </div>

                                {att.status === "blocked" && att.blockReason && (
                                  <div className="text-[#C4251D]">
                                    Not saved: {att.blockReason}
                                  </div>
                                )}

                                {filingAttId === att.id && permissions.canEdit && (() => {
                                  const existingDoc = docTypesForChild.find(
                                    (d) => d.documentTypeId === fileDocTypeId && d.hasFile
                                  );
                                  const existingStatusLabel =
                                    existingDoc?.status === "verified"
                                      ? "Verified"
                                      : existingDoc?.status === "pending"
                                        ? "To check"
                                        : existingDoc?.status === "rejected"
                                          ? "Rejected"
                                          : "On file";
                                  return (
                                  <div className="rounded-[6px] border border-[#D2D2DA] bg-[#FAFAFC] p-2.5 flex flex-col gap-2">
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                      <label className="flex flex-col gap-1 font-medium text-[#1D1D1F]">
                                        Child
                                        <select
                                          value={fileAppId}
                                          onChange={(e) => {
                                            setFileAppId(e.target.value);
                                            setFileConfirmReplace(false);
                                          }}
                                          className="min-h-[36px] rounded-[6px] border border-[#D2D2DA] bg-white px-2 text-[12px]"
                                        >
                                          {activeApps.map((c) => (
                                            <option key={c.applicationId} value={c.applicationId}>
                                              {c.childName} ({c.reference})
                                            </option>
                                          ))}
                                        </select>
                                      </label>
                                      <label className="flex flex-col gap-1 font-medium text-[#1D1D1F]">
                                        Document type
                                        <select
                                          value={fileDocTypeId}
                                          onChange={(e) => {
                                            setFileDocTypeId(e.target.value);
                                            setFileConfirmReplace(false);
                                          }}
                                          className="min-h-[36px] rounded-[6px] border border-[#D2D2DA] bg-white px-2 text-[12px]"
                                        >
                                          <option value="">Choose document type...</option>
                                          {docTypesForChild.map((d) => (
                                            <option key={d.documentTypeId} value={d.documentTypeId}>
                                              {d.name}
                                            </option>
                                          ))}
                                        </select>
                                      </label>
                                    </div>
                                    {/* Fix 7b: Warn & require confirmation when replacing an existing document */}
                                    {existingDoc && (
                                      <div className="rounded-[6px] border border-[#C7D7F5] bg-[#EDF2FC] p-2 text-[12px] text-[#2457C5] flex flex-col gap-1.5">
                                        <div>
                                          This replaces <strong>{existingDoc.originalFilename || existingDoc.name}</strong> ({existingStatusLabel}). The previous version will be kept.
                                        </div>
                                        <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
                                          <input
                                            type="checkbox"
                                            checked={fileConfirmReplace}
                                            onChange={(e) => setFileConfirmReplace(e.target.checked)}
                                            className="w-4 h-4 accent-[#2457C5]"
                                          />
                                          Confirm replacing the current file
                                        </label>
                                      </div>
                                    )}
                                    <label className="inline-flex items-center gap-2 text-[12px] text-[#1D1D1F] cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={fileNoHealth}
                                        onChange={(e) => setFileNoHealth(e.target.checked)}
                                        className="w-4 h-4 accent-[#2457C5]"
                                      />
                                      No health or disciplinary information
                                    </label>
                                    <div className="flex flex-wrap gap-2">
                                      <button
                                        type="button"
                                        disabled={
                                          fileBusy ||
                                          !fileNoHealth ||
                                          !fileAppId ||
                                          !fileDocTypeId ||
                                          (Boolean(existingDoc) && !fileConfirmReplace)
                                        }
                                        onClick={async () => {
                                          setFileBusy(true);
                                          try {
                                            const res = await fetch(`/api/inbound-attachments/${att.id}`, {
                                              method: "POST",
                                              headers: { "Content-Type": "application/json" },
                                              body: JSON.stringify({
                                                action: "file",
                                                applicationId: fileAppId,
                                                documentTypeId: fileDocTypeId,
                                                noHealthDisciplinaryConfirmed: fileNoHealth,
                                              }),
                                            });
                                            const j = await res.json().catch(() => ({}));
                                            if (!res.ok) {
                                              setFeedback({
                                                type: "err",
                                                text: j.error ?? "Could not file attachment.",
                                              });
                                            } else {
                                              setFilingAttId(null);
                                              setFileConfirmReplace(false);
                                              setFeedback({
                                                type: "ok",
                                                text: `"${att.originalFilename}" filed as To check.`,
                                              });
                                              await refreshRecord();
                                            }
                                          } finally {
                                            setFileBusy(false);
                                          }
                                        }}
                                        className="min-h-[34px] rounded-[6px] bg-[#2457C5] px-3 text-[12px] font-medium text-white disabled:opacity-50 cursor-pointer"
                                      >
                                        {fileBusy ? "Filing..." : "Confirm & file"}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setFilingAttId(null);
                                          setFileConfirmReplace(false);
                                        }}
                                        className="min-h-[34px] rounded-[6px] border border-[#D2D2DA] bg-white px-3 text-[12px] text-[#1D1D1F] cursor-pointer"
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  </div>
                                  );
                                })()}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {matchedInbound && permissions.canEdit && (
                        <div className="mt-2">
                          {redactingInboundId === matchedInbound.id ? (
                            <div className="rounded-[10px] border border-[#D2D2DA] bg-[#FAFAFC] p-3 flex flex-col gap-2">
                              <label className="text-[12px] font-medium text-[#1D1D1F]">
                                Edit email text to remove sensitive details (removed text is not kept):
                                <textarea
                                  rows={4}
                                  value={redactBody}
                                  onChange={(e) => setRedactBody(e.target.value)}
                                  className="mt-1 w-full rounded-[6px] border border-[#D2D2DA] bg-white p-2 text-[13px]"
                                />
                              </label>
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  disabled={redactBusy}
                                  onClick={async () => {
                                    setRedactBusy(true);
                                    try {
                                      const res = await fetch(
                                        `/api/inbound-emails/${matchedInbound.id}`,
                                        {
                                          method: "POST",
                                          headers: { "Content-Type": "application/json" },
                                          body: JSON.stringify({
                                            action: "redact",
                                            redactedBody: redactBody,
                                          }),
                                        }
                                      );
                                      if (res.ok) {
                                        setRedactingInboundId(null);
                                        setFeedback({
                                          type: "ok",
                                          text: "Sensitive text removed from incoming email.",
                                        });
                                        await refreshRecord();
                                      }
                                    } finally {
                                      setRedactBusy(false);
                                    }
                                  }}
                                  className="min-h-[34px] rounded-[6px] bg-[#2457C5] px-3 text-[12px] font-medium text-white cursor-pointer"
                                >
                                  {redactBusy ? "Saving..." : "Save redacted text"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRedactingInboundId(null)}
                                  className="min-h-[34px] rounded-[6px] border border-[#D2D2DA] bg-white px-3 text-[12px] font-medium text-[#1D1D1F] cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-center gap-3">
                              {(() => {
                                const senderLower = matchedInbound.fromEmail.trim().toLowerCase();
                                const senderBlock = (data.emailBlocks ?? []).find(
                                  (b) => b.emailNormalised === senderLower
                                );
                                const senderGuardian = guardians.find(
                                  (g) => g.email?.trim().toLowerCase() === senderLower
                                );
                                const isStopped = Boolean(
                                  senderGuardian?.optedOutAll ||
                                    (!senderGuardian && guardians.length > 0 && guardians.every((g) => g.optedOutAll))
                                );
                                const callableGuardian =
                                  (senderGuardian?.phonePrimary ? senderGuardian : null) ??
                                  guardians.find((g) => Boolean(g.phonePrimary)) ??
                                  null;
                                if (isStopped || senderBlock) {
                                  return (
                                    <>
                                      <span className="rounded-[5px] bg-[#FDECEA] px-2 py-0.5 text-[12px] font-medium text-[#C4251D]">
                                        {isStopped
                                          ? "Emails stopped for this parent"
                                          : "Email address blocked after bounce"}
                                      </span>
                                      {callableGuardian && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setActSummary(`Called ${callableGuardian.name}`);
                                            setActBody("");
                                            setActOutcome("");
                                            setOpenModal("call");
                                            window.scrollTo({ top: 0, behavior: "smooth" });
                                          }}
                                          className="min-h-[32px] rounded-[6px] border border-[#D2D2DA] bg-white px-3 text-[12px] font-medium text-[#1D1D1F] cursor-pointer"
                                        >
                                          Call {callableGuardian.name}
                                        </button>
                                      )}
                                    </>
                                  );
                                }
                                return (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setReplyToInbound({
                                        inboundEmailId: matchedInbound.id,
                                        subject: matchedInbound.subject,
                                        fromEmail: matchedInbound.fromEmail,
                                        fromName: matchedInbound.fromName,
                                        rfcMessageId: matchedInbound.rfcMessageId,
                                        referencesHeader: matchedInbound.referencesHeader ?? [],
                                        senderNotOnRecord: matchedInbound.senderNotOnRecord,
                                        applicationId: matchedInbound.applicationId,
                                      });
                                      setOpenModal("write-message");
                                      window.scrollTo({ top: 0, behavior: "smooth" });
                                    }}
                                    className="min-h-[32px] rounded-[6px] bg-[#2457C5] px-3 text-[12px] font-medium text-white hover:bg-[#102D6B] cursor-pointer"
                                  >
                                    Reply
                                  </button>
                                );
                              })()}
                              <button
                                type="button"
                                onClick={() => {
                                  setRedactingInboundId(matchedInbound.id);
                                  setRedactBody(matchedInbound.bodyText ?? "");
                                }}
                                className="text-[12px] font-medium text-[#2457C5] underline bg-transparent border-0 p-0 cursor-pointer"
                              >
                                Remove sensitive text
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                      {item.createdByName && (
                        <div className="text-[12px] text-[#777777] mt-1">
                          Logged by {item.createdByName}
                        </div>
                      )}
                    </div>
                  </li>
                  );
                })}
              </ul>
            )}

            {activities.hasMore && (
              <div className="pt-3 border-t border-[#E8E8ED]">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={loadingMore}
                  onClick={handleShowOlder}
                  className="!px-0"
                >
                  {loadingMore ? "Loading..." : "Show older"}
                </Button>
              </div>
            )}
          </Card>
        </div>

        {/* LEFT ON DESKTOP / THIRD ON PHONE: Guardians, Consent, Where they came from */}
        <div className="order-3 lg:order-1 lg:col-span-3 flex flex-col gap-5">
          {/* Guardians */}
          <Card className="!p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[17px] leading-[24px] font-semibold text-[#1D1D1F] m-0">
                Guardians
              </h2>
              {permissions.canEdit && (
                <button
                  type="button"
                  onClick={openAddGuardian}
                  className="inline-flex items-center gap-1 text-[13px] font-medium text-[#2457C5] hover:text-[#2457C5] bg-transparent border-0 cursor-pointer"
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  Add
                </button>
              )}
            </div>

            <div className="flex flex-col divide-y divide-[#E8E8ED] mt-2">
              {guardians.map((g) => (
                <div key={g.id} className="py-3.5 first:pt-2 last:pb-0">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-[14px] leading-[22px] font-semibold text-[#1D1D1F]">
                      <span>{g.name}</span>
                      {g.isPrimary && (
                        <StatusPill
                          tone="info"
                          label="Main contact"
                          showIcon={false}
                        />
                      )}
                      {g.optedOutAll && (
                        <StatusPill
                          tone="overdue"
                          label="Stopped all messages"
                          showIcon={false}
                        />
                      )}
                    </div>
                    {permissions.canEdit && (
                      <button
                        type="button"
                        onClick={() => openEditGuardian(g)}
                        aria-label={`Edit ${g.name}`}
                        className="p-1 text-[#777777] hover:text-[#2457C5] bg-transparent border-0 cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <div className="text-[13px] leading-[21px] text-[#777777] mt-0.5">
                    <div>
                      {g.relationship}
                      {g.preferredTimeNote ? `. ${g.preferredTimeNote}` : ""}
                    </div>
                    <div>{formatPhoneDisplay(g.phonePrimary)}</div>
                    <div>{g.email ?? "No email yet"}</div>
                    <div className="text-[12px]">
                      Prefers {formatChannelLabel(g.preferredChannel)} ·{" "}
                      {formatLanguageLabel(g.preferredLanguage)}
                    </div>
                  </div>
                  {g.referral?.code && g.referral.link && (
                    <div className="mt-2 text-[13px] leading-[20px] text-[#777777]">
                      <div className="flex flex-wrap items-center gap-x-3">
                        <span>
                          Referral code{" "}
                          <span className="font-semibold tracking-wide text-[#1D1D1F] select-all">
                            {g.referral.code}
                          </span>
                        </span>
                        <CopyLinkButton
                          link={g.referral.link}
                          label={`Copy referral link for ${g.name}`}
                        />
                      </div>
                      <div className="text-[12px] break-all select-all">{g.referral.link}</div>
                    </div>
                  )}
                  {Boolean(g.referral?.referredFamilies) && (
                    <div className="mt-1 text-[13px] font-medium text-[#17613F]">
                      Referred {g.referral?.referredFamilies}{" "}
                      {g.referral?.referredFamilies === 1 ? "family" : "families"}
                    </div>
                  )}
                  {permissions.canEdit && g.referral && !g.referral.code && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleCreateReferralCode(g.id)}
                      aria-label={`Create referral code for ${g.name}`}
                      title="For current MEC parents"
                      className="mt-1 min-h-[32px] text-[13px] font-medium text-[#2457C5] hover:text-[#2457C5] bg-transparent border-0 p-0 cursor-pointer disabled:opacity-50"
                    >
                      Create referral code
                    </button>
                  )}
                </div>
              ))}
            </div>
          </Card>

          {data.flags && (
            <FamilyFlagsCard
              familyId={family.id}
              view={data.flags}
              canEdit={permissions.canEdit}
              onSaved={refreshRecord}
            />
          )}

          {/* Consent (hidden for Front Office) */}
          {consent && (
            <Card className="!p-5">
              <h2 className="text-[17px] leading-[24px] font-semibold text-[#1D1D1F] m-0">
                Consent
              </h2>
              <div className="flex flex-col gap-2.5 mt-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                  <span className="text-[#777777]">Admissions replies</span>
                  <span className="max-w-full">
                    <StatusPill
                      tone={
                        consent.optedOutAll
                          ? "overdue"
                          : consent.admissionsAgreed
                            ? "done"
                            : consent.pendingDraftConsent
                              ? "due_soon"
                              : "on_track"
                      }
                      label={
                        consent.optedOutAll
                          ? "Stopped"
                          : consent.admissionsAgreed
                            ? "Agreed"
                            : consent.pendingDraftConsent
                              ? "Agreed on form, not sent"
                              : "Not agreed"
                      }
                      showIcon={consent.admissionsAgreed || consent.optedOutAll}
                    />
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[13px]">
                  <span className="text-[#777777]">School news and events</span>
                  <StatusPill
                    tone={
                      consent.optedOutAll
                        ? "overdue"
                        : consent.marketingAgreed
                          ? "done"
                          : "on_track"
                    }
                    label={
                      consent.optedOutAll
                        ? "Stopped"
                        : consent.marketingAgreed
                          ? "Agreed"
                          : "Not agreed"
                    }
                    showIcon={consent.marketingAgreed || consent.optedOutAll}
                  />
                </div>
              </div>

              {consent.pendingDraftConsent && !consent.latestSummary && (
                <p className="mt-3 mb-0 text-[12px] leading-[18px] text-[#777777]">
                  Agreed on website form, {formatDateTimeNairobi(consent.pendingDraftConsent.at)}{" "}
                  (ledger entry waits for Send or 30 minutes idle).
                </p>
              )}

              {!consent.admissionsAgreed &&
                !consent.optedOutAll &&
                guardians.some((g) => g.contactBasis === "contacted_by_social_media") && (
                  <p className="mt-3 mb-0 text-[12px] leading-[18px] text-[#17613F]">
                    Wrote to us on social media — service replies allowed; marketing not agreed.
                  </p>
                )}

              {!consent.admissionsAgreed &&
                !consent.optedOutAll &&
                guardians.some((g) => g.contactBasis === "contacted_by_email") && (
                  <p className="mt-3 mb-0 text-[12px] leading-[18px] text-[#17613F]">
                    Contacted us by email
                    {guardians.find((g) => g.contactBasis === "contacted_by_email")?.contactBasisAt
                      ? ` on ${formatDateNairobi(
                          guardians.find((g) => g.contactBasis === "contacted_by_email")!
                            .contactBasisAt!
                        )}`
                      : ""}{" "}
                    — service replies allowed; marketing not agreed.
                  </p>
                )}

              {consent.latestSummary && (
                <p className="mt-3 mb-0 text-[12px] leading-[18px] text-[#777777]">
                  {consent.latestSummary.guardianName},{" "}
                  {formatChannelLabel(consent.latestSummary.channel)},{" "}
                  {formatDateNairobi(consent.latestSummary.at)}.{" "}
                  <button
                    type="button"
                    onClick={() => setOpenModal("wording")}
                    className="text-[#2457C5] hover:text-[#2457C5] underline bg-transparent border-0 p-0 cursor-pointer text-[12px]"
                  >
                    See the wording
                  </button>
                </p>
              )}

              {permissions.canRecordStop && !consent.optedOutAll && (
                <div className="mt-3 pt-3 border-t border-[#E8E8ED]">
                  <button
                    type="button"
                    onClick={() => setOpenModal("stop-all")}
                    className="text-[12px] font-medium text-[#C4251D] hover:underline bg-transparent border-0 p-0 cursor-pointer"
                  >
                    Record stop-all request
                  </button>
                </div>
              )}
            </Card>
          )}

          {/* Where they came from */}
          <Card className="!p-5">
            <h2 className="text-[17px] leading-[24px] font-semibold text-[#1D1D1F] m-0">
              Where they came from
            </h2>
            <div className="flex flex-col gap-2 mt-3 text-[13px]">
              <div className="flex justify-between gap-3">
                <span className="text-[#777777]">First source</span>
                <span className="text-right text-[#1D1D1F]">
                  {family.firstHeardLabel ?? "—"},{" "}
                  {formatDateNairobi(family.firstHeardAt)}
                </span>
              </div>
              {family.laterTouches.length > 0 && (
                <div className="flex justify-between gap-3">
                  <span className="text-[#777777]">Since then</span>
                  <span className="text-right text-[#1D1D1F]">
                    {family.laterTouches.join(", ")}
                  </span>
                </div>
              )}
            </div>
            <p className="mt-3 mb-0 text-[12px] leading-[18px] text-[#777777]">
              The first source is never overwritten.
            </p>
          </Card>

          {data.dataRequests && (
            <FamilyDataRequestsCard familyId={family.id} requests={data.dataRequests} />
          )}
        </div>
      </div>

      {/* Waitlist prompt banner when a released place has a waitlisted child */}
      {waitlistBanner && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#B7DEC7] bg-[#E6F4EC] px-4 py-3 text-[13px] text-[#17613F]"
        >
          <span>
            A place opened up in {waitlistBanner.gradeName} ({waitlistBanner.intakeName}).{" "}
            {waitlistBanner.masked ? (
              <>
                The owner of the next waitlisted family (
                {waitlistBanner.ownerName ?? "another officer"}) has been given a follow-up task.
              </>
            ) : (
              <>
                Next on the waitlist:{" "}
                <Link
                  href={`/families/${waitlistBanner.familyId}`}
                  className="font-semibold underline text-[#17613F]"
                >
                  {waitlistBanner.childName} (#{waitlistBanner.waitlistPosition ?? 1})
                </Link>{" "}
                (follow-up task created for their owner).
              </>
            )}
          </span>
          <button
            type="button"
            onClick={() => setWaitlistBanner(null)}
            className="min-h-[30px] rounded-[6px] border border-[#17613F]/30 bg-white/70 px-2.5 text-[12px] font-medium"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Edit Child Modal (item 1) */}
      {editChildTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1D1D1F]/40 backdrop-blur-[4px] p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-child-title"
        >
          <div className="w-full max-w-md rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-5 sm:p-6">
            <div className="flex items-center justify-between gap-3 mb-4">
              <h2
                id="edit-child-title"
                className="m-0 text-[17px] leading-[24px] font-semibold text-[#1D1D1F]"
              >
                Edit child
              </h2>
              <button
                type="button"
                onClick={() => setEditChildTarget(null)}
                className="min-h-[36px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[13px] font-medium text-[#1D1D1F]"
              >
                Close
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setEditChildSaving(true);
                setEditChildError(null);
                try {
                  const res = await fetch(
                    `/api/applications/${editChildTarget.applicationId}/child`,
                    {
                      method: "PUT",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        childName: editChildTarget.childName,
                        currentSchool: editChildTarget.currentSchool || null,
                        gradeId: editChildTarget.gradeId || undefined,
                        intakeId: editChildTarget.intakeId || undefined,
                      }),
                    }
                  );
                  const json = await res.json();
                  if (!res.ok) {
                    setEditChildError(json.error ?? "Could not save child details.");
                    return;
                  }
                  setEditChildTarget(null);
                  setFeedback({ type: "ok", text: "Child details updated." });
                  if (json.result?.waitlistPrompt) {
                    setWaitlistBanner(json.result.waitlistPrompt);
                  }
                  await refreshRecord();
                } catch {
                  setEditChildError("Network error. Nothing was changed.");
                } finally {
                  setEditChildSaving(false);
                }
              }}
              className="flex flex-col gap-3.5"
            >
              <div>
                <label
                  htmlFor="edit-child-name"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  Child&rsquo;s name
                </label>
                <Input
                  id="edit-child-name"
                  required
                  value={editChildTarget.childName}
                  onChange={(e) =>
                    setEditChildTarget({ ...editChildTarget, childName: e.target.value })
                  }
                />
              </div>
              <div>
                <label
                  htmlFor="edit-child-grade"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  Grade wanted
                </label>
                <Select
                  id="edit-child-grade"
                  value={editChildTarget.gradeId}
                  onChange={(e) =>
                    setEditChildTarget({ ...editChildTarget, gradeId: e.target.value })
                  }
                >
                  <option value="">Choose a grade...</option>
                  {(data.gradeOptions ?? []).map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.sectionName ? `${g.sectionName} — ${g.name}` : g.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <label
                  htmlFor="edit-child-intake"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  Intake
                </label>
                <Select
                  id="edit-child-intake"
                  value={editChildTarget.intakeId}
                  onChange={(e) =>
                    setEditChildTarget({ ...editChildTarget, intakeId: e.target.value })
                  }
                >
                  <option value="">Choose an intake...</option>
                  {(data.intakeOptions ?? []).map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <label
                  htmlFor="edit-child-school"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  Current school <span className="text-[#777777] font-normal">optional</span>
                </label>
                <Input
                  id="edit-child-school"
                  value={editChildTarget.currentSchool}
                  onChange={(e) =>
                    setEditChildTarget({ ...editChildTarget, currentSchool: e.target.value })
                  }
                />
              </div>
              {editChildError && (
                <div className="rounded-[8px] border border-[#F3C4C0] bg-[#FDECEA] px-3 py-2 text-[13px] text-[#C4251D]">
                  {editChildError}
                </div>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={editChildSaving}
                  onClick={() => setEditChildTarget(null)}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={editChildSaving}>
                  {editChildSaving ? "Saving..." : "Save child"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Move Stage Modal */}
      {moveStageTarget && (
        <MoveStageModal
          application={moveStageTarget.app}
          lostReasons={data.lostReasons ?? []}
          gradeOptions={data.gradeOptions ?? []}
          intakeOptions={data.intakeOptions ?? []}
          canMoveBackward={Boolean(data.canMoveBackward)}
          initialMode={moveStageTarget.initialMode}
          onClose={() => setMoveStageTarget(null)}
          onSuccess={async ({ message, waitlistPrompt }) => {
            setMoveStageTarget(null);
            setFeedback({ type: "ok", text: message });
            if (waitlistPrompt) setWaitlistBanner(waitlistPrompt);
            await refreshRecord();
          }}
        />
      )}

      {/* Start Follow-up Sequence Modal */}
      {sequenceTarget && (
        <StartSequenceModal
          familyId={family.id}
          applicationId={sequenceTarget.applicationId}
          childName={sequenceTarget.childName}
          guardians={data.guardians.map((g) => ({
            id: g.id,
            name: g.name,
            email: g.email,
            isPrimary: g.isPrimary,
            preferredLanguage: g.preferredLanguage,
            optedOutAll: g.optedOutAll,
          }))}
          onClose={() => setSequenceTarget(null)}
          onStarted={async () => {
            setFeedback({
              type: "ok",
              text: `Follow-up sequence started for ${sequenceTarget.childName}.`,
            });
            await refreshRecord();
          }}
        />
      )}

      {/* Privacy footer */}
      <footer className="flex items-center gap-2 text-[12px] text-[#777777] pt-2">
        <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>
          Opening this record is logged. No health or disciplinary information is kept here.
        </span>
      </footer>
    </div>
  );
}
