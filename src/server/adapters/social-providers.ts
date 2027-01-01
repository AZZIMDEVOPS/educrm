import type { ConnectablePlatform, SocialKind } from "@/lib/social";
import { scrubSecrets } from "./mailbox-security";

/**
 * Reads comments, private messages and lead forms from the school's own pages through each
 * platform's official API. Reading only: nothing here can post, reply, like or delete.
 */

export type FetchLike = typeof fetch;

export interface SocialRawItem {
  platform: ConnectablePlatform;
  kind: SocialKind;
  externalId: string;
  authorExternalId: string | null;
  authorName: string | null;
  text: string;
  permalink: string | null;
  postText: string | null;
  occurredAt: Date;
  /** From a lead form, where the parent typed each into its own box */
  form?: { name?: string; phone?: string; email?: string; childName?: string };
}

export interface SocialCredentials {
  platform: ConnectablePlatform;
  accountId: string;
  token: string;
  /** Instagram only: the Facebook Page it is linked to, needed to read its private messages */
  facebookPageId?: string | null;
}

/** One separately permitted part of a page. A part that fails does not stop the others. */
export interface SocialPart {
  key: "comments" | "messages" | "lead_forms";
  label: string;
  read: (since: Date) => Promise<SocialRawItem[]>;
}

export class SocialApiError extends Error {}

const META = "https://graph.facebook.com/v25.0";
const YOUTUBE = "https://www.googleapis.com/youtube/v3";
const TIKTOK = "https://business-api.tiktok.com/open_api/v1.3";
const REQUEST_TIMEOUT_MS = 20_000;
/** Most recent posts whose comments are checked on each run */
const POSTS_TO_CHECK = 50;
const MAX_PAGES = 10;

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

