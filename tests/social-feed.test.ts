import "../src/db/load-env";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { db, pool } from "../src/db";
import {
  activities,
  applications,
  consents,
  families,
  guardians,
  inAppAlerts,
  socialConnections,
  socialItems,
  systemSettings,
  tasks,
} from "../src/db/schema";
import { getPipelineData } from "../src/server/services/pipeline-service";
import { ForbiddenError } from "../src/server/services/family-service";
import { DuplicateMatchError } from "../src/server/services/inbound-email-service";
import { executeFamilyMerge, undoFamilyMerge } from "../src/server/services/merge-service";
import {
  connectSocialPage,
  disconnectSocialPage,
  listSocialConnections,
  saveSocialRules,
} from "../src/server/services/social-connection-service";
import {
  addSocialItemByHand,
  addSocialItemToFamily,
  addSocialItemToPipeline,
  dismissSocialItem,
  getSocialFeed,
  markSocialItemReplied,
  syncSocialFeeds,
} from "../src/server/services/social-feed-service";
import type { SessionUser } from "../src/server/auth/session";
import { actorFor, makeFamily, otherOfficer, randomPhone } from "./helpers";

const PAGE_ID = "100200300400";
const TOKEN = "EAAtest-secret-token-123456";
const run = crypto.randomUUID().slice(0, 8);
const id = (name: string) => `${run}_${name}`;
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

let admin: SessionUser;
let hoa: SessionUser;
const requests: Array<{ url: string; headers: Record<string, string>; body?: string }> = [];

type Reply = unknown | ((url: URL) => unknown);
/** Answers by path. Anything not listed gets an empty list, as from a page with nothing on it. */
function fakeFetch(replies: Record<string, Reply>): typeof fetch {
  return (async (input: URL, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({
      url: url.href,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body as string | undefined,
    });
    const key = Object.keys(replies).find((k) => url.pathname.endsWith(k));
    const reply = key ? replies[key] : { data: [], items: [], code: 0 };
    const body = typeof reply === "function" ? reply(url) : reply;
    const failed = Boolean((body as { error?: unknown }).error);
    return new Response(JSON.stringify(body), { status: failed ? 400 : 200 });
  }) as typeof fetch;
}

const comment = (name: string, author: string | null, message: string, ago = 5) => ({
  id: id(name),
  message,
  created_time: minutesAgo(ago),
  permalink_url: `https://www.facebook.com/${PAGE_ID}/posts/1?comment_id=${name}`,
  ...(author ? { from: { id: id(author), name: author } } : {}),
});
const facebookPosts = (comments: unknown[]) => ({
  "/published_posts": { data: [{ id: "1", message: "Admissions open", comments: { data: comments } }] },
});
const itemFor = async (name: string) =>
  (await db.select().from(socialItems).where(eq(socialItems.externalId, id(name))))[0];

async function connectFacebook() {
  await db.delete(socialConnections);
  await connectSocialPage(
    "facebook",
    { accountId: PAGE_ID, token: TOKEN },
    admin,
    fakeFetch({ [`/${PAGE_ID}`]: { id: PAGE_ID, name: "Moi Educational Centre" } })
  );
}

before(async () => {
  admin = await actorFor("super_admin");
  hoa = await actorFor("head_of_admissions");
  await db.delete(systemSettings).where(eq(systemSettings.key, "social_feed_rules"));
});
after(async () => {
  await db.delete(socialConnections);
  await db.delete(systemSettings).where(eq(systemSettings.key, "social_feed_rules"));
  await pool.end();
});

