import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { hashPassword } from "@/lib/security/password";

const NO_SESSION = {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
} as const;

export const PRIVATE_COURSE_PASSWORD = "correct-horse-42";

export type TestUser = {
  id: string;
  email: string;
  client: SupabaseClient;
};

export type Fixture = {
  admin: SupabaseClient;
  anon: SupabaseClient;
  author: TestUser;
  participant: TestUser;
  outsider: TestUser;
  publicCourseId: string;
  privateCourseId: string;
};

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing ${name} (set by vitest.integration.config.ts)`);
  }
  return value;
}

export function createAdminTestClient(): SupabaseClient {
  return createClient(
    requireEnv("NEXT_PUBLIC_SUPABASE_URL"),
    requireEnv("SUPABASE_SECRET_KEY"),
    NO_SESSION,
  );
}

export function createAnonTestClient(): SupabaseClient {
  return createClient(
    requireEnv("NEXT_PUBLIC_SUPABASE_URL"),
    requireEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
    NO_SESSION,
  );
}

async function createSignedInUser(
  admin: SupabaseClient,
  runId: string,
  role: string,
): Promise<TestUser> {
  const email = `ti-${role}-${runId}@example.test`;
  const password = `pw-${randomUUID()}`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error || !data.user) {
    throw new Error(`createUser(${role}) failed: ${error?.message}`);
  }

  const client = createAnonTestClient();
  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password,
  });
  if (signInError) {
    throw new Error(`signIn(${role}) failed: ${signInError.message}`);
  }
  return { id: data.user.id, email, client };
}

async function createPublishedCourse(
  admin: SupabaseClient,
  authorId: string,
  runId: string,
  passwordHash: string | null,
): Promise<string> {
  const kind = passwordHash ? "private" : "public";
  const { data, error } = await admin
    .from("courses")
    .insert({
      author_id: authorId,
      title: `TI ${kind} course ${runId}`,
      slug: `ti-${kind}-${runId}`,
      is_public: passwordHash === null,
      password_hash: passwordHash,
      status: "published",
    })
    .select("id")
    .single();
  if (error || !data) {
    throw new Error(`insert ${kind} course failed: ${error?.message}`);
  }

  const { error: lessonError } = await admin.from("lessons").insert({
    course_id: data.id,
    title: `TI ${kind} lesson`,
    content: "<p>Lesson body</p>",
    order_index: 1,
  });
  if (lessonError) {
    throw new Error(`insert ${kind} lesson failed: ${lessonError.message}`);
  }
  return data.id as string;
}

export async function createFixture(): Promise<Fixture> {
  const runId = randomUUID().slice(0, 8);
  const admin = createAdminTestClient();

  const author = await createSignedInUser(admin, runId, "author");
  const participant = await createSignedInUser(admin, runId, "participant");
  const outsider = await createSignedInUser(admin, runId, "outsider");

  const publicCourseId = await createPublishedCourse(admin, author.id, runId, null);
  const privateCourseId = await createPublishedCourse(
    admin,
    author.id,
    runId,
    await hashPassword(PRIVATE_COURSE_PASSWORD),
  );

  const { error: enrollError } = await admin
    .from("enrollments")
    .insert({ user_id: participant.id, course_id: privateCourseId });
  if (enrollError) {
    throw new Error(`enroll participant failed: ${enrollError.message}`);
  }

  return {
    admin,
    anon: createAnonTestClient(),
    author,
    participant,
    outsider,
    publicCourseId,
    privateCourseId,
  };
}

const TEST_EMAIL = /^ti-[a-z]+-[0-9a-f]{8}@example\.test$/;
const USERS_PAGE_SIZE = 1000;

/**
 * Deletes every user created by these tests (matched by email), so a run that
 * failed halfway through setup leaves nothing behind. Courses, lessons and
 * enrollments cascade from profiles, which cascade from auth.users.
 */
export async function destroyTestUsers(): Promise<void> {
  const admin = createAdminTestClient();
  const { data, error } = await admin.auth.admin.listUsers({
    page: 1,
    perPage: USERS_PAGE_SIZE,
  });
  if (error) {
    throw new Error(`listUsers failed: ${error.message}`);
  }
  for (const user of data.users) {
    if (user.email && TEST_EMAIL.test(user.email)) {
      await admin.auth.admin.deleteUser(user.id);
    }
  }
}