async function requestJson(
  url: URL,
  init: RequestInit,
  fetchImpl: FetchLike,
  secrets: Array<string | null | undefined>
): Promise<Json> {
  let res: Response;
  try {
    res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (err) {
    const why = err instanceof Error && err.name === "TimeoutError" ? "took too long to answer" : "could not be reached";
    throw new SocialApiError(`${url.hostname} ${why}.`);
  }
  const body: Json = await res.json().catch(() => null);
  // TikTok answers 200 with an error code in the body
  const tiktokFailed = url.hostname === "business-api.tiktok.com" && body && body.code !== 0;
  if (!res.ok || !body || tiktokFailed) {
    const detail = body?.error?.message ?? body?.message ?? `HTTP ${res.status}`;
    throw new SocialApiError(scrubSecrets(String(detail), secrets).slice(0, 300));
  }
  return body;
}

function toDate(value: unknown): Date | null {
  const d =
    typeof value === "number" || /^\d{9,11}$/.test(String(value ?? ""))
      ? new Date(Number(value) * 1000)
      : new Date(String(value ?? ""));
  return Number.isNaN(d.getTime()) ? null : d;
}

const excerpt = (text: unknown): string | null =>
  typeof text === "string" && text.trim() ? text.trim().slice(0, 200) : null;

// ---------------------------------------------------------------------------
// Facebook and Instagram (Meta Graph API)
// ---------------------------------------------------------------------------

function metaGet(cred: SocialCredentials, fetchImpl: FetchLike) {
  return (path: string, params: Record<string, string>) => {
    const url = new URL(`${META}/${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    // Sent as a header, so the token is never part of an address that could be logged
    return requestJson(url, { headers: { Authorization: `Bearer ${cred.token}` } }, fetchImpl, [
      cred.token,
    ]);
  };
}

async function readMetaMessages(
  cred: SocialCredentials,
  pageId: string,
  since: Date,
  fetchImpl: FetchLike
): Promise<SocialRawItem[]> {
  const get = metaGet(cred, fetchImpl);
  const out: SocialRawItem[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const body: Json = await get(`${pageId}/conversations`, {
      platform: cred.platform === "instagram" ? "instagram" : "messenger",
      fields: "id,updated_time,link,messages.limit(20){id,created_time,from,message}",
      limit: "25",
      ...(after ? { after } : {}),
    });
    const threads: Json[] = body.data ?? [];
    for (const thread of threads) {
      for (const m of thread.messages?.data ?? []) {
        const at = toDate(m.created_time);
        if (!at || at < since || !m.message) continue;
        // The school's own side of the conversation
        if (m.from?.id === pageId || m.from?.id === cred.accountId) continue;
        out.push({
          platform: cred.platform,
          kind: "message",
          externalId: String(m.id),
          authorExternalId: m.from?.id ? String(m.from.id) : null,
          authorName: m.from?.name ?? m.from?.username ?? null,
          text: String(m.message),
          permalink: thread.link ? new URL(thread.link, "https://www.facebook.com").href : null,
          postText: null,
          occurredAt: at,
        });
      }
    }
    // Newest conversations come first
    const oldest = toDate(threads[threads.length - 1]?.updated_time);
    after = body.paging?.next ? (body.paging.cursors?.after ?? null) : null;
    if (!after || !oldest || oldest < since) break;
  }
  return out;
}

function facebookParts(cred: SocialCredentials, fetchImpl: FetchLike): SocialPart[] {
  const get = metaGet(cred, fetchImpl);
  return [
    {
      key: "comments",
      label: "comments",
      read: async (since) => {
        const body = await get(`${cred.accountId}/published_posts`, {
          fields:
            "id,message,permalink_url,comments.limit(100).order(reverse_chronological).filter(stream){id,message,created_time,from,permalink_url}",
          limit: String(POSTS_TO_CHECK),
        });
        const out: SocialRawItem[] = [];
        for (const post of body.data ?? []) {
          for (const c of post.comments?.data ?? []) {
            const at = toDate(c.created_time);
            if (!at || at < since || !c.message || c.from?.id === cred.accountId) continue;
            out.push({
              platform: "facebook",
              kind: "comment",
              externalId: String(c.id),
              authorExternalId: c.from?.id ? String(c.from.id) : null,
              authorName: c.from?.name ?? null,
              text: String(c.message),
              permalink: c.permalink_url ?? post.permalink_url ?? null,
              postText: excerpt(post.message),
              occurredAt: at,
            });
          }
        }
        return out;
      },
    },
    {
      key: "messages",
      label: "Messenger messages",
      read: (since) => readMetaMessages(cred, cred.accountId, since, fetchImpl),
    },
    {
      key: "lead_forms",
      label: "lead forms",
      read: async (since) => {
        const forms = await get(`${cred.accountId}/leadgen_forms`, { fields: "id,name", limit: "50" });
        const out: SocialRawItem[] = [];
        for (const form of forms.data ?? []) {
          let after: string | null = null;
          for (let page = 0; page < MAX_PAGES; page++) {
            const leads: Json = await get(`${form.id}/leads`, {
              fields: "id,created_time,field_data",
              filtering: JSON.stringify([
                {
                  field: "time_created",
                  operator: "GREATER_THAN",
                  value: Math.floor(since.getTime() / 1000),
                },
              ]),
              limit: "100",
              ...(after ? { after } : {}),
            });
            for (const lead of leads.data ?? []) {
              const at = toDate(lead.created_time);
              if (!at || at < since) continue;
              const answers: Array<{ name: string; value: string }> = (lead.field_data ?? []).map(
                (f: Json) => ({
                  name: String(f.name ?? ""),
                  value: (f.values ?? []).map(String).join(", "),
                })
              );
              const answer = (pattern: RegExp) =>
                answers.find((a) => pattern.test(a.name) && a.value.trim())?.value.trim();
              const childName = answer(/child.*name|name.*child|student.*name|name.*student/i);
              const name =
                answer(/^full_?name$/i) ??
                ([answer(/^first_?name$/i), answer(/^last_?name$/i)].filter(Boolean).join(" ") ||
                  answers.find((a) => /name/i.test(a.name) && a.value !== childName)?.value);
              out.push({
                platform: "facebook",
                kind: "lead_form",
                externalId: String(lead.id),
                authorExternalId: null,
                authorName: name || null,
                text: answers
                  .filter((a) => a.value)
                  .map((a) => `${a.name.replace(/_/g, " ")}: ${a.value}`)
                  .join("\n"),
                permalink: null,
                postText: excerpt(form.name),
                occurredAt: at,
                form: {
                  name: name || undefined,
                  phone: answer(/phone|mobile/i),
                  email: answer(/e-?mail/i),
                  childName,
                },
              });
            }
            after = leads.paging?.next ? (leads.paging.cursors?.after ?? null) : null;
            if (!after) break;
          }
        }
        return out;
      },
    },
  ];
}

function instagramParts(cred: SocialCredentials, fetchImpl: FetchLike): SocialPart[] {
  const get = metaGet(cred, fetchImpl);
  const parts: SocialPart[] = [
    {
      key: "comments",
      label: "comments",
      read: async (since) => {
        const fields = "id,text,timestamp,username,from";
        const body = await get(`${cred.accountId}/media`, {
          fields: `id,caption,permalink,comments.limit(50){${fields},replies.limit(20){${fields}}}`,
          limit: String(POSTS_TO_CHECK),
        });
        const out: SocialRawItem[] = [];
        for (const post of body.data ?? []) {
          const comments: Json[] = (post.comments?.data ?? []).flatMap((c: Json) => [
            c,
            ...(c.replies?.data ?? []),
          ]);
          for (const c of comments) {
            const at = toDate(c.timestamp);
            if (!at || at < since || !c.text || c.from?.id === cred.accountId) continue;
            const username = c.username ?? c.from?.username ?? null;
            out.push({
              platform: "instagram",
              kind: "comment",
              externalId: String(c.id),
              authorExternalId: c.from?.id ? String(c.from.id) : username,
              authorName: username,
              text: String(c.text),
              permalink: post.permalink ?? null,
              postText: excerpt(post.caption),
              occurredAt: at,
            });
          }
        }
        return out;
      },
    },
  ];
  if (cred.facebookPageId) {
    const pageId = cred.facebookPageId;
    parts.push({
      key: "messages",
      label: "direct messages",
      read: (since) => readMetaMessages(cred, pageId, since, fetchImpl),
    });
  }
  return parts;
}

// ---------------------------------------------------------------------------
// YouTube (Data API v3, with an API key)
// ---------------------------------------------------------------------------

function youtubeParts(cred: SocialCredentials, fetchImpl: FetchLike): SocialPart[] {
  const get = (path: string, params: Record<string, string>) => {
    const url = new URL(`${YOUTUBE}/${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return requestJson(url, { headers: { "X-Goog-Api-Key": cred.token } }, fetchImpl, [cred.token]);
  };
  return [
    {
      key: "comments",
      label: "comments",
      read: async (since) => {
        const out: Array<SocialRawItem & { videoId: string | null }> = [];
        let pageToken: string | null = null;
        for (let page = 0; page < MAX_PAGES; page++) {
          const body: Json = await get("commentThreads", {
            part: "snippet,replies",
            allThreadsRelatedToChannelId: cred.accountId,
            order: "time",
            textFormat: "plainText",
            maxResults: "100",
            ...(pageToken ? { pageToken } : {}),
          });
          const threads: Json[] = body.items ?? [];
          let sawOlder = false;
          for (const t of threads) {
            const top = t.snippet?.topLevelComment;
            const videoId = t.snippet?.videoId ?? null;
            const topAt = toDate(top?.snippet?.publishedAt);
            if (topAt && topAt < since) sawOlder = true;
            for (const c of [top, ...(t.replies?.comments ?? [])]) {
              const at = toDate(c?.snippet?.publishedAt);
              const authorId = c?.snippet?.authorChannelId?.value ?? null;
              if (!at || at < since || !c.snippet.textDisplay || authorId === cred.accountId) continue;
              out.push({
                platform: "youtube",
                kind: "comment",
                externalId: String(c.id),
                authorExternalId: authorId,
                authorName: c.snippet.authorDisplayName ?? null,
                text: String(c.snippet.textDisplay),
                permalink: videoId
                  ? `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&lc=${encodeURIComponent(c.id)}`
                  : null,
                postText: null,
                occurredAt: at,
                videoId,
              });
            }
          }
          pageToken = body.nextPageToken ?? null;
          if (!pageToken || sawOlder) break;
        }
        const videoIds = [...new Set(out.map((o) => o.videoId).filter(Boolean))].slice(0, 50);
        const titles = new Map<string, string>();
        if (videoIds.length > 0) {
          const videos = await get("videos", { part: "snippet", id: videoIds.join(",") });
          for (const v of videos.items ?? []) titles.set(v.id, v.snippet?.title ?? "");
        }
        return out.map(({ videoId, ...item }) => ({
          ...item,
          postText: excerpt(videoId ? titles.get(videoId) : null),
        }));
      },
    },
  ];
}

// ---------------------------------------------------------------------------
// TikTok (API for Business). TikTok gives no access to private messages here.
// ---------------------------------------------------------------------------

function tiktokGet(cred: SocialCredentials, fetchImpl: FetchLike) {
  return (path: string, params: Record<string, string>) => {
    const url = new URL(`${TIKTOK}${path}`);
    url.searchParams.set("business_id", cred.accountId);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return requestJson(url, { headers: { "Access-Token": cred.token } }, fetchImpl, [cred.token]);
  };
}

function tiktokParts(cred: SocialCredentials, fetchImpl: FetchLike): SocialPart[] {
  const get = tiktokGet(cred, fetchImpl);
  return [
    {
      key: "comments",
      label: "comments",
      read: async (since) => {
        const videos: Json[] = [];
        let cursor: string | null = null;
        while (videos.length < POSTS_TO_CHECK) {
          const body: Json = await get("/business/video/list/", {
            fields: JSON.stringify(["item_id", "caption", "share_url", "comments"]),
            max_count: "20",
            ...(cursor ? { cursor } : {}),
          });
          const batch: Json[] = body.data?.videos ?? [];
          videos.push(...batch);
          cursor = body.data?.has_more && batch.length > 0 ? String(body.data.cursor) : null;
          if (!cursor) break;
        }
        const out: SocialRawItem[] = [];
        for (const video of videos) {
          if (video.comments === 0) continue;
          let commentCursor: string | null = null;
          for (let page = 0; page < MAX_PAGES; page++) {
            const body: Json = await get("/business/comment/list/", {
              video_id: String(video.item_id),
              include_replies: "true",
              sort_field: "create_time",
              sort_order: "desc",
              max_count: "30",
              ...(commentCursor ? { cursor: commentCursor } : {}),
            });
            const comments: Json[] = body.data?.comments ?? [];
            let sawOlder = false;
            for (const top of comments) {
              const topAt = toDate(top.create_time);
              if (topAt && topAt < since) sawOlder = true;
              for (const c of [top, ...(top.reply_list ?? [])]) {
                const at = toDate(c.create_time);
                if (!at || at < since || !c.text || c.owner) continue;
                out.push({
                  platform: "tiktok",
                  kind: "comment",
                  externalId: String(c.comment_id),
                  authorExternalId: c.unique_identifier ?? c.user_id ?? c.username ?? null,
                  authorName: c.username ?? null,
                  text: String(c.text),
                  permalink: video.share_url ?? null,
                  postText: excerpt(video.caption),
                  occurredAt: at,
                });
              }
            }
            commentCursor =
              body.data?.has_more && comments.length > 0 ? String(body.data.cursor) : null;
            if (!commentCursor || sawOlder) break;
          }
        }
        return out;
      },
    },
  ];
}

/** TikTok's tokens last a day, so they are renewed with the longer-lived refresh token. */
export async function refreshTikTokToken(
  params: { clientId: string; clientSecret: string; refreshToken: string },
  fetchImpl: FetchLike = fetch
): Promise<{ token: string; refreshToken: string; expiresAt: Date }> {
  const body = await requestJson(
    new URL(`${TIKTOK}/tt_user/oauth2/refresh_token/`),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: params.clientId,
        client_secret: params.clientSecret,
        grant_type: "refresh_token",
        refresh_token: params.refreshToken,
      }),
    },
    fetchImpl,
    [params.clientSecret, params.refreshToken]
  );
  if (!body.data?.access_token) throw new SocialApiError("TikTok did not return a new token.");
  return {
    token: body.data.access_token,
    refreshToken: body.data.refresh_token ?? params.refreshToken,
    expiresAt: new Date(Date.now() + Number(body.data.expires_in ?? 86_400) * 1000),
  };
}

