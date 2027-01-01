import { normalisePhone } from "./format";

/**
 * Questions on the full application form, shared by the public page, the staff page and the server.
 *
 * The sections and questions follow the school's own application form (website and PDF, December 2026).
 *
 * Religion and health are asked because the school needs them for religious studies and for the
 * child's care (decided 28 December 2026). Every such question must be marked `sensitive`: it is
 * then asked only after a separate consent, stored encrypted apart from the other answers, and
 * opened by few staff. Never add a disciplinary question.
 */

export type SectionSlug = "pre-school" | "primary" | "junior" | "senior" | "cambridge";
export const SECTION_SLUGS: SectionSlug[] = [
  "pre-school",
  "primary",
  "junior",
  "senior",
  "cambridge",
];

export type FieldRule = "required" | "optional" | "hidden";
export type ApplicationStepId = "child" | "parents" | "family" | "subjects" | "documents";
export type ApplicationAnswers = Record<string, string>;
/** What the school changed in Settings: field key, then section, then rule. */
export type FieldRuleOverrides = Record<string, Partial<Record<SectionSlug, FieldRule>>>;

export interface ApplicationField {
  key: string;
  step: ApplicationStepId;
  label: string;
  type: "text" | "email" | "tel" | "date" | "choice" | "select" | "textarea" | "consent";
  options?: Array<{ value: string; label: string }>;
  hint?: string;
  autoComplete?: string;
  max: number;
  /** One rule for every section, or one for each. */
  rule: FieldRule | Record<SectionSlug, FieldRule>;
  /** The school can change the rule in Settings. The others are always asked. */
  configurable?: boolean;
  group?: "second_parent" | "emergency" | "emergency_two" | "sensitive";
  /** May stay empty although the rest of its group was begun. */
  optionalInGroup?: boolean;
  /** Religion and health: see the rule at the top of this file. */
  sensitive?: boolean;
  /** Asked only when another answer has this value. */
  showWhen?: { key: string; value: string };
}

const RELATIONSHIPS = ["Mother", "Father", "Guardian", "Grandparent", "Other relative"].map(
  (r) => ({ value: r, label: r })
);
const YES_NO = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
];

const asOption = (name: string) => ({ value: name, label: name });

const HEARD_FROM = [
  "Social media",
  "Flyers or posters",
  "Family or friends",
  "Advertisement (TV or radio)",
  "Current parent",
  "Website",
  "Staff referral",
  "School visit",
  "Billboard",
  "Other",
].map(asOption);

const SENIOR_SUBJECTS = [
  "Physics",
  "Chemistry",
  "Biology",
  "Computer Studies / Science",
  "Agriculture",
  "Geography",
  "History & Citizenship",
  "Business Studies",
  "Christian Religious Education (CRE)",
  "Islamic Religious Education (IRE)",
  "Literature in English",
  "Fasihi ya Kiswahili",
  "French",
  "German",
  "Music / Performing Arts",
  "Art & Design",
  "Physical Education & Sports Science",
  "Home Science",
  "Aviation Technology",
  "Electricity & Technology",
].map(asOption);

