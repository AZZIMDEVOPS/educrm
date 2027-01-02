export type SchoolChannelId =
  | "website"
  | "facebook"
  | "instagram"
  | "tiktok"
  | "youtube"
  | "linkedin";

export interface SchoolSocialChannel {
  id: SchoolChannelId;
  name: string;
  handle: string;
  url: string;
  description: string;
  accentHex: string;
  badgeBgHex: string;
  badgeTextHex: string;
}

export interface SchoolFeedItem {
  id: string;
  channel: SchoolChannelId;
  channelName: string;
  handle: string;
  title: string;
  summary: string;
  url: string;
  publishedLabel: string;
  tag: string;
  sourceMode: "live" | "directory";
}

export interface SchoolMediaFeedPayload {
  schoolName: string;
  location: string;
  websiteUrl: string;
  newsUrl: string;
  fetchedAt: string;
  websiteLiveCount: number;
  channels: SchoolSocialChannel[];
  items: SchoolFeedItem[];
}

export const MOI_SOCIAL_CHANNELS: ReadonlyArray<SchoolSocialChannel> = [
  {
    id: "website",
    name: "Official Website",
    handle: "moieducentre.ac.ke",
    url: "https://moieducentre.ac.ke",
    description: "Main school portal, admissions, CBC & British International curriculum updates.",
    accentHex: "#2457C5",
    badgeBgHex: "#EDF2FC",
    badgeTextHex: "#2457C5",
  },
  {
    id: "facebook",
    name: "Facebook",
    handle: "@moieducationalcentre",
    url: "https://www.facebook.com/moieducationalcentre/",
    description: "Parent announcements, campus events, term dates, and community highlights.",
    accentHex: "#2457C5",
    badgeBgHex: "#EDF2FC",
    badgeTextHex: "#2457C5",
  },
  {
    id: "instagram",
    name: "Instagram",
    handle: "@moieducentre",
    url: "https://www.instagram.com/moieducentre/",
    description: "Campus life, sports days, STEM showcases, and student achievements.",
    accentHex: "#2457C5",
    badgeBgHex: "#EDF2FC",
    badgeTextHex: "#2457C5",
  },
  {
    id: "tiktok",
    name: "TikTok",
    handle: "@moieducentre",
    url: "https://www.tiktok.com/@moieducentre",
    description: "Short campus clips, co-curricular moments, and student talent spotlights.",
    accentHex: "#1D1D1F",
    badgeBgHex: "#EFEFF4",
    badgeTextHex: "#1D1D1F",
  },
  {
    id: "youtube",
    name: "YouTube",
    handle: "@moieducationalcentre",
    url: "https://www.youtube.com/@moieducationalcentre",
    description: "Graduations, school documentaries, assemblies, and feature broadcasts.",
    accentHex: "#2457C5",
    badgeBgHex: "#EDF2FC",
    badgeTextHex: "#2457C5",
  },
  {
    id: "linkedin",
    name: "LinkedIn",
    handle: "Moi Educational Centre",
    url: "https://ke.linkedin.com/company/moi-educational-centre",
    description: "Institutional milestones, leadership updates, and alumni & faculty news.",
    accentHex: "#2457C5",
    badgeBgHex: "#EDF2FC",
    badgeTextHex: "#2457C5",
  },
];

