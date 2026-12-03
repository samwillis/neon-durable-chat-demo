import { describe, it, expect } from "vitest";
import {
  applyEvent,
  emptyConversation,
  chatEventSchema,
  submitTurnSchema,
} from "../../shared/chat";

const runId = "2d762c1f-7f24-4bba-b298-6757b862cdf3",
  at = "2026-12-03T00:00:00Z";
const start = { type: "turn.started" as const, runId, at, text: "Hello" };
describe("durable conversation projection", () => {
  it("creates one user and assistant for a turn", () => {
    const s = applyEvent(emptyConversation(), start);
    expect(s.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(s.activeRunId).toBe(runId);
  });
  it("does not duplicate a replayed start", () => {
    const s = applyEvent(emptyConversation(), start);
    expect(applyEvent(s, start)).toBe(s);
  });
  it("applies contiguous deltas and ignores duplicate delivery", () => {
    let s = applyEvent(emptyConversation(), start);
    const delta = {
      type: "text.delta" as const,
      runId,
      at,
      seq: 1,
      text: "Hello 👋",
    };
    s = applyEvent(s, delta);
    expect(applyEvent(s, delta)).toBe(s);
    s = applyEvent(s, { ...delta, seq: 2, text: " again" });
    expect(s.messages[1].text).toBe("Hello 👋 again");
  });
  it("rejects gaps rather than silently losing output", () => {
    const s = applyEvent(emptyConversation(), start);
    expect(() =>
      applyEvent(s, {
        type: "text.delta",
        runId,
        at,
        seq: 2,
        text: "missing predecessor",
      }),
    ).toThrow("contiguous");
  });
  it("keeps completed output terminal after ambiguous-commit recovery", () => {
    let s = applyEvent(emptyConversation(), start);
    s = applyEvent(s, { type: "turn.finished", runId, at, reason: "complete" });
    expect(s.activeRunId).toBe(null);
    expect(
      applyEvent(s, {
        type: "turn.finished",
        runId,
        at,
        reason: "interrupted",
      }),
    ).toBe(s);
  });
  it("preserves partial output when a producer is interrupted", () => {
    let s = applyEvent(emptyConversation(), start);
    s = applyEvent(s, {
      type: "text.delta",
      runId,
      at,
      seq: 1,
      text: "Saved partial answer",
    });
    s = applyEvent(s, {
      type: "turn.finished",
      runId,
      at,
      reason: "interrupted",
    });
    expect(s.messages[1].text).toBe("Saved partial answer");
    expect(s.messages[1].status).toBe("interrupted");
    expect(s.activeRunId).toBe(null);
  });
  it("does not accept content without its turn", () => {
    expect(() =>
      applyEvent(emptyConversation(), {
        type: "text.delta",
        runId,
        at,
        seq: 1,
        text: "orphan",
      }),
    ).toThrow("preceding");
  });
  it("validates untrusted events and bounded submissions", () => {
    expect(
      chatEventSchema.safeParse({ ...start, type: "invented" }).success,
    ).toBe(false);
    expect(
      submitTurnSchema.safeParse({ requestId: runId, text: "  " }).success,
    ).toBe(false);
    expect(
      submitTurnSchema.safeParse({ requestId: runId, text: "a".repeat(6001) })
        .success,
    ).toBe(false);
    expect(
      submitTurnSchema.parse({ requestId: runId, text: "  Hello  " }).text,
    ).toBe("Hello");
  });
});
