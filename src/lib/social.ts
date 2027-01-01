/** Shared by the server and the screens. No secrets and no server code here. */

export const SOCIAL_PLATFORMS = ["facebook", "instagram", "tiktok", "youtube", "linkedin"] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

/** LinkedIn has no way to read a page's comments for this use, so staff type those in. */
export const CONNECTABLE_PLATFORMS = ["facebook", "instagram", "tiktok", "youtube"] as const;
export type ConnectablePlatform = (typeof CONNECTABLE_PLATFORMS)[number];

export type SocialKind = "comment" | "message" | "lead_form";
export type SocialDecision = "lead" | "review" | "not_lead";
export type SocialStatus = "in_pipeline" | "needs_review" | "not_lead" | "dismissed";

export interface SocialReason {
  label: string;
  points: number;
}

export interface SocialDetected {
  phone?: string;
  email?: string;
  gradeId?: string;
  gradeName?: string;
  /** Only from a lead form, where the parent typed it into its own box */
  childName?: string;
}

export const SOCIAL_PLATFORM_LABELS: Record<SocialPlatform, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube: "YouTube",
  linkedin: "LinkedIn",
};

export const SOCIAL_KIND_LABELS: Record<SocialKind, string> = {
  comment: "comment",
  message: "private message",
  lead_form: "lead form",
};

/** The school's own pages, as linked from www.moieducentre.ac.ke. */
export const SCHOOL_PAGES: Record<SocialPlatform, string> = {
  facebook: "https://www.facebook.com/moieducationalcentre/",
  instagram: "https://www.instagram.com/moieducentre/",
  tiktok: "https://www.tiktok.com/@moieducentre",
  youtube: "https://www.youtube.com/@moieducationalcentre",
  linkedin: "https://ke.linkedin.com/company/moi-educational-centre",
};

export function isSocialPlatform(value: unknown): value is SocialPlatform {
  return (SOCIAL_PLATFORMS as readonly unknown[]).includes(value);
}

export function isConnectablePlatform(value: unknown): value is ConnectablePlatform {
  return (CONNECTABLE_PLATFORMS as readonly unknown[]).includes(value);
}

/** e.g. "Facebook comment". Kept on the lead as its first source. */
export function socialSourceLabel(platform: SocialPlatform, kind: SocialKind): string {
  return `${SOCIAL_PLATFORM_LABELS[platform]} ${SOCIAL_KIND_LABELS[kind]}`;
}

export interface SocialRules {
  /** Put clear leads in the pipeline without waiting for a person */
  autoAdd: boolean;
  /** Score from which an item counts as a clear lead */
  leadScore: number;
}

export const DEFAULT_SOCIAL_RULES: SocialRules = { autoAdd: true, leadScore: 50 };
/** Below this an item is not treated as a lead at all */
export const REVIEW_SCORE = 20;
