import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { enrollWithPassword } from "@/lib/data-access/private-enrollment";
import {
  createFixture,
  destroyTestUsers,
  PRIVATE_COURSE_PASSWORD,
  type Fixture,
} from "./support/fixtures";

// Postgres "insufficient_privilege": raised both for a missing column/table
// grant and for a row rejected by an RLS WITH CHECK clause.
const INSUFFICIENT_PRIVILEGE = "42501";

let fx: Fixture;

async function countEnrollments(userId: string, courseId: string): Promise<number> {
  const { count, error } = await fx.admin
    .from("enrollments")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("course_id", courseId);
  if (error) {
    throw new Error(error.message);
  }
  return count ?? 0;
}

async function removeEnrollment(userId: string, courseId: string): Promise<void> {
  await fx.admin
    .from("enrollments")
    .delete()
    .eq("user_id", userId)
    .eq("course_id", courseId);
}

beforeAll(async () => {
  fx = await createFixture();
});

afterAll(async () => {
  await destroyTestUsers();
});

describe("courses.password_hash is not readable", () => {
  it("TI-01 anon: select password_hash from courses → permission denied", async () => {
    const { data, error } = await fx.anon
      .from("courses")
      .select("id, password_hash")
      .eq("id", fx.privateCourseId);

    expect(data).toBeNull();
    expect(error?.code).toBe(INSUFFICIENT_PRIVILEGE);
  });

  it("TI-02 signed-in user: select password_hash from courses → permission denied", async () => {
    const { data, error } = await fx.outsider.client
      .from("courses")
      .select("id, password_hash")
      .eq("id", fx.privateCourseId);

    expect(data).toBeNull();
    expect(error?.code).toBe(INSUFFICIENT_PRIVILEGE);
  });

  it("TI-10 anon: has_password is readable and true for the private course", async () => {
    const { data, error } = await fx.anon
      .from("courses")
      .select("id, is_public, has_password")
      .in("id", [fx.publicCourseId, fx.privateCourseId]);

    expect(error).toBeNull();
    const byId = new Map(data?.map((row) => [row.id, row]));
    expect(byId.get(fx.privateCourseId)).toMatchObject({ is_public: false, has_password: true });
    expect(byId.get(fx.publicCourseId)).toMatchObject({ is_public: true, has_password: false });
  });
});

describe("direct enrollment through the API", () => {
  it("TI-03 outsider: insert into enrollments for a private course → rejected by RLS", async () => {
    const { error } = await fx.outsider.client
      .from("enrollments")
      .insert({ user_id: fx.outsider.id, course_id: fx.privateCourseId });

    expect(error?.code).toBe(INSUFFICIENT_PRIVILEGE);
    expect(await countEnrollments(fx.outsider.id, fx.privateCourseId)).toBe(0);
  });

  it("TI-04 outsider: insert into enrollments for a public course → success", async () => {
    const { error } = await fx.outsider.client
      .from("enrollments")
      .insert({ user_id: fx.outsider.id, course_id: fx.publicCourseId });

    expect(error).toBeNull();
    expect(await countEnrollments(fx.outsider.id, fx.publicCourseId)).toBe(1);
    await removeEnrollment(fx.outsider.id, fx.publicCourseId);
  });
});

describe("enrollWithPassword (server path for private courses)", () => {
  it("TI-05 wrong password → no enrollment", async () => {
    const result = await enrollWithPassword(
      fx.outsider.id,
      fx.privateCourseId,
      "wrong-password",
      fx.admin,
    );

    expect(result).toEqual({ success: false, error: "Incorrect password" });
    expect(await countEnrollments(fx.outsider.id, fx.privateCourseId)).toBe(0);
  });

  it("TI-06 correct password → enrollment row exists", async () => {
    const result = await enrollWithPassword(
      fx.outsider.id,
      fx.privateCourseId,
      PRIVATE_COURSE_PASSWORD,
      fx.admin,
    );

    expect(result).toEqual({ success: true, data: { courseId: fx.privateCourseId } });
    expect(await countEnrollments(fx.outsider.id, fx.privateCourseId)).toBe(1);
    // Later tests rely on the outsider NOT being enrolled.
    await removeEnrollment(fx.outsider.id, fx.privateCourseId);
  });
});

