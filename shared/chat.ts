import { z } from "zod";

const common = { runId: z.uuid(), at: z.string() };
export const chatEventSchema = z.discriminatedUnion("type", [
  z.object({ ...common, type: z.literal("turn.started"), text: z.string() }),
  z.object({
    ...common,
    type: z.literal("text.delta"),
    text: z.string(),
    seq: z.number().int().positive(),
  }),
  z.object({
    ...common,
    type: z.literal("turn.finished"),
    reason: z.enum(["complete", "error", "interrupted"]),
    durationMs: z.number().optional(),
  }),
]);
export type ChatEvent = z.infer<typeof chatEventSchema>;
export type Message = {
  id: string;
  runId: string;
  role: "user" | "assistant";
  text: string;
  status: "complete" | "streaming" | "error" | "interrupted";
  sequence: number;
  at: string;
  durationMs?: number;
};
export type Conversation = {
  messages: Message[];
  activeRunId: string | null;
  eventCount: number;
};
export const emptyConversation = (): Conversation => ({
  messages: [],
  activeRunId: null,
  eventCount: 0,
});

export function applyEvent(
  state: Conversation,
  event: ChatEvent,
): Conversation {
  if (event.type === "turn.started") {
    if (state.messages.some((m) => m.runId === event.runId)) return state;
    return {
      eventCount: state.eventCount + 1,
      activeRunId: event.runId,
      messages: [
        ...state.messages,
        {
          id: `${event.runId}:user`,
          runId: event.runId,
          role: "user",
          text: event.text,
          status: "complete",
          sequence: 0,
          at: event.at,
        },
        {
          id: `${event.runId}:assistant`,
          runId: event.runId,
          role: "assistant",
          text: "",
          status: "streaming",
          sequence: 0,
          at: event.at,
        },
      ],
    };
  }
  const index = state.messages.findIndex(
    (m) => m.runId === event.runId && m.role === "assistant",
  );
  if (index < 0) throw new Error("Chat event has no preceding turn");
  const message = state.messages[index];
  if (message.status !== "streaming") return state;
  if (event.type === "text.delta" && event.seq <= message.sequence)
    return state;
  if (event.type === "text.delta" && event.seq !== message.sequence + 1)
    throw new Error("Chat event sequence is not contiguous");
  const updated: Message =
    event.type === "text.delta"
      ? { ...message, text: message.text + event.text, sequence: event.seq }
      : {
          ...message,
          status: event.reason === "complete" ? "complete" : event.reason,
          durationMs: event.durationMs,
        };
  return {
    messages: state.messages.map((m, i) => (i === index ? updated : m)),
    activeRunId:
      event.type === "turn.finished" && state.activeRunId === event.runId
        ? null
        : state.activeRunId,
    eventCount: state.eventCount + 1,
  };
}

export const submitTurnSchema = z.object({
  requestId: z.uuid(),
  text: z.string().trim().min(1).max(6000),
});
