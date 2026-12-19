-- Closes two holes around private (password-protected) courses:
--
--   1. The enrollments INSERT policy only required a published course, so any
--      signed-in user could insert their own row for a private course straight
--      through the Supabase API and skip the password check in the app.
--      A learner may now enroll directly only in published PUBLIC courses.
--      Joining a private course is done exclusively by the Next.js server,
--      which verifies the password and writes the row with the secret key
--      (lib/data-access/private-enrollment.ts). The secret key bypasses RLS,
--      so that server path is the only way into a private course.
--
--   2. courses.password_hash was readable by everyone, anon included, because
--      of the table-wide SELECT grant combined with the "All courses are
--      visible" policy. RLS filters rows, not columns, so the column is hidden
--      with column-level privileges instead: anon/authenticated get every
--      column except password_hash. Writes to password_hash (insert and update)
--      are likewise reserved to the server's secret key, after it has checked
--      that the caller is the course author.
--
-- has_password exposes the one fact the UI needs ("is a password set?")
-- without exposing the hash itself.
--
-- Note: with column-level SELECT, `select *` on courses (including the
-- implicit `*` of `.insert().select()` / `.update().select()`) fails with
-- "permission denied for table courses". Callers must list columns.

-- 1. Enrollment: direct writes only for published public courses -----------

drop policy "Users can enroll themselves in published courses" on public.enrollments;

create policy "Users can enroll themselves in published public courses"
    on public.enrollments
    for insert
    to authenticated
    with check (
        auth.uid() = user_id
        and exists (
            select 1 from public.courses
            where courses.id = enrollments.course_id
            and courses.status = 'published'
            and courses.is_public = true
        )
    );

-- 2. has_password: derived flag the UI may read ----------------------------

alter table public.courses
    add column has_password boolean
        generated always as (password_hash is not null) stored;

-- 3. Hide password_hash from anon / authenticated --------------------------

revoke select on public.courses from anon, authenticated;
grant select (
    id,
    author_id,
    title,
    slug,
    description,
    is_public,
    has_password,
    status,
    category,
    level,
    created_at,
    updated_at
) on public.courses to anon, authenticated;

-- Columns an author may set when creating a course. password_hash is set by
-- the server (secret key) for private courses.
revoke insert on public.courses from authenticated;
grant insert (
    author_id,
    title,
    slug,
    description,
    is_public,
    status,
    category,
    level
) on public.courses to authenticated;

-- Columns an author may edit. id, author_id and created_at never change,
-- updated_at is maintained by the courses_updated_at trigger, and
-- password_hash is changed by the server (secret key).
revoke update on public.courses from authenticated;
grant update (
    title,
    slug,
    description,
    is_public,
    status,
    category,
    level
) on public.courses to authenticated;

-- Checked functions: get_published_catalogue, get_course_progress,
-- get_enrolled_courses and get_course_roster all return explicit column
-- lists without password_hash, so they need no change.
