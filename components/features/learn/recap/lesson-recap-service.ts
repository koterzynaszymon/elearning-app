import { generateLessonQuestions, summarizeLesson } from "@/lib/data-access/lesson-ai";
import type {
  LessonRecapService,
  RecapQuestion,
  RecapRequest,
  RecapResult,
} from "./types";

/** Thin client adapter: the model call happens in a Server Action, never in the browser. */
class ServerLessonRecapService implements LessonRecapService {
  summarize(request: RecapRequest): Promise<RecapResult<string>> {
    return summarizeLesson(request.lessonId);
  }

  generateQuestions(
    request: RecapRequest,
  ): Promise<RecapResult<readonly RecapQuestion[]>> {
    return generateLessonQuestions(request.lessonId);
  }
}

export const lessonRecapService: LessonRecapService = new ServerLessonRecapService();
