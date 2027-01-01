import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Runs the automated test suite against the dedicated `mec_one_test` database
 * and an isolated temporary uploads directory so the local dev database (`mec_one`)
 * is never polluted with test families.
 */
const testDbUrl =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5432/mec_one_test";

const testUploadsDir = path.join(os.tmpdir(), "mec-one-test-uploads");
fs.mkdirSync(testUploadsDir, { recursive: true });

const testFiles = [
  "tests/migrate.test.ts",
  "tests/rbac.test.ts",
  "tests/lockout.test.ts",
  "tests/demo-access.test.ts",
  "tests/guide.test.ts",
  "tests/db-triggers.test.ts",
  "tests/enquiry.test.ts",
  "tests/family-record.test.ts",
  "tests/public-enquire.test.ts",
  "tests/application-form.test.ts",
  "tests/qr-and-referrals.test.ts",
  "tests/parent-import.test.ts",
  "tests/family-flags.test.ts",
  "tests/data-requests.test.ts",
  "tests/milestone-2b.test.ts",
  "tests/milestone-3-pipeline.test.ts",
  "tests/milestone-4-my-day.test.ts",
  "tests/milestone-5-dashboard.test.ts",
  "tests/milestone-6a-messaging.test.ts",
  "tests/milestone-6b1a-inbound-email.test.ts",
  "tests/milestone-6b1b-attachments-stops-bounces.test.ts",
  "tests/milestone-6b2-sequences.test.ts",
  "tests/milestone-6b4-smtp-imap.test.ts",
  "tests/milestone-6b4-mailbox-setup.test.ts",
  "tests/milestone-6c-bulk-email.test.ts",
  "tests/tester-emails.test.ts",
  "tests/visit-calendar.test.ts",
  "tests/milestone-6b3-weekly-digest.test.ts",
  "tests/social-evaluation.test.ts",
  "tests/social-feed.test.ts",
];

// Ensure test database has the latest migrations before running tests
const migrateRes = spawnSync(
  process.platform === "win32" ? "npx.cmd" : "npx",
  ["tsx", "src/db/migrate.ts"],
  {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: {
      ...process.env,
      DATABASE_URL: testDbUrl,
    },
  }
);
if ((migrateRes.status ?? 1) !== 0) {
  process.exit(migrateRes.status ?? 1);
}

const res = spawnSync(
  process.platform === "win32" ? "npx.cmd" : "npx",
  ["tsx", "--test", "--test-concurrency=1", ...testFiles],
  {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: {
      ...process.env,
      DATABASE_URL: testDbUrl,
      UPLOADS_DIR: testUploadsDir,
    },
  }
);

process.exit(res.status ?? 1);