test("only a Super Admin connects pages, and a refused token is not saved over a good one", async () => {
  await db.delete(socialConnections);
  await assert.rejects(
    () => connectSocialPage("facebook", { accountId: PAGE_ID, token: TOKEN }, hoa, fakeFetch({})),
    ForbiddenError
  );
  await assert.rejects(
    () => connectSocialPage("facebook", { accountId: "../me", token: TOKEN }, admin, fakeFetch({})),
    /is a number/
  );
  await connectFacebook();
  await assert.rejects(
    () =>
      connectSocialPage(
        "facebook",
        { accountId: PAGE_ID, token: "wrong-token-999" },
        admin,
        fakeFetch({ [`/${PAGE_ID}`]: { error: { message: "Bad token wrong-token-999" } } })
      ),
    (err: Error) => /not connected/.test(err.message) && !err.message.includes("wrong-token-999")
  );

  const [row] = await db.select().from(socialConnections);
  assert.equal(row.enabled, true);
  assert.ok(!row.tokenEncrypted!.includes(TOKEN), "token must be encrypted");
  const view = (await listSocialConnections()).find((c) => c.platform === "facebook")!;
  assert.equal(view.pageName, "Moi Educational Centre");
  assert.equal(view.hasToken, true);
  assert.ok(!JSON.stringify(view).includes(TOKEN));
});

test("comments are evaluated: leads reach the pipeline, the rest do not, and nothing comes in twice", async () => {
  await connectFacebook();
  const fetchImpl = fakeFetch(
    facebookPosts([
      comment("lead", "Jane Wanjiku", "How much is Grade 4? Call me on 0711 222 333", 9),
      comment("praise", "Peter Otieno", "Congratulations to our stars!", 8),
      comment("job", "Tom Kariuki", "Any vacancies for teachers? I can send my CV", 7),
      comment("vague", "Ann Njeri", "Where is the school located?", 6),
      comment("nameless", null, "Fees for PP1 please?", 5),
      { ...comment("own", "MEC", "Fees are on our website"), from: { id: PAGE_ID, name: "MEC" } },
    ])
  );
  // The number must be free for this run
  await db.update(guardians).set({ phonePrimary: null }).where(eq(guardians.phonePrimary, "+254711222333"));

  requests.length = 0;
  const first = await syncSocialFeeds({ fetchImpl });
  assert.deepEqual(first.problems, []);
  assert.equal(first.addedToPipeline, 1);
  assert.equal(first.needsReview, 2);
  assert.equal(first.notLeads, 2);
  for (const r of requests) {
    assert.ok(!r.url.includes(TOKEN), "the token must not be in an address");
    assert.equal(r.headers.Authorization, `Bearer ${TOKEN}`);
  }
  assert.equal(await itemFor("own"), undefined);
  assert.match((await itemFor("nameless")).reviewNote!, /did not say who/);

  const item = await itemFor("lead");
  assert.equal(item.status, "in_pipeline");
  const [app] = await db.select().from(applications).where(eq(applications.id, item.applicationId!));
  assert.equal(app.stage, "new");
  assert.equal(app.firstChannel, "social_media");
  assert.equal(app.firstSourceLabel, "Facebook comment");
  assert.ok(app.gradeId && app.sectionId && app.ownerId && app.firstResponseDueAt);
  assert.equal(app.firstRespondedAt, null);
  const [conn] = await db.select().from(socialConnections);
  assert.equal(app.createdAt.getTime(), conn.connectedAt!.getTime(), "clock starts at connection");
  const [parent] = await db.select().from(guardians).where(eq(guardians.familyId, item.familyId!));
  assert.equal(parent.name, "Jane Wanjiku");
  assert.equal(parent.phonePrimary, "+254711222333");
  assert.equal(parent.contactBasis, "contacted_by_social_media");
  const given = await db.select().from(consents).where(eq(consents.guardianId, parent.id));
  assert.equal(given.length, 0, "writing on social media is not a ticked consent");
  const [task] = await db.select().from(tasks).where(eq(tasks.applicationId, app.id));
  assert.equal(task.ownerId, app.ownerId);
  assert.equal(task.type, "call");

  const board = await getPipelineData(hoa, { channel: "social_media" });
  const card = board.columns.new.find((c) => c.applicationId === app.id);
  assert.equal(card?.firstSourceLabel, "Facebook comment");

  const second = await syncSocialFeeds({ fetchImpl });
  assert.equal(second.newItems, 0);
});

