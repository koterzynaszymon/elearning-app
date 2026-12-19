"use server";

import type { Result } from "@/app/types/profile";
import { aiTextGenerator } from "@/lib/ai/gemini-generator";
import {
  buildAuthorAssistPrompt,
  buildLearnerHelpPrompt,
  buildReviewQuestionsPrompt,
  buildSummaryPrompt,
  QUESTION_LIMIT,
  REVIEW_QUESTION_COUNT,
} from "@/lib/ai/lesson-prompts";
import { consumeAiQuota } from "@/lib/ai/rate-limit";
import type { AiError, AiTextRequest } from "@/lib/ai/types";
import type { AiUsageContext } from "@/lib/ai/usage-log";
import { countLessonWords, lessonPlainText } from "@/lib/security/sanitize-html";
import { createClient } from "@/lib/supabase/server";
import { RECAP_MIN_WORDS } from "@/components/features/learn/recap/recap-availability";

/** Raw HTML from the author's editor is capped before any processing. */
const DRAFT_HTML_LIMIT = 200_000;

const ERROR_MESSAGES: Record<AiError["kind"], string> = {
  "not-configured": "The assistant isn't set up on this server yet.",
  "rate-limited": "The assistant is busy right now. Try again in a minute.",
  blocked: "The assistant couldn't answer that one. Try rephrasing.",
  unavailable: "The assistant is unavailable right now. Try again shortly.",
  "bad-response": "The assistant gave an unusable answer. Try again.",
};

type SupabaseServer = Awaited<ReturnType<typeof createClient>>;

type ReadableLesson = {
  readonly id: string;
  readonly courseId: string;
  readonly title: string;
  readonly text: string;
};

export type LearnerHelpRequest = {
  readonly lessonId: string;
  readonly selection: string;
  readonly prompt: string;
};

export type AuthorAssistRequest = {
  readonly courseId: string;
  readonly lessonTitle: string;
  readonly lessonHtml: string;
  readonly selection: string;
  readonly prompt: string;
};

export type ReviewQuestion = {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
};

/** Auth + rate limit, shared by every AI action. Returns the Supabase client to reuse. */
async function authorizeAiCall(): Promise<Result<{ supabase: SupabaseServer; userId: string }>> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { success: false, error: "Sign in to use the assistant." };
  }

  const quota = consumeAiQuota(user.id);
  if (!quota.allowed) {
    return {
      success: false,
      error: `You're asking a bit fast. Try again in ${quota.retryAfterSeconds}s.`,
    };
  }
  return { success: true, data: { supabase, userId: user.id } };
}

/** Loads a lesson through RLS, so a user only ever reaches lessons they may read. */
async function getReadableLesson(
  supabase: SupabaseServer,
  lessonId: string,
): Promise<Result<ReadableLesson>> {
  const { data, error } = await supabase
    .from("lessons")
    .select("id, course_id, title, content")
    .eq("id", lessonId)
    .maybeSingle();
  if (error || !data) {
    return { success: false, error: "Lesson not found." };
  }
  return {
    success: true,
    data: {
      id: data.id,
      courseId: data.course_id,
      title: data.title,
      text: lessonPlainText(data.content ?? ""),
    },
  };
}

async function isCourseAuthor(
  supabase: SupabaseServer,
  courseId: string,
  userId: string,
): Promise<boolean> {
  const { data } = await supabase
    .from("courses")
    .select("author_id")
    .eq("id", courseId)
    .maybeSingle();
  return data?.author_id === userId;
}

async function runModel(request: AiTextRequest, usage: AiUsageContext): Promise<Result<string>> {
  const result = await aiTextGenerator.generateText(request, usage);
  if (result.success) {
    return result;
  }
  console.error(`[lesson-ai] ${result.error.kind}: ${result.error.detail}`);
  return { success: false, error: ERROR_MESSAGES[result.error.kind] };
}

function validatePrompt(prompt: string): string | null {
  const trimmed = prompt.trim();
  if (trimmed.length === 0) return "Add a question so the assistant knows what to help with.";
  if (trimmed.length > QUESTION_LIMIT) return `Keep questions under ${QUESTION_LIMIT} characters.`;
  return null;
}

