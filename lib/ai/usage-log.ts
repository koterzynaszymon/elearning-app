import "server-only";

import { getAdminClient } from "@/lib/supabase/admin";
import type { AiErrorKind } from "./types";

const USAGE_TABLE = "ai_usage_log";
/** Logging must never hold up the answer the user is waiting for. */
const LOG_TIMEOUT_MS = 3_000;

/** Which product feature a model call served. Stored as text in ai_usage_log.feature. */
export type AiFeature =
  | "lesson_assistant"
  | "author_assistant"
  | "lesson_summary"
  | "review_questions";

/** Who asked and for what; supplied by the caller of the model. */
export type AiUsageContext = {
  readonly userId: string;
  readonly feature: AiFeature;
  readonly courseId?: string;
  readonly lessonId?: string;
};

export type AiTokenCounts = {
  readonly inputTokens: number;
  readonly outputTokens: number;
};

/** The `usageMetadata` block of a Gemini response. Every field may be missing. */
export type GeminiUsageMetadata = {
  readonly promptTokenCount?: number;
  readonly candidatesTokenCount?: number;
  readonly thoughtsTokenCount?: number;
};

export type AiUsageRecord = {
  readonly context: AiUsageContext;
  readonly model: string;
  readonly tokens: AiTokenCounts;
  /** null when the call succeeded. */
  readonly errorKind: AiErrorKind | null;
};

export const NO_TOKENS: AiTokenCounts = { inputTokens: 0, outputTokens: 0 };

function countOf(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/**
 * Gemini bills "thinking" tokens as output, but reports them separately from
 * candidatesTokenCount, so both are added.
 */
export function tokensFromUsage(metadata: GeminiUsageMetadata | undefined): AiTokenCounts {
  if (metadata === undefined) return NO_TOKENS;
  return {
    inputTokens: countOf(metadata.promptTokenCount),
    outputTokens: countOf(metadata.candidatesTokenCount) + countOf(metadata.thoughtsTokenCount),
  };
}

/**
 * Appends one row to ai_usage_log with the secret key (the table has no
 * client-side write path).
 *
 * Never throws and never rejects: a failed insert is logged to the server
 * console and swallowed, so the user still gets the model's answer. Call it
 * once the response is complete: for a streamed answer that means after the
 * stream has ended, when the final chunk has delivered the token counts.
 */
export async function recordAiUsage(record: AiUsageRecord): Promise<void> {
  try {
    const admin = getAdminClient();
    if (!admin.success) return;

    const { error } = await admin.data
      .from(USAGE_TABLE)
      .insert({
        user_id: record.context.userId,
        feature: record.context.feature,
        model: record.model,
        input_tokens: record.tokens.inputTokens,
        output_tokens: record.tokens.outputTokens,
        success: record.errorKind === null,
        error_kind: record.errorKind,
        course_id: record.context.courseId ?? null,
        lesson_id: record.context.lessonId ?? null,
      })
      .abortSignal(AbortSignal.timeout(LOG_TIMEOUT_MS));

    if (error) {
      console.error(`[ai-usage] insert failed: ${error.message}`);
    }
  } catch (cause: unknown) {
    console.error("[ai-usage] insert threw:", cause);
  }
}
