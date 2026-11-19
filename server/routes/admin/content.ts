import { Router } from "express";
import { err, notFound } from "../../errors";
import { grantFor, requirePermission } from "../../middleware/auth";
import { courseFor, courseScope, editableCourse, lessonCourse, moduleCourse, type Actor } from "../../services/scope";
import { audit } from "../../services/audit";
import {
  createCourse,
  createLesson,
  createModule,
  deleteCourse,
  deleteLesson,
  deleteModule,
  getCourseTreeAdmin,
  getLessonAdmin,
  listCoursesAdmin,
  reorderLessons,
  reorderModules,
  requestReview,
  scheduleCourseRecompute,
  setArchived,
  setPublished,
  updateCourse,
  updateLesson,
  updateModule,
} from "../../services/content";
import { deleteQuiz, getQuizForAdmin, upsertQuiz } from "../../services/quiz";
import { idParam } from "../../utils/params";
import { parse } from "../../utils/validate";
import {
  courseCreateBody,
  courseUpdateBody,
  lessonCreateBody,
  lessonUpdateBody,
  moduleCreateBody,
  moduleUpdateBody,
  publishBody,
  quizInput,
  reorderBody,
} from "../../validators";

const actorOf = (req: { user?: Actor }): Actor => req.user!;

/**
 * Courses, modules, lessons and quizzes. Administrators work on every course; a trainer on their own
 * (courses.trainer_id), and only while it is not live: a trainer submits a course for review and an
 * administrator publishes it.
 */