export async function askAboutLesson(request: LearnerHelpRequest): Promise<Result<string>> {
  const promptError = validatePrompt(request.prompt);
  if (promptError !== null) return { success: false, error: promptError };

  const auth = await authorizeAiCall();
  if (!auth.success) return auth;

  const lesson = await getReadableLesson(auth.data.supabase, request.lessonId);
  if (!lesson.success) return lesson;

  return runModel(
    buildLearnerHelpPrompt({
      lessonTitle: lesson.data.title,
      lessonText: lesson.data.text,
      selection: request.selection,
      question: request.prompt,
    }),
    {
      userId: auth.data.userId,
      feature: "lesson_assistant",
      courseId: lesson.data.courseId,
      lessonId: lesson.data.id,
    },
  );
}

/**
 * The author's unsaved draft comes from the client: it is their own text,
 * and the lesson may not exist in the database yet. Course ownership is still
 * checked so the endpoint can't be used as a general-purpose chatbot.
 */
export async function assistLessonAuthor(request: AuthorAssistRequest): Promise<Result<string>> {
  const promptError = validatePrompt(request.prompt);
  if (promptError !== null) return { success: false, error: promptError };

  const auth = await authorizeAiCall();
  if (!auth.success) return auth;

  const ownsCourse = await isCourseAuthor(auth.data.supabase, request.courseId, auth.data.userId);
  if (!ownsCourse) {
    return { success: false, error: "You can only use the assistant on your own courses." };
  }

  return runModel(
    buildAuthorAssistPrompt({
      lessonTitle: request.lessonTitle,
      lessonText: lessonPlainText(request.lessonHtml.slice(0, DRAFT_HTML_LIMIT)),
      selection: request.selection,
      instruction: request.prompt,
    }),
    { userId: auth.data.userId, feature: "author_assistant", courseId: request.courseId },
  );
}

type RecapTarget = {
  readonly lesson: ReadableLesson;
  readonly userId: string;
};

async function getRecapLesson(lessonId: string): Promise<Result<RecapTarget>> {
  const auth = await authorizeAiCall();
  if (!auth.success) return auth;

  const lesson = await getReadableLesson(auth.data.supabase, lessonId);
  if (!lesson.success) return lesson;

  if (countLessonWords(lesson.data.text) < RECAP_MIN_WORDS) {
    return { success: false, error: "This lesson is too short to recap." };
  }
  return { success: true, data: { lesson: lesson.data, userId: auth.data.userId } };
}

function recapUsage(target: RecapTarget, feature: "lesson_summary" | "review_questions"): AiUsageContext {
  return {
    userId: target.userId,
    feature,
    courseId: target.lesson.courseId,
    lessonId: target.lesson.id,
  };
}

export async function summarizeLesson(lessonId: string): Promise<Result<string>> {
  const target = await getRecapLesson(lessonId);
  if (!target.success) return target;

  const { lesson } = target.data;
  return runModel(
    buildSummaryPrompt({ lessonTitle: lesson.title, lessonText: lesson.text }),
    recapUsage(target.data, "lesson_summary"),
  );
}

function parseReviewQuestions(raw: string): Result<readonly ReviewQuestion[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { success: false, error: ERROR_MESSAGES["bad-response"] };
  }
  if (!Array.isArray(parsed)) {
    return { success: false, error: ERROR_MESSAGES["bad-response"] };
  }

  const questions = parsed
    .filter(
      (item): item is { question: string; answer: string } =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as { question?: unknown }).question === "string" &&
        typeof (item as { answer?: unknown }).answer === "string",
    )
    .slice(0, REVIEW_QUESTION_COUNT)
    .map((item, index) => ({ id: `q${index + 1}`, question: item.question, answer: item.answer }));

  if (questions.length === 0) {
    return { success: false, error: ERROR_MESSAGES["bad-response"] };
  }
  return { success: true, data: questions };
}

export async function generateLessonQuestions(
  lessonId: string,
): Promise<Result<readonly ReviewQuestion[]>> {
  const target = await getRecapLesson(lessonId);
  if (!target.success) return target;

  const { lesson } = target.data;
  const raw = await runModel(
    buildReviewQuestionsPrompt({ lessonTitle: lesson.title, lessonText: lesson.text }),
    recapUsage(target.data, "review_questions"),
  );
  if (!raw.success) return raw;

  return parseReviewQuestions(raw.data);
}
