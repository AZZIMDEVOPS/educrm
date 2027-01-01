import "../src/db/load-env";
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { desc, eq, inArray } from "drizzle-orm";
import { db, pool } from "../src/db";
import { auditLogs, users } from "../src/db/schema";
import { authenticateCredentials } from "../src/server/auth/authenticate";
import {
  DEMO_ACCOUNTS,
  isDemoAccessOpen,
  isDemoAccount,
  skipsTwoFactor,
} from "../src/server/auth/demo-access";
import { listDemoSignIns, signInAsDemo } from "../src/server/auth/demo-sign-in";
import { hashPassword } from "../src/server/auth/password";

const PASSWORD = "Demo-Access-Test!42";
const EMAILS = DEMO_ACCOUNTS.map((d) => d.email);
const HEAD = DEMO_ACCOUNTS[1];
const REAL_HEAD = `real-head-${Date.now()}@mec-test.local`;
const savedEnv = { APP_ENV: process.env.APP_ENV, DEMO: process.env.DEMO_SIGN_INS };

function setEnv(appEnv: string | undefined, demo: string | undefined) {
  if (appEnv === undefined) delete process.env.APP_ENV;
  else process.env.APP_ENV = appEnv;
  if (demo === undefined) delete process.env.DEMO_SIGN_INS;
  else process.env.DEMO_SIGN_INS = demo;
}

function runAccountsCommand(...args: string[]) {
  return spawnSync(
    process.platform === "win32" ? "npx.cmd" : "npx",
    ["tsx", "src/db/demo-accounts.ts", ...args],
    {
      encoding: "utf8",
      shell: process.platform === "win32",
      env: process.env,
      input: "",
    }
  );
}

before(async () => {
  await db.insert(users).values({
    email: REAL_HEAD,
    name: "Real Head",
    role: "head_of_admissions",
    passwordHash: await hashPassword(PASSWORD),
  });
  setEnv("staging", "on");
  // It must run on a server with nobody there to type anything.
  const res = runAccountsCommand();
  assert.equal(res.status, 0, res.stderr);
});

beforeEach(() => setEnv("staging", "on"));

after(async () => {
  setEnv("staging", "on");
  runAccountsCommand("--remove");
  setEnv(savedEnv.APP_ENV, savedEnv.DEMO);
  await db.update(users).set({ status: "deactivated" }).where(eq(users.email, REAL_HEAD));
  await pool.end();
});

test("the picker lists one demo account per role, Super Admin included, and no real account", async () => {
  const listed = await listDemoSignIns();
  assert.deepEqual(listed.map((d) => d.email), EMAILS);
  assert.equal(new Set(listed.map((d) => d.role)).size, 6);
  assert.equal(listed[0].role, "super_admin");
});

test("it is on only on staging with the switch on, and is checked on the server", async () => {
  for (const [appEnv, demo] of [
    ["staging", undefined],
    ["staging", ""],
    ["staging", "off"],
    ["production", "on"],
    ["local", "on"],
    ["", "on"],
    [undefined, "on"],
  ]) {
    setEnv(appEnv, demo);
    const label = `APP_ENV=${appEnv} DEMO_SIGN_INS=${demo}`;
    assert.equal(isDemoAccessOpen(), false, label);
    assert.deepEqual(await listDemoSignIns(), [], label);
    assert.equal(await signInAsDemo(HEAD.email), null, label);
    assert.equal(skipsTwoFactor(HEAD), false, label);
  }
});

test("a demo sign-in is logged, and a real account can never be opened this way", async () => {
  const account = await signInAsDemo(HEAD.email);
  assert.equal(account?.role, "head_of_admissions");
  assert.equal(skipsTwoFactor(HEAD), true);
  const [log] = await db
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.userEmail, HEAD.email))
    .orderBy(desc(auditLogs.createdAt))
    .limit(1);
  assert.equal(log.action, "auth.login");
  assert.deepEqual(log.afterJson, { demoSignIn: true });

  for (const email of [REAL_HEAD, "admin@mec-test.local", "nobody@mecone.test", ""]) {
    assert.equal(await signInAsDemo(email), null, email);
  }
  const real = await authenticateCredentials(REAL_HEAD, PASSWORD);
  assert.ok(real.ok);
  assert.equal(real.needs2faSetup, true);
});

test("a demo address with another role, or deactivated, is not offered", async () => {
  assert.equal(isDemoAccount({ email: HEAD.email, role: "super_admin" }), false);
  await db.update(users).set({ role: "super_admin" }).where(eq(users.email, HEAD.email));
  await db.update(users).set({ status: "deactivated" }).where(eq(users.email, EMAILS[2]));
  assert.equal(await signInAsDemo(HEAD.email), null);
  assert.equal(await signInAsDemo(EMAILS[2]), null);

  // Running the command again puts them back.
  assert.equal(runAccountsCommand().status, 0);
  assert.equal((await listDemoSignIns()).length, 6);
});

test("demo accounts have no password, and one set by other means does not work", async () => {
  const rows = await db.select().from(users).where(inArray(users.email, EMAILS));
  assert.ok(rows.every((u) => u.passwordHash === null));
  await db
    .update(users)
    .set({ passwordHash: await hashPassword(PASSWORD) })
    .where(eq(users.email, HEAD.email));
  assert.equal((await authenticateCredentials(HEAD.email, PASSWORD)).ok, false);
});