export const APPLICATION_FIELDS: ApplicationField[] = [
  {
    key: "childName",
    step: "child",
    label: "Child's full name",
    hint: "Surname and other names, as on the birth certificate",
    type: "text",
    max: 120,
    rule: "required",
  },
  {
    key: "dateOfBirth",
    step: "child",
    label: "Date of birth",
    type: "date",
    max: 10,
    rule: "required",
  },
  {
    key: "placeOfBirth",
    step: "child",
    label: "Place of birth",
    type: "text",
    max: 120,
    rule: "required",
    configurable: true,
  },
  {
    key: "gender",
    step: "child",
    label: "Gender",
    type: "choice",
    options: [
      { value: "Girl", label: "Girl" },
      { value: "Boy", label: "Boy" },
    ],
    max: 20,
    rule: "required",
    configurable: true,
  },
  {
    key: "learnerNumber",
    step: "child",
    label: "Assessment number",
    hint: "The KNEC assessment number or NEMIS (UPI) number",
    type: "text",
    max: 60,
    rule: { "pre-school": "hidden", primary: "optional", junior: "optional", senior: "required", cambridge: "optional" },
    configurable: true,
  },
  {
    key: "commencingTerm",
    step: "child",
    label: "Commencing term",
    type: "select",
    options: ["Term 1", "Term 2", "Term 3"].map(asOption),
    max: 20,
    rule: "optional",
    configurable: true,
  },
  {
    key: "commencingMonth",
    step: "child",
    label: "Commencing month",
    hint: "For example January, May or September",
    type: "text",
    max: 30,
    rule: "optional",
    configurable: true,
  },
  {
    key: "commencingYear",
    step: "child",
    label: "Commencing year",
    hint: "For example 2027",
    type: "text",
    max: 10,
    rule: { "pre-school": "optional", primary: "optional", junior: "optional", senior: "optional", cambridge: "optional" },
    configurable: true,
  },
  {
    key: "g1Name",
    step: "parents",
    label: "Your full name",
    type: "text",
    autoComplete: "name",
    max: 160,
    rule: "required",
  },
  {
    key: "g1Relationship",
    step: "parents",
    label: "You are the child's",
    type: "select",
    options: RELATIONSHIPS,
    max: 40,
    rule: "required",
  },
  {
    key: "g1Phone",
    step: "parents",
    label: "Your cell phone number",
    hint: "For example 0700 000 318. Outside Kenya, start with + and the country code.",
    type: "tel",
    autoComplete: "tel",
    max: 40,
    rule: "required",
  },
  {
    key: "g1Email",
    step: "parents",
    label: "Your email address",
    type: "email",
    autoComplete: "email",
    max: 180,
    rule: "optional",
    configurable: true,
  },
  {
    key: "g1Occupation",
    step: "parents",
    label: "Occupation",
    type: "text",
    max: 120,
    rule: "required",
    configurable: true,
  },
  {
    key: "g1Designation",
    step: "parents",
    label: "Designation (if any)",
    type: "text",
    max: 120,
    rule: "optional",
    configurable: true,
  },
  {
    key: "g1WorkPhone",
    step: "parents",
    label: "Office telephone",
    type: "tel",
    max: 40,
    rule: "optional",
    configurable: true,
  },
  {
    key: "g1Nationality",
    step: "parents",
    label: "Nationality",
    type: "text",
    max: 60,
    rule: "required",
    configurable: true,
  },
  {
    key: "g1WorkAddress",
    step: "parents",
    label: "Office or business address",
    type: "text",
    max: 200,
    rule: "optional",
    configurable: true,
  },
  {
    key: "g1Town",
    step: "parents",
    label: "Residence (town or city)",
    type: "text",
    max: 120,
    rule: "required",
    configurable: true,
  },
  {
    key: "g1Estate",
    step: "parents",
    label: "Estate",
    type: "text",
    max: 120,
    rule: "required",
    configurable: true,
  },
  {
    key: "g1HouseNo",
    step: "parents",
    label: "House number",
    type: "text",
    max: 60,
    rule: "optional",
    configurable: true,
  },
  {
    key: "g2Name",
    step: "parents",
    group: "second_parent",
    label: "Full name",
    type: "text",
    max: 160,
    rule: "optional",
    configurable: true,
  },
  {
    key: "g2Relationship",
    step: "parents",
    group: "second_parent",
    label: "They are the child's",
    type: "select",
    options: RELATIONSHIPS,
    max: 40,
    rule: "optional",
  },
  {
    key: "g2Phone",
    step: "parents",
    group: "second_parent",
    label: "Cell phone number",
    type: "tel",
    max: 40,
    rule: "optional",
  },
  {
    key: "g2Email",
    step: "parents",
    group: "second_parent",
    label: "Email address",
    type: "email",
    max: 180,
    rule: "optional",
    optionalInGroup: true,
  },
  {
    key: "g2Occupation",
    step: "parents",
    group: "second_parent",
    label: "Occupation",
    type: "text",
    max: 120,
    rule: "optional",
    optionalInGroup: true,
  },
  {
    key: "g2Designation",
    step: "parents",
    group: "second_parent",
    label: "Designation (if any)",
    type: "text",
    max: 120,
    rule: "optional",
    optionalInGroup: true,
  },
  {
    key: "g2WorkPhone",
    step: "parents",
    group: "second_parent",
    label: "Office telephone",
    type: "tel",
    max: 40,
    rule: "optional",
    optionalInGroup: true,
  },
  {
    key: "g2Nationality",
    step: "parents",
    group: "second_parent",
    label: "Nationality",
    type: "text",
    max: 60,
    rule: "optional",
    optionalInGroup: true,
  },
  {
    key: "g2WorkAddress",
    step: "parents",
    group: "second_parent",
    label: "Office or business address",
    type: "text",
    max: 200,
    rule: "optional",
    optionalInGroup: true,
  },
  {
    key: "g2Town",
    step: "parents",
    group: "second_parent",
    label: "Residence (town or city)",
    type: "text",
    max: 120,
    rule: "optional",
    optionalInGroup: true,
  },
  {
    key: "g2Estate",
    step: "parents",
    group: "second_parent",
    label: "Estate",
    type: "text",
    max: 120,
    rule: "optional",
    optionalInGroup: true,
  },
  {
    key: "g2HouseNo",
    step: "parents",
    group: "second_parent",
    label: "House number",
    type: "text",
    max: 60,
    rule: "optional",
    optionalInGroup: true,
  },
  {
    key: "siblingLeftMec",
    step: "family",
    label: "Did a brother or sister go to MEC before and leave?",
    type: "choice",
    options: YES_NO,
    max: 3,
    rule: "optional",
    configurable: true,
  },
  {
    key: "siblingLeftDetails",
    step: "family",
    label: "Their names and the year each one left",
    type: "textarea",
    max: 400,
    rule: "required",
    showWhen: { key: "siblingLeftMec", value: "yes" },
  },
  {
    key: "siblingAtMec",
    step: "family",
    label: "Does a brother or sister go to MEC now?",
    type: "choice",
    options: YES_NO,
    max: 3,
    rule: "optional",
    configurable: true,
  },
  {
    key: "siblingDetails",
    step: "family",
    label: "Their names and grades",
    type: "textarea",
    max: 400,
    rule: "required",
    showWhen: { key: "siblingAtMec", value: "yes" },
  },
  {
    key: "sensitiveConsent",
    step: "family",
    group: "sensitive",
    label: "I agree",
    type: "consent",
    options: [{ value: "yes", label: "Agreed" }],
    max: 3,
    rule: "optional",
  },
  {
    key: "religion",
    step: "family",
    group: "sensitive",
    label: "Religion or denomination",
    type: "text",
    max: 80,
    rule: "required",
    configurable: true,
    sensitive: true,
    showWhen: { key: "sensitiveConsent", value: "yes" },
  },
  {
    key: "hasHealthIssues",
    step: "family",
    group: "sensitive",
    label: "Does your child have any health problems, allergies or learning disabilities?",
    type: "choice",
    options: YES_NO,
    max: 3,
    rule: "required",
    configurable: true,
    sensitive: true,
    showWhen: { key: "sensitiveConsent", value: "yes" },
  },
  {
    key: "healthDetails",
    step: "family",
    group: "sensitive",
    label: "Please give details",
    hint: "Conditions, medicines, allergies or learning support your child needs",
    type: "textarea",
    max: 1000,
    rule: "required",
    sensitive: true,
    showWhen: { key: "hasHealthIssues", value: "yes" },
  },
  {
    key: "emergencyName",
    step: "family",
    group: "emergency",
    label: "Full name",
    type: "text",
    max: 160,
    rule: "required",
    configurable: true,
  },
  {
    key: "emergencyRelationship",
    step: "family",
    group: "emergency",
    label: "Relationship to the child",
    type: "text",
    max: 60,
    rule: "optional",
  },
  {
    key: "emergencyPhone",
    step: "family",
    group: "emergency",
    label: "Phone number",
    type: "tel",
    max: 40,
    rule: "optional",
  },
  {
    key: "emergencyTwoName",
    step: "family",
    group: "emergency_two",
    label: "Full name",
    type: "text",
    max: 160,
    rule: "optional",
    configurable: true,
  },
  {
    key: "emergencyTwoRelationship",
    step: "family",
    group: "emergency_two",
    label: "Relationship to the child",
    type: "text",
    max: 60,
    rule: "optional",
  },
  {
    key: "emergencyTwoPhone",
    step: "family",
    group: "emergency_two",
    label: "Phone number",
    type: "tel",
    max: 40,
    rule: "optional",
  },
  {
    key: "currentSchool",
    step: "family",
    label: "Current or last school",
    type: "text",
    max: 160,
    rule: { "pre-school": "optional", primary: "required", junior: "required", senior: "required", cambridge: "required" },
    configurable: true,
  },
  {
    key: "currentGrade",
    step: "family",
    label: "Current or last grade",
    type: "text",
    max: 60,
    rule: { "pre-school": "optional", primary: "required", junior: "required", senior: "required", cambridge: "required" },
    configurable: true,
  },
  {
    key: "earlierSchools",
    step: "family",
    label: "Schools before that, in order",
    type: "textarea",
    max: 400,
    rule: "optional",
    configurable: true,
  },
  {
    key: "reasonForMoving",
    step: "family",
    label: "Reason for the transfer",
    type: "textarea",
    max: 600,
    rule: { "pre-school": "optional", primary: "optional", junior: "optional", senior: "required", cambridge: "optional" },
    configurable: true,
  },
  {
    key: "hearAboutMec",
    step: "family",
    label: "How did you get to know about MEC?",
    type: "select",
    options: HEARD_FROM,
    max: 80,
    rule: "required",
    configurable: true,
  },
  {
    key: "referredByName",
    step: "family",
    label: "Who referred you?",
    hint: "The name of a parent, member of staff or former student",
    type: "text",
    max: 160,
    rule: "optional",
    configurable: true,
  },
  {
    key: "curriculum",
    step: "subjects",
    label: "Curriculum",
    type: "choice",
    options: [
      { value: "cbc", label: "CBC" },
      { value: "bic", label: "British International" },
      { value: "unsure", label: "Not sure yet" },
    ],
    max: 20,
    rule: { "pre-school": "hidden", primary: "required", junior: "hidden", senior: "hidden", cambridge: "optional" },
    configurable: true,
  },
  {
    key: "pathway",
    step: "subjects",
    label: "Pathway",
    type: "select",
    options: ["STEM", "Social Sciences", "Arts and Sports Science", "Not sure yet"].map(asOption),
    max: 80,
    rule: { "pre-school": "hidden", primary: "hidden", junior: "hidden", senior: "required", cambridge: "hidden" },
    configurable: true,
  },
  {
    key: "mathematics",
    step: "subjects",
    label: "Mathematics",
    hint: "Core goes with the STEM pathway, and Essential with the other two",
    type: "choice",
    options: ["Core Mathematics", "Essential Mathematics"].map(asOption),
    max: 40,
    rule: { "pre-school": "hidden", primary: "hidden", junior: "hidden", senior: "required", cambridge: "hidden" },
    configurable: true,
  },
  {
    key: "subject1",
    step: "subjects",
    label: "First additional subject",
    type: "select",
    options: SENIOR_SUBJECTS,
    max: 80,
    rule: { "pre-school": "hidden", primary: "hidden", junior: "hidden", senior: "required", cambridge: "hidden" },
    configurable: true,
  },
  {
    key: "subject2",
    step: "subjects",
    label: "Second additional subject",
    type: "select",
    options: SENIOR_SUBJECTS,
    max: 80,
    rule: { "pre-school": "hidden", primary: "hidden", junior: "hidden", senior: "required", cambridge: "hidden" },
    configurable: true,
  },
  {
    key: "subject3",
    step: "subjects",
    label: "Third additional subject",
    type: "select",
    options: SENIOR_SUBJECTS,
    max: 80,
    rule: { "pre-school": "hidden", primary: "hidden", junior: "hidden", senior: "required", cambridge: "hidden" },
    configurable: true,
  },
  {
    key: "activities",
    step: "subjects",
    label: "Sports, clubs and activities your child would like to join",
    type: "textarea",
    max: 400,
    rule: { "pre-school": "optional", primary: "optional", junior: "optional", senior: "required", cambridge: "optional" },
    configurable: true,
  },
  {
    key: "hobbies",
    step: "subjects",
    label: "Hobbies",
    type: "textarea",
    max: 400,
    rule: { "pre-school": "optional", primary: "optional", junior: "optional", senior: "required", cambridge: "optional" },
    configurable: true,
  },
  {
    key: "feeCode",
    step: "documents",
    label: "M-Pesa code, if you have already paid the interview fee",
    hint: "Interview / Application Fee: KES 2,000 per child (paid on the set interview day via Paybill 522533).",
    type: "text",
    max: 20,
    rule: "optional",
    configurable: true,
  },
];

