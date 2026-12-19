import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AiUsageRecord } from "./usage-log";

vi.mock("server-only", () => ({}));

const getAdminClientMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin", () => ({ getAdminClient: getAdminClientMock }));

const { recordAiUsage, tokensFromUsage } = await import("./usage-log");

const RECORD: AiUsageRecord = {
  context: { userId: "user-1", feature: "lesson_summary", courseId: "course-1", lessonId: "lesson-1" },
  model: "gemini-test",
  tokens: { inputTokens: 100, outputTokens: 25 },
  errorKind: null,
};

type InsertOutcome = { error: { message: string } | null } | Error;

/** Fake of `client.from(t).insert(row).abortSignal(s)`; the last step is what gets awaited. */
function fakeAdmin(outcome: InsertOutcome) {
  const abortSignal = vi.fn(() =>
    outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(outcome),
  );
  const insert = vi.fn(() => ({ abortSignal }));
  const from = vi.fn(() => ({ insert }));
  getAdminClientMock.mockReturnValue({ success: true, data: { from } });
  return { from, insert, abortSignal };
}

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  getAdminClientMock.mockReset();
  consoleError.mockRestore();
});

describe("tokensFromUsage", () => {
  it("reads input from the prompt count and output as candidates plus thinking tokens", () => {
    expect(
      tokensFromUsage({ promptTokenCount: 50, candidatesTokenCount: 20, thoughtsTokenCount: 5 }),
    ).toEqual({ inputTokens: 50, outputTokens: 25 });
  });

  it("treats a missing block or missing fields as zero", () => {
    expect(tokensFromUsage(undefined)).toEqual({ inputTokens: 0, outputTokens: 0 });
    expect(tokensFromUsage({ promptTokenCount: 7 })).toEqual({ inputTokens: 7, outputTokens: 0 });
  });

  it("ignores values the database would reject", () => {
    expect(
      tokensFromUsage({ promptTokenCount: -3, candidatesTokenCount: Number.NaN }),
    ).toEqual({ inputTokens: 0, outputTokens: 0 });
  });
});

describe("recordAiUsage", () => {
  it("inserts one row with the columns of ai_usage_log", async () => {
    const admin = fakeAdmin({ error: null });

    await recordAiUsage(RECORD);

    expect(admin.from).toHaveBeenCalledWith("ai_usage_log");
    expect(admin.insert).toHaveBeenCalledWith({
      user_id: "user-1",
      feature: "lesson_summary",
      model: "gemini-test",
      input_tokens: 100,
      output_tokens: 25,
      success: true,
      error_kind: null,
      course_id: "course-1",
      lesson_id: "lesson-1",
    });
  });

  it("marks a failed call with success=false and its error kind", async () => {
    const admin = fakeAdmin({ error: null });

    await recordAiUsage({ ...RECORD, errorKind: "rate-limited" });

    expect(admin.insert).toHaveBeenCalledWith(
      expect.objectContaining({ success: false, error_kind: "rate-limited" }),
    );
  });

  it("stores null for a missing course or lesson", async () => {
    const admin = fakeAdmin({ error: null });

    await recordAiUsage({ ...RECORD, context: { userId: "user-1", feature: "author_assistant" } });

    expect(admin.insert).toHaveBeenCalledWith(
      expect.objectContaining({ course_id: null, lesson_id: null }),
    );
  });

  it("resolves and only logs when the insert returns an error", async () => {
    fakeAdmin({ error: { message: "boom" } });

    await expect(recordAiUsage(RECORD)).resolves.toBeUndefined();
    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining("boom"));
  });

  it("resolves when the insert rejects (network failure, timeout)", async () => {
    fakeAdmin(new Error("fetch failed"));

    await expect(recordAiUsage(RECORD)).resolves.toBeUndefined();
    expect(consoleError).toHaveBeenCalled();
  });

  it("resolves when the admin client cannot be created", async () => {
    getAdminClientMock.mockReturnValue({ success: false, error: "no key" });

    await expect(recordAiUsage(RECORD)).resolves.toBeUndefined();
  });

  it("resolves when creating the client throws", async () => {
    getAdminClientMock.mockImplementation(() => {
      throw new Error("unexpected");
    });

    await expect(recordAiUsage(RECORD)).resolves.toBeUndefined();
    expect(consoleError).toHaveBeenCalled();
  });
});
