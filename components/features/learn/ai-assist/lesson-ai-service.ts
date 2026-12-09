import { askAboutLesson } from "@/lib/data-access/lesson-ai";
import type { AiHelpRequest, AiHelpResult, LessonAiService } from "./types";

/** Thin client adapter: the model call happens in a Server Action, never in the browser. */
class ServerLessonAiService implements LessonAiService {
  requestHelp(request: AiHelpRequest): Promise<AiHelpResult> {
    return askAboutLesson(request);
  }
}

export const lessonAiService: LessonAiService = new ServerLessonAiService();
