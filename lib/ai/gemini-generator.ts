import "server-only";

import type { Result } from "@/app/types/profile";
import type { AiError, AiTextGenerator, AiTextRequest } from "./types";
import {
  NO_TOKENS,
  recordAiUsage,
  tokensFromUsage,
  type AiTokenCounts,
  type AiUsageContext,
  type GeminiUsageMetadata,
} from "./usage-log";

const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";
const DEFAULT_MODEL = "gemini-3.1-flash-lite";
/** Thinking tokens count against this budget, so keep it roomy. */
const DEFAULT_MAX_OUTPUT_TOKENS = 2048;
const REQUEST_TIMEOUT_MS = 20_000;
const RETRY_DELAY_MS = 1_500;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVER_ERROR = 500;

type GeminiResponse = {
  candidates?: ReadonlyArray<{
    content?: { parts?: ReadonlyArray<{ text?: string; thought?: boolean }> };
    finishReason?: string;
  }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: GeminiUsageMetadata;
};

const BLOCKING_FINISH_REASONS: ReadonlySet<string> = new Set([
  "SAFETY",
  "RECITATION",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
]);

function fail(kind: AiError["kind"], detail: string): Result<string, AiError> {
  return { success: false, error: { kind, detail } };
}

function buildBody(request: AiTextRequest): Record<string, unknown> {
  const generationConfig: Record<string, unknown> = {
    maxOutputTokens: request.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    thinkingConfig: { thinkingLevel: "minimal" },
  };
  if (request.jsonSchema !== undefined) {
    generationConfig.responseMimeType = "application/json";
    generationConfig.responseSchema = request.jsonSchema;
  }

  return {
    systemInstruction: { parts: [{ text: request.system }] },
    contents: [{ role: "user", parts: [{ text: request.input }] }],
    generationConfig,
  };
}

function extractText(json: GeminiResponse): Result<string, AiError> {
  if (json.promptFeedback?.blockReason) {
    return fail("blocked", `prompt blocked: ${json.promptFeedback.blockReason}`);
  }

  const candidate = json.candidates?.[0];
  if (candidate === undefined) {
    return fail("bad-response", "no candidates");
  }
  if (candidate.finishReason && BLOCKING_FINISH_REASONS.has(candidate.finishReason)) {
    return fail("blocked", `finish reason: ${candidate.finishReason}`);
  }

  const text = (candidate.content?.parts ?? [])
    .filter((part) => part.thought !== true)
    .map((part) => part.text ?? "")
    .join("")
    .trim();
  if (text.length === 0) {
    return fail("bad-response", `empty text, finish reason: ${candidate.finishReason ?? "none"}`);
  }
  return { success: true, data: text };
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class GeminiTextGenerator implements AiTextGenerator {
  /** The free tier often answers 503 under load; one delayed retry clears most of those. */
  async generateText(
    request: AiTextRequest,
    usage: AiUsageContext,
  ): Promise<Result<string, AiError>> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return fail("not-configured", "GEMINI_API_KEY is not set");
    }
    const model = process.env.GEMINI_MODEL || DEFAULT_MODEL;

    const first = await this.callOnce(apiKey, model, request, usage);
    if (first.success || first.error.kind !== "unavailable") {
      return first;
    }
    await wait(RETRY_DELAY_MS);
    return this.callOnce(apiKey, model, request, usage);
  }

  /** One HTTP call to the model; each one, retries included, leaves a row in ai_usage_log. */
  private async callOnce(
    apiKey: string,
    model: string,
    request: AiTextRequest,
    usage: AiUsageContext,
  ): Promise<Result<string, AiError>> {
    const { result, tokens } = await this.fetchOnce(apiKey, model, request);
    await recordAiUsage({
      context: usage,
      model,
      tokens,
      errorKind: result.success ? null : result.error.kind,
    });
    return result;
  }

  private async fetchOnce(
    apiKey: string,
    model: string,
    request: AiTextRequest,
  ): Promise<{ result: Result<string, AiError>; tokens: AiTokenCounts }> {
    let response: Response;
    try {
      response = await fetch(`${GEMINI_ENDPOINT}/${model}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(buildBody(request)),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        cache: "no-store",
      });
    } catch (cause: unknown) {
      const detail = cause instanceof Error ? cause.message : "network error";
      return { result: fail("unavailable", detail), tokens: NO_TOKENS };
    }

    if (response.status === HTTP_TOO_MANY_REQUESTS) {
      return { result: fail("rate-limited", "provider quota exceeded"), tokens: NO_TOKENS };
    }
    if (!response.ok) {
      const kind = response.status >= HTTP_SERVER_ERROR ? "unavailable" : "bad-response";
      const detail = `HTTP ${response.status}: ${(await response.text()).slice(0, 500)}`;
      return { result: fail(kind, detail), tokens: NO_TOKENS };
    }

    let json: GeminiResponse;
    try {
      json = (await response.json()) as GeminiResponse;
    } catch {
      return { result: fail("bad-response", "response was not JSON"), tokens: NO_TOKENS };
    }
    // A blocked or empty answer still consumed tokens, so they are counted too.
    return { result: extractText(json), tokens: tokensFromUsage(json.usageMetadata) };
  }
}

export const aiTextGenerator: AiTextGenerator = new GeminiTextGenerator();
