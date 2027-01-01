import "../src/db/load-env";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { db, pool, resolveDatabaseUrl } from "../src/db/index";
import { users } from "../src/db/schema";
import { hashPassword } from "../src/server/auth/password";

const OFFICIAL_USERS = [
  {
    name: "SUPER ADMIN - ICT Officer",
    email: "ict@moieducentre.ac.ke",
    role: "super_admin" as const,
    sectionSlugs: ["pre-school", "primary", "junior", "senior", "cambridge"],
  },
  {
    name: "COO",
    email: "coo@moieducentre.ac.ke",
    role: "leadership" as const,
    sectionSlugs: ["pre-school", "primary", "junior", "senior", "cambridge"],
  },
  {
    name: "ADMIN",
    email: "admin@moieducentre.ac.ke",
    role: "head_of_admissions" as const,
    sectionSlugs: ["pre-school", "primary", "junior", "senior", "cambridge"],
  },
  {
    name: "COMMUNICATIONS/ICT OFFICER",
    email: "comms@moieducentre.ac.ke",
    role: "marketing" as const,
    sectionSlugs: ["pre-school", "primary", "junior", "senior", "cambridge"],
  },
  {
    name: "ADMISSIONS LIAISON OFFICER",
    email: "admsliaison@moieducentre.ac.ke",
    role: "admissions_officer" as const,
    sectionSlugs: ["pre-school", "primary", "junior", "senior", "cambridge"],
  },
  {
    name: "HR OFFICER",
    email: "hro@moieducentre.ac.ke",
    role: "hr_officer" as const,
    sectionSlugs: [],
  },
];

function runTsx(scriptPath: string) {
  const tsxCli = path.resolve(process.cwd(), "node_modules/tsx/dist/cli.mjs");
  execFileSync(process.execPath, [tsxCli, scriptPath], {
    stdio: "inherit",
    env: process.env,
  });
}

async function main() {
  const dbUrl = resolveDatabaseUrl(true);
  const isLocalFallback =
    !process.env.DATABASE_URL &&
    !process.env.POSTGRES_URL &&
    !process.env.DATABASE_URL_UNPOOLED &&
    !process.env.POSTGRES_URL_NON_POOLING;

  if (process.env.VERCEL === "1" && isLocalFallback) {
    console.log(
      "[setup-production-db] No DATABASE_URL/POSTGRES_URL configured on Vercel yet; skipping DB bootstrap during build."
    );
    return;
  }

  console.log("[setup-production-db] Running migrations, triggers, baseline seed & official accounts...");
  console.log(`[setup-production-db] Target host: ${new URL(dbUrl).host}`);

  runTsx("src/db/migrate.ts");
  runTsx("src/db/apply-triggers.ts");
  runTsx("src/db/seed.ts");

  const initialPassword = process.env.INITIAL_STAFF_PASSWORD?.trim() || "123";
  const passwordHash = await hashPassword(initialPassword);

  for (const staff of OFFICIAL_USERS) {
    await db
      .insert(users)
      .values({
        name: staff.name,
        email: staff.email,
        passwordHash,
        role: staff.role,
        status: "active",
        sectionSlugs: staff.sectionSlugs,
      })
      .onConflictDoNothing({ target: users.email });
  }

  console.log("[setup-production-db] All 6 official staff accounts ensured cleanly.");
  await pool.end();
}

main().catch(async (err) => {
  console.error("[setup-production-db] Failed:", err);
  await pool.end().catch(() => {});
  process.exit(1);
});
