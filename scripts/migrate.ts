import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { migrate } from "@neon/durable-streams/migrations";
import { configureRetention } from "./retention";
import { createS3ChunkStorage } from "@neon/durable-streams/s3";

for (const key of [
  "DATABASE_URL_UNPOOLED",
  "NEON_BRANCH_ID",
  "AWS_ENDPOINT_URL_S3",
  "AWS_REGION",
]) {
  if (!process.env[key])
    throw new Error(`Missing initialization configuration: ${key}`);
}
const database = new URL(process.env.DATABASE_URL_UNPOOLED!);
database.searchParams.set("sslmode", "verify-full");
const pool = new Pool({
  connectionString: database.href,
  max: 1,
  connectionTimeoutMillis: 10_000,
});
const objects = createS3ChunkStorage({
  endpoint: process.env.AWS_ENDPOINT_URL_S3!,
  region: process.env.AWS_REGION!,
  bucket: "durable-streams",
});
try {
  await migrate(pool, {
    schema: "durable_streams",
    environmentId: process.env.NEON_BRANCH_ID!,
    storageIdentity: objects.identity,
  });
  await pool.query("BEGIN");
  try {
    await pool.query(
      await readFile(
        new URL("../migrations/001_chat.sql", import.meta.url),
        "utf8",
      ),
    );
    await pool.query("COMMIT");
  } catch (error) {
    await pool.query("ROLLBACK");
    throw error;
  }
  await configureRetention(pool, objects, process.env.NEON_BRANCH_ID!);
  console.log("Durable Streams and chat schema initialized.");
} finally {
  objects.close();
  await pool.end();
}
