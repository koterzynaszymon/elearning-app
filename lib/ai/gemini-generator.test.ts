import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AiTextRequest } from "./types";
import type { AiUsageContext } from "./usage-log";

vi.mock("server-only", () => ({}));

// Keep the real token maths, replace only the database write.
vi.mock("./usage-log", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./usage-log")>()),
  recordAiUsage: vi.fn(async () => undefined),
}));

const { recordAiUsage } = await import("./usage-log");

const { aiTextGenerator } = await import("./gemini-generator");

const REQUEST: AiTextRequest = { system: "be helpful", input: "<lesson>text</lesson>" };
const USAGE: AiUsageContext = {
  userId: "user-1",
  feature: "lesson_assistant",
  courseId: "course-1",
  lessonId: "lesson-1",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function textCandidate(...parts: Array<{ text?: string; thought?: boolean }>): object {
  return { candidates: [{ content: { parts }, finishReason: "STOP" }] };
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("GEMINI_API_KEY", "test-key");
  vi.stubEnv("GEMINI_MODEL", "");
});

afterEach(() => {
  fetchMock.mockReset();
  vi.mocked(recordAiUsage).mockClear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/** Runs a call whose retry waits on a timer, advancing fake time until it settles. */
async function generateWithFakeTimers(request: AiTextRequest = REQUEST) {
  vi.useFakeTimers();
  const pending = aiTextGenerator.generateText(request, USAGE);
  await vi.runAllTimersAsync();
  return pending;
}

describe("GeminiTextGenerator configuration", () => {
  it("fails as not-configured without calling the API when the key is missing", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");

    const result = await aiTextGenerator.generateText(REQUEST, USAGE);

    expect(result).toMatchObject({ success: false, error: { kind: "not-configured" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the key in a header, never in the URL, and uses the default model", async () => {
    fetchMock.mockResolvedValue(jsonResponse(textCandidate({ text: "ok" })));

    await aiTextGenerator.generateText(REQUEST, USAGE);

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/models\/gemini-3\.1-flash-lite:generateContent$/);
    expect(String(url)).not.toContain("test-key");
    expect(new Headers(init?.headers).get("x-goog-api-key")).toBe("test-key");
  });

  it("uses GEMINI_MODEL when it is set", async () => {
    vi.stubEnv("GEMINI_MODEL", "custom-model");
    fetchMock.mockResolvedValue(jsonResponse(textCandidate({ text: "ok" })));

    await aiTextGenerator.generateText(REQUEST, USAGE);

    expect(String(fetchMock.mock.calls[0][0])).toContain("/models/custom-model:generateContent");
  });
});

describe("GeminiTextGenerator request body", () => {
  type SentBody = {
    systemInstruction: { parts: Array<{ text: string }> };
    contents: unknown;
    generationConfig: {
      maxOutputTokens: number;
      responseMimeType?: string;
      responseSchema?: unknown;
    };
  };

  function sentBody(): SentBody {
    return JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as SentBody;
  }

  it("keeps trusted instructions and untrusted input in separate fields", async () => {
    fetchMock.mockResolvedValue(jsonResponse(textCandidate({ text: "ok" })));

    await aiTextGenerator.generateText(REQUEST, USAGE);

    const body = sentBody();
    expect(body.systemInstruction.parts[0].text).toBe("be helpful");
    expect(body.contents).toEqual([{ role: "user", parts: [{ text: "<lesson>text</lesson>" }] }]);
    expect(body.generationConfig.responseMimeType).toBeUndefined();
  });

  it("asks for JSON output when a schema is given", async () => {
    fetchMock.mockResolvedValue(jsonResponse(textCandidate({ text: "[]" })));
    const schema = { type: "array", items: { type: "string" } } as const;

    await aiTextGenerator.generateText(
      { ...REQUEST, jsonSchema: schema, maxOutputTokens: 300 },
      USAGE,
    );

    const config = sentBody().generationConfig;
    expect(config.responseMimeType).toBe("application/json");
    expect(config.responseSchema).toEqual(schema);
    expect(config.maxOutputTokens).toBe(300);
  });
});

describe("GeminiTextGenerator response parsing", () => {
  it("joins text parts, skips thought parts and trims", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        textCandidate({ text: "secret reasoning", thought: true }, { text: "  Hello " }, { text: "world  " }),
      ),
    );

    const result = await aiTextGenerator.generateText(REQUEST, USAGE);

    expect(result).toEqual({ success: true, data: "Hello world" });
  });

  it("reports a blocked prompt", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ promptFeedback: { blockReason: "SAFETY" } }));

    const result = await aiTextGenerator.generateText(REQUEST, USAGE);

    expect(result).toMatchObject({ success: false, error: { kind: "blocked" } });
  });

  it.each(["SAFETY", "RECITATION", "PROHIBITED_CONTENT"])(
    "reports finish reason %s as blocked",
    async (finishReason) => {
      fetchMock.mockResolvedValue(
        jsonResponse({ candidates: [{ content: { parts: [{ text: "partial" }] }, finishReason }] }),
      );

      const result = await aiTextGenerator.generateText(REQUEST, USAGE);

      expect(result).toMatchObject({ success: false, error: { kind: "blocked" } });
    },
  );

  it("treats no candidates as a bad response", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ candidates: [] }));

    const result = await aiTextGenerator.generateText(REQUEST, USAGE);

    expect(result).toMatchObject({ success: false, error: { kind: "bad-response" } });
  });

  it("treats text made only of thoughts or whitespace as a bad response", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(textCandidate({ text: "thinking", thought: true }, { text: "   " })),
    );

    const result = await aiTextGenerator.generateText(REQUEST, USAGE);

    expect(result).toMatchObject({ success: false, error: { kind: "bad-response" } });
  });

  it("treats a non-JSON body as a bad response", async () => {
    fetchMock.mockResolvedValue(new Response("<html>oops</html>", { status: 200 }));

    const result = await aiTextGenerator.generateText(REQUEST, USAGE);

    expect(result).toMatchObject({ success: false, error: { kind: "bad-response" } });
  });
});

