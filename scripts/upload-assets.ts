import { readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createS3ChunkStorage } from "@neon/durable-streams/s3";
const directory = process.argv[2] ?? "dist";
const store = createS3ChunkStorage({
  endpoint: process.env.AWS_ENDPOINT_URL_S3!,
  region: process.env.AWS_REGION!,
  bucket: "durable-chat-web",
});
const hash = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
try {
  for (const file of await readdir(`${directory}/assets`)) {
    const key = `assets/${file}`,
      bytes = await readFile(`${directory}/${key}`);
    let existing: Buffer | undefined;
    try {
      existing = await store.get(key, 4 * 1024 * 1024);
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "ChunkNotFoundError")
        throw error;
    }
    if (existing && hash(existing) !== hash(bytes))
      throw new Error(`Refusing to overwrite immutable asset ${key}`);
    if (!existing) await store.put(key, bytes);
    if (hash(await store.get(key, 4 * 1024 * 1024)) !== hash(bytes))
      throw new Error(`Asset verification failed: ${key}`);
  }
  console.log("Verified immutable web assets in Neon Object Storage.");
} finally {
  store.close();
}
