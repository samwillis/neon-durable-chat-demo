import { createHash, randomBytes, randomUUID } from "node:crypto";
import { neon } from "@neon/ai-sdk-provider";
import { generateReply } from "./generation";
import { waitUntil } from "@neon/functions";
import { pool, transaction, takeQuota, HttpError } from "./db";
import {
  appendChunks,
  ensureStream,
  readRunMessage,
  type ChatIdentity,
} from "./streams";
import type { UIMessageChunk } from "ai";
import { modelContext, type ChatMessage, type RunState } from "../shared/chat";

export const MODEL = process.env.CHAT_MODEL ?? "claude-haiku-5-5";
const limit = (key: string, fallback: number, maximum: number) => {
  const value = Number(process.env[key] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum)
    throw new Error(`Invalid ${key}`);
  return value;
};
const dailyLimit = limit("CHAT_DAILY_TURN_LIMIT", 200, 2000);
const concurrencyLimit = limit("CHAT_CONCURRENT_RUN_LIMIT", 3, 10);
const RUN_LEASE_SECONDS = 180;
export type Run = {
  id: string;
  chat_id: string;
  request_id: string;
  prompt: string;
  state: RunState;
  owner: string | null;
  lease_until: Date | null;
  next_sequence: number;
  created_at: Date;
  expires_at: Date;
};

export async function createChat(): Promise<{
  capability: string;
  id: string;
}> {
  const capability = randomBytes(32).toString("base64url");
  const id = randomUUID();
  const expiresAt = await transaction(async (client) => {
    await takeQuota(
      client,
      `new-chat:${new Date().toISOString().slice(0, 13)}`,
      100,
    );
    const inserted = await client.query<{ expires_at: Date }>(
      "INSERT INTO durable_chat.chats(id,capability_hash) VALUES($1,$2) RETURNING expires_at",
      [id, createHash("sha256").update(capability).digest("hex")],
    );
    return inserted.rows[0].expires_at;
  });
  await ensureStream(id, expiresAt);
  return { capability, id };
}

export async function enqueueTurn(
  chat: ChatIdentity,
  requestId: string,
  text: string,
): Promise<{ runId: string; state: string }> {
  const run = await transaction(async (client) => {
    // This small demo serializes admissions to keep its fleet-wide spend/concurrency cap exact.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('durable-chat:admission',0))",
    );
    const existing = await client.query<Run>(
      "SELECT * FROM durable_chat.runs WHERE chat_id=$1 AND request_id=$2",
      [chat.id, requestId],
    );
    if (existing.rows[0]) {
      if (existing.rows[0].prompt !== text)
        throw new HttpError(
          409,
          "This request ID was already used for a different message.",
        );
      return existing.rows[0];
    }
    const active = await client.query(
      "SELECT chat_id FROM durable_chat.runs WHERE state IN ('queued','running')",
    );
    if (active.rows.some((row) => row.chat_id === chat.id))
      throw new HttpError(
        409,
        "Someone is already sending a reply in this chat.",
      );
    if (active.rowCount! >= concurrencyLimit)
      throw new HttpError(
        429,
        "The demo is busy. Please try again in a moment.",
      );
    const count = await client.query(
      "SELECT count(*)::int AS total FROM durable_chat.runs WHERE chat_id=$1",
      [chat.id],
    );
    if (count.rows[0].total >= 30)
      throw new HttpError(
        429,
        "This conversation has reached 30 turns. Start a new chat to keep going.",
      );
    await takeQuota(
      client,
      `turns:${new Date().toISOString().slice(0, 10)}`,
      dailyLimit,
    );
    await takeQuota(
      client,
      `chat-hour:${chat.id}:${new Date().toISOString().slice(0, 13)}`,
      20,
    );
    const inserted = await client.query<Run>(
      "INSERT INTO durable_chat.runs(id,chat_id,request_id,prompt) VALUES($1,$2,$3,$4) RETURNING *",
      [randomUUID(), chat.id, requestId, text],
    );
    await client.query(
      "UPDATE durable_chat.chats SET title=$2 WHERE id=$1 AND title='New conversation'",
      [chat.id, text.replace(/\s+/g, " ").slice(0, 64)],
    );
    return inserted.rows[0];
  });
  if (run.state === "queued") {
    await prepareRun(run);
    startRun(run.id);
  }
  return { runId: run.id, state: run.state };
}

