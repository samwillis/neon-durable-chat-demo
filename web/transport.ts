import { createDurableChatTransport } from "@durable-streams/aisdk-transport";
import type { ChatMessage } from "../shared/chat";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function checkedFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const response = await fetch(input, init);
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new ApiError(
      response.status,
      result?.error ?? `Request failed (${response.status}).`,
    );
  }
  return response;
}
export async function api<T>(
  path: string,
  capability?: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await checkedFetch(path, {
    method: body === undefined ? "GET" : "POST",
    signal,
    headers: {
      ...(capability ? { Authorization: `Bearer ${capability}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return response.json();
}
export function chatTransport(capability: string) {
  return createDurableChatTransport<ChatMessage>({
    api: "/api/messages",
    reconnectApi: "/api/chat/stream",
    headers: { Authorization: `Bearer ${capability}` },
    fetchClient: async (input, init) => {
      // The server reconstructs authoritative context. Submit only the new user message.
      if (init?.method === "POST" && typeof init.body === "string") {
        const body = JSON.parse(init.body);
        init = {
          ...init,
          body: JSON.stringify({ ...body, messages: body.messages.slice(-1) }),
        };
      }
      return String(input).startsWith("/api/")
        ? checkedFetch(input, init)
        : fetch(input, init);
    },
  });
}
