import { useMemo, useState } from "react";
import { CATEGORIES, DIFFICULTIES, LEVELS, LEVEL_LABELS, TRADES, TRADE_LABELS, type Category, type Difficulty, type Level, type Trade } from "@shared/constants";
import { api } from "../api";
import { formatDate, formatNumber, plural, slugify, titleCase } from "../format";
import { useAction, useApi, useDocumentTitle } from "../hooks";
import { navigate, useQueryState } from "../router";
import { useSession } from "../session";
import type { CourseRow, CourseStatus, TrainerOption } from "../types";
import { Badge, Button, EmptyState, ErrorNotice, Loading, Modal, PageHeader, Panel, SelectField, TextField, fieldError, useToast } from "../ui";

export const categoryOptions = CATEGORIES.map((value) => ({ value, label: titleCase(value) }));
export const difficultyOptions = DIFFICULTIES.map((value) => ({ value, label: titleCase(value) }));
/** The trade and level printed on the certificate (Certification Policy 4); "" = not set. */
export const tradeOptions: readonly { value: Trade | ""; label: string }[] = [{ value: "", label: "— not set —" }, ...TRADES.map((value) => ({ value, label: TRADE_LABELS[value].en }))];
export const levelOptions: readonly { value: Level | ""; label: string }[] = [{ value: "", label: "— not set —" }, ...LEVELS.map((value) => ({ value, label: LEVEL_LABELS[value].en }))];
export const trainerOptions = (trainers: TrainerOption[] | undefined): readonly { value: string; label: string }[] => [
  { value: "", label: "Nobody — administrators edit it" },
  ...(trainers ?? []).map((t) => ({ value: t.id, label: `${t.displayName} (@${t.username})` })),
];

export function StatusBadge({ status }: { status: CourseStatus }) {
  return status === "published" ? <Badge tone="good">Published</Badge> : status === "archived" ? <Badge>Archived</Badge> : <Badge tone="warn">Draft</Badge>;
}

function NewCourseDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const { grant } = useSession();
  const assigns = grant("courses.edit") === true; // an administrator may give the course to a trainer
  const trainers = useApi<TrainerOption[]>(assigns ? "/admin/trainers" : null);
  const [trade, setTrade] = useState<Trade | "">("");
  const [level, setLevel] = useState<Level | "">("");
  const [trainerId, setTrainerId] = useState("");
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [category, setCategory] = useState<Category>("safety");
  const [difficulty, setDifficulty] = useState<Difficulty>("beginner");
  const [description, setDescription] = useState("");
  const [problems, setProblems] = useState<Record<string, string>>({});

  const create = useAction(() =>
    api.post<CourseRow>("/admin/courses", {
      title: title.trim(),
      slug: slug.trim(),
      category,
      difficulty,
      description: description.trim(),
      trade: trade || null,
      level: level || null,
      ...(assigns ? { trainerId: trainerId || null } : {}),
    })
  );
  const err = create.error;

  const submit = async () => {
    const found: Record<string, string> = {};
    if (title.trim().length < 2) found.title = "Give the course a title (at least 2 letters)";
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug.trim()) || slug.trim().length < 2) found.slug = "Use lowercase letters, numbers and single hyphens, like “working-at-height”";
    if (description.trim().length < 10) found.description = "Describe the course in at least a sentence (10 characters)";
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    const result = await create.run();
    if (result.ok) {
      toast("Course created — now add its modules and lessons");
      navigate(`/courses/${result.value.id}`);
    }
  };

  return (
    <Modal
      title="New course"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button tone="primary" busy={create.busy} onClick={() => void submit()}>
            Create course
          </Button>
        </>
      }
    >
      <form
        className="form-grid"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {err && Object.keys(err.fields).length === 0 ? (
          <div className="wide">
            <ErrorNotice error={err} />
          </div>
        ) : null}
        <TextField
          className="wide"
          label="Title"
          required
          value={title}
          maxLength={160}
          autoFocus
          onChange={(value) => {
            setTitle(value);
            if (!slugEdited) setSlug(slugify(value));
          }}
          error={problems.title ?? fieldError(err, "title")}
        />
        <TextField
          className="wide"
          label="Address (slug)"
          required
          value={slug}
          maxLength={80}
          spellCheck={false}
          autoComplete="off"
          onChange={(value) => {
            setSlug(value.toLowerCase());
            setSlugEdited(true);
          }}
          error={problems.slug ?? fieldError(err, "slug")}
          hint="Used in links to the course. It is filled in from the title; change it only if you need to."
        />
        <SelectField label="Topic" value={category} onChange={setCategory} options={categoryOptions} error={fieldError(err, "category")} />
        <SelectField label="Difficulty" value={difficulty} onChange={setDifficulty} options={difficultyOptions} error={fieldError(err, "difficulty")} />
        <SelectField label="Trade (on the certificate)" value={trade} onChange={setTrade} options={tradeOptions} error={fieldError(err, "trade")} />
        <SelectField label="Certificate level" value={level} onChange={setLevel} options={levelOptions} error={fieldError(err, "level")} />
        {assigns ? (
          <SelectField className="wide" label="Trainer (owner)" value={trainerId} onChange={setTrainerId} options={trainerOptions(trainers.data)} hint="The trainer can edit it while it is a draft and ask you to publish it." />
        ) : null}
        <TextField
          className="wide"
          label="Description"
          required
          multiline
          rows={4}
          value={description}
          maxLength={4000}
          onChange={setDescription}
          error={problems.description ?? fieldError(err, "description")}
          hint="What a learner will be able to do after this course. You can add the Hindi version on the next screen."
        />
        <button type="submit" className="sr-only" tabIndex={-1}>
          Create
        </button>
      </form>
    </Modal>
  );
}