const activeWork = new Set<Promise<unknown>>();
function startRun(id: string): void {
  const work = executeRun(id)
    .catch((error) =>
      console.error(
        "Generation worker failed",
        error instanceof Error ? error.name : "unknown",
      ),
    )
    .finally(() => activeWork.delete(work));
  activeWork.add(work);
  waitUntil(work);
}

async function prepareRun(run: Run): Promise<void> {
  const chat = (
    await pool.query<{ expires_at: Date }>(
      "SELECT expires_at FROM durable_chat.chats WHERE id=$1",
      [run.chat_id],
    )
  ).rows[0];
  if (!chat || chat.expires_at.getTime() <= Date.now())
    throw new Error("Chat expired");
  await ensureStream(run.chat_id, chat.expires_at, `runs/${run.id}`);
  await appendChunks(run.chat_id, `${run.id}:announced`, 0, [
    { runId: run.id },
  ]);
}
async function publish(
  run: Run,
  owner: string,
  chunks: UIMessageChunk[],
  terminal?: "complete" | "error",
): Promise<void> {
  await transaction(async (client) => {
    const locked = (
      await client.query<Run>(
        "SELECT * FROM durable_chat.runs WHERE id=$1 FOR UPDATE",
        [run.id],
      )
    ).rows[0];
    if (
      locked.state !== "running" ||
      locked.owner !== owner ||
      !locked.lease_until ||
      locked.lease_until.getTime() <= Date.now()
    )
      throw new Error("Generation lease expired");
    // The run lock fences both durable writes and recovery. Separate pools avoid nested-pool starvation.
    await appendChunks(
      run.chat_id,
      terminal ? `${run.id}:terminal` : run.id,
      terminal ? 0 : locked.next_sequence,
      chunks,
      `runs/${run.id}`,
      Boolean(terminal),
    );
    if (terminal)
      await client.query(
        "UPDATE durable_chat.runs SET state=$2,owner=NULL,lease_until=NULL,finished_at=clock_timestamp() WHERE id=$1",
        [run.id, terminal],
      );
    else
      await client.query(
        "UPDATE durable_chat.runs SET next_sequence=next_sequence+1 WHERE id=$1",
        [run.id],
      );
  });
}
async function notifyFinished(run: Run) {
  await appendChunks(run.chat_id, `${run.id}:finished`, 0, [{ runId: run.id }]);
}
async function runMessages(runs: Run[]): Promise<ChatMessage[]> {
  const messages: ChatMessage[] = [];
  for (const run of runs) {
    messages.push({
      id: run.request_id,
      role: "user",
      parts: [{ type: "text", text: run.prompt }],
      metadata: {
        runId: run.id,
        state: "complete",
        at: run.created_at.toISOString(),
      },
    });
    if (run.state === "queued" || run.state === "running") continue;
    const assistant = await readRunMessage(run.chat_id, run.id);
    if (!assistant || assistant.metadata?.state !== run.state)
      throw new Error("Durable generation terminal state mismatch");
    messages.push(assistant);
  }
  return messages;
}
async function executeRun(id: string): Promise<void> {
  const owner = randomUUID();
  const run = (
    await pool.query<Run>(
      "UPDATE durable_chat.runs SET state='running',owner=$2,lease_until=clock_timestamp()+$3*interval '1 second' WHERE id=$1 AND state='queued' RETURNING *",
      [id, owner, RUN_LEASE_SECONDS],
    )
  ).rows[0];
  if (!run) return;
  const abort = AbortSignal.timeout(90_000);
  try {
    await prepareRun(run);
    const prior = (
      await pool.query<Run>(
        "SELECT * FROM durable_chat.runs WHERE chat_id=$1 AND id<>$2 ORDER BY created_at,id",
        [run.chat_id, run.id],
      )
    ).rows;
    const messages = modelContext(await runMessages(prior));
    let pending: UIMessageChunk[] = [],
      bytes = 0,
      lastFlush = performance.now();
    const flush = async () => {
      if (!pending.length) return;
      const batch = pending;
      pending = [];
      bytes = 0;
      await publish(run, owner, batch);
      lastFlush = performance.now();
    };
    for await (const chunk of generateReply({
      model: neon(MODEL),
      messages: [...messages, { role: "user", content: run.prompt }],
      runId: run.id,
      at: run.created_at.toISOString(),
      signal: abort,
    })) {
      if (chunk.type === "finish") {
        await flush();
        const state = (chunk.messageMetadata as { state: "complete" | "error" })
          .state;
        await publish(run, owner, [chunk], state);
      } else {
        pending.push(chunk);
        bytes += JSON.stringify(chunk).length;
        if (performance.now() - lastFlush >= 60 || bytes >= 2048) await flush();
      }
    }
    await notifyFinished(run);
  } catch (error) {
    console.error("Generation interrupted", {
      runId: run.id,
      kind: error instanceof Error ? error.name : "unknown",
      timeout: abort.aborted,
    });
    try {
      await settleRun(run.id, owner);
    } catch {
      console.error("Run recovery deferred", { runId: run.id });
    }
  }
}
async function settleRun(id: string, owner?: string): Promise<void> {
  const settled = await transaction(async (client) => {
    const run = (
      await client.query<Run>(
        "SELECT r.*,c.expires_at FROM durable_chat.runs r JOIN durable_chat.chats c ON c.id=r.chat_id WHERE r.id=$1 FOR UPDATE OF r",
        [id],
      )
    ).rows[0];
    if (
      !run ||
      run.state !== "running" ||
      (owner
        ? run.owner !== owner
        : !run.lease_until || run.lease_until.getTime() > Date.now())
    )
      return;
    let state: RunState = owner ? "error" : "interrupted";
    if (run.expires_at.getTime() > Date.now()) {
      await ensureStream(run.chat_id, run.expires_at, `runs/${id}`);
      const assistant = await readRunMessage(run.chat_id, id);
      const durableState = assistant?.metadata?.state;
      if (
        durableState === "complete" ||
        durableState === "error" ||
        durableState === "interrupted"
      )
        state = durableState;
      else {
        const chunks: UIMessageChunk[] = [];
        if (!assistant) chunks.push({ type: "start", messageId: id });
        chunks.push({
          type: "finish",
          finishReason: "error",
          messageMetadata: {
            runId: id,
            state,
            at: run.created_at.toISOString(),
          },
        });
        await appendChunks(
          run.chat_id,
          `${id}:terminal`,
          0,
          chunks,
          `runs/${id}`,
          true,
        );
      }
    }
    await client.query(
      "UPDATE durable_chat.runs SET state=$2,owner=NULL,lease_until=NULL,finished_at=clock_timestamp() WHERE id=$1",
      [id, state],
    );
    return run;
  });
  if (settled && settled.expires_at.getTime() > Date.now())
    await notifyFinished(settled);
}

