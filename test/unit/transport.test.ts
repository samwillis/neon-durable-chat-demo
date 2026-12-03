import { it, expect } from "vitest";
import { createDurableChatTransport } from "@durable-streams/aisdk-transport";
import type { UIMessage } from "ai";
it("forwards authorization and custom fetch to durable reads on send and resume", async () => {
  const calls: {
    url: string;
    authorization: string | null;
    signal?: AbortSignal | null;
  }[] = [];
  const fetchClient: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({
      url,
      authorization: new Headers(init?.headers).get("Authorization"),
      signal: init?.signal,
    });
    if (url.startsWith("https://example.test/api"))
      return Response.json(
        { streamUrl: "https://example.test/read" },
        { headers: { Location: "https://example.test/read" } },
      );
    return Response.json(
      [{ type: "start", messageId: "assistant" }, { type: "finish" }],
      {
        headers: {
          "Stream-Next-Offset": "1",
          "Stream-Up-To-Date": "true",
          "Stream-Closed": "true",
        },
      },
    );
  };
  const transport = createDurableChatTransport({
    api: "https://example.test/api",
    reconnectApi: "https://example.test/api/resume",
    headers: { Authorization: "Bearer fixture" },
    fetchClient,
  });
  const abort = new AbortController();
  const first = await transport.sendMessages({
    trigger: "submit-message",
    chatId: "chat",
    messageId: undefined,
    messages: [] as UIMessage[],
    abortSignal: abort.signal,
  });
  const consume = async (stream: ReadableStream) => {
    const reader = stream.getReader();
    while (!(await reader.read()).done) {}
  };
  await consume(first);
  await consume(
    (await transport.reconnectToStream({
      chatId: "chat",
      abortSignal: abort.signal,
    }))!,
  );
  expect(
    calls.filter((call) => call.url.startsWith("https://example.test/read")),
  ).toHaveLength(2);
  expect(calls.every((call) => call.authorization === "Bearer fixture")).toBe(
    true,
  );
  expect(calls.find((call) => call.url.includes("/resume"))?.signal).toBe(
    abort.signal,
  );
  expect(transport.resumeStreamIsReplay).toBe(true);
});