export const FIELD_GROUPS = {
  second_parent: { title: "Second parent or guardian", leadKey: "g2Name" },
  emergency: { title: "Who can we call in an emergency?", leadKey: "emergencyName" },
  emergency_two: { title: "A second person for emergencies", leadKey: "emergencyTwoName" },
} as const;

type SimpleGroup = keyof typeof FIELD_GROUPS;

export const SENSITIVE_KEYS: readonly string[] = APPLICATION_FIELDS.filter((f) => f.sensitive).map(
  (f) => f.key
);

const FIELD_BY_KEY = new Map(APPLICATION_FIELDS.map((f) => [f.key, f]));

/** The rest of a group follows the rule of the group's name field. */
function ruleSource(field: ApplicationField): ApplicationField {
  return field.group && field.group !== "sensitive" ? FIELD_BY_KEY.get(FIELD_GROUPS[field.group].leadKey)! : field;
}

export function defaultRuleFor(field: ApplicationField, section: SectionSlug): FieldRule {
  return typeof field.rule === "string" ? field.rule : field.rule[section];
}

export function ruleFor(
  field: ApplicationField,
  section: SectionSlug,
  overrides: FieldRuleOverrides
): FieldRule {
  const source = ruleSource(field);
  const base = source.configurable ? overrides[source.key]?.[section] : undefined;
  return base ?? defaultRuleFor(source, section);
}

