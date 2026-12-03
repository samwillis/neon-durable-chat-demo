import { it, expect } from "vitest";
import { MockLanguageModelV3 } from "ai/test";
import { generateReply } from "../../server/generation";
import { readUIMessageStream, type UIMessageChunk } from "ai";
import type { ChatMessage } from "../../shared/chat";
const id = "2d762c1f-7f24-4bba-b298-6757b862cdf3";
it("records timeout after partial output as an error, and keeps readable partial text", async () => {
  const abort = new AbortController();
  const model = new MockLanguageModelV3({
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          controller.enqueue({ type: "text-start", id: "text-1" });
          controller.enqueue({
            type: "text-delta",
            id: "text-1",
            delta: "Partial answer",
          });
          setTimeout(() => {
            abort.abort(new DOMException("Timed out", "TimeoutError"));
            controller.close();
          }, 30);
        },
      }),
    }),
  });
  const chunks: UIMessageChunk[] = [];
  for await (const chunk of generateReply({
    model,
    messages: [{ role: "user", content: "Hello" }],
    runId: id,
    at: "2026-12-03T00:00:00Z",
    signal: abort.signal,
  }))
    chunks.push(chunk);
  expect(chunks.at(-1)).toMatchObject({
    type: "finish",
    messageMetadata: { state: "error" },
  });
  let message: ChatMessage | undefined;
  for await (const next of readUIMessageStream<ChatMessage>({
    stream: new ReadableStream({
      start(c) {
        chunks.forEach((x) => c.enqueue(x));
        c.close();
      },
    }),
  }))
    message = next;
  expect(message?.parts).toContainEqual(
    expect.objectContaining({ type: "text", text: "Partial answer" }),
  );
  expect(message?.metadata?.state).toBe("error");
});
