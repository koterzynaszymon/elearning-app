"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { hashPassword } from "@/lib/security/password";
import {
  COURSE_CATEGORIES,
  COURSE_LEVELS,
  CourseCategory,
  CourseLevel,
  CourseType,
  CreateCourseInput,
  UpdateCourseSettingsInput,
} from "@/app/types/course";
import { ExploreCourse } from "@/app/types/explore";
import { AuthoredCourse } from "@/app/types/author";
import { Result } from "@/app/types/profile";

type PublishedCatalogueRow = {
  id: string;
  title: string;
  description: string | null;
  is_public: boolean;
  updated_at: string;
  author_name: string;
  lesson_count: number;
  student_count: number;
  category: CourseCategory;
  level: CourseLevel;
  avg_rating: number | null;
  rating_count: number;
};

function isCourseCategory(value: string): value is CourseCategory {
  return (COURSE_CATEGORIES as readonly string[]).includes(value);
}

function isCourseLevel(value: string): value is CourseLevel {
  return (COURSE_LEVELS as readonly string[]).includes(value);
}

function mapPublishedCourse(row: PublishedCatalogueRow): ExploreCourse {
  return {
    id: row.id,
    title: row.title,
    description: row.description?.trim() ?? "",
    authorName: row.author_name,
    isPublic: row.is_public,
    lessonCount: row.lesson_count,
    studentCount: row.student_count,
    publishedAt: row.updated_at,
    category: isCourseCategory(row.category) ? row.category : "other",
    level: isCourseLevel(row.level) ? row.level : "beginner",
    averageRating: row.avg_rating,
    ratingCount: row.rating_count,
  };
}

function mapAuthoredCourse(row: CourseType): AuthoredCourse {
  return {
    id: row.id,
    title: row.title,
    description: row.description?.trim() ?? "",
    status: row.status,
    isPublic: row.is_public,
    updatedAt: row.updated_at,
  };
}

const TITLE_MIN = 1;
const TITLE_MAX = 80;
const DESCRIPTION_MAX = 320;
const PASSWORD_MIN = 4;
const SLUG_BASE_MAX = 60;
const SLUG_SUFFIX_BYTES = 3;

// Explicit column list: anon/authenticated have no SELECT on password_hash
// (migration 20261211000001), so `select *` is rejected by Postgres.
const COURSE_COLUMNS =
  "id, author_id, title, slug, description, is_public, has_password, status, category, level, created_at, updated_at";

function slugify(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_BASE_MAX);
}

function buildSlug(title: string): string {
  const base = slugify(title) || "course";
  const suffix = randomBytes(SLUG_SUFFIX_BYTES).toString("hex");
  return `${base}-${suffix}`;
}

type PasswordChange =
  | { kind: "keep" }
  | { kind: "set"; hash: string | null };

const PASSWORD_REQUIRED_ERROR = `A private course needs a password of at least ${PASSWORD_MIN} characters`;

async function resolvePasswordChange(
  isPublic: boolean,
  password: string | null,
  hasPassword: boolean,
): Promise<Result<PasswordChange>> {
  if (isPublic) {
    return {
      success: true,
      data: hasPassword ? { kind: "set", hash: null } : { kind: "keep" },
    };
  }
  if (password) {
    if (password.length < PASSWORD_MIN) {
      return { success: false, error: PASSWORD_REQUIRED_ERROR };
    }
    return {
      success: true,
      data: { kind: "set", hash: await hashPassword(password) },
    };
  }
  if (!hasPassword) {
    return { success: false, error: PASSWORD_REQUIRED_ERROR };
  }
  return { success: true, data: { kind: "keep" } };
}

export async function getCourseById(
  courseId: string,
): Promise<CourseType | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("courses")
    .select(COURSE_COLUMNS)
    .eq("id", courseId)
    .single();
  if (error) {
    console.error(error);
    return null;
  }
  return data as CourseType;
}

export async function getPublishedCourses(): Promise<ExploreCourse[]> {
  const supabase = await createClient();
  // SECURITY DEFINER RPC — see migration published_catalogue.sql.
  // Needed so lesson/student counts are accurate under RLS, without it, RLS blocks for example visibility of student count.
  const { data, error } = await supabase.rpc("get_published_catalogue");

  if (error) {
    console.error(error);
    return [];
  }

  return (data as PublishedCatalogueRow[]).map(mapPublishedCourse);
}

export async function getDraftCoursesByAuthor(): Promise<CourseType[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return [];
  }
  const { data, error } = await supabase
    .from("courses")
    .select(COURSE_COLUMNS)
    .eq("author_id", user.id)
    .eq("status", "draft")
    .order("updated_at", { ascending: false });
  if (error) {
    console.error(error);
    return [];
  }
  return data as CourseType[];
}

export async function getCoursesByAuthor(): Promise<AuthoredCourse[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return [];
  }
  const { data, error } = await supabase
    .from("courses")
    .select(COURSE_COLUMNS)
    .eq("author_id", user.id)
    .order("updated_at", { ascending: false });
  if (error) {
    console.error(error);
    return [];
  }
  return (data as CourseType[]).map(mapAuthoredCourse);
}