describe("row-level access to course content and data", () => {
  it("TI-07 outsider: select lessons of a private course → 0 rows", async () => {
    const { data, error } = await fx.outsider.client
      .from("lessons")
      .select("id")
      .eq("course_id", fx.privateCourseId);

    expect(error).toBeNull();
    expect(data).toEqual([]);

    // Control: the enrolled participant does see the lesson.
    const { data: participantRows } = await fx.participant.client
      .from("lessons")
      .select("id")
      .eq("course_id", fx.privateCourseId);
    expect(participantRows).toHaveLength(1);
  });

  it("TI-08 participant: update the author's course → 0 rows changed, data unchanged", async () => {
    const { data: before } = await fx.admin
      .from("courses")
      .select("title")
      .eq("id", fx.privateCourseId)
      .single();

    const { data, error } = await fx.participant.client
      .from("courses")
      .update({ title: "Hijacked" })
      .eq("id", fx.privateCourseId)
      .select("id");

    expect(error).toBeNull();
    expect(data).toEqual([]);

    const { data: after } = await fx.admin
      .from("courses")
      .select("title")
      .eq("id", fx.privateCourseId)
      .single();
    expect(after?.title).toBe(before?.title);
  });

  it("TI-09 anon: select from enrollments → 0 rows or an error", async () => {
    const { data, error } = await fx.anon.from("enrollments").select("id, user_id, course_id");

    const blocked = error !== null || (data ?? []).length === 0;
    expect(blocked).toBe(true);
  });
});

describe("ai_usage_log: read-only for users, written only by the server", () => {
  const usageRow = (userId: string, feature: string) => ({
    user_id: userId,
    feature,
    model: "gemini-test",
    input_tokens: 10,
    output_tokens: 5,
    success: true,
  });

  beforeAll(async () => {
    const { error } = await fx.admin.from("ai_usage_log").insert([
      usageRow(fx.participant.id, "ti_participant_feature"),
      usageRow(fx.outsider.id, "ti_outsider_feature"),
    ]);
    if (error) {
      throw new Error(`seed ai_usage_log failed: ${error.message}`);
    }
  });

  it("TI-11 user: select from ai_usage_log → only their own rows", async () => {
    const { data, error } = await fx.participant.client
      .from("ai_usage_log")
      .select("user_id, feature");

    expect(error).toBeNull();
    expect(data).toEqual([{ user_id: fx.participant.id, feature: "ti_participant_feature" }]);
  });

  it("TI-12 user: insert into ai_usage_log, even as themselves → permission denied", async () => {
    const { error } = await fx.participant.client
      .from("ai_usage_log")
      .insert(usageRow(fx.participant.id, "ti_forged"));

    expect(error?.code).toBe(INSUFFICIENT_PRIVILEGE);

    const { count } = await fx.admin
      .from("ai_usage_log")
      .select("id", { count: "exact", head: true })
      .eq("feature", "ti_forged");
    expect(count).toBe(0);
  });

  it("TI-13 user: update or delete their own ai_usage_log row → permission denied, row intact", async () => {
    const update = await fx.participant.client
      .from("ai_usage_log")
      .update({ input_tokens: 0 })
      .eq("user_id", fx.participant.id);
    const remove = await fx.participant.client
      .from("ai_usage_log")
      .delete()
      .eq("user_id", fx.participant.id);

    expect(update.error?.code).toBe(INSUFFICIENT_PRIVILEGE);
    expect(remove.error?.code).toBe(INSUFFICIENT_PRIVILEGE);

    const { data } = await fx.admin
      .from("ai_usage_log")
      .select("input_tokens")
      .eq("user_id", fx.participant.id);
    expect(data).toEqual([{ input_tokens: 10 }]);
  });

  it("TI-14 anon: select from ai_usage_log → permission denied", async () => {
    const { data, error } = await fx.anon.from("ai_usage_log").select("id");

    expect(data).toBeNull();
    expect(error?.code).toBe(INSUFFICIENT_PRIVILEGE);
  });

  it("TI-15 server (secret key): can insert a usage row, incl. a failed call", async () => {
    const { error } = await fx.admin.from("ai_usage_log").insert({
      ...usageRow(fx.outsider.id, "ti_server_write"),
      success: false,
      error_kind: "rate-limited",
    });

    expect(error).toBeNull();
  });

  it("TI-16 the success flag and error_kind must agree (CHECK constraint)", async () => {
    const { error } = await fx.admin
      .from("ai_usage_log")
      .insert({ ...usageRow(fx.outsider.id, "ti_inconsistent"), success: false });

    expect(error?.code).toBe("23514");
  });
});