test("someone who writes again joins their own family, and a phone number they give is kept", async () => {
  await connectFacebook();
  await syncSocialFeeds({
    fetchImpl: fakeFetch(facebookPosts([comment("again1", "Rose Achieng", "Fees for Grade 1?", 30)])),
  });
  const first = await itemFor("again1");
  assert.equal(first.status, "in_pipeline");
  const phone = randomPhone();
  await syncSocialFeeds({
    fetchImpl: fakeFetch(
      facebookPosts([
        comment("again2", "Rose Achieng", `Please share details, my number is ${phone}`, 10),
        comment("again3", "Rose Achieng", "Lovely photos", 5),
      ])
    ),
  });
  const again = await itemFor("again2");
  assert.equal(again.familyId, first.familyId);
  assert.equal(again.applicationId, first.applicationId);
  assert.equal((await itemFor("again3")).status, "not_lead");
  const [parent] = await db.select().from(guardians).where(eq(guardians.familyId, first.familyId!));
  assert.equal(parent.phonePrimary, `+254${phone.slice(1)}`);
});

test("private messages are read together, and lead forms fill in the record", async () => {
  await connectFacebook();
  const formPhone = randomPhone();
  const message = (name: string, text: string, ago: number, from = id("chatter")) => ({
    id: id(name),
    message: text,
    created_time: minutesAgo(ago),
    from: { id: from, name: "Mary Chebet" },
  });
  const result = await syncSocialFeeds({
    fetchImpl: fakeFetch({
      "/conversations": {
        data: [
          {
            id: "t1",
            updated_time: minutesAgo(1),
            link: "/moieducationalcentre/inbox/1",
            messages: {
              data: [
                message("dm3", "Hello Mary, thank you", 1, PAGE_ID),
                message("dm2", "for grade 7, do you have boarding?", 2),
                message("dm1", "Good morning", 3),
              ],
            },
          },
        ],
      },
      "/leadgen_forms": { data: [{ id: "555", name: "January intake" }] },
      "/555/leads": {
        data: [
          {
            id: id("form"),
            created_time: minutesAgo(4),
            field_data: [
              { name: "full_name", values: ["Samuel Kiprono"] },
              { name: "phone_number", values: [formPhone] },
              { name: "child_name", values: ["Joy Kiprono"] },
              { name: "grade", values: ["Grade 1"] },
            ],
          },
        ],
      },
    }),
  });
  assert.deepEqual(result.problems, []);
  const [dm1, dm2] = [await itemFor("dm1"), await itemFor("dm2")];
  assert.equal(dm2.status, "in_pipeline");
  assert.equal(dm1.familyId, dm2.familyId, "the greeting before it belongs to the same lead");
  assert.equal(dm2.permalink, "https://www.facebook.com/moieducationalcentre/inbox/1");
  const [history] = await db.select().from(activities).where(eq(activities.id, dm2.activityId!));
  assert.equal(history.body, "Good morning\nfor grade 7, do you have boarding?");
  assert.equal(await itemFor("dm3"), undefined);

  const form = await itemFor("form");
  assert.equal(form.status, "in_pipeline");
  const [parent] = await db.select().from(guardians).where(eq(guardians.familyId, form.familyId!));
  assert.equal(parent.name, "Samuel Kiprono");
  assert.equal(parent.phonePrimary, `+254${formPhone.slice(1)}`);
  const board = await getPipelineData(hoa, { q: "Joy Kiprono" });
  const card = board.columns.new.find((c) => c.applicationId === form.applicationId);
  assert.equal(card?.gradeName, "Grade 1");
});

