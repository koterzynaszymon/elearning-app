# AI-Assisted E-learning Platform

An e-learning platform where instructors author courses and students learn from them, with an AI assistant built into both sides: it helps authors write lessons and helps students understand them.

Built as an engineering graduation project (*praca inżynierska*).

**Stack:** Next.js 15 (App Router) · TypeScript 5 (strict) · Supabase (PostgreSQL, Auth, Storage, Row Level Security) · Tailwind CSS · shadcn/ui · Tiptap · Vitest

---

## Features

### For instructors
- **Course authoring:** drafts, a curriculum builder with ordered lessons, a rich-text lesson editor (Tiptap), and a publish flow
- **Course settings:** category, level, description, and **private courses** protected by a password
- **Lesson attachments** stored in a private Storage bucket, downloaded through signed URLs
- **Student roster** with per-student progress
- **AI author assist** in the lesson editor; the author can insert generated answers straight into the lesson

### For students
- **Explore catalogue** with search and category, level and rating filters
- **Enrolling in and leaving** courses (private courses need the password)
- **Lesson reader** with progress tracking
- **Course Q&A:** ask the instructor questions, with unread-answer badges
- **Ratings** for completed courses
- **AI lesson assist:** ask about the current lesson or a selected passage
- **Lesson recap:** an AI summary and review questions

### Shared
- Email and password auth with Supabase SSR (cookie sessions)
- Profile with avatar upload
- Light and dark themes

---

## AI integration