export async function getCourseByIdForAuthor(
  courseId: string,
): Promise<CourseType | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return null;
  }
  const { data, error } = await supabase
    .from("courses")
    .select(COURSE_COLUMNS)
    .eq("id", courseId)
    .eq("author_id", user.id)
    .single();
  if (error) {
    console.error(error);
    return null;
  }
  return data as CourseType;
}

export async function publishCourse(
  courseId: string,
): Promise<Result<CourseType>> {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();
  if (authError || !user) {
    return { success: false, error: "User not found" };
  }

  const { data, error } = await supabase
    .from("courses")
    .update({ status: "published" })
    .eq("id", courseId)
    .eq("author_id", user.id)
    .select(COURSE_COLUMNS)
    .single();

  if (error) {
    return { success: false, error: error.message };
  }
  return { success: true, data: data as CourseType };
}


export async function updateCourseSettings({
  courseId,
  title,
  description,
  isPublic,
  password,
  category,
  level,
}: UpdateCourseSettingsInput): Promise<Result<CourseType>> {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();
  if (authError || !user) {
    return { success: false, error: "User not found" };
  }

  title = title.trim();
  description = description?.trim() || null;
  password = password?.trim() || null;

  if (title.length < TITLE_MIN || title.length > TITLE_MAX) {
    return {
      success: false,
      error: `Title must be between ${TITLE_MIN} and ${TITLE_MAX} characters`,
    };
  }
  if (description && description.length > DESCRIPTION_MAX) {
    return {
      success: false,
      error: `Description must be ${DESCRIPTION_MAX} characters or fewer`,
    };
  }
  if (!isCourseCategory(category)) {
    return { success: false, error: "Invalid category" };
  }
  if (!isCourseLevel(level)) {
    return { success: false, error: "Invalid level" };
  }

  const { data: existing, error: fetchError } = await supabase
    .from("courses")
    .select("has_password")
    .eq("id", courseId)
    .eq("author_id", user.id)
    .single();
  if (fetchError || !existing) {
    return { success: false, error: "Course not found" };
  }

  const change = await resolvePasswordChange(
    isPublic,
    password,
    existing.has_password as boolean,
  );
  if (!change.success) {
    return change;
  }

  const fields = { title, description, is_public: isPublic, category, level };
  let writer: SupabaseClient = supabase;
  let payload: Record<string, unknown> = fields;
  if (change.data.kind === "set") {
    // password_hash is not writable by `authenticated`; the caller was just
    // confirmed as the author above, and the update stays scoped to author_id.
    const admin = getAdminClient();
    if (!admin.success) {
      return admin;
    }
    writer = admin.data;
    payload = { ...fields, password_hash: change.data.hash };
  }

  const { data, error } = await writer
    .from("courses")
    .update(payload)
    .eq("id", courseId)
    .eq("author_id", user.id)
    .select(COURSE_COLUMNS)
    .single();

  if (error) {
    return { success: false, error: error.message };
  }

  revalidatePath(`/dashboard/author-space/${courseId}`, "layout");
  return { success: true, data: data as CourseType };
}

export async function createCourseDraft({
  title,
  description,
  isPublic,
  password,
  category,
  level,
}: CreateCourseInput): Promise<Result<CourseType>> {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();
  if (authError || !user) {
    return { success: false, error: "User not found" };
  }

  title = title.trim();
  description = description?.trim() || null;
  password = password?.trim() || null;

  if (title.length < TITLE_MIN || title.length > TITLE_MAX) {
    return {
      success: false,
      error: `Title must be between ${TITLE_MIN} and ${TITLE_MAX} characters`,
    };
  }
  if (description && description.length > DESCRIPTION_MAX) {
    return {
      success: false,
      error: `Description must be ${DESCRIPTION_MAX} characters or fewer`,
    };
  }
  if (!isPublic && (!password || password.length < PASSWORD_MIN)) {
    return {
      success: false,
      error: `A private course needs a password of at least ${PASSWORD_MIN} characters`,
    };
  }
  if (!isCourseCategory(category)) {
    return { success: false, error: "Invalid category" };
  }
  if (!isCourseLevel(level)) {
    return { success: false, error: "Invalid level" };
  }

  const fields = {
    author_id: user.id,
    title,
    slug: buildSlug(title),
    description,
    is_public: isPublic,
    category,
    level,
  };
  let writer: SupabaseClient = supabase;
  let payload: Record<string, unknown> = fields;
  if (!isPublic && password) {
    // password_hash is not insertable by `authenticated`; author_id is the
    // session user, so the server writes the row with the secret key.
    const admin = getAdminClient();
    if (!admin.success) {
      return admin;
    }
    writer = admin.data;
    payload = { ...fields, password_hash: await hashPassword(password) };
  }

  const { data, error } = await writer
    .from("courses")
    .insert(payload)
    .select(COURSE_COLUMNS)
    .single();

  if (error) {
    return { success: false, error: error.message };
  }
  return { success: true, data: data as CourseType };
}
