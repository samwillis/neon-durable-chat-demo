import { createHash } from "node:crypto";
import { Pool } from "pg";
import { createDurableStreams, type Principal } from "@neon/durable-streams";
import { createNeonRealtimeNotifier } from "@neon/durable-streams/neon";
import { createS3ChunkStorage } from "@neon/durable-streams/s3";
import { attachDatabasePool, waitUntil } from "@neon/functions";
import { databaseUrl, required, pool, HttpError } from "./db";
import {
  chatEventSchema,
  applyEvent,
  emptyConversation,
  type ChatEvent,
  type Conversation,
} from "../shared/chat";

export const SCHEMA = "durable_streams";
export const BUCKET = "durable-streams";
const trusted = new WeakMap<Request, Principal>();
const streamPool = new Pool({
  connectionString: databaseUrl(),
  max: 5,
  connectionTimeoutMillis: 10_000,
  query_timeout: 15_000,
});
attachDatabasePool(streamPool);
export const objects = createS3ChunkStorage({
  endpoint: required("AWS_ENDPOINT_URL_S3"),
  region: required("AWS_REGION"),
  bucket: BUCKET,
});
const notifier = createNeonRealtimeNotifier({
  url: required("NEON_REALTIME_URL"),
  secret: required("NEON_REALTIME_SECRET"),
  database: decodeURIComponent(new URL(databaseUrl()).pathname.slice(1)),
  onError: () => console.error("Realtime connection interrupted"),
});

export type ChatIdentity = {
  id: string;
  title: string;
  created_at: Date;
  expires_at: Date;
};
export async function authenticateChat(
  request: Request,
): Promise<ChatIdentity> {
  const authorization = request.headers.get("authorization") ?? "";
  if (!/^Bearer [A-Za-z0-9_-]{43}$/.test(authorization))
    throw new HttpError(401, "Open a valid shared chat link.");
  const hash = createHash("sha256")
    .update(authorization.slice(7))
    .digest("hex");
  const result = await pool.query<ChatIdentity>(
    "SELECT id,title,created_at,expires_at FROM durable_chat.chats WHERE capability_hash=$1 AND expires_at>clock_timestamp()",
    [hash],
  );
  if (!result.rows[0])
    throw new HttpError(404, "This chat link is unavailable or has expired.");
  return result.rows[0];
}
export const streams = createDurableStreams({
  postgres: {
    pool: streamPool,
    schema: SCHEMA,
    environmentId: required("NEON_BRANCH_ID"),
  },
  storage: { objects },
  live: { notifier },
  auth: {
    authenticate: async (request) => {
      const internal = trusted.get(request);
      if (internal) return internal;
      try {
        const chat = await authenticateChat(request);
        return {
          tenantId: chat.id,
          subject: "shared-link",
          expiresAt: chat.expires_at.getTime(),
        };
      } catch {
        return null;
      }
    },
    authorize: ({ operation, path, request }) =>
      trusted.has(request) ||
      (path === "events" && ["read", "head"].includes(operation)),
  },
  // The Function serves both the UI and API. The outer handler checks browser origins.
  onError: (error) =>
    console.error(
      "Durable Streams error",
      error instanceof Error ? error.name : "unknown",
    ),
});

async function internal(
  chatId: string,
  method: string,
  body?: unknown,
  extra: Record<string, string> = {},
): Promise<Response> {
  const request = new Request("https://internal.invalid/v1/stream/events", {
    method,
    headers: { "Content-Type": "application/json", ...extra },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  trusted.set(request, { tenantId: chatId, subject: "producer" });
  const response = await streams.fetch(request);
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Durable stream ${method} failed: ${response.status}`);
  }
  return response;
}
export async function ensureStream(chatId: string): Promise<void> {
  const response = await internal(chatId, "PUT", undefined, {
    "Stream-TTL": "2592000",
  });
  await response.body?.cancel();
}
export async function appendEvents(
  chatId: string,
  producer: string,
  sequence: number,
  events: ChatEvent[],
): Promise<void> {
  const response = await internal(chatId, "POST", events, {
    "Producer-Id": producer,
    "Producer-Epoch": "0",
    "Producer-Seq": String(sequence),
  });
  await response.body?.cancel();
  hintMaintenance();
}
export async function readConversation(chatId: string): Promise<Conversation> {
  let state = emptyConversation(),
    offset = "-1";
  for (let page = 0; page < 32; page++) {
    const request = new Request(
      `https://internal.invalid/v1/stream/events?offset=${encodeURIComponent(offset)}`,
    );
    trusted.set(request, { tenantId: chatId, subject: "producer" });
    const response = await streams.fetch(request);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`History read failed: ${response.status}`);
    }
    for (const event of await response.json())
      state = applyEvent(state, chatEventSchema.parse(event));
    if (response.headers.get("Stream-Up-To-Date") === "true") return state;
    const next = response.headers.get("Stream-Next-Offset");
    if (!next || next === offset)
      throw new Error("History read made no progress");
    offset = next;
  }
  throw new Error("Chat history exceeded its replay bound");
}

let pending: Promise<unknown> | undefined;
export function hintMaintenance(): void {
  if (pending) return;
  pending = streams
    .maintain({ maxChunks: 2, timeBudgetMs: 1000 })
    .catch(() => console.error("Maintenance deferred to cron"))
    .finally(() => {
      pending = undefined;
    });
  waitUntil(pending);
}
export async function closeStreams(): Promise<void> {
  try {
    await streams.close();
  } finally {
    notifier.close();
    objects.close();
    await streamPool.end();
  }
}