export function getSocialParts(cred: SocialCredentials, fetchImpl: FetchLike = fetch): SocialPart[] {
  switch (cred.platform) {
    case "facebook":
      return facebookParts(cred, fetchImpl);
    case "instagram":
      return instagramParts(cred, fetchImpl);
    case "youtube":
      return youtubeParts(cred, fetchImpl);
    case "tiktok":
      return tiktokParts(cred, fetchImpl);
  }
}

/** Asks the platform whose page this is. Returns the page's own name. */
export async function getSocialPageName(
  cred: SocialCredentials,
  fetchImpl: FetchLike = fetch
): Promise<string> {
  let name: string | undefined;
  if (cred.platform === "facebook") {
    name = (await metaGet(cred, fetchImpl)(cred.accountId, { fields: "id,name" })).name;
  } else if (cred.platform === "instagram") {
    name = (await metaGet(cred, fetchImpl)(cred.accountId, { fields: "id,username" })).username;
  } else if (cred.platform === "tiktok") {
    const body = await tiktokGet(cred, fetchImpl)("/business/get/", {
      fields: JSON.stringify(["username", "display_name"]),
    });
    name = body.data?.display_name ?? body.data?.username;
  } else {
    const url = new URL(`${YOUTUBE}/channels`);
    url.searchParams.set("part", "snippet");
    url.searchParams.set("id", cred.accountId);
    const body = await requestJson(url, { headers: { "X-Goog-Api-Key": cred.token } }, fetchImpl, [
      cred.token,
    ]);
    name = body.items?.[0]?.snippet?.title;
  }
  if (!name) throw new SocialApiError("No page was found for this ID.");
  return name;
}
