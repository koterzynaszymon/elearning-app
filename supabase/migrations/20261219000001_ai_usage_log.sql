-- One row per call to the language model (Gemini): who made it, which feature
-- it served, which model answered, how many tokens it used and whether it
-- worked. It feeds usage limits and the usage figures in the thesis.
--
-- Rows are written only by the Next.js server with the secret key, after the
-- model has answered (lib/ai/usage-log.ts). The secret key bypasses RLS, so no
-- INSERT policy exists. The client roles get no write privileges at all; RLS
-- adds a second barrier on top of that.
--
-- output_tokens holds the tokens Gemini bills for the answer: candidates plus
-- "thinking" tokens. Failed calls that never reached the model store 0 tokens.

create table public.ai_usage_log (
    id            bigint      generated always as identity primary key,
    user_id       uuid        not null references public.profiles (id) on delete cascade,
    feature       text        not null,
    model         text        not null,
    input_tokens  integer     not null default 0,
    output_tokens integer     not null default 0,
    success       boolean     not null,
    error_kind    text,
    -- Optional context, so usage can be summed per course or lesson. Deleting
    -- a course or lesson keeps the row: the user's totals must stay correct.
    course_id     uuid        references public.courses (id) on delete set null,
    lesson_id     uuid        references public.lessons (id) on delete set null,
    created_at    timestamptz not null default now(),

    constraint ai_usage_log_feature_not_blank check (length(btrim(feature)) > 0),
    constraint ai_usage_log_tokens_non_negative check (input_tokens >= 0 and output_tokens >= 0),
    -- A failed call names its failure; a successful one has none.
    constraint ai_usage_log_error_kind_matches_success check (success = (error_kind is null))
);

-- Rate limits and per-user totals filter by user and a time window.
create index idx_ai_usage_log_user_created
    on public.ai_usage_log (user_id, created_at desc);

-- Global figures over a period (thesis metrics, daily totals).
create index idx_ai_usage_log_created
    on public.ai_usage_log (created_at desc);

-- Per-course totals; also keeps ON DELETE SET NULL from scanning the table.
create index idx_ai_usage_log_course
    on public.ai_usage_log (course_id)
    where course_id is not null;

create index idx_ai_usage_log_lesson
    on public.ai_usage_log (lesson_id)
    where lesson_id is not null;

alter table public.ai_usage_log enable row level security;

-- Privileges: a user may read, never write. Supabase's default privileges
-- would otherwise hand every client role full access to a new table.
revoke all on public.ai_usage_log from anon, authenticated;
grant select on public.ai_usage_log to authenticated;

create policy "Users can read their own AI usage"
    on public.ai_usage_log
    for select
    to authenticated
    using (auth.uid() = user_id);

-- Defence in depth: should someone later grant INSERT to a client role, this
-- restrictive policy still rejects it. Only the secret key (which skips RLS)
-- can write.
create policy "Clients cannot write AI usage"
    on public.ai_usage_log
    as restrictive
    for insert
    to anon, authenticated
    with check (false);
