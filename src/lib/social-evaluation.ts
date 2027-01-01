import { normaliseKenyanPhone } from "./format";
import {
  DEFAULT_SOCIAL_RULES,
  REVIEW_SCORE,
  type SocialDecision,
  type SocialDetected,
  type SocialKind,
  type SocialReason,
} from "./social";

/**
 * Decides whether a comment or message from the school's pages is an admissions lead.
 * Plain rules with points, in English and Kiswahili, so staff can see why each item went where
 * it did. No text leaves the server.
 */

export interface GradeOption {
  id: string;
  name: string;
}

export interface SocialEvaluation {
  score: number;
  decision: SocialDecision;
  reasons: SocialReason[];
  detected: SocialDetected;
}

/** Numbers of the school itself, which parents quote ("I called 0702...") but do not own. */
const SCHOOL_PHONES = new Set(["+254702090213", "+254797339900", "+254706280170"]);
const SCHOOL_EMAIL_DOMAIN = /@(?:[\w-]+\.)*moieducentre\.ac\.ke$/i;

interface Signal {
  label: string;
  points: number;
  pattern: RegExp;
}

const LEAD_SIGNALS: Signal[] = [
  {
    label: "Asks about joining",
    points: 40,
    pattern:
      /\badmissions?\b|\badmit(?:ting)?\b|\ben?rol(?:l|ling|ment|lment)?\b|\bappl(?:y|ying|ication)s?\b|\bregist(?:er|ration)\b|\bintakes?\b|\b(?:join|joining|transfer(?:ring)?)\b|\b(?:slots?|spaces?|places?|vacanc(?:y|ies)|chances?)\s+(?:for|in|available|left|open|remaining)\b|\b(?:any|have)\s+(?:slots?|spaces?|vacanc(?:y|ies))\b|\bnafasi\b|\bkujiunga\b|\bku(?:m)?sajili\b|\busajili\b|\bkuandikisha\b|\bkumwandikisha\b/i,
  },
  {
    label: "Asks about fees",
    points: 40,
    pattern:
      /\bfees?\b|\bschool\s+charges\b|\btuition\b|\bhow\s+much\b|\bkaro\b|\bada\b|\bbei\s+gani\b|\bpesa\s+ngapi\b|\bni\s+ngapi\b|\bshilingi\s+ngapi\b/i,
  },
  {
    label: "Mentions their own child",
    points: 25,
    pattern:
      /\bmy\s+(?:\w+\s+)?(?:son|daughter|child|children|kids?|boys?|girls?|twins|baby|niece|nephew|grand(?:son|daughter|child))\b|\bmtoto\s+wangu\b|\bwatoto\s+wangu\b|\bmwanangu\b|\bbinti\s+yangu\b|\bkijana\s+wangu\b/i,
  },
  {
    label: "Wants to visit",
    points: 25,
    pattern:
      /\b(?:visit|tour|see)\s+(?:the\s+|your\s+)?(?:school|campus)\b|\bschool\s+(?:visit|tour)\b|\bbook\s+a\s+(?:tour|visit)\b|\bopen\s+day\b|\bkutembelea\b/i,
  },
  { label: "Says they are interested", points: 25, pattern: /\binterested\b|\bningependa\b/i },
  {
    label: "Asks for details or a call",
    points: 20,
    pattern:
      /\b(?:more|send|share|need|get|want|give)\b[^.?!]{0,20}\b(?:info|information|details)\b|\bcall\s+me\b|\binbox\s+me\b|\bcheck\s+(?:your\s+)?(?:dm|inbox)\b|\bnipigie\b|\bnaomba\s+(?:maelezo|namba|number)\b|\byour\s+(?:phone\s+|contact\s+)?(?:number|contacts?)\b/i,
  },
  {
    label: "Asks about the school",
    points: 15,
    pattern:
      /\btransport\b|\bschool\s+bus\b|\bboarding\b|\bday\s+school\b|\bcurriculum\b|\bcbc\b|\bcbe\b|\bigcse\b|\bcambridge\b|\bwhere\s+(?:is|are)\b|\blocat(?:ed|ion)\b|\bmko\s+wapi\b|\biko\s+wapi\b|\brequirements?\b/i,
  },
];

const GRADE_MENTION =
  /\bgrades?\s*\d{1,2}\b|\bg\d{1,2}\b|\bpp\s*[12]\b|\byear\s*\d{1,2}\b|\bplay\s*group\b|\breception\s+class\b|\bcr[eè]che\b|\bday\s*care\b|\bkindergarten\b|\bnursery\b|\bpre-?school\b|\bjunior\s+school\b|\bsenior\s+school\b|\bjss\b|\bgredi\b|\bdarasa\s+la\b/i;

const QUESTION =
  /\?|\b(?:how|what|when|where|which|is\s+there|are\s+there|do\s+you|can\s+i|can\s+we|may\s+i|kindly|please|pls|plz|share|send)\b|\bnaomba\b|\btafadhali\b|\bngapi\b|\bgani\b|\bwapi\b|\blini\b|\bje\b/i;