export function asSectionSlug(slug: string | null | undefined): SectionSlug | null {
  return SECTION_SLUGS.includes(slug as SectionSlug) ? (slug as SectionSlug) : null;
}

/** Fields this family should see, given the section and what they have answered. */
export function visibleFields(
  section: SectionSlug,
  overrides: FieldRuleOverrides,
  answers: ApplicationAnswers
): ApplicationField[] {
  const isAsked = (f: ApplicationField) => ruleFor(f, section, overrides) !== "hidden";
  const isVisible = (f: ApplicationField): boolean => {
    // The consent is asked only while one of the questions it covers is
    if (f.type === "consent") {
      return APPLICATION_FIELDS.some((q) => q.showWhen?.key === f.key && isAsked(q));
    }
    if (!isAsked(f)) return false;
    if (!f.showWhen) return true;
    return (
      answers[f.showWhen.key] === f.showWhen.value && isVisible(FIELD_BY_KEY.get(f.showWhen.key)!)
    );
  };
  return APPLICATION_FIELDS.filter(isVisible);
}

/** True when the field has to be filled in, counting groups that were begun and must be finished. */
export function isFieldRequired(
  field: ApplicationField,
  section: SectionSlug,
  overrides: FieldRuleOverrides,
  answers: ApplicationAnswers
): boolean {
  if (!field.group || field.group === "sensitive") {
    return ruleFor(field, section, overrides) === "required";
  }
  if (field.optionalInGroup) return false;
  const begun = APPLICATION_FIELDS.some((f) => f.group === field.group && answers[f.key]?.trim());
  return begun || ruleFor(field, section, overrides) === "required";
}

