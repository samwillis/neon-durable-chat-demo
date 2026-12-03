import { describe, it, expect } from "vitest";
import {
  modelContext,
  displayMessages,
  parseSubmission,
  type ChatMessage,
} from "../../shared/chat";
const id = "2d762c1f-7f24-4bba-b298-6757b862cdf3";
const partial: ChatMessage = {
  id,
  role: "assistant",
  parts: [{ type: "text", text: "Saved partial answer" }],
  metadata: { runId: id, state: "interrupted", at: "2026-12-03T00:00:00Z" },
};
describe("AI SDK conversation boundary", () => {
  it("includes saved partial answers in the next model request", () => {
    expect(modelContext([partial])).toEqual([
      { role: "assistant", content: "Saved partial answer" },
    ]);
  });
  it("preserves interrupted status for display", () => {
    expect(displayMessages([partial])[0]).toMatchObject({
      text: "Saved partial answer",
      status: "interrupted",
    });
  });
  it("bounds context independently of durable history", () => {
    const messages = Array.from({ length: 30 }, (_, i) => ({
      ...partial,
      id: String(i),
      parts: [{ type: "text" as const, text: "x".repeat(6000) }],
    }));
    expect(
      modelContext(messages).reduce((n, m) => n + m.content.length, 0),
    ).toBeLessThanOrEqual(30000);
    expect(messages).toHaveLength(30);
  });
  it("uses only the last user message from SDK submissions", () => {
    expect(
      parseSubmission({
        trigger: "submit-message",
        messages: [
          { untrusted: "history" },
          { id, role: "user", parts: [{ type: "text", text: " Hello " }] },
        ],
      }),
    ).toEqual({ requestId: id, text: "Hello" });
  });
  it("rejects assistant submissions and oversized prompts", () => {
    expect(() =>
      parseSubmission({ trigger: "submit-message", messages: [partial] }),
    ).toThrow();
    expect(() =>
      parseSubmission({ requestId: id, text: "x".repeat(6001) }),
    ).toThrow();
  });
  it("preserves explicit request ids for idempotent retries", () => {
    expect(parseSubmission({ requestId: id, text: "  Hello  " })).toEqual({
      requestId: id,
      text: "Hello",
    });
  });
});
