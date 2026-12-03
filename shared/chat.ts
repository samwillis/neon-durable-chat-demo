import { z } from "zod";
import type { UIMessage } from "ai";

export const runStateSchema = z.enum([
  "queued",
  "running",
  "complete",
  "error",
  "interrupted",
]);
export type RunState = z.infer<typeof runStateSchema>;
export type MessageMetadata = {
  runId: string;
  state: RunState;
  at: string;
  durationMs?: number;
};
export type ChatMessage = UIMessage<MessageMetadata>;
export type Message = {
  id: string;
  runId: string;
  role: "user" | "assistant";
  text: string;
  status: "complete" | "streaming" | "error" | "interrupted";
  at: string;
  durationMs?: number;
};
export type ChatInfo = {
  id: string;
  title: string;
  model: string;
  createdAt: string;
  expiresAt: string;
  messages: ChatMessage[];
  activeRun: { id: string; state: RunState } | null;
};

export const submitTurnSchema = z.object({
  requestId: z.uuid(),
  text: z.string().trim().min(1).max(6000),
});
const sdkSubmission = z.object({
  trigger: z.literal("submit-message"),
  messages: z.array(z.unknown()).min(1).max(61),
});
export function parseSubmission(body: unknown) {
  const direct = submitTurnSchema.safeParse(body);
  if (direct.success) return direct.data;
  const parsed = sdkSubmission.parse(body);
  const message = z
    .object({
      id: z.uuid(),
      role: z.literal("user"),
      parts: z
        .array(z.object({ type: z.literal("text"), text: z.string() }))
        .min(1),
    })
    .parse(parsed.messages.at(-1));
  return submitTurnSchema.parse({
    requestId: message.id,
    text: message.parts.map((part) => part.text).join(""),
  });
}

export function messageText(message: UIMessage): string {
  return message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
}
export function displayMessages(messages: ChatMessage[]): Message[] {
  return messages
    .filter((message) => message.role !== "system")
    .map((message) => ({
      id: message.id,
      runId: message.metadata?.runId ?? message.id,
      role: message.role as "user" | "assistant",
      text: messageText(message),
      status:
        message.role === "user"
          ? "complete"
          : message.metadata?.state === "complete"
            ? "complete"
            : message.metadata?.state === "error"
              ? "error"
              : message.metadata?.state === "interrupted"
                ? "interrupted"
                : "streaming",
      at: message.metadata?.at ?? "",
      durationMs: message.metadata?.durationMs,
    }));
}
/** Include saved partial answers, so “continue” has the same context as the UI. */
export function modelContext(messages: ChatMessage[]) {
  const context = messages
    .filter((message) => message.role !== "system" && messageText(message))
    .slice(-20)
    .map((message) => ({
      role: message.role as "user" | "assistant",
      content: messageText(message),
    }));
  while (
    context.length > 1 &&
    context.reduce((total, message) => total + message.content.length, 0) >
      30_000
  )
    context.shift();
  return context;
}
