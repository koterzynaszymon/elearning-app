import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Result } from "@/app/types/profile";

/**
 * Supabase client authenticated with the project's secret key.
 *
 * It BYPASSES row-level security. Use it only in trusted server code, and only
 * after the caller's identity and rights have been checked with the regular
 * (cookie-based) client. Current uses:
 *   - joining a private course after the password was verified
 *     (lib/data-access/private-enrollment.ts)
 *   - setting or clearing a course password after confirming the caller is
 *     the course author (lib/data-access/courses.ts)
 *
 * The secret key is read from SUPABASE_SECRET_KEY, which must never carry a
 * NEXT_PUBLIC_ prefix. The "server-only" import makes the build fail if this
 * module is ever pulled into a Client Component.
 */
export function createAdminClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secretKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY for the admin Supabase client",
    );
  }

  return createClient(url, secretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

/**
 * Result-returning variant of createAdminClient for data-access code, so a
 * missing server key surfaces as an ordinary error instead of a throw.
 */
export function getAdminClient(): Result<SupabaseClient> {
  try {
    return { success: true, data: createAdminClient() };
  } catch (error) {
    console.error(error);
    return { success: false, error: "This action is unavailable right now" };
  }
}
