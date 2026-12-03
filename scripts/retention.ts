import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import {
  inspectInstallation,
  inspectReclamation,
  beginRecovery,
  configureReclamation,
  verifyRecovery,
  finishRecovery,
} from "@neon/durable-streams/operations";
import type { Pool } from "pg";
import type { createS3ChunkStorage } from "@neon/durable-streams/s3";
/** Trusted operator step; never call this from the runtime Function. */
export async function configureRetention(
  pool: Pool,
  objects: ReturnType<typeof createS3ChunkStorage>,
  environmentId: string,
) {
  const policy = await inspectReclamation(pool, { schema: "durable_streams" });
  if (policy.supported && policy.enabled) return;
  await mkdir(".deployment", { recursive: true });
  const file = `.deployment/retention-${environmentId}.json`;
  let receipt: { operationId: string; token?: string; complete?: boolean };
  try {
    receipt = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    receipt = { operationId: randomUUID() };
  }
  const save = () => writeFile(file, JSON.stringify(receipt), { mode: 0o600 });
  await save();
  const installation = await inspectInstallation(pool, {
    schema: "durable_streams",
  });
  if (!receipt.token) {
    const result = await beginRecovery(pool, {
      schema: "durable_streams",
      operationId: receipt.operationId,
      expectedInstallationId: installation.id,
      expectedServingEpoch: installation.serving_epoch,
      environmentId,
      storageIdentity: objects.identity,
    });
    receipt.token = result.token;
    await save();
  }
  // This demo supports current-state recovery, and enables irreversible expiration cleanup.
  await configureReclamation(pool, {
    schema: "durable_streams",
    token: receipt.token,
    enabled: true,
  });
  while (
    !(
      await verifyRecovery(pool, {
        schema: "durable_streams",
        token: receipt.token,
        objects,
        maxChunks: 64,
      })
    ).complete
  ) {}
  await finishRecovery(pool, {
    schema: "durable_streams",
    token: receipt.token,
  });
  receipt.complete = true;
  await save();
  console.log(
    "Enabled expiration cleanup; historical restores require matching object backups.",
  );
}