test("a number that another family already has waits for a person", async () => {
  await connectFacebook();
  const known = await makeFamily(hoa);
  const [parent] = await db.select().from(guardians).where(eq(guardians.familyId, known.familyId));
  await syncSocialFeeds({
    fetchImpl: fakeFetch(
      facebookPosts([comment("known", "J K", `Fees for Grade 4? ${parent.phonePrimary}`)])
    ),
  });
  const item = await itemFor("known");
  assert.equal(item.status, "needs_review");
  assert.deepEqual(item.candidateFamilyIds, [known.familyId]);

  const feed = await getSocialFeed({ tab: "needs_review", limit: 300 }, hoa);
  assert.equal(feed.items.find((i) => i.id === item.id)?.candidates[0].id, known.familyId);
  await assert.rejects(
    () => addSocialItemToPipeline(item.id, { parentName: "J K", phone: parent.phonePrimary }, hoa),
    DuplicateMatchError
  );
  const added = await addSocialItemToFamily(item.id, known.familyId, hoa);
  assert.equal(added.applicationId, known.applicationId);
  await assert.rejects(() => addSocialItemToFamily(item.id, known.familyId, hoa), /already in the pipeline/);
});

test("the owner records a reply made on the page, which stops the clock; another officer cannot", async () => {
  await connectFacebook();
  await syncSocialFeeds({
    fetchImpl: fakeFetch(facebookPosts([comment("reply", "Lucy Wairimu", "Is admission still open?")])),
  });
  const item = await itemFor("reply");
  const [app] = await db.select().from(applications).where(eq(applications.id, item.applicationId!));
  const owner = { ...(await actorFor("admissions_officer")), id: app.ownerId! };
  const other = await otherOfficer(app.ownerId);
  await assert.rejects(() => markSocialItemReplied(item.id, other), ForbiddenError);

  const replied = await markSocialItemReplied(item.id, owner);
  assert.ok(replied.repliedAt);
  const [answered] = await db.select().from(applications).where(eq(applications.id, app.id));
  assert.ok(answered.firstRespondedAt);
  assert.equal(answered.stage, "new", "stages only move through the pipeline");
  const rows = await db.select().from(tasks).where(eq(tasks.applicationId, app.id));
  assert.equal(rows.find((t) => t.taskKind === "social_reply")?.status, "completed");
  assert.equal(rows.filter((t) => t.status === "open").length, 1, "always one next step");
  const history = await db
    .select()
    .from(activities)
    .where(and(eq(activities.applicationId, app.id), eq(activities.direction, "outbound")));
  assert.equal(history.length, 1);
  await markSocialItemReplied(item.id, owner);
  const rowsAfter = await db.select().from(tasks).where(eq(tasks.applicationId, app.id));
  assert.equal(rowsAfter.length, rows.length, "recording it twice changes nothing");
});

test("adding by hand works without any connection, and only admins sort the feed", async () => {
  await disconnectSocialPage("facebook", admin);
  for (const role of ["admissions_officer", "marketing", "leadership", "front_office"] as const) {
    const actor = await actorFor(role);
    await assert.rejects(() => getSocialFeed({ tab: "all" }, actor), ForbiddenError, role);
    await assert.rejects(
      () =>
        addSocialItemByHand({ platform: "linkedin", kind: "comment", authorName: "A", text: "Fees?" }, actor),
      ForbiddenError,
      role
    );
  }
  const name = `Grace ${run}`;
  const lead = await addSocialItemByHand(
    { platform: "linkedin", kind: "message", authorName: name, text: "Fees for PP2?" },
    hoa
  );
  assert.equal(lead.outcome, "in_pipeline");
  const again = await addSocialItemByHand(
    { platform: "linkedin", kind: "message", authorName: name.toUpperCase(), text: "Any slots in PP2?" },
    hoa
  );
  assert.equal(again.outcome, "needs_review", "the same name is only a hint");
  assert.deepEqual(again.item.candidateFamilyIds, [lead.item.familyId]);

  await assert.rejects(
    () =>
      addSocialItemByHand(
        { platform: "tiktok", kind: "comment", authorName: "X", text: "Hi", link: "javascript:alert(1)" },
        hoa
      ),
    /https/
  );

  const no = await dismissSocialItem(again.item.id, hoa);
  assert.equal(no.status, "dismissed");
  const back = await addSocialItemToPipeline(again.item.id, { parentName: name, childName: "Amani" }, hoa);
  assert.equal(back.status, "in_pipeline", "a mistake can be put right");
});