const AGAINST_SIGNALS: Signal[] = [
  {
    label: "Looks like someone seeking work",
    points: -100,
    pattern:
      /\b(?:job|jobs|hiring|recruit(?:ing|ment)?|employ(?:ed|ment)?|internships?|industrial\s+attachment|attachment\s+(?:chance|opportunit|vacanc)\w*|teaching\s+(?:post|position|practice|job|vacanc\w*)|teachers?\s+(?:needed|wanted|vacanc\w*)|curriculum\s+vitae)\b|\b(?:my|send|drop)\s+(?:a\s+)?cv\b|\bi\s*(?:am|'m)\s+a\s+(?:\w+\s+){0,3}teacher\b|\bvacanc(?:y|ies)\s+for\s+(?:\w+\s+){0,2}(?:teachers?|drivers?|cooks?|staff|cleaners?|nurses?|interns?)\b|\bnatafuta\s+kazi\b|\bnafasi\s+(?:ya|za)\s+kazi\b/i,
  },
  {
    label: "Looks like selling or spam",
    points: -100,
    pattern:
      /\b(?:loans?|forex|crypto|bitcoin|betting|jackpot|investment\s+plan|earn\s+(?:money|daily|online)|passive\s+income|seo\s+services|grow\s+your\s+(?:page|followers|business)|buy\s+followers|promote\s+your|web\s*design|we\s+(?:supply|sell|offer\s+services)|dropshipping|herbal|spell\s+caster)\b/i,
  },
  {
    label: "Sounds like a former student",
    points: -40,
    pattern:
      /\balumn(?:i|us|a)\b|\bclass\s+of\s+(?:19|20)\d\d\b|\bmy\s+former\s+school\b|\bmy\s+old\s+school\b|\bi\s+(?:went|studied|schooled)\s+(?:here|there)\b/i,
  },
  {
    label: "Sounds like a current parent or student",
    points: -30,
    pattern:
      /\bwhen\s+(?:do|does|are|is|will)\s+(?:we|you|they|schools?|the\s+school)\s+(?:open|opening|close|closing|re-?open|report)\w*\b|\b(?:opening|closing|reporting)\s+dates?\b|\breport\s+cards?\b|\bmy\s+(?:son|daughter|child)(?:'s)?\s+(?:class\s*)?teacher\b/i,
  },
];

function findPhone(text: string): string | undefined {
  const matches = text.match(/(?:\+|00)?\d(?:[\s().-]?\d){8,14}/g) ?? [];
  for (const raw of matches) {
    const phone = normaliseKenyanPhone(raw);
    if (phone && !SCHOOL_PHONES.has(phone)) return phone;
  }
  return undefined;
}

function findEmail(text: string): string | undefined {
  const matches = text.match(/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi) ?? [];
  return matches.find((e) => !SCHOOL_EMAIL_DOMAIN.test(e))?.toLowerCase();
}

/** The grade, only when exactly one of the school's grades is named. */
function findGrade(text: string, grades: GradeOption[]): GradeOption | undefined {
  const squash = (s: string) =>
    s
      .toLowerCase()
      .replace(/\bg(?=\d)/g, "grade")
      .replace(/\bgredi\b/g, "grade")
      .replace(/\s+/g, "");
  // "Reception" is also the front desk, so on its own it does not name a grade.
  const haystack = squash(text.replace(/\breception\b(?!\s+class)/gi, ""));
  const found = grades.filter((g) => {
    const needle = squash(g.name);
    let at = haystack.indexOf(needle);
    while (at !== -1) {
      if (!/\d/.test(haystack[at + needle.length] ?? "")) return true;
      at = haystack.indexOf(needle, at + 1);
    }
    return false;
  });
  // "Grade 4 and 5" names two grades even though only one is written in full
  const listed = /\b(?:grades?|year|pp)\s*\d{1,2}\s*(?:,|&|\/|-|and|to|or|na)\s*\d{1,2}\b/i.test(text);
  return found.length === 1 && !listed ? found[0] : undefined;
}

export function evaluateSocialItem(params: {
  text: string;
  kind: SocialKind;
  grades?: GradeOption[];
  leadScore?: number;
}): SocialEvaluation {
  const text = params.text.normalize("NFKC").replace(/[\u2018\u2019]/g, "'");
  // Tagged people and links say nothing about the writer
  const words = text.replace(/https?:\/\/\S+/gi, " ").replace(/@[\w.]+(?=\s|$)/g, " ");
  const leadScore = params.leadScore ?? DEFAULT_SOCIAL_RULES.leadScore;
  const reasons: SocialReason[] = [];

  const phone = findPhone(text);
  const email = findEmail(text);
  const grade = findGrade(words, params.grades ?? []);

  if (params.kind === "lead_form") reasons.push({ label: "Filled in a lead form", points: 60 });
  for (const s of LEAD_SIGNALS) {
    if (s.pattern.test(words)) reasons.push({ label: s.label, points: s.points });
  }
  if (grade || GRADE_MENTION.test(words)) reasons.push({ label: "Names a grade", points: 25 });
  if (phone || email) {
    reasons.push({ label: phone ? "Left a phone number" : "Left an email address", points: 20 });
  }
  if (reasons.length > 0) {
    if (QUESTION.test(words)) reasons.push({ label: "Asks a question", points: 15 });
    if (params.kind === "message") reasons.push({ label: "Wrote privately", points: 10 });
  }
  for (const s of AGAINST_SIGNALS) {
    if (s.pattern.test(words)) reasons.push({ label: s.label, points: s.points });
  }

  const score = Math.max(0, Math.min(100, reasons.reduce((sum, r) => sum + r.points, 0)));
  const decision: SocialDecision =
    score >= leadScore ? "lead" : score >= REVIEW_SCORE ? "review" : "not_lead";
  if (reasons.length === 0) reasons.push({ label: "Nothing about admissions", points: 0 });

  return {
    score,
    decision,
    reasons,
    detected: {
      ...(phone ? { phone } : {}),
      ...(email ? { email } : {}),
      ...(grade ? { gradeId: grade.id, gradeName: grade.name } : {}),
    },
  };
}
