import {
  streamText,
  type LanguageModel,
  type ModelMessage,
  type UIMessageChunk,
} from "ai";
import type { MessageMetadata } from "../shared/chat";

/** AI SDK aborts are stream events, not necessarily thrown exceptions. */
export async function* generateReply(options: {
  model: LanguageModel;
  messages: ModelMessage[];
  runId: string;
  at: string;
  signal: AbortSignal;
}): AsyncGenerator<UIMessageChunk> {
  const started = Date.now();
  let failure: unknown,
    aborted = false,
    textLength = 0,
    finishReason:
      | "stop"
      | "length"
      | "content-filter"
      | "tool-calls"
      | "error"
      | "other" = "error";
  yield {
    type: "start",
    messageId: options.runId,
    messageMetadata: {
      runId: options.runId,
      state: "running",
      at: options.at,
    } satisfies MessageMetadata,
  };
  try {
    const result = streamText({
      model: options.model,
      system:
        "You are a clear, helpful assistant. Use Markdown where it helps. You are part of Durable Chat, built on Neon and the Durable Streams protocol. Never claim that you can execute tools or access live data.",
      messages: options.messages,
      maxOutputTokens: 2048,
      maxRetries: 0,
      abortSignal: options.signal,
      onError: ({ error }) => {
        failure = error;
      },
      onAbort: () => {
        aborted = true;
      },
    });
    for await (const chunk of result.toUIMessageStream()) {
      if (chunk.type === "start" || chunk.type === "finish") continue;
      if (chunk.type === "abort") {
        aborted = true;
        continue;
      }
      if (chunk.type === "error") {
        failure ??= new Error("Model stream failed");
        continue;
      }
      if (chunk.type === "text-delta") textLength += chunk.delta.length;
      yield chunk;
    }
    if (!failure && !aborted && !options.signal.aborted && textLength)
      finishReason = await result.finishReason;
  } catch (error) {
    failure = error;
  }
  const complete =
    !failure &&
    !aborted &&
    !options.signal.aborted &&
    textLength > 0 &&
    finishReason !== "error" &&
    finishReason !== "other";
  yield {
    type: "finish",
    finishReason: complete ? finishReason : "error",
    messageMetadata: {
      runId: options.runId,
      state: complete ? "complete" : "error",
      at: options.at,
      durationMs: Date.now() - started,
    } satisfies MessageMetadata,
  };
}