describe("GeminiTextGenerator HTTP errors and retry", () => {
  it("maps 429 to rate-limited without retrying", async () => {
    fetchMock.mockResolvedValue(new Response("quota", { status: 429 }));

    const result = await aiTextGenerator.generateText(REQUEST, USAGE);

    expect(result).toMatchObject({ success: false, error: { kind: "rate-limited" } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("maps other 4xx to bad-response without retrying", async () => {
    fetchMock.mockResolvedValue(new Response("bad request", { status: 400 }));

    const result = await aiTextGenerator.generateText(REQUEST, USAGE);

    expect(result).toMatchObject({ success: false, error: { kind: "bad-response" } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries once after a 503 and returns the second answer", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("overloaded", { status: 503 }))
      .mockResolvedValueOnce(jsonResponse(textCandidate({ text: "recovered" })));

    const result = await generateWithFakeTimers();

    expect(result).toEqual({ success: true, data: "recovered" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries a network failure or timeout once, then gives up as unavailable", async () => {
    fetchMock.mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError"));

    const result = await generateWithFakeTimers();

    expect(result).toMatchObject({ success: false, error: { kind: "unavailable" } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("truncates long error bodies in the log detail", async () => {
    fetchMock.mockResolvedValue(new Response("x".repeat(5_000), { status: 400 }));

    const result = await aiTextGenerator.generateText(REQUEST, USAGE);

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.detail.length).toBeLessThan(600);
  });
});

describe("GeminiTextGenerator usage logging", () => {
  const usageMetadata = { promptTokenCount: 120, candidatesTokenCount: 30, thoughtsTokenCount: 10 };

  it("records the tokens, model and context of a successful call", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ...textCandidate({ text: "ok" }), usageMetadata }));

    await aiTextGenerator.generateText(REQUEST, USAGE);

    expect(recordAiUsage).toHaveBeenCalledOnce();
    expect(recordAiUsage).toHaveBeenCalledWith({
      context: USAGE,
      model: "gemini-3.1-flash-lite",
      tokens: { inputTokens: 120, outputTokens: 40 },
      errorKind: null,
    });
  });

  it("records a blocked answer as a failure but keeps the tokens it used", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        candidates: [{ content: { parts: [{ text: "x" }] }, finishReason: "SAFETY" }],
        usageMetadata,
      }),
    );

    await aiTextGenerator.generateText(REQUEST, USAGE);

    expect(recordAiUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        tokens: { inputTokens: 120, outputTokens: 40 },
        errorKind: "blocked",
      }),
    );
  });

  it.each([
    [429, "rate-limited"],
    [400, "bad-response"],
  ])("records an HTTP %i as %s with zero tokens", async (status, errorKind) => {
    fetchMock.mockResolvedValue(new Response("nope", { status }));

    await aiTextGenerator.generateText(REQUEST, USAGE);

    expect(recordAiUsage).toHaveBeenCalledOnce();
    expect(recordAiUsage).toHaveBeenCalledWith(
      expect.objectContaining({ tokens: { inputTokens: 0, outputTokens: 0 }, errorKind }),
    );
  });

  it("records every attempt: a 503 and the retry that recovers", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("overloaded", { status: 503 }))
      .mockResolvedValueOnce(jsonResponse({ ...textCandidate({ text: "ok" }), usageMetadata }));

    await generateWithFakeTimers();

    const kinds = vi.mocked(recordAiUsage).mock.calls.map(([record]) => record.errorKind);
    expect(kinds).toEqual(["unavailable", null]);
  });

  it("does not record anything when no call was made (key missing)", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");

    await aiTextGenerator.generateText(REQUEST, USAGE);

    expect(recordAiUsage).not.toHaveBeenCalled();
  });
});