test("with automatic adding off, clear leads wait; the score can be raised", async () => {
  await connectFacebook();
  await assert.rejects(() => saveSocialRules({ autoAdd: true, leadScore: 60 }, hoa), ForbiddenError);
  await assert.rejects(() => saveSocialRules({ autoAdd: true, leadScore: 5 }, admin), /between/);
  await saveSocialRules({ autoAdd: false, leadScore: 50 }, admin);
  await syncSocialFeeds({
    fetchImpl: fakeFetch(facebookPosts([comment("manual", "Eve Moraa", "Fees for Grade 1?")])),
  });
  assert.equal((await itemFor("manual")).status, "needs_review");
  await saveSocialRules({ autoAdd: true, leadScore: 50 }, admin);
});

test("a run stops at its limit and the rest come in next time", async () => {
  await connectFacebook();
  const fetchImpl = fakeFetch(
    facebookPosts([1, 2, 3].map((n) => comment(`cap${n}`, `Cap Parent${n}`, "Fees for Grade 1?", 10 - n)))
  );
  const first = await syncSocialFeeds({ fetchImpl, maxNewLeads: 2 });
  assert.equal(first.addedToPipeline, 2);
  assert.equal(first.limitReached, true);
  assert.equal(await itemFor("cap3"), undefined);
  const second = await syncSocialFeeds({ fetchImpl });
  assert.equal(second.addedToPipeline, 1);
});

test("one part failing does not stop the others, and a dead page raises an alert", async () => {
  await connectFacebook();
  const partly = await syncSocialFeeds({
    fetchImpl: fakeFetch({
      ...facebookPosts([comment("partly", "Ida Naliaka", "Fees for Grade 1?")]),
      "/conversations": { error: { message: "(#200) Requires pages_messaging permission" } },
    }),
  });
  assert.equal(partly.addedToPipeline, 1);
  assert.match(partly.problems.join(), /Messenger messages.*pages_messaging/);

  await db.delete(inAppAlerts).where(like(inAppAlerts.dedupeKey, "social_failing:%"));
  const dead = fakeFetch({
    "/published_posts": { error: { message: "Session has expired" } },
    "/conversations": { error: { message: "Session has expired" } },
    "/leadgen_forms": { error: { message: "Session has expired" } },
  });
  for (let i = 0; i < 4; i++) await syncSocialFeeds({ fetchImpl: dead });
  const alerts = await db
    .select()
    .from(inAppAlerts)
    .where(like(inAppAlerts.dedupeKey, "social_failing:%"));
  assert.equal(alerts.length, 1);
});

