"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  APPLICATION_DECLARATION,
  APPLICATION_DECLARATION_STAFF,
  ENQUIRE_TBC,
  RELIGION_HEALTH_CONSENT,
  RELIGION_HEALTH_CONSENT_STAFF,
} from "@/config/enquire-content";
import {
  APPLICATION_FIELDS,
  FIELD_GROUPS,
  fieldTitle,
  findAnswerProblems,
  formatAnswer,
  isFieldRequired,
  SENSITIVE_KEYS,
  splitSensitive,
  visibleFields,
  type ApplicationAnswers,
  type ApplicationField,
  type ApplicationStepId,
} from "@/lib/application-form";
import type {
  ApplicationFormDocument,
  ApplicationFormView,
} from "@/server/services/application-form-service";
import { saveSiblingStart, wasLinkEmailed } from "./browser-store";
import { DocumentList } from "./DocumentList";
import { focusQuestion, ProblemSummary } from "./ProblemSummary";
import { useAnswerSaving } from "./use-answer-saving";

type StepId = ApplicationStepId | "check";

const STEPS: Array<{ id: StepId; name: string; title: string }> = [
  { id: "child", name: "Learner", title: "About the learner" },
  { id: "parents", name: "Parents", title: "Parents or guardians" },
  { id: "family", name: "Family and health", title: "Family, health and past schools" },
  { id: "subjects", name: "Subjects", title: "Subjects and activities" },
  { id: "documents", name: "Documents", title: "Documents and interview fee" },
  { id: "check", name: "Check and send", title: "Check your answers and send" },
];

export type FormMode =
  | { kind: "family" }
  | { kind: "staff"; familyId: string };

