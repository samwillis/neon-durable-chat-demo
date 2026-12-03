import { useEffect, useState } from "react";
import { stream } from "@durable-streams/client";
import {
  applyEvent,
  chatEventSchema,
  emptyConversation,
  type Conversation,
} from "../shared/chat";

export type ChatInfo = {
  id: string;
  title: string;
  model: string;
  expiresAt: string;
  activeRun: { id: string; state: string } | null;
};
export async function api<T>(
  path: string,
  capability?: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(capability ? { Authorization: `Bearer ${capability}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "The request failed.");
  return result;
}

export function useConversation(capability: string | null) {
  const [conversation, setConversation] =
    useState<Conversation>(emptyConversation);
  const [info, setInfo] = useState<ChatInfo | null>(null);
  const [connection, setConnection] = useState<
    "idle" | "connecting" | "live" | "reconnecting"
  >("idle");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setConversation(emptyConversation());
    setInfo(null);
    setError(null);
    if (!capability) {
      setConnection("idle");
      return;
    }
    const abort = new AbortController();
    let state = emptyConversation(),
      offset = "-1",
      attempt = 0;
    setConnection("connecting");
    const connect = async () => {
      try {
        setInfo(await api<ChatInfo>("/api/chat", capability));
      } catch (e) {
        if (!abort.signal.aborted) {
          setError(e instanceof Error ? e.message : "Chat unavailable.");
          setConnection("idle");
        }
        return;
      }
      while (!abort.signal.aborted) {
        try {
          const response = await stream({
            url: new URL("/v1/stream/events", window.location.origin).href,
            headers: { Authorization: `Bearer ${capability}` },
            offset,
            live: "sse",
            signal: abort.signal,
          });
          response.subscribeJson((batch) => {
            if (abort.signal.aborted) return;
            for (const item of batch.items)
              state = applyEvent(state, chatEventSchema.parse(item));
            // The client only exposes a batch checkpoint after its complete data event.
            offset = batch.offset;
            setConversation(state);
            if (batch.upToDate) {
              attempt = 0;
              setConnection("live");
            }
          });
          await response.closed;
          if (abort.signal.aborted) return;
          throw new Error("Live connection ended");
        } catch {
          if (abort.signal.aborted) return;
          setConnection("reconnecting");
          await new Promise<void>((resolve) => {
            const done = () => {
              clearTimeout(timer);
              abort.signal.removeEventListener("abort", done);
              resolve();
            };
            const timer = setTimeout(
              done,
              Math.min(1000 * 2 ** attempt++, 10000),
            );
            abort.signal.addEventListener("abort", done, { once: true });
          });
        }
      }
    };
    void connect();
    return () => abort.abort();
  }, [capability]);
  return { conversation, info, connection, error };
}