test("Instagram uses the Facebook token, YouTube its key, and TikTok renews its own token", async () => {
  await connectFacebook();
  await connectSocialPage(
    "instagram",
    { accountId: "17841400000" },
    admin,
    fakeFetch({ "/17841400000": { id: "17841400000", username: "moieducentre" } })
  );
  await connectSocialPage(
    "youtube",
    { accountId: "UCabcdefghijklmnopqrstuv", token: "yt-key-123456" },
    admin,
    fakeFetch({ "/channels": { items: [{ snippet: { title: "MEC TV" } }] } })
  );
  await connectSocialPage(
    "tiktok",
    {
      accountId: "open-id-123456",
      token: "tt-old-token",
      refreshToken: "tt-refresh",
      clientId: "app1",
      clientSecret: "tt-app-secret",
    },
    admin,
    fakeFetch({ "/business/get/": { code: 0, data: { display_name: "MEC" } } })
  );
  await db
    .update(socialConnections)
    .set({ tokenExpiresAt: new Date() })
    .where(eq(socialConnections.platform, "tiktok"));

  requests.length = 0;
  const result = await syncSocialFeeds({
    fetchImpl: fakeFetch({
      "/media": {
        data: [
          {
            caption: "Open day",
            permalink: "https://www.instagram.com/p/abc/",
            comments: {
              data: [
                {
                  id: id("ig"),
                  text: "Fees for PP1?",
                  timestamp: minutesAgo(3),
                  username: `mum_${run}`,
                },
              ],
            },
          },
        ],
      },
      "/commentThreads": {
        items: [
          {
            snippet: {
              videoId: "vid1",
              topLevelComment: {
                id: id("yt"),
                snippet: {
                  textDisplay: "Naomba kujua karo ya Grade 1",
                  authorDisplayName: "@baba",
                  authorChannelId: { value: id("baba") },
                  publishedAt: minutesAgo(3),
                },
              },
            },
          },
        ],
      },
      "/youtube/v3/videos": { items: [{ id: "vid1", snippet: { title: "Our school" } }] },
      "/refresh_token/": {
        code: 0,
        data: { access_token: "tt-new-token", refresh_token: "tt-refresh2", expires_in: 86400 },
      },
      "/business/video/list/": {
        code: 0,
        data: {
          videos: [{ item_id: "9", caption: "Sports", share_url: "https://www.tiktok.com/@moieducentre/video/9" }],
          has_more: false,
        },
      },
      "/business/comment/list/": {
        code: 0,
        data: {
          comments: [
            {
              comment_id: id("tt"),
              text: "How much is grade 1",
              username: "kevo",
              unique_identifier: id("kevo"),
              create_time: String(Math.floor(Date.now() / 1000) - 60),
              owner: false,
            },
          ],
          has_more: false,
        },
      },
    }),
  });
  assert.deepEqual(result.problems, []);
  assert.equal(result.pagesRead, 4);
  assert.equal(result.addedToPipeline, 3);
  assert.equal((await itemFor("yt")).postText, "Our school");
  assert.equal((await itemFor("tt")).status, "in_pipeline");
  assert.equal((await itemFor("ig")).authorName, `mum_${run}`);

  const sent = requests.map((r) => ({ ...r, host: new URL(r.url).pathname }));
  const ig = sent.find((r) => r.host.endsWith("/media"))!;
  assert.equal(ig.headers.Authorization, `Bearer ${TOKEN}`);
  const tt = sent.find((r) => r.host.endsWith("/business/video/list/"))!;
  assert.equal(tt.headers["Access-Token"], "tt-new-token");
  for (const r of requests) assert.doesNotMatch(r.url, /yt-key|tt-new|tt-old|EAAtest/);
});

test("text that did not become a lead is deleted after 30 days; leads keep theirs", async () => {
  await connectFacebook();
  await syncSocialFeeds({
    fetchImpl: fakeFetch(
      facebookPosts([
        comment("old", "Old Fan", "Great school!"),
        comment("oldlead", "Old Lead", "Fees for Grade 1?"),
      ])
    ),
  });
  const longAgo = new Date(Date.now() - 31 * 86_400_000);
  for (const name of ["old", "oldlead"]) {
    await db.update(socialItems).set({ createdAt: longAgo }).where(eq(socialItems.externalId, id(name)));
  }
  await syncSocialFeeds({ fetchImpl: fakeFetch({}) });
  const old = await itemFor("old");
  assert.equal(old.bodyText, null);
  assert.equal(old.authorName, null);
  assert.ok(old.contentPurgedAt);
  assert.equal((await itemFor("oldlead")).bodyText, "Fees for Grade 1?");
});

test("social items follow a family merge and come back when it is undone", async () => {
  const target = await makeFamily(hoa);
  const source = await addSocialItemByHand(
    { platform: "facebook", kind: "message", authorName: `Merge ${run}`, text: "Fees for Grade 1?" },
    hoa
  );
  const sourceId = source.item.familyId!;
  const merge = await executeFamilyMerge({
    sourceFamilyId: sourceId,
    targetFamilyId: target.familyId,
    actor: hoa,
  });
  const at = async () =>
    (await db.select().from(socialItems).where(eq(socialItems.id, source.item.id)))[0].familyId;
  assert.equal(await at(), target.familyId);
  await undoFamilyMerge({ mergeId: merge.id, actor: hoa });
  assert.equal(await at(), sourceId);
  const [fam] = await db.select().from(families).where(eq(families.id, sourceId));
  assert.equal(fam.status, "active");
});
