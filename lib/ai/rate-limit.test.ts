import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { consumeAiQuota } = await import("./rate-limit");

describe("consumeAiQuota", () => {
  it("blocks after the per-minute limit and reports when to retry", () => {
    const start = 1_000_000;
    for (let i = 0; i < 8; i++) {
      expect(consumeAiQuota("user-a", start + i).allowed).toBe(true);
    }
    expect(consumeAiQuota("user-a", start + 10)).toEqual({
      allowed: false,
      retryAfterSeconds: 60,
    });
  });

  it("lets requests through again once the window has passed", () => {
    const start = 2_000_000;
    for (let i = 0; i < 8; i++) consumeAiQuota("user-b", start);
    expect(consumeAiQuota("user-b", start + 60_000).allowed).toBe(true);
  });

  it("tracks users separately", () => {
    const start = 3_000_000;
    for (let i = 0; i < 8; i++) consumeAiQuota("user-c", start);
    expect(consumeAiQuota("user-d", start).allowed).toBe(true);
  });
});
