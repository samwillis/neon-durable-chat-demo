import { Pool, type PoolClient } from "pg";
import { attachDatabasePool } from "@neon/functions";

export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Function configuration: ${name}`);
  return value;
}
export function databaseUrl(name = "DATABASE_URL"): string {
  const url = new URL(required(name));
  url.searchParams.set("sslmode", "verify-full");
  return url.href;
}
export const pool = new Pool({
  connectionString: databaseUrl(),
  max: 5,
  connectionTimeoutMillis: 10_000,
  query_timeout: 20_000,
});
attachDatabasePool(pool);

export async function transaction<T>(
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout='5s'");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function takeQuota(
  client: PoolClient,
  key: string,
  limit: number,
): Promise<void> {
  const result = await client.query(
    `INSERT INTO durable_chat.quotas (key, used) VALUES ($1,1)
    ON CONFLICT (key) DO UPDATE SET used=durable_chat.quotas.used+1 WHERE durable_chat.quotas.used<$2 RETURNING used`,
    [key, limit],
  );
  if (!result.rowCount)
    throw new HttpError(
      429,
      "This public demo has reached its usage limit. Please try again later.",
    );
}
