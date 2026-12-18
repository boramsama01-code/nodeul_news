import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 8,
  connectionTimeoutMillis: 3000,
  idleTimeoutMillis: 30000,
});
pool.on("error", () => console.error("Database idle connection failed; the next request will reconnect."));
export const db = drizzle(pool, { schema });

// Session advisory locks must use a direct PostgreSQL connection. Neon's
// pooled endpoint uses transaction pooling, which can change the backend
// session between queries while a crawl is still running.
export function crawlLockConnectionString(connectionString: string): string {
  const url = new URL(connectionString);
  if (!/^[^.]+-pooler\..+\.neon\.tech$/i.test(url.hostname)) return connectionString;
  url.hostname = url.hostname.replace(/-pooler\./i, ".");
  return url.toString();
}

export function createCrawlLockClient(): pg.Client {
  return new pg.Client({
    connectionString: crawlLockConnectionString(process.env.DATABASE_URL!),
    connectionTimeoutMillis: 10000,
    keepAlive: true,
    application_name: "nodeul-crawl-lock",
  });
}

export * from "./schema";
