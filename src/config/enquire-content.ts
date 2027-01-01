/**
 * Single place for wording & contact details that Moi Educational Centre
 * may still update before going live (from enquire-page/TO-CONFIRM.md).
 * Retention period is read dynamically from Settings (`system_settings.retention_months`).
 */
export const ENQUIRE_TBC = {
  /** Section card copy */
  preschoolAgeRange: "Playgroup, Reception, PP1 and PP2, ages 2 to 5",
  primaryAgeRange: "ages 6 to 11",
  primaryBicNote: "the British International Curriculum from Year 1 to Year 6",
  juniorAgeRange: "ages 12 to 14",
  juniorSubjectsNote: "science labs, coding and pre-technical studies",
  seniorGradesNote: "Grades 10 to 12",
  seniorPathwaysNote: "STEM, Social Sciences, and Arts and Sports Science",

  /** Admissions contact details */
  generalPhoneDisplay: "0702 090 213",
  generalPhoneHref: "tel:+254702090213",
  seniorPhoneDisplay: "0797 339 900",
  seniorPhoneHref: "tel:+254797339900",
  admissionsEmail: "info@moieducentre.ac.ke",
  openingHoursLine1: "Monday to Friday, 9 AM to 5 PM",
  openingHoursLine2: "Saturday (intake desk), 9 AM to 12 noon",

  /** Data protection & privacy notice link */
  defaultRetentionMonths: 6,
  privacyNoticeHref: "/privacy",

  /** Consent wording versions written to the immutable consents ledger */
  admissionsConsentVersion: "web-admissions-v2",
  applicationConsentVersion: "web-application-v1",
  applicationDeclarationVersion: "application-declaration-v1",
  applicationDeclarationStaffVersion: "application-declaration-staff-v1",
  religionHealthConsentVersion: "religion-health-v1",
  newsConsentVersion: "web-news-v1",
  newsConsentWording:
    "Also send me school news and event invitations (optional, and you can stop them at any time).",
} as const;

export function formatRetentionPeriod(months: number): string {
  return `${months} ${months === 1 ? "month" : "months"}`;
}

export function buildAdmissionsConsentWording(retentionMonths: number): string {
  const period = formatRetentionPeriod(retentionMonths);
  return `Moi Educational Centre will use the details you give here to answer your enquiry about a school place. Our admissions team will see them. Once you tick the box below, we save your enquiry as soon as you have entered your name and phone number, even if you do not finish the form. We keep enquiries that do not lead to a place for ${period}, then delete them. You can ask to see, correct or delete your details at any time by emailing ${ENQUIRE_TBC.admissionsEmail}. I agree that the school may contact me about this enquiry.`;
}

/** Paragraphs shown before a parent begins the full application form, and kept in the consent ledger. */
export function buildApplicationNotice(retentionMonths: number): string[] {
  return [
    "Moi Educational Centre will use the details and documents you give here to consider an application for a school place. Our admissions team will see them.",
    "The form saves as you go, so we keep what you have entered even if you do not finish it.",
    `We keep applications that do not lead to a place for ${formatRetentionPeriod(retentionMonths)}, then delete them. You can ask to see, correct or delete your details at any time by emailing ${ENQUIRE_TBC.admissionsEmail}.`,
  ];
}

export const APPLICATION_CONSENT_TICK =
  "I agree that the school may use these details and contact me about this application";

export function buildApplicationConsentWording(retentionMonths: number): string {
  return `${buildApplicationNotice(retentionMonths).join(" ")} ${APPLICATION_CONSENT_TICK}.`;
}

/** Ticked when the form is sent. */
export const APPLICATION_DECLARATION =
  "I am the child's parent or guardian, the details in this form are correct, and I agree that the school may use them and the documents I add to consider this application.";
export const APPLICATION_DECLARATION_STAFF =
  "I read this statement to the parent or guardian and they agreed: “I am the child's parent or guardian, the details in this form are correct, and I agree that the school may use them and the documents I add to consider this application.”";

/** Asked on its own, because religion and health need the parent's separate consent. */
export const RELIGION_HEALTH_CONSENT =
  "I agree that the school may keep my child's religion and health information, to plan religious studies and to look after my child. It is stored encrypted, and only the admissions staff who handle this application can open it. I can change my mind at any time.";
export const RELIGION_HEALTH_CONSENT_STAFF = `I read this statement to the parent or guardian and they agreed: “${RELIGION_HEALTH_CONSENT}”`;