const DIRECTORY_FEED_ITEMS: ReadonlyArray<SchoolFeedItem> = [
  {
    id: "dir-website-home",
    channel: "website",
    channelName: "Official Website",
    handle: "moieducentre.ac.ke",
    title: "Moi Educational Centre — Nairobi West Campus & Admissions",
    summary:
      "40 years of academic distinction offering CBC and British International pathways, modern STEM innovation, and holistic co-curricular programmes.",
    url: "https://moieducentre.ac.ke",
    publishedLabel: "Official portal",
    tag: "Website",
    sourceMode: "directory",
  },
  {
    id: "dir-website-news",
    channel: "website",
    channelName: "Official Website",
    handle: "moieducentre.ac.ke/news-and-updates",
    title: "News & Updates — Term Notices and School Highlights",
    summary:
      "Latest published school notices, academic calendar updates, and institutional news directly on the Moi Educational Centre portal.",
    url: "https://moieducentre.ac.ke/news-and-updates",
    publishedLabel: "Newsroom",
    tag: "Updates",
    sourceMode: "directory",
  },
  {
    id: "dir-facebook",
    channel: "facebook",
    channelName: "Facebook",
    handle: "@moieducationalcentre",
    title: "Community Updates & Parent Notices on Facebook",
    summary:
      "Follow official term announcements, open days, sports fixtures, and parent community engagement posts.",
    url: "https://www.facebook.com/moieducationalcentre/",
    publishedLabel: "Facebook page",
    tag: "Community",
    sourceMode: "directory",
  },
  {
    id: "dir-instagram",
    channel: "instagram",
    channelName: "Instagram",
    handle: "@moieducentre",
    title: "Campus Life, Sports & STEM Moments on Instagram",
    summary:
      "Visual stories from classrooms, science fairs, swimming galas, and daily life across Pre-School, Primary, Junior & Senior.",
    url: "https://www.instagram.com/moieducentre/",
    publishedLabel: "Instagram feed",
    tag: "Campus Life",
    sourceMode: "directory",
  },
  {
    id: "dir-tiktok",
    channel: "tiktok",
    channelName: "TikTok",
    handle: "@moieducentre",
    title: "Student Talent & Campus Reels on TikTok",
    summary:
      "Short-form clips showcasing music, drama, athletics, and vibrant school spirit at Moi Educational Centre.",
    url: "https://www.tiktok.com/@moieducentre",
    publishedLabel: "TikTok channel",
    tag: "Short Video",
    sourceMode: "directory",
  },
  {
    id: "dir-youtube",
    channel: "youtube",
    channelName: "YouTube",
    handle: "@moieducationalcentre",
    title: "School Events, Graduations & Feature Videos on YouTube",
    summary:
      "Watch full event coverage, prize-giving ceremonies, and school tour highlights.",
    url: "https://www.youtube.com/@moieducationalcentre",
    publishedLabel: "YouTube channel",
    tag: "Video",
    sourceMode: "directory",
  },
  {
    id: "dir-linkedin",
    channel: "linkedin",
    channelName: "LinkedIn",
    handle: "Moi Educational Centre",
    title: "Institutional Milestones & Faculty Highlights on LinkedIn",
    summary:
      "Professional updates, partnerships, alumni stories, and school leadership announcements.",
    url: "https://ke.linkedin.com/company/moi-educational-centre",
    publishedLabel: "LinkedIn profile",
    tag: "Institutional",
    sourceMode: "directory",
  },
];

interface CacheEntry {
  expiresAt: number;
  payload: SchoolMediaFeedPayload;
}

const CACHE_TTL_MS = 15 * 60 * 1000;
let cachedFeed: CacheEntry | null = null;

function stripHtml(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

interface WpPost {
  id: number;
  date?: string;
  link?: string;
  title?: { rendered?: string };
  excerpt?: { rendered?: string };
}

async function fetchLiveWebsitePosts(): Promise<SchoolFeedItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(
      "https://moieducentre.ac.ke/articles/wp-json/wp/v2/posts?_embed&per_page=6",
      {
        signal: controller.signal,
        headers: { Accept: "application/json" },
        cache: "no-store",
      }
    );
    if (!res.ok) return [];
    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("application/json")) return [];

    const posts = (await res.json()) as unknown;
    if (!Array.isArray(posts)) return [];

    return (posts as WpPost[])
      .filter((p) => p && typeof p.id === "number" && p.title?.rendered)
      .slice(0, 6)
      .map((p) => ({
        id: `wp-${p.id}`,
        channel: "website" as const,
        channelName: "Official Website",
        handle: "moieducentre.ac.ke",
        title: stripHtml(p.title?.rendered ?? "School update"),
        summary:
          stripHtml(p.excerpt?.rendered ?? "") ||
          "Read the full article on the Moi Educational Centre website.",
        url: p.link || "https://moieducentre.ac.ke/news-and-updates",
        publishedLabel: p.date
          ? new Date(p.date).toLocaleDateString("en-KE", {
              dateStyle: "medium",
              timeZone: "Africa/Nairobi",
            })
          : "Website update",
        tag: "Live article",
        sourceMode: "live" as const,
      }));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Returns Moi Educational Centre's website feed (live when the JSON endpoint responds,
 * otherwise directory cards) alongside all official social media channels.
 */
export async function getSchoolMediaFeed(options?: {
  forceRefresh?: boolean;
}): Promise<SchoolMediaFeedPayload> {
  const now = Date.now();
  if (!options?.forceRefresh && cachedFeed && cachedFeed.expiresAt > now) {
    return cachedFeed.payload;
  }

  const liveWebsiteItems = await fetchLiveWebsitePosts();
  const directoryWithoutDuplicateWebsite =
    liveWebsiteItems.length > 0
      ? DIRECTORY_FEED_ITEMS.filter((item) => item.channel !== "website")
      : [...DIRECTORY_FEED_ITEMS];

  const payload: SchoolMediaFeedPayload = {
    schoolName: "Moi Educational Centre",
    location: "Nairobi West, Kenya",
    websiteUrl: "https://moieducentre.ac.ke",
    newsUrl: "https://moieducentre.ac.ke/news-and-updates",
    fetchedAt: new Date(now).toISOString(),
    websiteLiveCount: liveWebsiteItems.length,
    channels: [...MOI_SOCIAL_CHANNELS],
    items: [...liveWebsiteItems, ...directoryWithoutDuplicateWebsite],
  };

  cachedFeed = {
    expiresAt: now + CACHE_TTL_MS,
    payload,
  };

  return payload;
}
