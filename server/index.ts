import { parseTriggerDelivery } from "@neon/functions/triggers";
import { parseSubmission } from "../shared/chat";
import {
  createChat,
  activeStream,
  enqueueTurn,
  inspectChat,
  maintainChat,
  drainRuns,
} from "./chat";
import { pool, HttpError } from "./db";
import { authenticateChat, streams, closeStreams } from "./streams";
import embedded from "./web-assets";
import { storedAsset, closeAssets } from "./assets";

const assets = new Map(
  Object.entries(embedded).map(([path, asset]) => [
    path,
    { bytes: Buffer.from(asset.body, "base64"), type: asset.type },
  ]),
);
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
let stopping = false;

function protect(response: Response): Response {
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Content-Security-Policy", CSP);
  response.headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()",
  );
  response.headers.set("X-Frame-Options", "DENY");
  if (!response.headers.has("Cache-Control"))
    response.headers.set("Cache-Control", "no-store");
  return response;
}
async function readJson(request: Request): Promise<unknown> {
  if (!request.body) throw new HttpError(400, "Send a JSON message.");
  const reader = request.body.getReader();
  let size = 0;
  const parts: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 32_768) {
        await reader.cancel();
        throw new HttpError(413, "Message is too large.");
      }
      parts.push(value);
    }
    try {
      return JSON.parse(Buffer.concat(parts).toString("utf8"));
    } catch {
      throw new HttpError(400, "Send valid JSON.");
    }
  } finally {
    reader.releaseLock();
  }
}
async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url),
    path = url.pathname;
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin)
    throw new HttpError(403, "Use this app from its own URL.");
  if (stopping)
    throw new HttpError(
      503,
      "The server is restarting. Your conversation is saved.",
    );
  if (path === "/_maintenance") {
    if (
      request.method !== "POST" ||
      !request.headers.has("x-neon-trigger-invocation-id")
    )
      throw new HttpError(401, "Scheduled delivery required.");
    const parsed = await parseTriggerDelivery(request);
    if (
      !parsed.ok ||
      parsed.invocation.type !== "schedule" ||
      parsed.invocation.trigger.name !== "durable-chat-maintenance"
    )
      throw new HttpError(401, "Scheduled delivery required.");
    const [chat, storage] = await Promise.allSettled([
      maintainChat(),
      streams.maintain({ maxChunks: 64, timeBudgetMs: 40_000 }),
    ]);
    const failed =
      chat.status === "rejected" ||
      storage.status === "rejected" ||
      (chat.status === "fulfilled" && chat.value.failed > 0);
    return Response.json(
      {
        chat:
          chat.status === "fulfilled"
            ? chat.value
            : { error: "Chat maintenance failed" },
        storage:
          storage.status === "fulfilled"
            ? storage.value
            : { error: "Storage maintenance failed" },
      },
      { status: failed ? 503 : 200 },
    );
  }
  if (path === "/api/chats" && request.method === "POST")
    return Response.json(await createChat(), { status: 201 });
  if (path === "/api/chat/info" && request.method === "GET") {
    const chat = await authenticateChat(request);
    return Response.json({ createdAt: chat.created_at.toISOString() });
  }
  if (path === "/api/chat" && request.method === "GET")
    return Response.json(await inspectChat(await authenticateChat(request)));
  if (path === "/api/messages" && request.method === "POST") {
    const chat = await authenticateChat(request);
    let submission;
    try {
      submission = parseSubmission(await readJson(request));
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(
        400,
        "Send a message of 1–6,000 characters and a valid request ID.",
      );
    }
    const result = await enqueueTurn(
      chat,
      submission.requestId,
      submission.text,
    );
    const streamUrl = `/v1/stream/runs/${result.runId}`;
    return Response.json(
      { ...result, streamUrl },
      { status: 201, headers: { Location: streamUrl } },
    );
  }
  if (path === "/api/chat/stream" && request.method === "GET") {
    const streamUrl = await activeStream(await authenticateChat(request));
    return streamUrl
      ? Response.json({ streamUrl }, { headers: { Location: streamUrl } })
      : new Response(null, { status: 204 });
  }

  if (path === "/api/health" && request.method === "GET") {
    await streams.inspectHealth();
    return Response.json({ ready: true });
  }
  if (path.startsWith("/v1/stream")) {
    // Origin was checked above. Keep authorization in the library while serving our own UI.
    const headers = new Headers(request.headers);
    headers.delete("origin");
    return streams.fetch(new Request(request, { headers }));
  }
  if (
    (request.method === "GET" || request.method === "HEAD") &&
    !path.startsWith("/api/")
  ) {
    const asset = assets.get(path === "/" ? "/index.html" : path);
    if (asset)
      return new Response(request.method === "HEAD" ? null : asset.bytes, {
        headers: {
          "Content-Type": asset.type,
          "Cache-Control": path.startsWith("/assets/")
            ? "public, max-age=31536000, immutable"
            : "no-store",
        },
      });
    const stored = await storedAsset(path, request.signal);
    if (stored)
      return request.method === "HEAD"
        ? new Response(null, { headers: stored.headers })
        : stored;
    if (assets.size === 0)
      return new Response("Durable Chat API. Run pnpm dev for the Vite UI.");
  }
  throw new HttpError(404, "Not found.");
}

export default {
  async fetch(request: Request): Promise<Response> {
    try {
      return protect(await handle(request));
    } catch (error) {
      if (error instanceof HttpError)
        return protect(
          Response.json({ error: error.message }, { status: error.status }),
        );
      console.error(
        "Request failed",
        error instanceof Error ? error.name : "unknown",
      );
      return protect(
        Response.json(
          {
            error:
              "The server could not complete that request. Please try again.",
          },
          { status: 503 },
        ),
      );
    }
  },
};
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    if (stopping) return;
    stopping = true;
    void (async () => {
      await Promise.race([
        drainRuns(),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
      closeAssets();
      await closeStreams();
      await pool.end();
    })().catch(() => console.error("Shutdown interrupted"));
  });
