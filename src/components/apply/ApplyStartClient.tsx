"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  APPLICATION_CONSENT_TICK,
  buildApplicationNotice,
  ENQUIRE_TBC,
} from "@/config/enquire-content";
import type { PublicEnquireMeta } from "@/components/enquire/PublicEnquireClient";
import { EMAIL_PATTERN } from "@/lib/application-form";
import { normalisePhone } from "@/lib/format";
import { clearSiblingStart, readSiblingStart } from "./browser-store";
import { ProblemSummary } from "./ProblemSummary";
import { startApplication } from "./start-application";

type Key =
  | "agree"
  | "section"
  | "gradeId"
  | "intakeId"
  | "childName"
  | "name"
  | "phone"
  | "email"
  | "altcha";

const EMPTY = {
  section: "",
  gradeId: "",
  intakeId: "",
  childName: "",
  name: "",
  phone: "",
  email: "",
};

function randomToken(): string {
  const bytes = window.crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function readAttribution() {
  const params = new URLSearchParams(window.location.search);
  const get = (key: string) => params.get(key) ?? undefined;
  return {
    utmSource: get("utm_source"),
    utmMedium: get("utm_medium"),
    utmCampaign: get("utm_campaign"),
    utmContent: get("utm_content"),
    utmTerm: get("utm_term"),
    fbclid: get("fbclid"),
    ttclid: get("ttclid"),
    gclid: get("gclid"),
    qrCode: get("qr"),
    eventCode: get("event"),
    referralCodeParam: get("ref") ?? get("referral"),
    referrerUrl: document.referrer || undefined,
    landingPage: window.location.pathname,
  };
}

/** The first page of an application: just enough to open the family's private form. */
export function ApplyStartClient({ meta }: { meta: PublicEnquireMeta }) {
  const [values, setValues] = useState({
    ...EMPTY,
    intakeId: meta.intakes.find((i) => i.isDefault)?.id ?? "",
  });
  const [agree, setAgree] = useState(false);
  const [sameFamilyToken, setSameFamilyToken] = useState("");
  const [honeypot, setHoneypot] = useState("");
  const [altchaPayload, setAltchaPayload] = useState("");
  const [altchaRound, setAltchaRound] = useState(0);
  const [errors, setErrors] = useState<Partial<Record<Key, string>>>({});
  const [summary, setSummary] = useState<Array<{ id: string; message: string }>>([]);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const draftTokenRef = useRef("");
  const altchaRef = useRef<HTMLElement | null>(null);
  const summaryRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void import("altcha");
    draftTokenRef.current = randomToken();
    const sibling = readSiblingStart();
    if (sibling) {
      setSameFamilyToken(sibling.sameFamilyToken);
      setValues((v) => ({
        ...v,
        name: sibling.name,
        phone: sibling.phone,
        email: sibling.email,
      }));
    }
  }, []);

  useEffect(() => {
    const el = altchaRef.current;
    if (!el) return;
    const onStateChange = (e: Event) => {
      const detail = (e as CustomEvent<{ state?: string; payload?: string }>).detail;
      if (detail?.state !== "verified" || !detail.payload) return;
      setAltchaPayload(detail.payload);
      setErrors((prev) => ({ ...prev, altcha: undefined }));
    };
    el.addEventListener("statechange", onStateChange);
    return () => el.removeEventListener("statechange", onStateChange);
  }, [altchaRound]);

  const section = meta.sections.find((s) => s.slug === values.section);

  const check = (key: Key): string => {
    switch (key) {
      case "agree":
        return agree ? "" : "Tick this box so we can save your application";
      case "section":
        return values.section ? "" : "Choose a section";
      case "gradeId":
        return values.gradeId ? "" : "Choose a grade";
      case "intakeId":
        return values.intakeId ? "" : "Choose a start date";
      case "childName":
        return values.childName.trim() ? "" : "Enter your child’s name";
      case "name":
        return values.name.trim().length > 1 ? "" : "Enter your name";
      case "phone":
        if (!values.phone.trim()) return "Enter your phone number";
        return normalisePhone(values.phone)
          ? ""
          : "Check this number. Kenyan numbers look like 0700 000 318";
      case "email":
        return !values.email.trim() || EMAIL_PATTERN.test(values.email.trim())
          ? ""
          : "Check this email address. It should look like name@example.com";
      case "altcha":
        return altchaPayload ? "" : "Complete the verification check";
    }
  };

  const set = (key: keyof typeof EMPTY, value: string) => {
    setValues((v) => ({
      ...v,
      [key]: value,
      ...(key === "section" ? { gradeId: "" } : {}),
    }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const keys: Key[] = [
      "agree",
      "section",
      "gradeId",
      "intakeId",
      "childName",
      "name",
      "phone",
      "email",
      "altcha",
    ];
    const found = keys.map((id) => ({ id, message: check(id) })).filter((p) => p.message);
    setErrors(Object.fromEntries(found.map((p) => [p.id, p.message])));
    setSummary(
      found.map((p) =>
        p.id === "section" ? { ...p, id: `section-${meta.sections[0]?.slug}` } : p
      )
    );
    setFailure("");
    if (found.length > 0) {
      setTimeout(() => {
        summaryRef.current?.focus({ preventScroll: true });
        summaryRef.current?.scrollIntoView({ block: "center" });
      }, 0);
      return;
    }

    setBusy(true);
    const attribution = readAttribution();
    const problem = await startApplication({
      draftToken: draftTokenRef.current,
      sameFamilyToken: sameFamilyToken || undefined,
      altchaPayload,
      website: honeypot || undefined,
      admissionsConsent: true,
      name: values.name.trim(),
      phone: values.phone.trim(),
      email: values.email.trim() || undefined,
      childName: values.childName.trim(),
      gradeId: values.gradeId,
      intakeId: values.intakeId,
      referralCode: attribution.referralCodeParam,
      attribution,
    });
    if (problem) {
      setFailure(problem);
      setBusy(false);
      // A verification can be used only once
      setAltchaPayload("");
      setAltchaRound((n) => n + 1);
      return;
    }
    clearSiblingStart();
  };

  const field = (
    key: Exclude<keyof typeof EMPTY, "section">,
    label: string,
    control: React.ReactNode,
    extra?: { optional?: boolean; hint?: string }
  ) => (
    <div className="f">
      <label htmlFor={key}>
        {label} {extra?.optional && <span className="opt">optional</span>}
      </label>
      {control}
      {extra?.hint && (
        <p className="hint" id={`${key}-h`}>
          {extra.hint}
        </p>
      )}
      <p className="err" id={`${key}-e`} hidden={!errors[key]}>
        {errors[key]}
      </p>
    </div>
  );

  const inputProps = (key: Exclude<keyof typeof EMPTY, "section">, hasHint = false) => ({
    id: key,
    value: values[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      set(key, e.target.value),
    onBlur: () => {
      if (values[key]) setErrors((prev) => ({ ...prev, [key]: check(key) || undefined }));
    },
    "aria-invalid": errors[key] ? true : undefined,
    "aria-describedby": `${hasHint ? `${key}-h ` : ""}${key}-e`,
  });

  return (
    <div className="panel">
      <h1>Apply for a place</h1>
      <p className="lead">
        {sameFamilyToken
          ? "Start an application for another child. Your own details are already filled in."
          : "It takes about 15 minutes. You can stop at any time and finish later."}{" "}
        Only want to ask a question? <a href="/enquire">Send an enquiry</a> instead.
      </p>

      <form onSubmit={submit} noValidate>
        <div className="notice">
          <h2 className="h3">Before you start</h2>
          {buildApplicationNotice(meta.retentionMonths).map((text) => (
            <p key={text}>{text}</p>
          ))}
          <p>
            Read our <a href={ENQUIRE_TBC.privacyNoticeHref}>privacy notice</a>.
          </p>
          <div>
            <label className="tick">
              <input
                type="checkbox"
                id="agree"
                checked={agree}
                onChange={(e) => {
                  setAgree(e.target.checked);
                  setErrors((prev) => ({ ...prev, agree: undefined }));
                }}
                aria-invalid={errors.agree ? true : undefined}
                aria-describedby="agree-e"
              />
              <span>{APPLICATION_CONSENT_TICK}</span>
            </label>
            <p className="err" id="agree-e" hidden={!errors.agree}>
              {errors.agree}
            </p>
          </div>
        </div>

        <ProblemSummary problems={summary} summaryRef={summaryRef} />

        <fieldset aria-describedby="section-e">
          <legend>Section</legend>
          <div className="pick four">
            {meta.sections.map((s) => (
              <label key={s.id}>
                <input
                  type="radio"
                  name="section"
                  id={`section-${s.slug}`}
                  value={s.slug}
                  checked={values.section === s.slug}
                  onChange={() => set("section", s.slug)}
                />
                {s.name}
              </label>
            ))}
          </div>
          <p className="err" id="section-e" hidden={!errors.section}>
            {errors.section}
          </p>
        </fieldset>

        <div className="two">
          {field(
            "gradeId",
            "Grade wanted",
            <select {...inputProps("gradeId", values.section === "primary")}>
              <option value="">{section ? "Choose a grade" : "Choose a section first"}</option>
              {section?.grades.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>,
            {
              hint:
                values.section === "primary"
                  ? "For British International, choose the closest grade. The form asks which curriculum you want."
                  : undefined,
            }
          )}
          {field(
            "intakeId",
            "Start date",
            <select {...inputProps("intakeId")}>
              <option value="">Choose a term</option>
              {meta.intakes.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </select>
          )}
          {field("childName", "Child’s full name", <input {...inputProps("childName")} autoComplete="off" />)}
          {field("name", "Your full name", <input {...inputProps("name")} autoComplete="name" />)}
          {field(
            "phone",
            "Your phone number",
            <input {...inputProps("phone", true)} type="tel" autoComplete="tel" />,
            { hint: "For example 0700 000 318. Outside Kenya, start with + and the country code." }
          )}
          {field(
            "email",
            "Your email",
            <input {...inputProps("email", true)} type="email" autoComplete="email" />,
            { optional: true, hint: "So we can send you the link to your form." }
          )}
        </div>

        <div className="trap" aria-hidden="true">
          <label>
            Leave this empty{" "}
            <input
              tabIndex={-1}
              autoComplete="off"
              value={honeypot}
              onChange={(e) => setHoneypot(e.target.value)}
            />
          </label>
        </div>

        <div id="altcha" tabIndex={-1} className="altcha-field">
          <div className="altcha-box">
            {React.createElement("altcha-widget", {
              key: altchaRound,
              ref: altchaRef,
              challenge: "/api/public/enquire/challenge",
              auto: "onfocus",
              configuration: JSON.stringify({ hideLogo: true, hideFooter: true }),
            })}
          </div>
          <p className="err" hidden={!errors.altcha}>
            {errors.altcha}
          </p>
        </div>

        <div className="fail" role="alert" hidden={!failure}>
          {failure}
        </div>

        <button type="submit" className="btn" disabled={busy}>
          {busy ? "Opening your form..." : "Start the form"}
        </button>
      </form>
    </div>
  );
}
