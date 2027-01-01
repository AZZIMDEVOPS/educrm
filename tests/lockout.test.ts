import "../src/db/load-env";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db, pool } from "../src/db";
import { users } from "../src/db/schema";
import {
  authenticateCredentials,
  LOCKOUT_DURATION_MINUTES,
  MAX_FAILED_LOGIN_ATTEMPTS,
} from "../src/server/auth/authenticate";
import { hashPassword, validatePasswordPolicy } from "../src/server/auth/password";

const TEST_EMAIL = `lockout-test-${Date.now()}@mec-test.local`;
const VALID_PASSWORD = "StrongTestPassword!9876";

before(async () => {
  const passwordHash = await hashPassword(VALID_PASSWORD);
  await db.insert(users).values({
    name: "Lockout Test Officer",
    email: TEST_EMAIL,
    passwordHash,
    role: "admissions_officer",
    status: "active",
  });
});

after(async () => {
  // Users with audit history are never hard-deleted (USR-01 + append-only audit_logs trigger)
  await db
    .update(users)
    .set({ status: "deactivated" })
    .where(eq(users.email, TEST_EMAIL));
  await pool.end();
});

test("password policy rejects short and common passwords", () => {
  assert.ok(validatePasswordPolicy("short123"));
  assert.ok(validatePasswordPolicy("password123"));
  assert.equal(validatePasswordPolicy("ValidLongPass!2027"), null);
});

test("account locks for 15 minutes after 5 failed attempts and blocks even the right password", async () => {
  const baseTime = new Date("2027-01-12T09:00:00Z");

  for (let i = 1; i <= MAX_FAILED_LOGIN_ATTEMPTS; i++) {
    const res = await authenticateCredentials(TEST_EMAIL, "WrongPassword!000", baseTime);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, 401);
      assert.equal(res.failedAttempts, i);
      assert.equal(res.locked, i === MAX_FAILED_LOGIN_ATTEMPTS);
    }
  }

  // 6th attempt with the CORRECT password during lockout must be rejected with 423
  const duringLockout = await authenticateCredentials(
    TEST_EMAIL,
    VALID_PASSWORD,
    new Date(baseTime.getTime() + 5 * 60_000)
  );
  assert.equal(duringLockout.ok, false);
  if (!duringLockout.ok) {
    assert.equal(duringLockout.status, 423);
    assert.equal(duringLockout.locked, true);
  }

  // After lockout expires, valid password succeeds and resets failedLoginCount to 0
  const afterLockout = await authenticateCredentials(
    TEST_EMAIL,
    VALID_PASSWORD,
    new Date(baseTime.getTime() + (LOCKOUT_DURATION_MINUTES + 1) * 60_000)
  );
  assert.equal(afterLockout.ok, true);

  const [refreshed] = await db
    .select()
    .from(users)
    .where(eq(users.email, TEST_EMAIL))
    .limit(1);
  assert.equal(refreshed.failedLoginCount, 0);
  assert.equal(refreshed.lockedUntil, null);
});
