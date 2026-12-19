import type { Result } from "@/app/types/profile";
import type { AiUsageContext } from "./usage-log";

/** Why a model call failed — the UI picks its message from the kind. */
export type AiErrorKind =
  | "not-configured"
  | "rate-limited"
  | "blocked"
  | "unavailable"
  | "bad-response";

export type AiError = {
  readonly kind: AiErrorKind;
  /** Detail for server logs only — never shown to the user. */
  readonly detail: string;
};

/** A JSON-schema subset accepted by the provider's structured output. */
export type AiJsonSchema = {
  readonly type: "object" | "array" | "string" | "number" | "integer" | "boolean";
  readonly properties?: Readonly<Record<string, AiJsonSchema>>;
  readonly items?: AiJsonSchema;
  readonly required?: readonly string[];
  readonly minItems?: number;
  readonly maxItems?: number;
};

export type AiTextRequest = {
  /** Trusted instructions written by us. */
  readonly system: string;
  /** Untrusted material (lesson text, selection, question), already delimited. */
  readonly input: string;
  readonly maxOutputTokens?: number;
  /** When set, the model must answer with JSON matching this schema. */
  readonly jsonSchema?: AiJsonSchema;
};

/**
 * The single seam between the app and an LLM provider. Swapping Gemini for
 * Ollama (or anything else) means writing one more implementation of this.
 */
export interface AiTextGenerator {
  /**
   * `usage` says who asked and for which feature; every model call, failed
   * ones included, is recorded against it in ai_usage_log.
   */
  generateText(request: AiTextRequest, usage: AiUsageContext): Promise<Result<string, AiError>>;
}