export async function maintainChat(): Promise<{
  recovered: number;
  queued: number;
  failed: number;
}> {
  const expired = await pool.query<{ id: string }>(
    "SELECT id FROM durable_chat.runs WHERE state='running' AND lease_until<clock_timestamp() LIMIT 10",
  );
  let failed = 0;
  for (const row of expired.rows) {
    try {
      await settleRun(row.id);
    } catch {
      failed++;
      console.error("Run recovery failed", { runId: row.id });
    }
  }
  const queued = await pool.query<{ id: string }>(
    "SELECT id FROM durable_chat.runs WHERE state='queued' ORDER BY created_at LIMIT 3",
  );
  for (const row of queued.rows) startRun(row.id);
  await pool.query(
    "DELETE FROM durable_chat.quotas WHERE created_at<clock_timestamp()-interval '2 days'",
  );
  await pool.query(
    "DELETE FROM durable_chat.chats WHERE expires_at<clock_timestamp()-interval '1 day'",
  );
  return {
    recovered: (expired.rowCount ?? 0) - failed,
    queued: queued.rowCount ?? 0,
    failed,
  };
}

export async function inspectChat(chat: ChatIdentity) {
  const runs = (
    await pool.query<Run>(
      "SELECT * FROM durable_chat.runs WHERE chat_id=$1 ORDER BY created_at,id",
      [chat.id],
    )
  ).rows;
  const active = runs.find(
    (run) => run.state === "queued" || run.state === "running",
  );
  return {
    id: chat.id,
    title: chat.title,
    model: MODEL,
    createdAt: chat.created_at.toISOString(),
    expiresAt: chat.expires_at.toISOString(),
    messages: await runMessages(runs),
    activeRun: active ? { id: active.id, state: active.state } : null,
  };
}
export async function activeStream(chat: ChatIdentity): Promise<string | null> {
  const run = (
    await pool.query<Run>(
      "SELECT * FROM durable_chat.runs WHERE chat_id=$1 AND state IN ('queued','running')",
      [chat.id],
    )
  ).rows[0];
  if (!run) return null;
  await prepareRun(run);
  return `/v1/stream/runs/${run.id}`;
}

export async function drainRuns(): Promise<void> {
  await Promise.allSettled([...activeWork]);
}