> **Current state:** the AI features run on **Google Gemini** (`gemini-3.1-flash-lite`, free tier of the [Gemini API](https://ai.google.dev/gemini-api/docs)). Every model call happens on the server; the API key never reaches the browser.

The AI features sit behind service interfaces, so the UI does not depend on which model provider is used:

| Feature | Service |
|---|---|
| Author assist in the lesson editor | `components/features/create-course/curriculum/ai-assist/lesson-ai-service.ts` |
| Student "ask about this lesson / selection" | `components/features/learn/ai-assist/lesson-ai-service.ts` |
| Lesson summary and review questions | `components/features/learn/recap/lesson-recap-service.ts` |

How a request flows:

1. The client-side service calls a **Server Action** in `lib/data-access/lesson-ai.ts` (`askAboutLesson`, `assistLessonAuthor`, `summarizeLesson`, `generateLessonQuestions`).
2. The action checks the session and the per-user **rate limit** (`lib/ai/rate-limit.ts`, 8 requests per minute).
3. For students, the lesson text is loaded **through RLS** by `lessonId`, so the client cannot send made-up content and a user only reaches lessons they may read. For authors, the unsaved draft is sent along, and **course ownership** is checked.
4. `lib/ai/lesson-prompts.ts` builds the prompt. Lesson text, selections and questions are wrapped in delimiter tags and treated as untrusted data, which defends against **prompt injection**. Review questions use structured JSON output.
5. `lib/ai/gemini-generator.ts` calls the Gemini REST API (`server-only`, one retry on 503 or timeout) and maps failures to typed errors (`rate-limited`, `blocked`, `unavailable`, ...) that the UI shows as friendly messages.

Every step returns a `Result<T, E>` value instead of throwing, so the UI handles success and failure explicitly. The provider sits behind the `AiTextGenerator` interface (`lib/ai/types.ts`), so switching to another model (e.g. a local Ollama model) means writing one more adapter; the components and actions stay the same.

> **Privacy note:** on the Gemini API free tier, Google may use prompts and responses to improve its products. Lesson text and student questions are sent to Google.

**Planned:**
- AI usage log table (tokens, latency, status) for a persistent rate limit and thesis metrics
- Caching recaps per lesson version

---

## Architecture

```
┌──────────────────────── Next.js App Router ────────────────────────┐
│  Server Components         Server Actions        Client Components │
│  data fetching,            mutations,            interactive UI,   │
│  auth checks, layouts      Result<T, E>          uploads           │
└──────────────┬──────────────────────┬──────────────────────────────┘
               │ @supabase/ssr        │ AI service interface
┌──────────────▼──────────────┐  ┌────▼───────────────────────────────┐
│ Supabase                    │  │ LLM provider adapter               │
│ PostgreSQL + RLS · Auth ·   │  │ Google Gemini API (server-only)    │
│ Storage (avatars, attachm.) │  │ gemini-3.1-flash-lite              │
└─────────────────────────────┘  └────────────────────────────────────┘
```

Key decisions:
- **Security is enforced in the database.** Every table has RLS enabled. Private courses, lessons and attachments are protected by policies, not only by UI routing.
- **Sessions use cookies.** They are refreshed in `proxy.ts` (Next.js middleware) through `@supabase/ssr`.
- **Server Components use the server Supabase client** (`lib/supabase/server.ts`). The browser client is only used for uploads and interactive features.
- **Components follow atomic design:** `components/ui` (primitives) → `components/shared` (reusable molecules) → `components/features/<feature>` (feature organisms) → `app/` (page composition only).

---

## Project structure

```
app/
  auth/              login, sign-up, password reset, email confirmation
  dashboard/         courses, create-course, author-space, explore,
                     settings, attachments (signed-URL download route)
components/
  ui/                shadcn/ui primitives
  shared/            reusable components
  features/          auth, author-space, course-questions, create-course,
                     dashboard, explore, landing, learn, my-courses, settings
lib/
  ai/                LLM adapter (Gemini), prompts, rate limiter
  data-access/       typed query functions and Server Actions (incl. lesson-ai.ts)
  security/          HTML sanitisation for lesson content
  supabase/          server and browser clients
  database.types.ts  generated Supabase types
supabase/
  migrations/        schema, RLS policies, storage buckets, triggers
```

---

## Getting started

### Requirements
- Node.js 20+
- [Supabase CLI](https://supabase.com/docs/guides/cli) and Docker (for the local Supabase stack)
- A free Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey)

### 1. Install dependencies
```bash
npm install
```

### 2. Start Supabase locally
```bash
supabase start      # DB, Auth, Storage and Studio
supabase db reset   # apply all migrations
```
`supabase start` prints the local API URL and keys.

### 3. Configure environment variables
Copy `.env.example` to `.env.local` and fill in:
```env
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<publishable or anon key>

# Server-only, never prefix with NEXT_PUBLIC_
SUPABASE_SECRET_KEY=<secret key, SECRET_KEY from `supabase status -o env`>

# Gemini API, server-only
GEMINI_API_KEY=<your AI Studio key>
GEMINI_MODEL=gemini-3.1-flash-lite   # optional, this is the default
```

### 4. Run the app
```bash
npm run dev
```
The app runs at [http://localhost:3000](http://localhost:3000).

---

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start the dev server on port 3000 |
| `npm run build` | Production build |
| `npm start` | Serve the production build |
| `npm run lint` | ESLint |
| `npx tsc --noEmit` | Type-check |
| `npm test` | Run Vitest unit tests once |
| `npm run test:watch` | Vitest in watch mode |
| `npm run test:integration` | Database access-rule tests against local Supabase |
| `supabase migration new <name>` | Create a new migration |
| `supabase gen types typescript --local > lib/database.types.ts` | Regenerate DB types |

Unit tests are colocated with the source as `*.test.ts`.

### Integration tests (RLS and column privileges)
`tests/integration/` checks the database access rules (TI-01 … TI-10) against the
**local** Supabase stack. They are not part of `npm test`.

```bash
supabase start            # local stack must be running, migrations applied
npm run test:integration
```

The config reads `API_URL`, `PUBLISHABLE_KEY` (or `ANON_KEY`) and `SECRET_KEY`
(or `SERVICE_ROLE_KEY`) from the environment; if `API_URL` is unset it runs
`supabase status -o env` itself. To use a CLI that is not on `PATH`, set
`SUPABASE_CLI`, e.g. `SUPABASE_CLI="npx supabase@latest" npm run test:integration`.
The tests create their own users and courses and delete them afterwards, and
they refuse to run against a non-local `API_URL`.

---

## Project status

| Phase | Status |
|---|---|
| 0. Scaffolding (Next.js and shadcn/ui) | ✅ Done |
| 1. Database modelling and RLS | ✅ Done |
| 2. Auth and Supabase SSR | ✅ Done |
| 3. Instructor dashboard | ✅ Done |
| 4. Student view and resource protection | ✅ Done |
| 5. LLM integration | 🟡 In progress: Gemini connected, AI usage log next |
| 6. Optimisation, testing and thesis documentation | 🟡 Started |

See [ROADMAP.md](ROADMAP.md) for the detailed plan.

---

## Security notes
- `SUPABASE_SECRET_KEY` and LLM API keys stay on the server only. The secret key bypasses RLS and is used only in `lib/supabase/admin.ts`: joining a private course after the password is verified, and setting a course password after the author is confirmed.
- Private courses: the enrollments RLS policy accepts direct inserts only for published public courses; `courses.password_hash` is hidden from `anon`/`authenticated` by column privileges, and the UI reads `has_password` instead.
- Lesson HTML is sanitised before it is rendered (`lib/security/sanitize-html.ts`).
- Uploaded file paths are validated before Storage operations, and attachments are served only through short-lived signed URLs.
- AI requests are rate limited per user. The limiter is in memory, so it resets on restart and is not shared between instances; a database-backed limit is planned.
- AI prompts treat lesson content and user input as untrusted data to limit prompt injection.