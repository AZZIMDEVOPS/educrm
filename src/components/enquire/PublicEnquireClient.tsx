"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ENQUIRE_TBC, formatRetentionPeriod } from "@/config/enquire-content";
import { normalisePhone } from "@/lib/format";
import { startApplication } from "@/components/apply/start-application";

export interface PublicMetaSection {
  id: string;
  slug: string;
  name: string;
  grades: { id: string; name: string }[];
}

export interface PublicMetaIntake {
  id: string;
  name: string;
  year: number;
  term: number;
  isDefault: boolean;
}

export interface PublicEnquireMeta {
  retentionMonths: number;
  sections: PublicMetaSection[];
  intakes: PublicMetaIntake[];
}

interface AttributionState {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  fbclid?: string;
  ttclid?: string;
  gclid?: string;
  referrerUrl?: string;
  landingPage?: string;
  qrCode?: string;
  eventCode?: string;
  referralCodeParam?: string;
}

type FieldKey = "agree" | "section" | "name" | "phone" | "email" | "grade" | "intake" | "altcha";

const DRAFT_TOKEN_STORAGE_KEY = "mec_enquire_draft_token_v1";

function generateRandomToken(): string {
  const bytes = new Uint8Array(24);
  if (typeof window !== "undefined" && window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function prettyPhone(e164: string): string {
  return e164.replace(/^(\+254)(\d{3})(\d{3})(\d{3})$/, "$1 $2 $3 $4");
}

function shortSlugKey(slug: string): "pre" | "pri" | "jun" | "sen" | "cam" {
  if (slug === "pre-school" || slug === "pre") return "pre";
  if (slug === "primary" || slug === "pri") return "pri";
  if (slug === "junior" || slug === "jun") return "jun";
  if (slug === "cambridge" || slug === "cam") return "cam";
  return "sen";
}

function sectionPhoneInfo(slug: string): { display: string; href: string } {
  if (shortSlugKey(slug) === "sen") {
    return {
      display: ENQUIRE_TBC.seniorPhoneDisplay,
      href: ENQUIRE_TBC.seniorPhoneHref,
    };
  }
  return {
    display: ENQUIRE_TBC.generalPhoneDisplay,
    href: ENQUIRE_TBC.generalPhoneHref,
  };
}

export function PublicEnquireClient({
  initialMeta,
}: {
  initialMeta: PublicEnquireMeta;
}) {
  // Load ALTCHA custom element client-side only
  useEffect(() => {
    void import("altcha");
  }, []);

  // Browser-tab-scoped random draft token
  const [draftToken, setDraftToken] = useState<string>("");
  const [sameFamilyToken, setSameFamilyToken] = useState<string>("");
  const [attribution, setAttribution] = useState<AttributionState>({});

  // Keeps the QR or referral code when the parent goes straight to the application form
  const [applyHref, setApplyHref] = useState("/apply");
  const [isOpeningForm, setIsOpeningForm] = useState(false);
  const [openFormError, setOpenFormError] = useState("");

  // Form fields
  const [agree, setAgree] = useState(false);
  const [sectionSlug, setSectionSlug] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [reply, setReply] = useState<"call" | "email">("call");
  const [email, setEmail] = useState("");
  const [curriculum, setCurriculum] = useState<"cbc" | "bic" | "unsure">("unsure");
  const [childName, setChildName] = useState("");
  const [childAge, setChildAge] = useState("");
  const [currentSchool, setCurrentSchool] = useState("");
  const [gradeValue, setGradeValue] = useState("");
  const [intakeValue, setIntakeValue] = useState("");
  const [pathway, setPathway] = useState("Not sure yet");
  const [message, setMessage] = useState("");
  const [referralCode, setReferralCode] = useState("");
  const [refBoxOpen, setRefBoxOpen] = useState(false);
  const [newsConsent, setNewsConsent] = useState(false);
  const [honeypot, setHoneypot] = useState("");

  // ALTCHA verification state
  const [altchaKey, setAltchaKey] = useState(0);
  const [altchaPayload, setAltchaPayload] = useState<string>("");
  const [altchaPass, setAltchaPass] = useState<string>("");
  const altchaRef = useRef<HTMLElement | null>(null);

  // Save / submit state
  const [draftSavedOnServer, setDraftSavedOnServer] = useState(false);
  const [isAnotherChildFlow, setIsAnotherChildFlow] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [sendFailed, setSendFailed] = useState(false);
  const [submittedRef, setSubmittedRef] = useState<string>("");
  const [errors, setErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [summaryErrors, setSummaryErrors] = useState<[FieldKey, string][]>([]);

  const problemRef = useRef<HTMLDivElement | null>(null);
  const doneRef = useRef<HTMLDivElement | null>(null);
  const enquireSectionRef = useRef<HTMLElement | null>(null);
  const sectionSetRef = useRef<HTMLFieldSetElement | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasSavedDraftRef = useRef(false);
  const submittingRef = useRef(false);

  // Initialise tab token + query attribution on mount
  useEffect(() => {
    try {
      let tok = window.sessionStorage.getItem(DRAFT_TOKEN_STORAGE_KEY);
      if (!tok || tok.length < 24) {
        tok = generateRandomToken();
        window.sessionStorage.setItem(DRAFT_TOKEN_STORAGE_KEY, tok);
      }
      setDraftToken(tok);
    } catch {
      setDraftToken(generateRandomToken());
    }

    const params = new URLSearchParams(window.location.search);
    setApplyHref(`/apply${window.location.search}`);
    const refParam = params.get("ref") ?? params.get("referral") ?? undefined;
    if (refParam) {
      setReferralCode(refParam);
      setRefBoxOpen(true);
    }

    setAttribution({
      utmSource: params.get("utm_source") ?? undefined,
      utmMedium: params.get("utm_medium") ?? undefined,
      utmCampaign: params.get("utm_campaign") ?? undefined,
      utmContent: params.get("utm_content") ?? undefined,
      utmTerm: params.get("utm_term") ?? undefined,
      fbclid: params.get("fbclid") ?? undefined,
      ttclid: params.get("ttclid") ?? undefined,
      gclid: params.get("gclid") ?? undefined,
      qrCode: params.get("qr") ?? undefined,
      eventCode: params.get("event") ?? undefined,
      referralCodeParam: refParam,
      referrerUrl: document.referrer || undefined,
      landingPage: window.location.pathname,
    });
  }, []);

  // Listen to ALTCHA widget statechange / verified events
  useEffect(() => {
    const el = altchaRef.current;
    if (!el) return;
    const capturePayload = (payload?: string) => {
      if (!payload) return;
      setAltchaPayload(payload);
      setErrors((prev) => {
        if (!prev.altcha) return prev;
        const next = { ...prev };
        delete next.altcha;
        return next;
      });
    };
    const onStateChange = (ev: Event) => {
      const detail = (ev as CustomEvent<{ state?: string; payload?: string }>).detail;
      if (detail?.state === "verified") {
        capturePayload(detail.payload);
      }
    };
    const onVerified = (ev: Event) => {
      const detail = (ev as CustomEvent<{ payload?: string }>).detail;
      capturePayload(detail?.payload);
    };
    el.addEventListener("statechange", onStateChange);
    el.addEventListener("verified", onVerified);
    return () => {
      el.removeEventListener("statechange", onStateChange);
      el.removeEventListener("verified", onVerified);
    };
  }, [altchaKey]);

  const selectedSection = useMemo(
    () => initialMeta.sections.find((s) => s.slug === sectionSlug) ?? null,
    [initialMeta.sections, sectionSlug]
  );

  const selectedShort = sectionSlug ? shortSlugKey(sectionSlug) : null;
  const isBic = selectedShort === "pri" && curriculum === "bic";

  const gradeOptions = useMemo(() => {
    if (!selectedSection) return [];
    if (isBic) {
      return ["Year 1", "Year 2", "Year 3", "Year 4", "Year 5", "Year 6"].map((y) => ({
        value: y,
        label: y,
      }));
    }
    return selectedSection.grades.map((g) => ({ value: g.id, label: g.name }));
  }, [selectedSection, isBic]);

  // Reset gradeValue if it no longer matches the current section/curriculum options
  useEffect(() => {
    if (!gradeValue || gradeValue === "Not sure yet") return;
    const exists = gradeOptions.some((o) => o.value === gradeValue);
    if (!exists) setGradeValue("");
  }, [gradeOptions, gradeValue]);

  const normalisedPhone = useMemo(() => normalisePhone(phone), [phone]);

  const validateField = useCallback(
    (key: FieldKey): string => {
      switch (key) {
        case "agree":
          return agree ? "" : "Tick this box so we can contact you";
        case "section":
          return sectionSlug ? "" : "Choose a section";
        case "name":
          return name.trim().length > 1 ? "" : "Enter your name";
        case "phone":
          if (!phone.trim()) return "Enter your phone number";
          return normalisedPhone
            ? ""
            : "Check this number. Kenyan numbers look like 0700 000 318";
        case "email": {
          const v = email.trim();
          if (!v) return reply === "email" ? "Enter your email so we can reply" : "";
          return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)
            ? ""
            : "Check this email address. It should look like name@example.com";
        }
        case "grade":
          return gradeValue ? "" : "Choose a grade, or “Not sure yet”";
        case "intake":
          return intakeValue ? "" : "Choose a term, or “Not sure yet”";
        case "altcha":
          return altchaPass || altchaPayload
            ? ""
            : "Complete the verification check below";
      }
    },
    [
      agree,
      sectionSlug,
      name,
      phone,
      normalisedPhone,
      email,
      reply,
      gradeValue,
      intakeValue,
      altchaPass,
      altchaPayload,
    ]
  );

  const checkSingleField = useCallback(
    (key: FieldKey) => {
      const msg = validateField(key);
      setErrors((prev) => ({ ...prev, [key]: msg || undefined }));
      return msg;
    },
    [validateField]
  );

  const buildPayload = useCallback(
    () => ({
      draftToken,
      sameFamilyToken: sameFamilyToken || undefined,
      altchaPayload: altchaPayload || undefined,
      altchaPass: altchaPass || undefined,
      website: honeypot || undefined,
      admissionsConsent: agree,
      newsConsent,
      name: name.trim(),
      phone: phone.trim(),
      replyPreference: reply,
      email: email.trim() || undefined,
      sectionSlug: sectionSlug || undefined,
      curriculum: selectedShort === "pri" ? curriculum : undefined,
      childName: childName.trim() || undefined,
      childAgeText: selectedShort === "pre" ? childAge || undefined : undefined,
      currentSchool:
        selectedShort === "jun" || selectedShort === "sen"
          ? currentSchool.trim() || undefined
          : undefined,
      gradeValue: gradeValue || undefined,
      intakeValue: intakeValue || undefined,
      pathway: selectedShort === "sen" ? pathway || undefined : undefined,
      message: message.trim() || undefined,
      referralCode: referralCode.trim() || undefined,
      attribution,
    }),
    [
      draftToken,
      sameFamilyToken,
      altchaPayload,
      altchaPass,
      honeypot,
      agree,
      newsConsent,
      name,
      phone,
      reply,
      email,
      sectionSlug,
      selectedShort,
      curriculum,
      childName,
      childAge,
      currentSchool,
      gradeValue,
      intakeValue,
      pathway,
      message,
      referralCode,
      attribution,
    ]
  );

  // Part-finished auto-save: fires only when agree + name + valid phone + ALTCHA ready.
  // For "Enquire for another child", wait until the parent enters/chooses something about that child.
  useEffect(() => {
    if (submittedRef) return;
    if (!draftToken) return;

    const hasChildDetail = Boolean(
      sectionSlug ||
        childName.trim() ||
        childAge ||
        currentSchool.trim() ||
        gradeValue ||
        intakeValue ||
        message.trim()
    );

    const canSave =
      agree &&
      name.trim().length > 1 &&
      Boolean(normalisedPhone) &&
      Boolean(altchaPass || altchaPayload) &&
      (!isAnotherChildFlow || hasChildDetail);

    if (!canSave) {
      return;
    }

    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(async () => {
      try {
        const res = await fetch("/api/public/enquire/draft", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildPayload()),
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          saved?: boolean;
          altchaPass?: string;
        };
        if (data.altchaPass) setAltchaPass(data.altchaPass);
        if (data.saved) {
          hasSavedDraftRef.current = true;
          setDraftSavedOnServer(true);
        }
      } catch {
        // Silently ignore background auto-save network errors; Send will retry cleanly
      }
    }, 450);

    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [
    submittedRef,
    draftToken,
    agree,
    name,
    normalisedPhone,
    altchaPass,
    altchaPayload,
    isAnotherChildFlow,
    sectionSlug,
    childName,
    childAge,
    currentSchool,
    gradeValue,
    intakeValue,
    message,
    buildPayload,
  ]);

  // Handle unticking "I agree" before Send -> delete part-finished draft on server
  const handleAgreeChange = async (checked: boolean) => {
    setAgree(checked);
    if (errors.agree && checked) {
      setErrors((prev) => ({ ...prev, agree: undefined }));
    }
    if (!checked && hasSavedDraftRef.current && !submittedRef && draftToken) {
      try {
        const res = await fetch("/api/public/enquire/draft", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ draftToken }),
        });
        if (res.ok) {
          hasSavedDraftRef.current = false;
          setDraftSavedOnServer(false);
        }
      } catch {
        // Keep UI consistent even if offline
      }
    }
  };

  const pickSectionFromCard = (slug: string) => {
    setSubmittedRef("");
    setSectionSlug(slug);
    setErrors((prev) => ({ ...prev, section: undefined }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || isSubmitting) return;

    const keys: FieldKey[] = [
      "agree",
      "section",
      "name",
      "phone",
      "email",
      "grade",
      "intake",
      "altcha",
    ];
    const nextErrors: Partial<Record<FieldKey, string>> = {};
    const bad: [FieldKey, string][] = [];
    for (const k of keys) {
      const m = validateField(k);
      if (m) {
        nextErrors[k] = m;
        bad.push([k, m]);
      }
    }

    setErrors(nextErrors);
    setSummaryErrors(bad);

    if (bad.length > 0) {
      setTimeout(() => {
        problemRef.current?.focus({ preventScroll: true });
        problemRef.current?.scrollIntoView({ block: "center" });
      }, 0);
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);
    setSendFailed(false);

    try {
      const res = await fetch("/api/public/enquire/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildPayload()),
      });
      const data = (await res.json().catch(() => ({}))) as {
        reference?: string;
        sameFamilyToken?: string;
      };

      if (!res.ok || !data.reference) {
        setSendFailed(true);
        return;
      }

      setSubmittedRef(data.reference);
      setIsAnotherChildFlow(false);
      if (data.sameFamilyToken) setSameFamilyToken(data.sameFamilyToken);
      setTimeout(() => {
        doneRef.current?.focus({ preventScroll: true });
        enquireSectionRef.current?.scrollIntoView();
      }, 0);
    } catch {
      setSendFailed(true);
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const canApplyNow =
    Boolean(selectedSection?.grades.some((g) => g.id === gradeValue)) &&
    initialMeta.intakes.some((i) => i.id === intakeValue);

  const handleApplyNow = async () => {
    setIsOpeningForm(true);
    setOpenFormError("");
    const typed = buildPayload();
    const problem = await startApplication({
      fromEnquiry: true,
      draftToken,
      name: typed.name,
      phone: typed.phone,
      email: typed.email,
      childName: typed.childName,
      currentSchool: typed.currentSchool,
      curriculum: typed.curriculum,
      pathway: typed.pathway,
    });
    if (problem) {
      setOpenFormError(problem);
      setIsOpeningForm(false);
    }
  };

  const handleAnotherChild = () => {
    const newToken = generateRandomToken();
    try {
      window.sessionStorage.setItem(DRAFT_TOKEN_STORAGE_KEY, newToken);
    } catch {
      // ignore
    }
    setDraftToken(newToken);
    setAltchaPass("");
    setAltchaPayload("");
    setAltchaKey((k) => k + 1);
    hasSavedDraftRef.current = false;
    setDraftSavedOnServer(false);
    setIsAnotherChildFlow(true);
    setSubmittedRef("");
    setSendFailed(false);
    setSummaryErrors([]);
    setErrors({});
    // Keep parent's name, phone, email, reply, agree, news; clear child's details
    setSectionSlug("");
    setChildName("");
    setChildAge("");
    setCurrentSchool("");
    setGradeValue("");
    setIntakeValue("");
    setPathway("Not sure yet");
    setCurriculum("unsure");
    setMessage("");

    setTimeout(() => {
      sectionSetRef.current?.scrollIntoView({ block: "center" });
      const firstRadio = document.getElementById(
        `s-${initialMeta.sections[0]?.slug ?? "pre-school"}`
      );
      firstRadio?.focus({ preventScroll: true });
    }, 0);
  };

  const selectedGradeLabel = useMemo(() => {
    if (!gradeValue || gradeValue === "Not sure yet") return "";
    const found = gradeOptions.find((o) => o.value === gradeValue);
    return found?.label ?? gradeValue;
  }, [gradeOptions, gradeValue]);

  const selectedIntakeLabel = useMemo(() => {
    if (!intakeValue || intakeValue === "Not sure yet") return "";
    const found = initialMeta.intakes.find((i) => i.id === intakeValue);
    return found?.name ?? intakeValue;
  }, [initialMeta.intakes, intakeValue]);

  const thankYouPhone = sectionPhoneInfo(sectionSlug);
  const firstName = name.trim().split(/\s+/)[0] ?? "";
  const whatSummary = [
    selectedGradeLabel || selectedSection?.name?.toLowerCase() || "",
    selectedIntakeLabel,
  ]
    .filter(Boolean)
    .join(", ");

  const cardMetaBySlug: Record<
    "pre" | "pri" | "jun" | "sen" | "cam",
    {
      symbol: string;
      heading: string;
      who: string;
      desc: string;
      cta: string;
    }
  > = {
    pre: {
      symbol: "#a-pre",
      heading: "Pre-school",
      who: ENQUIRE_TBC.preschoolAgeRange,
      desc: "Children learn through play, with first steps in language and numbers.",
      cta: "Ask about pre-school",
    },
    pri: {
      symbol: "#a-pri",
      heading: "Primary",
      who: `Grades 1 to 6, ${ENQUIRE_TBC.primaryAgeRange}`,
      desc: `Follow the Kenyan curriculum (CBC), or ${ENQUIRE_TBC.primaryBicNote}.`,
      cta: "Ask about primary",
    },
    jun: {
      symbol: "#a-jun",
      heading: "Junior school",
      who: `Grades 7 to 9, ${ENQUIRE_TBC.juniorAgeRange}`,
      desc: `CBC junior school, including ${ENQUIRE_TBC.juniorSubjectsNote}.`,
      cta: "Ask about junior",
    },
    sen: {
      symbol: "#a-sen",
      heading: "Senior school",
      who: ENQUIRE_TBC.seniorGradesNote,
      desc: `Three CBC pathways: ${ENQUIRE_TBC.seniorPathwaysNote}.`,
      cta: "Ask about senior",
    },
    cam: {
      symbol: "#a-pri",
      heading: "Cambridge Education",
      who: "Cambridge Year 1 to Year 6",
      desc: "British International curriculum (Cambridge Primary) with Term 1, 2 & 3 intakes.",
      cta: "Ask about Cambridge",
    },
  };

  return (
    <div className="enq-page">
      {/* Shared inline SVG symbols */}
      <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
        <defs>
          <symbol id="a-pre" viewBox="0 0 160 160">
            <path d="M14 92h64v64H14z" fill="#2457c5" />
            <path d="M62 92h16v64H62z" fill="#1b469f" />
            <path d="M82 92h64v64H82z" fill="#C4251D" />
            <path d="M130 92h16v64h-16z" fill="#C4251D" />
            <path d="M48 24h64v64H48z" fill="#7720E9" />
            <path d="M96 24h16v64H96z" fill="#2457C5" />
            <g fill="none" stroke="#fff" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="38" cy="124" r="13" />
              <path d="m106 110 14 26H92z" />
            </g>
            <path d="M59 43h26v26H59z" fill="#fff" />
          </symbol>
          <symbol id="a-pri" viewBox="0 0 160 160">
            <g transform="rotate(-9 60 90)">
              <path d="M44 30h18v90H44z" fill="#7720E9" />
              <path d="M56 30h6v90h-6z" fill="#2457C5" />
              <path d="m44 30 9-20 9 20z" fill="#EDF2FC" />
              <path d="m50 17 3-7 3 7z" fill="#1D1D1F" />
            </g>
            <g transform="rotate(3 80 90)">
              <path d="M72 22h18v100H72z" fill="#C4251D" />
              <path d="M84 22h6v100h-6z" fill="#C4251D" />
              <path d="m72 22 9-20 9 20z" fill="#EDF2FC" />
              <path d="m78 9 3-7 3 7z" fill="#1D1D1F" />
            </g>
            <g transform="rotate(12 110 90)">
              <path d="M98 18h22v110H98z" fill="#fff" />
              <path
                d="M98 30h9M98 42h6M98 54h9M98 66h6M98 78h9"
                stroke="#777777"
                strokeWidth="3"
              />
            </g>
            <path d="M36 78h88l-8 78H44z" fill="#2457c5" />
            <path d="M102 78h22l-8 78h-20z" fill="#1b469f" />
            <path d="M39 98h82l-2 14H41z" fill="#C7D7F5" />
          </symbol>
          <symbol id="a-jun" viewBox="0 0 160 160">
            <path
              d="M58 12h34v46l40 82q6 16-12 16H30q-18 0-12-16l40-82z"
              fill="#fff"
            />
            <path
              d="M37 101q20-10 38 0t38 0l19 39q6 16-12 16H30q-18 0-12-16z"
              fill="#9B5DF5"
            />
            <path
              d="m113 101 19 39q6 16-12 16h-18q14-4 8-20l-14-32q9 0 17-3z"
              fill="#7720E9"
            />
            <path d="M50 8h50v12H50z" fill="#2457c5" />
            <circle cx="62" cy="126" r="7" fill="#fff" />
            <circle cx="86" cy="138" r="5" fill="#fff" />
            <circle cx="80" cy="84" r="5" fill="#9B5DF5" />
            <path
              d="M68 28v34L48 98"
              fill="none"
              stroke="#EDF2FC"
              strokeWidth="6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </symbol>
          <symbol id="a-sen" viewBox="0 0 160 160">
            <path d="M20 132h116v24H20z" fill="#C4251D" />
            <path d="M28 137h108v14H28z" fill="#fff" />
            <path d="M32 106h104v24H32z" fill="#7720E9" />
            <path d="M32 111h96v14H32z" fill="#fff" />
            <path d="M48 58h64v34q-32 18-64 0z" fill="#1b469f" />
            <path d="M80 22 152 52 80 82 8 52z" fill="#2457c5" />
            <path d="M80 22 152 52 80 58z" fill="#2457C5" />
            <path
              d="M80 52 134 62v30"
              fill="none"
              stroke="#7720E9"
              strokeWidth="5"
              strokeLinejoin="round"
            />
            <path d="M127 90h14l3 18h-20z" fill="#7720E9" />
          </symbol>
        </defs>
      </svg>

      <header>
        <div className="wrap">
          <a className="brand" href="#top">
            <span>PREMIUM EDUCATIONAL INSTITUTION CRM</span>
          </a>
          <nav aria-label="Page">
            <a href="#sections">Sections</a>
            <a href={applyHref}>Apply</a>
            <a href="#contact">Contact</a>
          </nav>
          <a className="btn" href="#enquire">
            Enquire
          </a>
        </div>
      </header>

      <main id="top">
        <section className="hero">
          <div className="wrap">
            <div className="words">
              <h1>Enquire about a place for your child</h1>
              <p>
                Moi Educational Centre is a day school in Nairobi West, from pre-school to senior
                school. Send us your questions and someone from admissions will call or email you.
              </p>
              <div className="acts">
                <a className="btn white" href="#enquire">
                  Start your enquiry
                </a>
                <a className="btn line" href={ENQUIRE_TBC.generalPhoneHref}>
                  Call {ENQUIRE_TBC.generalPhoneDisplay}
                </a>
              </div>
            </div>
            <svg viewBox="0 0 640 470" aria-hidden="true">
              <circle cx="452" cy="196" r="172" fill="#7720E9" />
              <circle cx="452" cy="196" r="118" fill="#7720E9" />
              <path d="M0 392h160v78H0z" fill="#9B5DF5" />
              <path d="M160 334h160v136H160z" fill="#7720E9" />
              <path d="M320 276h160v194H320z" fill="#7720E9" />
              <path d="M480 218h160v252H480z" fill="#6315CB" />
              <path
                d="M0 392h160v10H0zM160 334h160v10H160zM320 276h160v10H320zM480 218h160v10H480z"
                fill="#fff"
                opacity=".28"
              />
              <use href="#a-pre" x="14" y="264" width="132" height="132" />
              <use href="#a-pri" x="174" y="206" width="132" height="132" />
              <use href="#a-jun" x="334" y="148" width="132" height="132" />
              <use href="#a-sen" x="490" y="82" width="140" height="140" />
            </svg>
          </div>
        </section>

        <section className="sections" id="sections">
          <div className="wrap">
            <h2>Which section is your child joining?</h2>
            <p className="lead">
              Choose one and the form will ask only what that section needs.
            </p>
            <ul className="cards">
              {initialMeta.sections.map((sec) => {
                const key = shortSlugKey(sec.slug);
                const info = cardMetaBySlug[key];
                return (
                  <li key={sec.id}>
                    <div className="art">
                      <svg aria-hidden="true" viewBox="0 0 160 160">
                        <use href={info.symbol} />
                      </svg>
                    </div>
                    <div className="body">
                      <h3>{info.heading}</h3>
                      <p className="who">{info.who}</p>
                      <p>{info.desc}</p>
                      <a
                        className="btn quiet"
                        href="#enquire"
                        onClick={() => pickSectionFromCard(sec.slug)}
                      >
                        {info.cta}
                      </a>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        </section>

        <section className="enquire" id="enquire" ref={enquireSectionRef}>
          <div className="wrap">
            <div className="panel">
              {!submittedRef ? (
                <div id="formview">
                  <h2>Your enquiry</h2>
                  <form id="form" noValidate onSubmit={handleSubmit}>
                    <div className="notice" id="notice">
                      <h3>Before you start</h3>
                      <p>
                        Moi Educational Centre will use the details you give here to answer your
                        enquiry about a school place. Our admissions team will see them.
                      </p>
                      <p>
                        Once you tick the box below, we save your enquiry as soon as you have
                        entered your name and phone number, even if you do not finish the form.
                      </p>
                      <p>
                        We keep enquiries that do not lead to a place for{" "}
                        {formatRetentionPeriod(initialMeta.retentionMonths)}, then delete them. You
                        can ask to see, correct or delete your details at any time by emailing{" "}
                        <a href={`mailto:${ENQUIRE_TBC.admissionsEmail}`}>
                          {ENQUIRE_TBC.admissionsEmail}
                        </a>
                        . Read our <a href={ENQUIRE_TBC.privacyNoticeHref}>privacy notice</a>.
                      </p>
                      <div>
                        <label className="tick">
                          <input
                            type="checkbox"
                            id="agree"
                            checked={agree}
                            onChange={(e) => void handleAgreeChange(e.target.checked)}
                            aria-invalid={errors.agree ? "true" : "false"}
                            aria-describedby="agree-e"
                          />
                          <span>I agree that the school may contact me about this enquiry</span>
                        </label>
                        <p className="err" id="agree-e" hidden={!errors.agree}>
                          {errors.agree}
                        </p>
                      </div>
                    </div>

                    <div
                      className="fail"
                      id="problem"
                      role="alert"
                      tabIndex={-1}
                      ref={problemRef}
                      hidden={summaryErrors.length === 0}
                    >
                      {summaryErrors.length > 0 && (
                        <>
                          <b>
                            {summaryErrors.length === 1
                              ? "One thing to fix"
                              : `${summaryErrors.length} things to fix`}
                          </b>
                          <ul>
                            {summaryErrors.map(([k, msg]) => {
                              const targetId =
                                k === "section"
                                  ? `s-${initialMeta.sections[0]?.slug ?? "pre-school"}`
                                  : k === "altcha"
                                  ? "altcha-wrap"
                                  : k;
                              return (
                                <li key={k}>
                                  <a
                                    href={`#${targetId}`}
                                    onClick={(ev) => {
                                      ev.preventDefault();
                                      const target = document.getElementById(targetId);
                                      target?.focus({ preventScroll: true });
                                      target?.scrollIntoView({ block: "center" });
                                    }}
                                  >
                                    {msg}
                                  </a>
                                </li>
                              );
                            })}
                          </ul>
                        </>
                      )}
                    </div>

                    <fieldset
                      id="section-set"
                      ref={sectionSetRef}
                      aria-describedby="section-e"
                    >
                      <legend>Section</legend>
                      <div className="pick four">
                        {initialMeta.sections.map((sec) => (
                          <label key={sec.id}>
                            <input
                              type="radio"
                              name="section"
                              value={sec.slug}
                              id={`s-${sec.slug}`}
                              checked={sectionSlug === sec.slug}
                              onChange={() => {
                                setSectionSlug(sec.slug);
                                setErrors((prev) => ({ ...prev, section: undefined }));
                              }}
                            />
                            {sec.name}
                          </label>
                        ))}
                      </div>
                      <p className="err" id="section-e" hidden={!errors.section}>
                        {errors.section}
                      </p>
                    </fieldset>

                    <div className="two">
                      <div className="f">
                        <label htmlFor="name">Your name</label>
                        <input
                          id="name"
                          autoComplete="name"
                          value={name}
                          onChange={(e) => {
                            setName(e.target.value);
                            if (errors.name) checkSingleField("name");
                          }}
                          onBlur={() => {
                            if (name) checkSingleField("name");
                          }}
                          aria-invalid={errors.name ? "true" : "false"}
                          aria-describedby="name-e"
                        />
                        <p className="err" id="name-e" hidden={!errors.name}>
                          {errors.name}
                        </p>
                      </div>

                      <div className="f">
                        <label htmlFor="phone">Your phone number</label>
                        <input
                          id="phone"
                          type="tel"
                          inputMode="tel"
                          autoComplete="tel"
                          value={phone}
                          onChange={(e) => {
                            setPhone(e.target.value);
                            if (errors.phone) checkSingleField("phone");
                          }}
                          onBlur={() => {
                            if (phone) checkSingleField("phone");
                          }}
                          aria-invalid={errors.phone ? "true" : "false"}
                          aria-describedby="phone-h phone-e"
                        />
                        <p className="hint" id="phone-h">
                          {normalisedPhone
                            ? `We will use ${prettyPhone(normalisedPhone)}`
                            : "For example 0700 000 318. Outside Kenya, start with + and the country code."}
                        </p>
                        <p className="err" id="phone-e" hidden={!errors.phone}>
                          {errors.phone}
                        </p>
                      </div>
                    </div>

                    {/* Self-hosted ALTCHA verification (runs before first draft save & Send) */}
                    <div id="altcha-wrap" tabIndex={-1} className="altcha-field">
                      <div className="altcha-box">
                        {React.createElement("altcha-widget", {
                          key: altchaKey,
                          ref: altchaRef,
                          challenge: "/api/public/enquire/challenge",
                          auto: "onfocus",
                          configuration: JSON.stringify({
                            hideLogo: true,
                            hideFooter: true,
                          }),
                        })}
                      </div>
                      <p className="err" id="altcha-e" hidden={!errors.altcha}>
                        {errors.altcha}
                      </p>
                    </div>

                    <p className="saved" id="saved" role="status" hidden={!draftSavedOnServer}>
                      We have your name and number. If you stop here, we can still contact you.
                    </p>

                    <div id="rest" style={{ display: "grid", gap: "22px" }}>
                      <fieldset>
                        <legend>How should we reply?</legend>
                        <div className="pick">
                          <label>
                            <input
                              type="radio"
                              name="reply"
                              value="call"
                              id="r-call"
                              checked={reply === "call"}
                              onChange={() => {
                                setReply("call");
                                if (errors.email) checkSingleField("email");
                              }}
                            />
                            Call me
                          </label>
                          <label>
                            <input
                              type="radio"
                              name="reply"
                              value="email"
                              id="r-email"
                              checked={reply === "email"}
                              onChange={() => {
                                setReply("email");
                                if (errors.email) checkSingleField("email");
                              }}
                            />
                            Email me
                          </label>
                        </div>
                      </fieldset>

                      <div className="f">
                        <label htmlFor="email">
                          Email{" "}
                          <span className="opt" id="email-o" hidden={reply === "email"}>
                            optional
                          </span>
                        </label>
                        <input
                          id="email"
                          type="email"
                          autoComplete="email"
                          value={email}
                          onChange={(e) => {
                            setEmail(e.target.value);
                            if (errors.email) checkSingleField("email");
                          }}
                          onBlur={() => {
                            if (email || reply === "email") checkSingleField("email");
                          }}
                          aria-invalid={errors.email ? "true" : "false"}
                          aria-describedby="email-e"
                        />
                        <p className="err" id="email-e" hidden={!errors.email}>
                          {errors.email}
                        </p>
                      </div>

                      <fieldset hidden={selectedShort !== "pri"}>
                        <legend>Curriculum</legend>
                        <div className="pick three">
                          <label>
                            <input
                              type="radio"
                              name="curriculum"
                              value="cbc"
                              id="c-cbc"
                              checked={curriculum === "cbc"}
                              onChange={() => setCurriculum("cbc")}
                            />
                            CBC
                          </label>
                          <label>
                            <input
                              type="radio"
                              name="curriculum"
                              value="bic"
                              id="c-bic"
                              checked={curriculum === "bic"}
                              onChange={() => setCurriculum("bic")}
                            />
                            British International
                          </label>
                          <label>
                            <input
                              type="radio"
                              name="curriculum"
                              value="unsure"
                              id="c-uns"
                              checked={curriculum === "unsure"}
                              onChange={() => setCurriculum("unsure")}
                            />
                            Not sure yet
                          </label>
                        </div>
                      </fieldset>

                      <div className="two">
                        <div className="f">
                          <label htmlFor="child">
                            Child’s first name <span className="opt">optional</span>
                          </label>
                          <input
                            id="child"
                            autoComplete="off"
                            value={childName}
                            onChange={(e) => setChildName(e.target.value)}
                          />
                        </div>

                        <div className="f" hidden={selectedShort !== "pre"}>
                          <label htmlFor="age">
                            Child’s age now <span className="opt">optional</span>
                          </label>
                          <select
                            id="age"
                            value={childAge}
                            onChange={(e) => setChildAge(e.target.value)}
                          >
                            <option value="">Choose an age</option>
                            <option value="Under 2">Under 2</option>
                            <option value="2">2</option>
                            <option value="3">3</option>
                            <option value="4">4</option>
                            <option value="5">5</option>
                            <option value="6 or older">6 or older</option>
                          </select>
                        </div>

                        <div
                          className="f"
                          hidden={selectedShort !== "jun" && selectedShort !== "sen"}
                        >
                          <label htmlFor="school">
                            Current school <span className="opt">optional</span>
                          </label>
                          <input
                            id="school"
                            autoComplete="off"
                            value={currentSchool}
                            onChange={(e) => setCurrentSchool(e.target.value)}
                          />
                        </div>

                        <div className="f">
                          <label htmlFor="grade" id="grade-l">
                            {isBic ? "Year wanted" : "Grade wanted"}
                          </label>
                          <select
                            id="grade"
                            value={gradeValue}
                            onChange={(e) => {
                              setGradeValue(e.target.value);
                              if (errors.grade) setErrors((p) => ({ ...p, grade: undefined }));
                            }}
                            onBlur={() => {
                              if (gradeValue) checkSingleField("grade");
                            }}
                            aria-invalid={errors.grade ? "true" : "false"}
                            aria-describedby="grade-e"
                          >
                            <option value="">
                              {selectedSection
                                ? isBic
                                  ? "Choose a year"
                                  : "Choose a grade"
                                : "Choose a section first"}
                            </option>
                            {gradeOptions.map((g) => (
                              <option key={g.value} value={g.value}>
                                {g.label}
                              </option>
                            ))}
                            {selectedSection && <option value="Not sure yet">Not sure yet</option>}
                          </select>
                          <p className="err" id="grade-e" hidden={!errors.grade}>
                            {errors.grade}
                          </p>
                        </div>

                        <div className="f">
                          <label htmlFor="intake">Start date</label>
                          <select
                            id="intake"
                            value={intakeValue}
                            onChange={(e) => {
                              setIntakeValue(e.target.value);
                              if (errors.intake) setErrors((p) => ({ ...p, intake: undefined }));
                            }}
                            onBlur={() => {
                              if (intakeValue) checkSingleField("intake");
                            }}
                            aria-invalid={errors.intake ? "true" : "false"}
                            aria-describedby="intake-e"
                          >
                            <option value="">Choose a term</option>
                            {initialMeta.intakes.map((intake) => (
                              <option key={intake.id} value={intake.id}>
                                {intake.name}
                              </option>
                            ))}
                            <option value="Not sure yet">Not sure yet</option>
                          </select>
                          <p className="err" id="intake-e" hidden={!errors.intake}>
                            {errors.intake}
                          </p>
                        </div>

                        <div className="f" hidden={selectedShort !== "sen"}>
                          <label htmlFor="path">
                            Pathway <span className="opt">optional</span>
                          </label>
                          <select
                            id="path"
                            value={pathway}
                            onChange={(e) => setPathway(e.target.value)}
                          >
                            <option value="Not sure yet">Not sure yet</option>
                            <option value="STEM">STEM</option>
                            <option value="Social Sciences">Social Sciences</option>
                            <option value="Arts and Sports Science">Arts and Sports Science</option>
                          </select>
                        </div>
                      </div>

                      <div className="f">
                        <label htmlFor="msg">
                          What would you like to know? <span className="opt">optional</span>
                        </label>
                        <textarea
                          id="msg"
                          maxLength={1000}
                          value={message}
                          onChange={(e) => setMessage(e.target.value)}
                          aria-describedby="msg-h"
                        />
                        <p className="hint" id="msg-h">
                          Fees, places, transport, visits or anything else. Please leave out
                          medical details.
                        </p>
                      </div>

                      <details
                        id="refbox"
                        open={refBoxOpen}
                        onToggle={(e) => setRefBoxOpen((e.target as HTMLDetailsElement).open)}
                      >
                        <summary>A current parent referred me</summary>
                        <div className="f">
                          <label htmlFor="ref">Their referral code</label>
                          <input
                            id="ref"
                            autoComplete="off"
                            autoCapitalize="characters"
                            value={referralCode}
                            onChange={(e) => setReferralCode(e.target.value)}
                            aria-describedby="ref-h"
                          />
                          <p className="hint" id="ref-h">
                            No code? Leave this empty and give their name in your question above.
                          </p>
                        </div>
                      </details>

                      <label className="tick">
                        <input
                          type="checkbox"
                          id="news"
                          checked={newsConsent}
                          onChange={(e) => setNewsConsent(e.target.checked)}
                        />
                        <span>
                          Also send me school news and event invitations{" "}
                          <span className="opt">(optional, and you can stop them at any time)</span>
                        </span>
                      </label>

                      <div className="trap" aria-hidden="true">
                        <label>
                          Leave this empty{" "}
                          <input
                            id="website"
                            tabIndex={-1}
                            autoComplete="off"
                            value={honeypot}
                            onChange={(e) => setHoneypot(e.target.value)}
                          />
                        </label>
                      </div>

                      <div className="fail" id="sendfail" role="alert" hidden={!sendFailed}>
                        <b>We could not send your enquiry</b>
                        <p>
                          What you typed is still here. Check your internet connection and press
                          Send again, or call{" "}
                          <a href={ENQUIRE_TBC.generalPhoneHref}>
                            {ENQUIRE_TBC.generalPhoneDisplay}
                          </a>
                          .
                        </p>
                      </div>

                      <button type="submit" className="btn" id="send" disabled={isSubmitting}>
                        {isSubmitting ? "Sending..." : "Send enquiry"}
                      </button>
                    </div>
                  </form>
                </div>
              ) : (
                <div className="done" id="done" tabIndex={-1} ref={doneRef}>
                  <svg viewBox="0 0 72 72" aria-hidden="true">
                    <circle cx="36" cy="36" r="36" fill="#E6F4EC" />
                    <path
                      d="m22 37 10 10 19-21"
                      fill="none"
                      stroke="#17613f"
                      strokeWidth="6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <h2 id="d-title">{firstName ? `Thank you, ${firstName}` : "Thank you"}</h2>
                  <p id="d-text">
                    We have your enquiry{childName.trim() ? ` for ${childName.trim()}` : ""} (
                    {whatSummary}). Someone from admissions will{" "}
                    {reply === "email"
                      ? `email you at ${email.trim()}`
                      : `call you on ${prettyPhone(normalisedPhone ?? phone).replace(/ /g, "\u00a0")}`}
                    .
                  </p>
                  <p className="ref">
                    Your reference
                    <b>{submittedRef}</b>
                    Quote it if you call or email us.
                  </p>
                  <p>
                    If you need to change anything, call admissions on{" "}
                    <a href={thankYouPhone.href} id="d-call">
                      {thankYouPhone.display}
                    </a>
                    .
                  </p>
                  {canApplyNow && (
                    <>
                      <p>
                        Ready to apply? You can fill in the application form now and finish it
                        later.
                      </p>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void handleApplyNow()}
                        disabled={isOpeningForm}
                      >
                        {isOpeningForm ? "Opening your form..." : "Start the application form"}
                      </button>
                      <p className="err" role="alert" hidden={!openFormError}>
                        {openFormError}
                      </p>
                    </>
                  )}
                  <button
                    type="button"
                    className="btn quiet"
                    id="again"
                    onClick={handleAnotherChild}
                  >
                    Enquire for another child
                  </button>
                </div>
              )}
            </div>

            <aside className="aside">
              <div className="panel">
                <h3>What happens next</h3>
                <ol className="steps">
                  <li>
                    <span>
                      <b>We reply.</b> A person from admissions calls or emails you with answers.
                    </span>
                  </li>
                  <li>
                    <span>
                      <b>You visit.</b> If you would like to see the school, we agree a day with
                      you.
                    </span>
                  </li>
                  <li>
                    <span>
                      <b>You decide.</b> If you want to go ahead, you fill in the{" "}
                      <a href={applyHref}>application form</a>. This enquiry is not an
                      application.
                    </span>
                  </li>
                </ol>
              </div>
            </aside>
          </div>
        </section>

        <section className="contact" id="contact">
          <div className="wrap">
            <h2>Prefer to talk to someone?</h2>
            <dl>
              <div>
                <dt>Pre-school, primary and junior</dt>
                <dd>
                  <a className="big" href={ENQUIRE_TBC.generalPhoneHref}>
                    {ENQUIRE_TBC.generalPhoneDisplay}
                  </a>
                </dd>
              </div>
              <div>
                <dt>Senior school</dt>
                <dd>
                  <a className="big" href={ENQUIRE_TBC.seniorPhoneHref}>
                    {ENQUIRE_TBC.seniorPhoneDisplay}
                  </a>
                </dd>
              </div>
              <div>
                <dt>Email and address</dt>
                <dd>
                  <a
                    href={`mailto:${ENQUIRE_TBC.admissionsEmail}`}
                    style={{ display: "inline-block", paddingBlock: "8px" }}
                  >
                    {ENQUIRE_TBC.admissionsEmail}
                  </a>
                  <br />
                  Mai Mahiu Road, City Estate, Nairobi West
                  <br />
                  <a
                    href="https://www.google.com/maps/search/?api=1&query=Moi+Educational+Centre+Nairobi+West"
                    style={{ display: "inline-block", paddingBlock: "8px" }}
                  >
                    Open in Google Maps
                  </a>
                </dd>
              </div>
              <div>
                <dt>Opening hours</dt>
                <dd className="hours">
                  {ENQUIRE_TBC.openingHoursLine1}
                  <br />
                  {ENQUIRE_TBC.openingHoursLine2}
                </dd>
              </div>
            </dl>
          </div>
        </section>
      </main>

      <footer>
        <div className="wrap">
          <span className="font-bold">PREMIUM EDUCATIONAL INSTITUTION CRM</span>
          <span>Moi Educational Centre, Nairobi</span>
          <a href="https://www.moieducentre.ac.ke">Main school website</a>
          <a href={ENQUIRE_TBC.privacyNoticeHref}>Privacy notice</a>
        </div>
      </footer>
    </div>
  );
}
