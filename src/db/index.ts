import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";
import * as schema from "./schema";

const globalForDb = globalThis as unknown as {
  pgPool?: Pool;
};

export function resolveDatabaseUrl(preferDirect = false): string {
  if (preferDirect) {
    return (
      process.env.DATABASE_URL_UNPOOLED ??
      process.env.POSTGRES_URL_NON_POOLING ??
      process.env.DATABASE_URL ??
      process.env.POSTGRES_URL ??
      "postgresql://postgres:postgres@localhost:5432/mec_one"
    );
  }
  return (
    process.env.DATABASE_URL_POOLED ??
    process.env.POSTGRES_URL ??
    process.env.DATABASE_URL ??
    "postgresql://postgres:postgres@localhost:5432/mec_one"
  );
}

export function buildPgPoolConfig(connectionString: string): PoolConfig {
  const isLocal =
    connectionString.includes("localhost") ||
    connectionString.includes("127.0.0.1") ||
    connectionString.includes("@db:");
  const disableSsl =
    process.env.DATABASE_SSL === "false" || connectionString.includes("sslmode=disable");
  const useSsl = !isLocal && !disableSsl;

  let normalizedUrl = connectionString;
  if (useSsl) {
    try {
      const parsed = new URL(connectionString);
      parsed.searchParams.delete("sslmode");
      normalizedUrl = parsed.toString();
    } catch {
      // Keep original connection string if URL parsing fails
    }
  }

  return {
    connectionString: normalizedUrl,
    max: isLocal ? 20 : process.env.VERCEL === "1" ? 5 : 8,
    idleTimeoutMillis: isLocal ? 30_000 : 15_000,
    connectionTimeoutMillis: isLocal ? 10_000 : 20_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
  };
}

const connectionString = resolveDatabaseUrl(false);

export const pool =
  globalForDb.pgPool ?? new Pool(buildPgPoolConfig(connectionString));

if (!globalForDb.pgPool) {
  pool.on("error", (err) => {
    console.error("[pg-pool] Unexpected idle client error:", err.message);
  });
}

if (process.env.NODE_ENV !== "production") {
  globalForDb.pgPool = pool;
}

export const db = drizzle(pool, { schema });
export type Database = typeof db;
