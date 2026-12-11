import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { getAdminClient } from "@/lib/supabase/admin";
import { verifyPassword } from "@/lib/security/password";
import type { Result } from "@/app/types/profile";

/*
 * Deliberately NOT a "use server" module: every export of such a module becomes
 * a public endpoint, and this function trusts the userId it is given. It must
 * only be called by server code that took userId from the authenticated
 * session (see enrollInCourse in enrollments.ts).
 */

type PrivateCourseRow = {
  id: string;
  status: string;
  is_public: boolean;
  author_id: string;
  password_hash: string | null;
};

const UNIQUE_VIOLATION = "23505";

async function getPrivateCourse(
  admin: SupabaseClient,
  courseId: string,
): Promise<Result<PrivateCourseRow>> {
  const { data, error } = await admin
    .from("courses")
    .select("id, status, is_public, author_id, password_hash")
    .eq("id", courseId)
    .maybeSingle();
  if (error || !data) {
    return { success: false, error: "Course not found" };
  }
  return { success: true, data: data as PrivateCourseRow };
}

async function checkCourseAccess(
  course: PrivateCourseRow,
  userId: string,
  password: string,
): Promise<Result<null>> {
  if (course.status !== "published") {
    return { success: false, error: "This course is not published yet" };
  }
  if (course.is_public) {
    return { success: false, error: "This course does not use a password" };
  }
  if (course.author_id === userId) {
    return {
      success: false,
      error: "You already own this course — no need to join it",
    };
  }
  if (!course.password_hash) {
    return { success: false, error: "This course is not joinable right now" };
  }
  const ok = await verifyPassword(password, course.password_hash);
  if (!ok) {
    return { success: false, error: "Incorrect password" };
  }
  return { success: true, data: null };
}

/**
 * Enrolls `userId` in the private course `courseId` if `password` matches.
 *
 * The RLS policy on enrollments refuses direct inserts for private courses, so
 * the row is written with the secret-key client once the password is verified.
 * `admin` is injectable for integration tests; production code omits it.
 */
export async function enrollWithPassword(
  userId: string,
  courseId: string,
  password: string,
  admin?: SupabaseClient,
): Promise<Result<{ courseId: string }>> {
  if (password.trim().length === 0) {
    return { success: false, error: "This course requires a password" };
  }

  let client: SupabaseClient;
  if (admin) {
    client = admin;
  } else {
    const created = getAdminClient();
    if (!created.success) {
      return created;
    }
    client = created.data;
  }

  const course = await getPrivateCourse(client, courseId);
  if (!course.success) {
    return course;
  }
  const access = await checkCourseAccess(course.data, userId, password);
  if (!access.success) {
    return access;
  }

  const { error } = await client
    .from("enrollments")
    .insert({ user_id: userId, course_id: courseId });

  // Already enrolled counts as success, same as the public-course path.
  if (error && error.code !== UNIQUE_VIOLATION) {
    console.error(error);
    return { success: false, error: "Could not join this course" };
  }
  return { success: true, data: { courseId } };
}
