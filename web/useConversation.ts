import { useEffect, useMemo, useRef, useState } from "react";
import { Chat, useChat } from "@ai-sdk/react";
import { stream } from "@durable-streams/client";
import {
  displayMessages,
  type ChatInfo,
  type ChatMessage,
} from "../shared/chat";
import { api, ApiError, chatTransport } from "./transport";
export { api } from "./transport";

export function useConversation(capability: string | null) {
  const chat = useMemo(
    () =>
      new Chat<ChatMessage>({
        id: capability ? crypto.randomUUID() : "home",
        generateId: () => crypto.randomUUID(),
        transport: chatTransport(capability ?? ""),
      }),
    [capability],
  );
  const sdk = useChat({ chat });
  const [info, setInfo] = useState<ChatInfo | null>(null);
  const [ready, setReady] = useState(false);
  const [loadedCapability, setLoadedCapability] = useState<
    string | null | undefined
  >(undefined);
  const [connection, setConnection] = useState<
    "idle" | "connecting" | "live" | "reconnecting"
  >("idle");
  const [error, setError] = useState<string | null>(null);
  const refreshRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    setInfo(null);
    setLoadedCapability(capability ? undefined : null);
    setReady(!capability);
    setError(null);
    if (!capability) {
      setConnection("idle");
      return;
    }
    const abort = new AbortController();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    let refreshing: Promise<void> | undefined,
      dirty = false;
    const later = (callback: () => void, ms: number) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (!abort.signal.aborted) callback();
      }, ms);
      timers.add(timer);
    };
    const refresh = (): Promise<void> => {
      dirty = true;
      if (refreshing) return refreshing;
      refreshing = (async () => {
        while (dirty && !abort.signal.aborted) {
          dirty = false;
          const snapshot = await api<ChatInfo>(
            "/api/chat",
            capability,
            undefined,
            abort.signal,
          );
          if (abort.signal.aborted) return;
          setLoadedCapability(capability);
          setInfo(snapshot);
          setReady(true);
          setError(null);
          if (chat.status === "ready" || chat.status === "error") {
            chat.messages = snapshot.messages;
            chat.clearError();
            if (snapshot.activeRun) {
              // Replays start at the generation's beginning; the official transport resets AI SDK state.
              void chat
                .resumeStream()
                .catch(() => {})
                .finally(() => {
                  later(() => {
                    void refresh().catch(() => {});
                  }, 500);
                });
            }
          }
        }
      })().finally(() => {
        refreshing = undefined;
      });
      return refreshing;
    };
    refreshRef.current = refresh;
    const pause = (ms: number) =>
      new Promise<void>((resolve) => {
        if (abort.signal.aborted) {
          resolve();
          return;
        }
        const finish = () => {
          clearTimeout(timer);
          timers.delete(timer);
          abort.signal.removeEventListener("abort", finish);
          resolve();
        };
        const timer = setTimeout(finish, ms);
        timers.add(timer);
        abort.signal.addEventListener("abort", finish, { once: true });
      });
    const connect = async () => {
      let offset = "-1",
        attempts = 0;
      while (!abort.signal.aborted) {
        try {
          setConnection(attempts ? "reconnecting" : "connecting");
          await refresh();
          if (abort.signal.aborted) return;
          const notices = await stream({
            url: new URL("/v1/stream/events", window.location.origin).href,
            headers: { Authorization: `Bearer ${capability}` },
            offset,
            live: "sse",
            signal: abort.signal,
            backoffOptions: {
              maxRetries: 2,
              initialDelay: 500,
              maxDelay: 2000,
              multiplier: 2,
            },
          });
          notices.subscribeJson(async (batch) => {
            if (abort.signal.aborted) return;
            if (batch.items.length) await refresh();
            if (abort.signal.aborted) return;
            offset = batch.offset;
            if (batch.upToDate) {
              attempts = 0;
              setConnection("live");
            }
          });
          await notices.closed;
          if (!abort.signal.aborted) throw new Error("Live connection ended");
        } catch (failure) {
          if (abort.signal.aborted) return;
          if (
            typeof (failure as { status?: number })?.status === "number" &&
            [401, 403, 404, 410].includes(
              (failure as { status: number }).status,
            )
          ) {
            setError(
              failure instanceof Error
                ? failure.message
                : "This chat is unavailable.",
            );
            setConnection("idle");
            await chat.stop();
            return;
          }
          setConnection("reconnecting");
          await pause(Math.min(500 * 2 ** Math.min(attempts++, 5), 10000));
        }
      }
    };
    const online = () => {
      void refresh().catch(() => {});
    };
    window.addEventListener("online", online);
    void connect();
    return () => {
      abort.abort();
      refreshRef.current = null;
      for (const timer of timers) clearTimeout(timer);
      window.removeEventListener("online", online);
      void chat.stop();
    };
  }, [capability, chat]);

  const send = async (text: string, requestId: string) => {
    chat.clearError();
    // Reuse the same id after an ambiguous admission; the server deduplicates it.
    chat.messages = chat.messages.filter((message) => message.id !== requestId);
    await chat.sendMessage({
      id: requestId,
      role: "user",
      parts: [{ type: "text", text }],
    });
    if (chat.error) throw chat.error;
    await refreshRef.current?.();
  };
  const messages = displayMessages(sdk.messages);
  const activeRunId =
    sdk.status === "streaming" || sdk.status === "submitted"
      ? (info?.activeRun?.id ?? "pending")
      : null;
  const current = loadedCapability === capability;
  return {
    conversation: { messages, activeRunId },
    info: current ? info : null,
    connection: capability && !current ? ("connecting" as const) : connection,
    error,
    ready: ready && current,
    send,
  };
}
