import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createS3ChunkStorage } from "@neon/durable-streams/s3";
const expected = process.env.NEON_TEST_BRANCH_ID;
if (
  !expected ||
  expected !== process.env.NEON_BRANCH_ID ||
  expected === "br-frosty-sunset-bgioxtua"
)
  throw new Error("Owned disposable Neon branch required");
const state = JSON.parse(
  await readFile(process.env.NEON_TEST_STATE_FILE!, "utf8"),
);
if (
  state.branchId !== expected ||
  !state.name.startsWith("ds-chat-ci-") ||
  state.deleted
)
  throw new Error("Test ownership receipt mismatch");
const url = new URL(process.env.DATABASE_URL!);
url.searchParams.set("sslmode", "verify-full");
const admin = new Pool({ connectionString: url.href, max: 1 });
try {
  if (process.argv.includes("--check-empty")) {
    const found = (
      await admin.query(
        "SELECT to_regnamespace('durable_chat') AS app,to_regnamespace('durable_streams') AS streams",
      )
    ).rows[0];
    assert.equal(found.app, null);
    assert.equal(found.streams, null);
    console.log("Fresh isolated Neon schemas verified.");
  } else {
    const { createChat, maintainChat, inspectChat } =
      await import("../server/chat");
    const { ensureStream, appendChunks, readRunMessage, closeStreams } =
      await import("../server/streams");
    const { pool } = await import("../server/db");
    const owned: string[] = [];
    const assets = createS3ChunkStorage({
      endpoint: process.env.AWS_ENDPOINT_URL_S3!,
      region: process.env.AWS_REGION!,
      bucket: "durable-chat-web",
    });
    try {
      await assets.put(
        "assets/prior-abcdefgh.js",
        Buffer.from("export const prior = true;"),
      );
    } finally {
      assets.close();
    }
    try {
      async function seed(
        terminal?: "complete" | "error" | "interrupted",
        poison = false,
      ) {
        const chat = await createChat();
        owned.push(chat.id);
        const record = (
          await admin.query("SELECT * FROM durable_chat.chats WHERE id=$1", [
            chat.id,
          ])
        ).rows[0];
        const id = randomUUID();
        await admin.query(
          "INSERT INTO durable_chat.runs(id,chat_id,request_id,prompt,state,owner,lease_until,next_sequence) VALUES($1,$2,$3,'Test prompt','running',$4,clock_timestamp()+interval '5 minutes',1)",
          [id, chat.id, randomUUID(), randomUUID()],
        );
        await ensureStream(chat.id, record.expires_at, `runs/${id}`);
        const metadata = {
          runId: id,
          state: terminal ?? "running",
          at: new Date().toISOString(),
        };
        const chunks = poison
          ? [{ type: "text-delta", id: "missing", delta: "invalid" }]
          : [
              {
                type: "start",
                messageId: id,
                messageMetadata: { ...metadata, state: "running" },
              },
              { type: "text-start", id: "text-1" },
              {
                type: "text-delta",
                id: "text-1",
                delta: "Saved partial answer",
              },
              ...(terminal
                ? [
                    { type: "text-end", id: "text-1" },
                    {
                      type: "finish",
                      finishReason: terminal === "complete" ? "stop" : "error",
                      messageMetadata: metadata,
                    },
                  ]
                : []),
            ];
        await appendChunks(
          chat.id,
          id,
          0,
          chunks,
          `runs/${id}`,
          Boolean(terminal),
        );
        return { id, chat: record };
      }
      const broken = await seed(undefined, true);
      const partial = await seed();
      const complete = await seed("complete");
      const error = await seed("error");
      const interrupted = await seed("interrupted");
      const expired = await seed();
      await admin.query(
        "UPDATE durable_chat.chats SET expires_at=clock_timestamp()-interval '2 days' WHERE id=$1",
        [expired.chat.id],
      );
      const quota = `regression-${randomUUID()}`;
      await admin.query(
        "INSERT INTO durable_chat.quotas(key,used,created_at) VALUES($1,1,clock_timestamp()-interval '3 days')",
        [quota],
      );
      // Prepare complete fixtures before exposing expired leases to the real cron.
      await admin.query(
        "UPDATE durable_chat.runs SET lease_until=clock_timestamp()-interval '1 second' WHERE chat_id=ANY($1::uuid[]) AND state='running'",
        [owned],
      );
      const result = await maintainChat();
      assert.equal(result.failed, 1);
      // Cron may recover a healthy run concurrently; durable outcomes below are authoritative.
      for (const [entry, expectedState] of [
        [partial, "interrupted"],
        [complete, "complete"],
        [error, "error"],
        [interrupted, "interrupted"],
      ] as const) {
        const run = (
          await admin.query("SELECT state FROM durable_chat.runs WHERE id=$1", [
            entry.id,
          ])
        ).rows[0];
        assert.equal(run.state, expectedState);
        const message = await readRunMessage(entry.chat.id, entry.id);
        assert.equal(message?.metadata?.state, expectedState);
      }
      const snapshot = await inspectChat(partial.chat);
      assert.equal(snapshot.messages.at(-1)?.metadata?.state, "interrupted");
      assert.equal(
        snapshot.messages.at(-1)?.parts.find((part) => part.type === "text")
          ?.text,
        "Saved partial answer",
      );
      assert.equal(
        (
          await admin.query("SELECT id FROM durable_chat.chats WHERE id=$1", [
            expired.chat.id,
          ])
        ).rowCount,
        0,
      );
      assert.equal(
        (
          await admin.query(
            "SELECT key FROM durable_chat.quotas WHERE key=$1",
            [quota],
          )
        ).rowCount,
        0,
      );
      assert.equal(
        (
          await admin.query("SELECT state FROM durable_chat.runs WHERE id=$1", [
            broken.id,
          ])
        ).rows[0].state,
        "running",
      );
      assert.equal(
        (
          await admin.query(
            "SELECT enabled FROM durable_streams.reclamation_policy",
          )
        ).rows[0].enabled,
        true,
      );
      assert.equal(
        (
          await admin.query(
            "SELECT count(*)::int AS total FROM durable_streams.streams WHERE ttl_seconds IS NOT NULL",
          )
        ).rows[0].total,
        0,
      );
      console.log(
        "Verified isolated recovery, terminal reconciliation, expiry, cleanup policy, and partial-message replay on Neon.",
      );
    } finally {
      for (const id of owned)
        await admin.query("DELETE FROM durable_chat.chats WHERE id=$1", [id]);
      await closeStreams();
      await pool.end();
    }
  }
} finally {
  await admin.end();
}