export function contentRoutes(): Router {
  const r = Router();

  // ─── Courses ───────────────────────────────────────────────────────────────
  r.get("/courses", requirePermission("courses.view"), async (req, res) => {
    res.json(await listCoursesAdmin(courseScope(actorOf(req), grantFor(req, "courses.view"))));
  });

  r.get("/courses/:id", requirePermission("courses.view"), async (req, res) => {
    const id = idParam(req, "id", "Course");
    await courseFor(actorOf(req), grantFor(req, "courses.view"), id);
    res.json(await getCourseTreeAdmin(id));
  });

  r.post("/courses", requirePermission("courses.create"), async (req, res) => {
    const body = parse(courseCreateBody, req.body);
    const actor = actorOf(req);
    // A trainer's new course is theirs; an administrator may assign it to a trainer, or keep it unassigned.
    const platformWide = grantFor(req, "courses.edit") === true;
    if (!platformWide && body.trainerId !== undefined && body.trainerId !== null && body.trainerId !== actor.id) throw err("FORBIDDEN");
    const trainerId = platformWide ? (body.trainerId ?? null) : actor.id;
    const course = await createCourse(actor.id, body, trainerId);
    await audit(req, "course.created", { type: "course", id: course.id }, { slug: course.slug, trainerId });
    res.status(201).json(course);
  });

  r.put("/courses/:id", requirePermission("courses.edit"), async (req, res) => {
    const id = idParam(req, "id", "Course");
    const grant = grantFor(req, "courses.edit");
    await editableCourse(actorOf(req), grant, id);
    const patch = parse(courseUpdateBody, req.body);
    // Who owns a course is an administrator's decision.
    if (grant === "own" && patch.trainerId !== undefined) throw err("FORBIDDEN");
    const course = await updateCourse(id, patch);
    await audit(req, "course.updated", { type: "course", id }, { fields: Object.keys(patch), trainerId: patch.trainerId });
    res.json(course);
  });

  /** A trainer asks an administrator to check the course and make it live. */
  r.post("/courses/:id/submit-review", requirePermission("courses.edit"), async (req, res) => {
    const id = idParam(req, "id", "Course");
    await editableCourse(actorOf(req), grantFor(req, "courses.edit"), id);
    const course = await requestReview(id);
    await audit(req, "course.review_requested", { type: "course", id });
    res.json(course);
  });

  r.patch("/courses/:id/publish", requirePermission("courses.publish"), async (req, res) => {
    const id = idParam(req, "id", "Course");
    const { published } = parse(publishBody, req.body);
    const course = await setPublished(id, published);
    await audit(req, published ? "course.published" : "course.unpublished", { type: "course", id });
    res.json(course);
  });

  r.patch("/courses/:id/archive", requirePermission("courses.archive"), async (req, res) => {
    const id = idParam(req, "id", "Course");
    const course = await setArchived(id, true);
    await audit(req, "course.archived", { type: "course", id });
    res.json(course);
  });

  r.patch("/courses/:id/unarchive", requirePermission("courses.archive"), async (req, res) => {
    const id = idParam(req, "id", "Course");
    const course = await setArchived(id, false);
    await audit(req, "course.unarchived", { type: "course", id });
    res.json(course);
  });

  r.delete("/courses/:id", requirePermission("courses.delete"), async (req, res) => {
    const id = idParam(req, "id", "Course");
    await deleteCourse(id);
    await audit(req, "course.deleted", { type: "course", id });
    res.json({ message: "Course deleted" });
  });

  // ─── Modules ───────────────────────────────────────────────────────────────
  r.post("/courses/:courseId/modules", requirePermission("courses.edit"), async (req, res) => {
    const courseId = idParam(req, "courseId", "Course");
    await editableCourse(actorOf(req), grantFor(req, "courses.edit"), courseId);
    const mod = await createModule(courseId, parse(moduleCreateBody, req.body));
    await audit(req, "module.created", { type: "module", id: mod.id }, { courseId });
    res.status(201).json(mod);
  });

  r.post("/courses/:courseId/modules/reorder", requirePermission("courses.edit"), async (req, res) => {
    const courseId = idParam(req, "courseId", "Course");
    await editableCourse(actorOf(req), grantFor(req, "courses.edit"), courseId);
    await reorderModules(courseId, parse(reorderBody, req.body).ids);
    await audit(req, "module.reordered", { type: "course", id: courseId });
    res.json({ message: "Modules reordered" });
  });

  r.put("/modules/:id", requirePermission("courses.edit"), async (req, res) => {
    const id = idParam(req, "id", "Module");
    await moduleCourse(actorOf(req), grantFor(req, "courses.edit"), id, "edit");
    const mod = await updateModule(id, parse(moduleUpdateBody, req.body));
    await audit(req, "module.updated", { type: "module", id });
    res.json(mod);
  });

  r.delete("/modules/:id", requirePermission("courses.edit"), async (req, res) => {
    const id = idParam(req, "id", "Module");
    await moduleCourse(actorOf(req), grantFor(req, "courses.edit"), id, "edit");
    await deleteModule(id);
    await audit(req, "module.deleted", { type: "module", id });
    res.json({ message: "Module deleted" });
  });

  // ─── Lessons ───────────────────────────────────────────────────────────────
  r.post("/modules/:moduleId/lessons", requirePermission("courses.edit"), async (req, res) => {
    const moduleId = idParam(req, "moduleId", "Module");
    await moduleCourse(actorOf(req), grantFor(req, "courses.edit"), moduleId, "edit");
    const lesson = await createLesson(moduleId, parse(lessonCreateBody, req.body));
    await audit(req, "lesson.created", { type: "lesson", id: lesson.id }, { moduleId });
    res.status(201).json(lesson);
  });

  r.post("/modules/:moduleId/lessons/reorder", requirePermission("courses.edit"), async (req, res) => {
    const moduleId = idParam(req, "moduleId", "Module");
    await moduleCourse(actorOf(req), grantFor(req, "courses.edit"), moduleId, "edit");
    await reorderLessons(moduleId, parse(reorderBody, req.body).ids);
    await audit(req, "lesson.reordered", { type: "module", id: moduleId });
    res.json({ message: "Lessons reordered" });
  });

  r.get("/lessons/:id", requirePermission("courses.view"), async (req, res) => {
    const id = idParam(req, "id", "Lesson");
    await lessonCourse(actorOf(req), grantFor(req, "courses.view"), id, "view");
    res.json(await getLessonAdmin(id));
  });

  r.put("/lessons/:id", requirePermission("courses.edit"), async (req, res) => {
    const id = idParam(req, "id", "Lesson");
    await lessonCourse(actorOf(req), grantFor(req, "courses.edit"), id, "edit");
    const patch = parse(lessonUpdateBody, req.body);
    const lesson = await updateLesson(id, patch);
    await audit(req, "lesson.updated", { type: "lesson", id }, { fields: Object.keys(patch) });
    res.json(lesson);
  });

  r.delete("/lessons/:id", requirePermission("courses.edit"), async (req, res) => {
    const id = idParam(req, "id", "Lesson");
    await lessonCourse(actorOf(req), grantFor(req, "courses.edit"), id, "edit");
    await deleteLesson(id);
    await audit(req, "lesson.deleted", { type: "lesson", id });
    res.json({ message: "Lesson deleted" });
  });

  // ─── Quizzes (one per module) ──────────────────────────────────────────────
  r.get("/modules/:moduleId/quiz", requirePermission("courses.view"), async (req, res) => {
    const moduleId = idParam(req, "moduleId", "Module");
    await moduleCourse(actorOf(req), grantFor(req, "courses.view"), moduleId, "view");
    const quiz = await getQuizForAdmin(moduleId);
    if (!quiz) throw notFound("Quiz");
    res.json(quiz);
  });

  /** Creates the quiz or replaces its title, pass mark and questions. */
  r.put("/modules/:moduleId/quiz", requirePermission("courses.edit"), async (req, res) => {
    const moduleId = idParam(req, "moduleId", "Module");
    const course = await moduleCourse(actorOf(req), grantFor(req, "courses.edit"), moduleId, "edit");
    const quiz = await upsertQuiz(moduleId, parse(quizInput, req.body));
    await audit(req, "quiz.saved", { type: "module", id: moduleId }, { questions: quiz?.questions.length ?? 0 });
    scheduleCourseRecompute(course.id);
    res.json(quiz);
  });

  r.delete("/modules/:moduleId/quiz", requirePermission("courses.edit"), async (req, res) => {
    const moduleId = idParam(req, "moduleId", "Module");
    const course = await moduleCourse(actorOf(req), grantFor(req, "courses.edit"), moduleId, "edit");
    const removed = await deleteQuiz(moduleId);
    if (!removed) throw notFound("Quiz");
    await audit(req, "quiz.deleted", { type: "module", id: moduleId });
    scheduleCourseRecompute(course.id);
    res.json({ message: "Quiz deleted" });
  });

  return r;
}