const STATUS_TABS: readonly { value: "all" | CourseStatus; label: string }[] = [
  { value: "all", label: "All" },
  { value: "published", label: "Published" },
  { value: "draft", label: "Drafts" },
  { value: "archived", label: "Archived" },
];

export function Courses() {
  useDocumentTitle("Courses");
  const { can, grant } = useSession();
  const own = grant("courses.view") === "own";
  const list = useApi<CourseRow[]>("/admin/courses");
  const [filters, setFilters] = useQueryState({ status: "all" });
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);

  const all = useMemo(() => list.data ?? [], [list.data]);
  const counts = useMemo(() => {
    const result: Record<string, number> = { all: all.length, published: 0, draft: 0, archived: 0 };
    for (const c of all) result[c.status] += 1;
    return result;
  }, [all]);

  const needle = search.trim().toLowerCase();
  const rows = all.filter((c) => (filters.status === "all" || c.status === filters.status) && (needle === "" || `${c.title} ${c.titleHi ?? ""} ${c.slug}`.toLowerCase().includes(needle)));

  return (
    <>
      <PageHeader
        title="Courses"
        subtitle={
          own
            ? "Your courses. Edit a draft, then submit it for review: an administrator publishes it. A live course is changed by taking it offline first."
            : "What learners can study in the app. Only published courses are visible to them."
        }
        actions={
          can("courses.create") ? (
            <Button tone="primary" icon="plus" onClick={() => setCreating(true)}>
              New course
            </Button>
          ) : null
        }
      />
      <Panel flush>
        <div className="filters">
          <div className="segmented" role="group" aria-label="Show courses">
            {STATUS_TABS.map((tab) => (
              <button key={tab.value} type="button" aria-pressed={filters.status === tab.value} onClick={() => setFilters({ status: tab.value })}>
                {tab.label} ({counts[tab.value] ?? 0})
              </button>
            ))}
          </div>
          <div className="grow">
            <TextField label="Search" type="search" value={search} onChange={setSearch} placeholder="Title or address" autoComplete="off" spellCheck={false} />
          </div>
        </div>
        {list.error ? (
          <div className="panel-body">
            <ErrorNotice error={list.error} onRetry={list.reload} />
          </div>
        ) : null}
        {!list.data && !list.error ? <Loading /> : null}
        {list.data && all.length === 0 ? (
          <EmptyState
            title="No courses yet"
            action={
              can("courses.create") ? (
                <Button tone="primary" icon="plus" onClick={() => setCreating(true)}>
                  Create the first course
                </Button>
              ) : undefined
            }
          >
            Create a course, add modules and lessons, then publish it for learners.
          </EmptyState>
        ) : null}
        {list.data && all.length > 0 && rows.length === 0 ? <EmptyState title="No course matches">Try another status or search.</EmptyState> : null}
        {rows.length > 0 ? (
          <div className="table-wrap" aria-busy={list.loading}>
            <table className="table">
              <thead>
                <tr>
                  <th>Course</th>
                  <th>Status</th>
                  <th>Trainer</th>
                  <th>Content</th>
                  <th className="num">Enrolled</th>
                  <th className="num">Completed</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td className="primary-cell">
                      <a href={`#/courses/${c.id}`}>{c.title}</a>
                      <span className="sub">
                        {titleCase(c.category)} · {titleCase(c.difficulty)}
                        {c.trade ? ` · ${TRADE_LABELS[c.trade].en}` : ""}
                        {c.level ? ` (${LEVEL_LABELS[c.level].en})` : ""}
                      </span>
                    </td>
                    <td>
                      <StatusBadge status={c.status} />
                      {c.reviewRequestedAt && c.status === "draft" ? <span className="sub"><Badge tone="info">Waiting for review</Badge></span> : null}
                    </td>
                    <td>{c.trainerName ?? <span className="muted">—</span>}</td>
                    <td>
                      {plural(c.moduleCount, "module")}
                      <span className="sub">{plural(c.lessonCount, "lesson")}</span>
                    </td>
                    <td className="num">{formatNumber(c.enrolled)}</td>
                    <td className="num">{formatNumber(c.completed)}</td>
                    <td className="nowrap">{formatDate(c.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Panel>
      {creating ? <NewCourseDialog onClose={() => setCreating(false)} /> : null}
    </>
  );
}
