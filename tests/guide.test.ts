import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { ALL_ROLES, GUIDE_MODULES, GUIDE_ROLES, guideHrefFor } from "../src/content/guide";
import { getNavItemsForRole } from "../src/server/auth/rbac";

const OPEN_TO_ALL = ["/enquire", "/apply", "/account"];

test("the guide never sends a role to a page it cannot open", () => {
  for (const m of GUIDE_MODULES) {
    if (!m.href || OPEN_TO_ALL.includes(m.href)) continue;
    for (const role of m.roles) {
      const pages = getNavItemsForRole(role).map((n) => n.href);
      assert.ok(pages.includes(m.href), `${role} cannot open ${m.href} (guide section ${m.id})`);
    }
  }
});

test("every menu page has a guide section that its users can see", () => {
  for (const role of ALL_ROLES) {
    for (const item of getNavItemsForRole(role)) {
      const id = guideHrefFor(item.href).split("#")[1];
      const section = GUIDE_MODULES.find((m) => m.id === id);
      assert.ok(section, `${item.href} has no guide section`);
      assert.ok(section.roles.includes(role), `${role} does not see the guide for ${item.href}`);
    }
  }
});

test("how-tos are for roles that see their section, and unfinished modules have no page", () => {
  assert.equal(new Set(GUIDE_MODULES.map((m) => m.id)).size, GUIDE_MODULES.length);
  assert.deepEqual(Object.keys(GUIDE_ROLES).sort(), [...ALL_ROLES].sort());
  for (const m of GUIDE_MODULES) {
    if (m.status !== "live") assert.equal(m.href, undefined, m.id);
    for (const h of m.howTos) {
      assert.ok(h.steps.length > 0, h.title);
      for (const r of h.roles ?? []) assert.ok(m.roles.includes(r), `${m.id}: ${h.title}`);
    }
  }
});

test("the guide holds no sign-in details", () => {
  const text = fs.readFileSync("src/content/guide.ts", "utf8");
  assert.doesNotMatch(text, /@mecone\.test|@mec-test\.local/);
});