/** The full application form, used by the family's private page and by staff filling it in for them. */
export function ApplicationFormClient({
  view,
  endpoint,
  mode,
}: {
  view: ApplicationFormView;
  /** Address that saves the answers. `/submit` and `/documents` sit below it. */
  endpoint: string;
  mode: FormMode;
}) {
  const isStaff = mode.kind === "staff";
  const [step, setStep] = useState<StepId>("child");
  const [answers, setAnswers] = useState<ApplicationAnswers>(view.answers);
  const [documents, setDocuments] = useState<ApplicationFormDocument[]>(view.documents);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [declarationName, setDeclarationName] = useState("");
  const [agreed, setAgreed] = useState(false);
  /** True while saved religion and health answers stay hidden. */
  const [keepSensitive, setKeepSensitive] = useState(view.sensitiveSaved);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [sent, setSent] = useState(view.status === "submitted");
  const summaryRef = useRef<HTMLDivElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const { change, flush, saveState, saveError } = useAnswerSaving(endpoint);

  const stepIndex = STEPS.findIndex((s) => s.id === step);
  const section = view.sectionSlug;

  const findProblems = (inStep?: ApplicationStepId) => {
    const found = findAnswerProblems(section, view.rules, answers, inStep);
    if (keepSensitive) SENSITIVE_KEYS.forEach((key) => delete found[key]);
    return found;
  };

  const goTo = useCallback((next: StepId, focusId?: string) => {
    setStep(next);
    setTimeout(() => {
      if (focusId) {
        focusQuestion(focusId);
        return;
      }
      headingRef.current?.focus({ preventScroll: true });
      window.scrollTo({ top: 0 });
    }, 0);
  }, []);

  const clearProblem = (key: string) =>
    setProblems((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });

  const setAnswer = (key: string, value: string) => {
    if (key === "sensitiveConsent" && !value) {
      // The server deletes these answers too
      setKeepSensitive(false);
      setAnswers((prev) => splitSensitive(prev).open);
    }
    setAnswers((prev) => ({ ...prev, [key]: value }));
    clearProblem(key);
    change(key, value);
  };

  const showProblems = (found: Record<string, string>) => {
    setProblems(found);
    setTimeout(() => {
      summaryRef.current?.focus({ preventScroll: true });
      summaryRef.current?.scrollIntoView({ block: "center" });
    }, 0);
  };

  const continueOn = async () => {
    if (step !== "check") {
      const found = findProblems(step);
      if (Object.keys(found).length > 0) {
        showProblems(found);
        return;
      }
    }
    setProblems({});
    void flush();
    goTo(STEPS[stepIndex + 1].id);
  };

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending) return;
    setSendError("");
    const found = findProblems();
    if (!agreed) found.agreed = "Tick the statement to send the form";
    if (declarationName.trim().length < 2) {
      found.declarationName = isStaff ? "Enter the parent’s name" : "Enter your full name";
    }
    if (Object.keys(found).length > 0) {
      showProblems(found);
      return;
    }
    setProblems({});
    setSending(true);
    try {
      if (!(await flush())) {
        setSendError("Your last answers could not be saved. Check your connection and try again.");
        return;
      }
      const res = await fetch(`${endpoint}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: {}, declarationName, agreed }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        problems?: Record<string, string>;
      };
      if (!res.ok) {
        if (data.problems) {
          if (SENSITIVE_KEYS.some((key) => data.problems?.[key])) setKeepSensitive(false);
          showProblems(data.problems);
        } else setSendError(data.error ?? "We could not send the form. Please try again.");
        return;
      }
      setSent(true);
      window.scrollTo({ top: 0 });
    } catch {
      setSendError("We could not reach the school. Check your internet connection and try again.");
    } finally {
      setSending(false);
    }
  };

  const documentList = (
    <DocumentList
      documents={documents}
      endpoint={`${endpoint}/documents`}
      onChange={setDocuments}
    />
  );

  if (sent) {
    return (
      <SentPanel
        view={view}
        answers={answers}
        documents={documents}
        endpoint={endpoint}
        mode={mode}
        documentList={documentList}
      />
    );
  }

  const fieldsHere = visibleFields(section, view.rules, answers).filter((f) => f.step === step);
  const renderField = (field: ApplicationField) => (
    <Question
      key={field.key}
      field={field}
      value={answers[field.key] ?? ""}
      required={isFieldRequired(field, section, view.rules, answers)}
      problem={problems[field.key]}
      onChange={(value) => setAnswer(field.key, value)}
      onBlur={() => void flush()}
    />
  );

  const summary = Object.entries(problems).map(([id, message]) => ({ id, message }));
  const jumpTo = (id: string) => {
    const field = APPLICATION_FIELDS.find((f) => f.key === id);
    if (field && field.step !== step) goTo(field.step, id);
    else focusQuestion(id);
  };

  return (
    <div className="panel">
      <p className="app-line">
        {view.gradeName}, {view.intakeName}. <span>Reference {view.reference}</span>
      </p>
      <h1>{answers.childName ? `Application for ${answers.childName}` : "Application form"}</h1>

      {!isStaff && <KeepLink />}

      <nav aria-label="Steps in this form">
        <ol className="form-steps">
          {STEPS.map((s, i) => (
            <li key={s.id}>
              <button
                type="button"
                aria-current={s.id === step ? "step" : undefined}
                onClick={() => {
                  setProblems({});
                  void flush();
                  goTo(s.id);
                }}
              >
                <span className="n">{i + 1}</span>
                <span className="t">{s.name}</span>
              </button>
            </li>
          ))}
        </ol>
      </nav>

      <form
        noValidate
        onSubmit={
          step === "check"
            ? send
            : (e) => {
                e.preventDefault();
                void continueOn();
              }
        }
      >
        <h2 tabIndex={-1} ref={headingRef}>
          {STEPS[stepIndex].title}
        </h2>

        <ProblemSummary problems={summary} summaryRef={summaryRef} onJump={jumpTo} />

        {step === "subjects" && section === "senior" && (
          <div className="notice" style={{ marginBottom: "1rem" }}>
            <p style={{ margin: 0, fontWeight: 600 }}>
              Compulsory Subjects (All Senior School Learners)
            </p>
            <p style={{ margin: "0.35rem 0 0" }}>
              English · Kiswahili · CSL · Physical Education · ICT
            </p>
          </div>
        )}

        {step !== "documents" && step !== "check" && (
          <StepFields
            fields={fieldsHere}
            isGroupRequired={(f) => isFieldRequired(f, section, view.rules, {})}
            renderField={renderField}
            sensitive={
              <SensitiveQuestions
                fields={fieldsHere.filter((f) => f.sensitive)}
                agreed={answers.sensitiveConsent === "yes"}
                keptHidden={keepSensitive}
                isStaff={isStaff}
                renderField={renderField}
                onAgree={(on) => {
                  setAnswer("sensitiveConsent", on ? "yes" : "");
                  void flush();
                }}
                onReplace={() => setKeepSensitive(false)}
              />
            }
          />
        )}

        {step === "documents" && (
          <>
            <p>
              Add a clear photo or a PDF of each document, up to 10 MB. You can send the form
              without them and add them later {isStaff ? "on the family record" : "with this link"}.
            </p>
            <div className="notice" style={{ marginBottom: "1rem" }}>
              <p style={{ margin: 0, fontWeight: 600 }}>
                Interview / Application Fee — KES 2,000 per child (paid on interview day)
              </p>
              <p style={{ margin: "0.35rem 0 0" }}>
                M-Pesa Paybill: <strong>522533</strong> · Account Number:{" "}
                <strong>
                  {section === "senior" ? "7661613#00002" : "7661342#00000"}
                </strong>{" "}
                (or Account Number#Admission No)
              </p>
            </div>
            {documentList}
            {fieldsHere.map(renderField)}
          </>
        )}

        {step === "check" && (
          <>
            <Review
              view={view}
              answers={answers}
              documents={documents}
              keptHidden={keepSensitive}
              onChange={goTo}
            />
            <div className="notice">
              <label className="tick">
                <input
                  type="checkbox"
                  id="agreed"
                  checked={agreed}
                  onChange={(e) => {
                    setAgreed(e.target.checked);
                    clearProblem("agreed");
                  }}
                  aria-invalid={problems.agreed ? true : undefined}
                />
                <span>{isStaff ? APPLICATION_DECLARATION_STAFF : APPLICATION_DECLARATION}</span>
              </label>
              <div className="f">
                <label htmlFor="declarationName">
                  {isStaff ? "Name of the parent or guardian who agreed" : "Your full name"}
                </label>
                <input
                  id="declarationName"
                  autoComplete={isStaff ? "off" : "name"}
                  maxLength={160}
                  value={declarationName}
                  onChange={(e) => {
                    setDeclarationName(e.target.value);
                    clearProblem("declarationName");
                  }}
                  aria-invalid={problems.declarationName ? true : undefined}
                />
              </div>
            </div>
            <div className="fail" role="alert" hidden={!sendError}>
              {sendError}
            </div>
          </>
        )}

        <div className="form-foot">
          <button type="submit" className="btn" disabled={sending}>
            {step === "check" ? (sending ? "Sending..." : "Send the form") : "Save and continue"}
          </button>
          {stepIndex > 0 && (
            <button
              type="button"
              className="btn quiet"
              onClick={() => {
                setProblems({});
                goTo(STEPS[stepIndex - 1].id);
              }}
            >
              Back
            </button>
          )}
          <p className={saveState === "failed" ? "err" : "hint"} role="status">
            {saveState === "saving" && "Saving..."}
            {saveState === "saved" && "Saved. You can stop here and come back later."}
            {saveState === "failed" && saveError}
          </p>
        </div>
      </form>
    </div>
  );
}

/** The questions of one step: runs of single questions, then each group under its own heading. */
function StepFields({
  fields,
  isGroupRequired,
  renderField,
  sensitive,
}: {
  fields: ApplicationField[];
  isGroupRequired: (field: ApplicationField) => boolean;
  renderField: (field: ApplicationField) => React.ReactNode;
  sensitive: React.ReactNode;
}) {
  const runs: ApplicationField[][] = [];
  for (const field of fields) {
    const last = runs[runs.length - 1];
    if (last && last[0].group === field.group) last.push(field);
    else runs.push([field]);
  }
  return runs.map((run) => {
    const { group, key } = run[0];
    if (group === "sensitive") return <React.Fragment key={key}>{sensitive}</React.Fragment>;
    const grid = <div className="two">{run.map(renderField)}</div>;
    if (!group) return <React.Fragment key={key}>{grid}</React.Fragment>;
    return (
      <fieldset key={key} className="group">
        <legend>
          {FIELD_GROUPS[group].title}{" "}
          {!isGroupRequired(run[0]) && <span className="opt">optional</span>}
        </legend>
        {grid}
      </fieldset>
    );
  });
}

/** Religion and health: asked only after the parent agrees, and never shown again once saved. */
function SensitiveQuestions({
  fields,
  agreed,
  keptHidden,
  isStaff,
  renderField,
  onAgree,
  onReplace,
}: {
  fields: ApplicationField[];
  agreed: boolean;
  keptHidden: boolean;
  isStaff: boolean;
  renderField: (field: ApplicationField) => React.ReactNode;
  onAgree: (agreed: boolean) => void;
  onReplace: () => void;
}) {
  return (
    <fieldset className="group">
      <legend>Religion and health</legend>
      <div className="sensitive">
        <label className="tick">
          <input
            type="checkbox"
            id="sensitiveConsent"
            checked={agreed}
            onChange={(e) => onAgree(e.target.checked)}
          />
          <span>{isStaff ? RELIGION_HEALTH_CONSENT_STAFF : RELIGION_HEALTH_CONSENT}</span>
        </label>
        {!agreed && (
          <p className="hint">
            Tick the box to answer these questions. You can also send the form without them, and
            admissions will talk to {isStaff ? "the parent" : "you"} about it.
          </p>
        )}
        {agreed && keptHidden && (
          <div className="saved">
            <span>These answers are saved. They are not shown again, to keep them private.</span>
            <button type="button" className="link" onClick={onReplace}>
              Replace them
            </button>
          </div>
        )}
        {agreed && !keptHidden && <div className="two">{fields.map(renderField)}</div>}
      </div>
    </fieldset>
  );
}

function Question({
  field,
  value,
  required,
  problem,
  onChange,
  onBlur,
}: {
  field: ApplicationField;
  value: string;
  required: boolean;
  problem?: string;
  onChange: (value: string) => void;
  onBlur: () => void;
}) {
  const optional = !required && !field.group && <span className="opt">optional</span>;
  const describedBy = `${field.hint ? `${field.key}-h ` : ""}${field.key}-e`;
  const notes = (
    <>
      {field.hint && (
        <p className="hint" id={`${field.key}-h`}>
          {field.hint}
        </p>
      )}
      <p className="err" id={`${field.key}-e`} hidden={!problem}>
        {problem}
      </p>
    </>
  );

  if (field.type === "choice") {
    const options = field.options ?? [];
    return (
      <fieldset id={field.key} tabIndex={-1} aria-describedby={describedBy}>
        <legend>
          {field.label} {optional}
        </legend>
        <div className={options.length === 3 ? "pick three" : "pick"}>
          {options.map((o) => (
            <label key={o.value}>
              <input
                type="radio"
                name={field.key}
                value={o.value}
                checked={value === o.value}
                onChange={() => onChange(o.value)}
              />
              {o.label}
            </label>
          ))}
        </div>
        {notes}
      </fieldset>
    );
  }

  const shared = {
    id: field.key,
    value,
    onChange: (
      e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>
    ) => onChange(e.target.value),
    onBlur,
    "aria-invalid": problem ? true : undefined,
    "aria-describedby": describedBy,
  };
  return (
    <div className={field.type === "textarea" ? "f wide" : "f"}>
      <label htmlFor={field.key}>
        {field.label} {optional}
      </label>
      {field.type === "select" ? (
        <select {...shared}>
          <option value="">Choose one</option>
          {field.options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : field.type === "textarea" ? (
        <textarea {...shared} maxLength={field.max} />
      ) : (
        <input
          {...shared}
          type={field.type}
          maxLength={field.type === "date" ? undefined : field.max}
          autoComplete={field.autoComplete ?? "off"}
        />
      )}
      {notes}
    </div>
  );
}

/** Tells the parent how to come back, and copies the address of this page. */
function KeepLink() {
  const [copied, setCopied] = useState<"" | "yes" | "no">("");
  const [emailed, setEmailed] = useState(false);
  useEffect(() => setEmailed(wasLinkEmailed(window.location.pathname)), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied("yes");
    } catch {
      setCopied("no");
    }
  };
  return (
    <div className="keep">
      <p>
        <b>To finish later, keep the link to this page.</b> Anyone with the link can open your form,
        so share it only with people you trust. It works for 30 days after you last use it.
        {emailed && " Our admissions team will also email it to you."}
      </p>
      <button type="button" className="btn quiet" onClick={copy}>
        {copied === "yes" ? "Link copied" : "Copy the link"}
      </button>
      <p className="hint" role="status" hidden={copied !== "no"}>
        Your browser did not allow copying. Copy the address at the top of the browser instead.
      </p>
    </div>
  );
}

function Review({
  view,
  answers,
  documents,
  keptHidden,
  onChange,
}: {
  view: ApplicationFormView;
  answers: ApplicationAnswers;
  documents: ApplicationFormDocument[];
  keptHidden: boolean;
  onChange: (step: StepId) => void;
}) {
  const fields = visibleFields(view.sectionSlug, view.rules, answers);
  return (
    <div className="review">
      {STEPS.slice(0, 4).map((s) => (
        <section key={s.id} aria-label={s.title}>
          <div className="review-head">
            <h3>{s.title}</h3>
            <button type="button" className="link" onClick={() => onChange(s.id)}>
              Change<span className="sr"> {s.title.toLowerCase()}</span>
            </button>
          </div>
          <dl>
            {fields
              .filter((f) => f.step === s.id && answers[f.key] && f.type !== "consent")
              .map((f) => (
                <div key={f.key}>
                  <dt>{fieldTitle(f)}</dt>
                  <dd>{formatAnswer(f, answers[f.key])}</dd>
                </div>
              ))}
            {s.id === "family" && fields.some((f) => f.type === "consent") && (
              <ReviewNote answers={answers} keptHidden={keptHidden} />
            )}
          </dl>
        </section>
      ))}
      <section aria-label="Documents">
        <div className="review-head">
          <h3>Documents</h3>
          <button type="button" className="link" onClick={() => onChange("documents")}>
            Change<span className="sr"> documents</span>
          </button>
        </div>
        <dl>
          {documents
            .filter((d) => d.need === "now" || d.filename)
            .map((d) => (
              <div key={d.documentTypeId}>
                <dt>{d.name}</dt>
                <dd>{d.filename ?? "Not added yet"}</dd>
              </div>
            ))}
        </dl>
      </section>
    </div>
  );
}

function ReviewNote({ answers, keptHidden }: { answers: ApplicationAnswers; keptHidden: boolean }) {
  const agreed = answers.sensitiveConsent === "yes";
  if (agreed && !keptHidden) return null;
  return (
    <div>
      <dt>Religion and health</dt>
      <dd>{agreed ? "Saved, and not shown here" : "Not given"}</dd>
    </div>
  );
}

function SentPanel({
  view,
  answers,
  documents,
  endpoint,
  mode,
  documentList,
}: {
  view: ApplicationFormView;
  answers: ApplicationAnswers;
  documents: ApplicationFormDocument[];
  endpoint: string;
  mode: FormMode;
  documentList: React.ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const childName = answers.childName || view.childName || "your child";
  const waitingFor = documents.filter(
    (d) => d.need === "now" && (d.status === "missing" || d.status === "rejected")
  );

  const applyForAnother = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`${endpoint}/sibling`, { method: "POST" });
      const data = (await res.json()) as { sameFamilyToken?: string };
      if (!res.ok || !data.sameFamilyToken) throw new Error();
      saveSiblingStart({
        sameFamilyToken: data.sameFamilyToken,
        // Known only in the tab that has just sent the form
        name: answers.g1Name ?? "",
        phone: answers.g1Phone ?? "",
        email: answers.g1Email ?? "",
      });
      window.location.assign("/apply");
    } catch {
      setError("We could not open a new form. Please try again.");
      setBusy(false);
    }
  };

  return (
    <div className="panel">
      <div className="done">
        <h1>{mode.kind === "staff" ? "The form is saved and sent" : "We have your application"}</h1>
        <p>
          The application form for {childName} ({view.gradeName}, {view.intakeName}) has arrived.
        </p>
        <p className="ref">
          {mode.kind === "staff" ? "Reference" : "Your reference"}
          <b>{view.reference}</b>
        </p>
      </div>

      {mode.kind === "family" && (
        <section className="after">
          <h2>What happens next</h2>
          <p>
            {waitingFor.length > 0
              ? `We still need: ${waitingFor.map((d) => d.name.toLowerCase()).join(", ")}. You can add what is missing below, now or later with this same link.`
              : "Our admissions team will check the form and documents, then contact you about the next step."}
          </p>
          <p>
            To change an answer, call admissions on{" "}
            <a href={ENQUIRE_TBC.generalPhoneHref}>{ENQUIRE_TBC.generalPhoneDisplay}</a>.
          </p>
        </section>
      )}

      <section className="after">
        <h2>Documents</h2>
        {documentList}
      </section>

      <div className="form-foot">
        {mode.kind === "staff" ? (
          <a className="btn" href={`/families/${mode.familyId}`}>
            Back to the family record
          </a>
        ) : (
          <button type="button" className="btn quiet" onClick={applyForAnother} disabled={busy}>
            Apply for another child
          </button>
        )}
        <p className="err" role="alert" hidden={!error}>
          {error}
        </p>
      </div>
    </div>
  );
}
