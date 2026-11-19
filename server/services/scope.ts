/**
 * The "own" half of the RBAC matrix: a trainer works on the courses assigned to them (courses.trainer_id)
 * and sees only the learners enrolled in those courses. Every check answers "not found" rather than
 * "forbidden" for things outside the trainer's scope, so the console cannot be used to learn what exists.
 */
import { and, eq, sql, type SQL } from "drizzle-orm";
import type { Grant } from "@shared/permissions";
import { courses, lessons, modules, users, type Role } from "@shared/schema";
import { db } from "../db";
import { err, notFound } from "../errors";

export interface Actor {
  id: string;
  role: Role;
}

type CourseRow = typeof courses.$inferSelect;

/** Narrows a query on `courses` to what the actor may see under this grant (nothing to add for a platform-wide grant). */
export function courseScope(actor: Actor, grant: Grant): SQL | undefined {
  return grant === "own" ? eq(courses.trainerId, actor.id) : undefined;
}

/**
 * Narrows a query on `users` (learners) to those enrolled in one of the trainer's courses. Uses the
 * literal "users"."id" (see people.ts: drizzle would print a bare "id" that a subquery resolves to its own table).
 */
export function learnerScope(actor: Actor, grant: Grant): SQL | undefined {
  if (grant !== "own") return undefined;
  return sql`EXISTS (SELECT 1 FROM course_enrollments e JOIN courses c ON c.id = e.course_id WHERE e.user_id = "users"."id" AND c.trainer_id = ${actor.id})`;
}

/** The ids of the courses a trainer owns (for filtering lists that are not queries on `courses`). */
export async function ownCourseIds(actorId: string): Promise<string[]> {
  const rows = await db.select({ id: courses.id }).from(courses).where(eq(courses.trainerId, actorId));
  return rows.map((r) => r.id);
}

/** The course, if the actor may see it; NOT_FOUND otherwise. */
export async function courseFor(actor: Actor, grant: Grant, courseId: string): Promise<CourseRow> {
  const [course] = await db
    .select()
    .from(courses)
    .where(and(eq(courses.id, courseId), courseScope(actor, grant)))
    .limit(1);
  if (!course) throw notFound("Course");
  return course;
}

/**
 * The course, if the actor may change it now. A trainer changes their own course only while it is not
 * live: what learners see has been checked by an administrator (the trainer submits, an admin publishes).
 */
export async function editableCourse(actor: Actor, grant: Grant, courseId: string): Promise<CourseRow> {
  const course = await courseFor(actor, grant, courseId);
  if (grant === "own" && course.isPublished) throw err("COURSE_LIVE_LOCKED");
  return course;
}

export async function courseIdOfModuleOrNull(moduleId: string): Promise<string | null> {
  const [row] = await db.select({ courseId: modules.courseId }).from(modules).where(eq(modules.id, moduleId)).limit(1);
  return row?.courseId ?? null;
}

export async function courseIdOfLessonOrNull(lessonId: string): Promise<string | null> {
  const [row] = await db
    .select({ courseId: modules.courseId })
    .from(lessons)
    .innerJoin(modules, eq(modules.id, lessons.moduleId))
    .where(eq(lessons.id, lessonId))
    .limit(1);
  return row?.courseId ?? null;
}

/** Module → its course, checked like `courseFor` / `editableCourse`. */
export async function moduleCourse(actor: Actor, grant: Grant, moduleId: string, mode: "view" | "edit"): Promise<CourseRow> {
  const courseId = await courseIdOfModuleOrNull(moduleId);
  if (!courseId) throw notFound("Module");
  return mode === "edit" ? editableCourse(actor, grant, courseId) : courseFor(actor, grant, courseId);
}

export async function lessonCourse(actor: Actor, grant: Grant, lessonId: string, mode: "view" | "edit"): Promise<CourseRow> {
  const courseId = await courseIdOfLessonOrNull(lessonId);
  if (!courseId) throw notFound("Lesson");
  return mode === "edit" ? editableCourse(actor, grant, courseId) : courseFor(actor, grant, courseId);
}

/** NOT_FOUND unless the learner exists and, for a trainer, is enrolled in one of their courses. */
export async function assertLearnerVisible(actor: Actor, grant: Grant, learnerId: string): Promise<void> {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, learnerId), eq(users.role, "worker"), sql`${users.deletedAt} IS NULL`, learnerScope(actor, grant)))
    .limit(1);
  if (!row) throw notFound("Worker");
}