/** Parts the religion and health answers from the rest, which are stored in the open. */
export function splitSensitive(answers: ApplicationAnswers): {
  open: ApplicationAnswers;
  sensitive: ApplicationAnswers;
} {
  const open: ApplicationAnswers = {};
  const sensitive: ApplicationAnswers = {};
  for (const [key, value] of Object.entries(answers)) {
    (SENSITIVE_KEYS.includes(key) ? sensitive : open)[key] = value;
  }
  return { open, sensitive };
}

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Keeps known fields only, trimmed and cut to length. Half-typed values are kept as they are. */
export function cleanAnswers(raw: unknown): ApplicationAnswers {
  const out: ApplicationAnswers = {};
  if (!raw || typeof raw !== "object") return out;
  for (const field of APPLICATION_FIELDS) {
    const value = (raw as Record<string, unknown>)[field.key];
    if (typeof value !== "string") continue;
    const text = value.trim().slice(0, field.max);
    if (text && field.options && !field.options.some((o) => o.value === text)) continue;
    out[field.key] = text;
  }
  return out;
}

function todayInNairobi(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(new Date());
}

function checkDateOfBirth(value: string, today: string): string {
  const parsed = new Date(`${value}T00:00:00Z`);
  const isRealDate =
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value;
  if (!isRealDate) return "Enter the full date of birth";
  if (value >= today) return "Check the date of birth. It should be in the past";
  if (Number(value.slice(0, 4)) < Number(today.slice(0, 4)) - 25) {
    return "Check the year of birth";
  }
  return "";
}

