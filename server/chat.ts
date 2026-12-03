import { createHash, randomBytes, randomUUID } from "node:crypto";
import { neon } from "@neon/ai-sdk-provider";
import { streamText } from "ai";
import { waitUntil } from "@neon/functions";
import { pool, transaction, takeQuota, HttpError } from "./db";
import {
  appendEvents,
  ensureStream,
  readConversation,
  type ChatIdentity,
} from "./streams";
import type { ChatEvent } from "../shared/chat";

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
type Run = {
  id: string;
  chat_id: string;
  request_id: string;
  prompt: string;
  state: string;
  owner: string | null;
  lease_until: Date | null;
  next_sequence: number;
  created_at: Date;
};

export async function createChat(): Promise<{
  capability: string;
  id: string;
}> {
  const capability = randomBytes(32).toString("base64url");
  const id = randomUUID();
  await transaction(async (client) => {
    await takeQuota(
      client,
      `new-chat:${new Date().toISOString().slice(0, 13)}`,
      100,
    );
    await client.query(
      "INSERT INTO durable_chat.chats(id,capability_hash) VALUES($1,$2)",
      [id, createHash("sha256").update(capability).digest("hex")],
    );
  });
  await ensureStream(id);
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
  if (run.state === "queued") startRun(run.id);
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

async function publish(
  run: Run,
  owner: string,
  events: ChatEvent[],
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
    // Holding the app run lock across the independent stream commit fences late writers.
    // The stream uses a separate bounded pool so these nested operations cannot exhaust one pool.
    await appendEvents(
      run.chat_id,
      terminal ? `${run.id}:terminal` : run.id,
      terminal ? 0 : locked.next_sequence,
      events,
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

async function executeRun(id: string): Promise<void> {
  const owner = randomUUID();
  const claimed = await pool.query<Run>(
    `UPDATE durable_chat.runs SET state='running',owner=$2,lease_until=clock_timestamp()+$3*interval '1 second' WHERE id=$1 AND state='queued' RETURNING *`,
    [id, owner, RUN_LEASE_SECONDS],
  );
  const run = claimed.rows[0];
  if (!run) return;
  const started = Date.now();
  try {
    const history = await readConversation(run.chat_id);
    const messages = history.messages
      .filter((m) => m.status === "complete" && m.text)
      .slice(-20)
      .map((m) => ({ role: m.role, content: m.text }));
    // Bound model context separately from retained durable history.
    while (
      messages.length > 1 &&
      messages.reduce((n, m) => n + m.content.length, 0) > 30_000
    )
      messages.shift();
    await publish(run, owner, [
      {
        type: "turn.started",
        runId: run.id,
        text: run.prompt,
        at: new Date().toISOString(),
      },
    ]);
    let sequence = 0,
      pending = "",
      lastFlush = performance.now(),
      failure: unknown;
    const result = streamText({
      model: neon(MODEL),
      system:
        "You are a thoughtful, clear assistant. Be useful, warm, and concise. Use Markdown where it helps. You are part of Durable Chat, a demo of resumable shared conversations built on Neon and the open Durable Streams protocol. Never claim that you can execute tools or access live data.",
      messages: [...messages, { role: "user", content: run.prompt }],
      maxOutputTokens: 2048,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(90_000),
      onError: ({ error }) => {
        failure = error;
      },
    });
    const flush = async () => {
      if (!pending) return;
      const text = pending;
      pending = "";
      await publish(run, owner, [
        {
          type: "text.delta",
          runId: run.id,
          seq: ++sequence,
          text,
          at: new Date().toISOString(),
        },
      ]);
      lastFlush = performance.now();
    };
    for await (const delta of result.textStream) {
      pending += delta;
      if (performance.now() - lastFlush >= 60 || pending.length >= 256)
        await flush();
    }
    if (failure) throw failure;
    await flush();
    if (sequence === 0) throw new Error("Model returned no text");
    await publish(
      run,
      owner,
      [
        {
          type: "turn.finished",
          runId: run.id,
          reason: "complete",
          at: new Date().toISOString(),
          durationMs: Date.now() - started,
        },
      ],
      "complete",
    );
  } catch (error) {
    console.error(
      "Generation interrupted",
      error instanceof Error ? error.name : "unknown",
    );
    // An ambiguous append may have committed. Reconcile durable terminal state first.
    try {
      await settleRun(run.id, owner);
    } catch {
      console.error("Run recovery deferred to scheduled maintenance");
    }
  }
}

async function settleRun(id: string, owner?: string): Promise<void> {
  await transaction(async (client) => {
    const run = (
      await client.query<Run>(
        "SELECT * FROM durable_chat.runs WHERE id=$1 FOR UPDATE",
        [id],
      )
    ).rows[0];
    if (!run || run.state !== "running") return;
    if (
      owner
        ? run.owner !== owner
        : !run.lease_until || run.lease_until.getTime() > Date.now()
    )
      return;
    const history = await readConversation(run.chat_id);
    const assistant = history.messages.find(
      (m) => m.runId === id && m.role === "assistant",
    );
    let state =
      assistant?.status === "complete"
        ? "complete"
        : owner
          ? "error"
          : "interrupted";
    if (!assistant)
      await appendEvents(run.chat_id, `${id}:recovery-start`, 0, [
        {
          type: "turn.started",
          runId: id,
          text: run.prompt,
          at: new Date().toISOString(),
        },
      ]);
    if (state !== "complete")
      await appendEvents(run.chat_id, `${id}:recovery`, 0, [
        {
          type: "turn.finished",
          runId: id,
          reason: owner ? "error" : "interrupted",
          at: new Date().toISOString(),
        },
      ]);
    await client.query(
      "UPDATE durable_chat.runs SET state=$2,owner=NULL,lease_until=NULL,finished_at=clock_timestamp() WHERE id=$1",
      [id, state],
    );
  });
}

export async function maintainChat(): Promise<{
  recovered: number;
  queued: number;
}> {
  const expired = await pool.query<{ id: string }>(
    "SELECT id FROM durable_chat.runs WHERE state='running' AND lease_until<clock_timestamp() LIMIT 10",
  );
  for (const row of expired.rows) await settleRun(row.id);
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
  return { recovered: expired.rowCount ?? 0, queued: queued.rowCount ?? 0 };
}

export async function inspectChat(chat: ChatIdentity) {
  const active = await pool.query(
    "SELECT id,state FROM durable_chat.runs WHERE chat_id=$1 AND state IN ('queued','running')",
    [chat.id],
  );
  return {
    id: chat.id,
    title: chat.title,
    model: MODEL,
    createdAt: chat.created_at.toISOString(),
    expiresAt: chat.expires_at.toISOString(),
    activeRun: active.rows[0] ?? null,
  };
}
export async function drainRuns(): Promise<void> {
  await Promise.allSettled([...activeWork]);
}