/** Problems by field key. An empty object means the answers can be sent. */
export function findAnswerProblems(
  section: SectionSlug,
  overrides: FieldRuleOverrides,
  answers: ApplicationAnswers,
  step?: ApplicationStepId
): Record<string, string> {
  const problems: Record<string, string> = {};
  for (const field of visibleFields(section, overrides, answers)) {
    if (step && field.step !== step) continue;
    const value = answers[field.key]?.trim() ?? "";
    if (!value) {
      if (isFieldRequired(field, section, overrides, answers)) {
        problems[field.key] =
          field.type === "choice" || field.type === "select"
            ? `Choose an answer for “${fieldTitle(field)}”`
            : `Fill in “${fieldTitle(field)}”`;
      }
      continue;
    }
    if (field.type === "date") {
      const problem = checkDateOfBirth(value, todayInNairobi());
      if (problem) problems[field.key] = problem;
    } else if (field.type === "tel" && !normalisePhone(value)) {
      problems[field.key] = "Check this number. Kenyan numbers look like 0700 000 318";
    } else if (field.type === "email" && !EMAIL_PATTERN.test(value)) {
      problems[field.key] = "Check this email address. It should look like name@example.com";
    } else if (/^subject[23]$/.test(field.key)) {
      const earlier = ["subject1", "subject2"].filter((key) => key < field.key);
      if (earlier.some((key) => answers[key] === value)) {
        problems[field.key] = "Choose a different subject for each choice";
      }
    }
  }
  return problems;
}

/** Label that makes sense away from its group's heading. */
export function fieldTitle(field: ApplicationField): string {
  if (field.group === "second_parent") return `Second parent: ${field.label.toLowerCase()}`;
  if (field.group === "emergency") return `Emergency contact: ${field.label.toLowerCase()}`;
  if (field.group === "emergency_two") {
    return `Second emergency contact: ${field.label.toLowerCase()}`;
  }
  return field.label;
}

export function formatAnswer(field: ApplicationField, value: string | undefined): string {
  if (!value) return "";
  if (field.type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(`${value}T00:00:00Z`));
  }
  return field.options?.find((o) => o.value === value)?.label ?? value;
}

const GROUP_SETTINGS_LABELS: Record<SimpleGroup, string> = {
  second_parent: "Second parent or guardian",
  emergency: "Emergency contact",
  emergency_two: "Second emergency contact",
};

/** Fields the school can set to required, optional or hidden, section by section. */
export function configurableFields(): Array<{
  key: string;
  label: string;
  defaults: Record<SectionSlug, FieldRule>;
}> {
  return APPLICATION_FIELDS.filter((f) => f.configurable).map((f) => ({
    key: f.key,
    label: f.group && f.group !== "sensitive" ? GROUP_SETTINGS_LABELS[f.group] : f.label,
    defaults: Object.fromEntries(
      SECTION_SLUGS.map((s) => [s, defaultRuleFor(f, s)])
    ) as Record<SectionSlug, FieldRule>,
  }));
}

/** Keeps only valid choices for fields the school may change. */
export function cleanRuleOverrides(raw: unknown): FieldRuleOverrides {
  const out: FieldRuleOverrides = {};
  if (!raw || typeof raw !== "object") return out;
  for (const field of APPLICATION_FIELDS) {
    if (!field.configurable) continue;
    const row = (raw as Record<string, unknown>)[field.key];
    if (!row || typeof row !== "object") continue;
    for (const section of SECTION_SLUGS) {
      const rule = (row as Record<string, unknown>)[section];
      if (rule === "required" || rule === "optional" || rule === "hidden") {
        out[field.key] = { ...out[field.key], [section]: rule };
      }
    }
  }
  return out;
}

/** Stands in for the real address in a drafted email, and is swapped for it when the email is sent. */
export const APPLICATION_LINK_MARKER = "[private link to the application form]";

/** An application in one of these stages no longer takes a form. */
export const FORM_CLOSED_STAGES: readonly string[] = ["enrolled", "lost", "closed_duplicate"];
