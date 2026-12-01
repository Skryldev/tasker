import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Copy,
  Link2,
  Lock,
  MoreHorizontal,
  Pencil,
  Trash2,
} from "lucide-react";
import { api, ApiError, type Task } from "@/api/client";
import { useDeleteTask, useUpdateTask } from "@/api/hooks";
import { useWorkspace } from "@/lib/workspace";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Skeleton } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ErrorState } from "@/components/app/EmptyState";
import { StatusBadge } from "@/components/app/TaskBadges";
import { TaskDetailBody } from "@/components/task-detail/TaskDetailBody";
import { TaskPropertiesPanel } from "@/components/task-detail/TaskPropertiesPanel";
import { TaskWorkflowBanner } from "@/components/task-detail/TaskWorkflowBanner";
import { taskUrl, useUpdateTaskBody } from "@/components/task-detail/task-utils";
import { useToast } from "@/components/ui/toast";

// Edit/subtask dialog pulls the Doran calendar stack; loaded on first open only.
const LazyTaskDialog = lazy(() =>
  import("@/components/app/TaskDialog").then((m) => ({ default: m.TaskDialog })),
);

interface TaskRouteState {
  /** Originating project view URL (preserves view/filters/search/swimlane on Back). */
  from?: string;
}

/**
 * Dedicated full-page Task Detail workspace.
 *
 * Layout & scroll architecture:
 * - Participates directly in AppShell's single `#main-content` scroll container
 *   (no nested vertical scroll containers).
 * - Sticky top navigation header (Back, Breadcrumbs, Status, Copy link, Actions).
 * - Spacious 2-column workspace on desktop (`lg:`): Primary work column
 *   (Identity, Workflow/Review bar, Description, Subtasks, Checklist,
 *   Dependencies, Attachments, Development, Collaboration/Activity) + sticky
 *   Contextual Properties panel (`task-page-rail`).
 * - Single-column responsive flow on tablet/mobile.
 *
 * Routes: `/teams/:teamId/projects/:projectId/tasks/:taskId` and `/tasks/:taskId`.
 */
export function TaskPage() {
  const params = useParams<{
    taskId: string;
    teamId?: string;
    projectId?: string;
  }>();
  const taskId = params.taskId;
  const [searchParams] = useSearchParams();
  const focusParam = searchParams.get("focus");
  const { t } = useTranslation("tasks");

  const query = useQuery({
    queryKey: ["task", taskId],
    queryFn: () => api.getTask(taskId!),
    retry: (count, error) => error instanceof ApiError && error.status >= 500 && count < 2,
    enabled: Boolean(taskId),
  });

  // Notification deep-links (?focus=comments|dates): scroll only `#main-content`
  // so `window.scrollY` stays pinned at 0.
  useEffect(() => {
    if (!focusParam || query.isLoading || !query.data) return;
    const container = document.getElementById("main-content");
    const el = document.getElementById(focusParam === "comments" ? "task-comments" : "task-dates");
    if (!el || !container) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const nextTop =
      container.scrollTop +
      el.getBoundingClientRect().top -
      container.getBoundingClientRect().top -
      88;
    if (typeof container.scrollTo === "function") {
      container.scrollTo({ top: Math.max(0, nextTop), behavior: reduced ? "auto" : "smooth" });
    } else {
      container.scrollTop = Math.max(0, nextTop);
    }
    el.classList.add("ring-2", "ring-primary/40");
    const timer = window.setTimeout(() => el.classList.remove("ring-2", "ring-primary/40"), 1600);
    return () => window.clearTimeout(timer);
  }, [focusParam, query.isLoading, query.data]);

  if (!taskId || query.isLoading) {
    return <TaskPageSkeleton />;
  }
  if (query.isError || !query.data) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <ErrorState
          title={t("detail.page.unavailableTitle")}
          detail={t("detail.page.unavailableDesc")}
          onRetry={() => void query.refetch()}
        />
      </div>
    );
  }

  return (
    <TaskPageInner
      key={query.data.id}
      task={query.data}
      routeTeamId={params.teamId}
      routeProjectId={params.projectId}
    />
  );
}

function TaskPageSkeleton() {
  return (
    <div
      className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:px-6 lg:px-8"
      aria-busy="true"
      data-testid="task-page-loading"
    >
      <Skeleton className="h-9 w-full max-w-lg" />
      <div className="space-y-2">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-8 w-2/3 max-w-xl" />
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-4">
          <Skeleton className="h-20 w-full rounded-lg" />
          <Skeleton className="h-44 w-full rounded-lg" />
          <Skeleton className="h-32 w-full rounded-lg" />
        </div>
        <Skeleton className="h-80 w-full rounded-lg" />
      </div>
    </div>
  );
}

function TaskPageInner({
  task: initialTask,
  routeTeamId,
  routeProjectId,
}: {
  task: Task;
  routeTeamId?: string;
  routeProjectId?: string;
}) {
  const { t } = useTranslation("tasks");
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const { push } = useToast();
  const { teams } = useWorkspace();
  const deleteTask = useDeleteTask();
  const updateTask = useUpdateTask();
  const updateTaskBody = useUpdateTaskBody();

  const [editOpen, setEditOpen] = useState(false);
  const [subtaskOpen, setSubtaskOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState(initialTask.title);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [duplicating, setDuplicating] = useState(false);
  const titleInputRef = useRef<HTMLInputElement>(null);

  const isClosed = initialTask.status === "closed";
  const teamId = routeTeamId ?? initialTask.team_id;
  const projectId = routeProjectId ?? initialTask.project_id;
  const fallbackProjectUrl = `/projects/${projectId}?team=${teamId}`;
  // Capture originating project view synchronously on first render so
  // WorkspaceProvider's `?team=` search-param sync cannot wipe location.state.
  const routeState = (location.state as TaskRouteState | null) ?? null;
  const originFromRef = useRef<string | undefined>(routeState?.from);
  if (routeState?.from && originFromRef.current !== routeState.from) {
    originFromRef.current = routeState.from;
  }
  const returnUrl = originFromRef.current ?? fallbackProjectUrl;

  const project = useQuery({
    queryKey: ["project", initialTask.project_id],
    queryFn: () => api.getProject(initialTask.project_id),
    enabled: Boolean(initialTask.project_id),
  });
  const projectName = project.data?.name ?? t("detail.page.projectFallback");
  const teamName =
    teams.data?.items.find((item) => item.id === teamId)?.name ?? t("detail.page.team");

  const goBack = () => {
    if (originFromRef.current) {
      navigate(originFromRef.current);
    } else if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate(fallbackProjectUrl);
    }
  };

  const startTitleEdit = () => {
    if (isClosed) return;
    setTitleDraft(initialTask.title);
    setTitleError(null);
    setTitleEditing(true);
    requestAnimationFrame(() => titleInputRef.current?.select());
  };

  const saveTitle = () => {
    const next = titleDraft.trim();
    if (!next) {
      setTitleError(t("detail.page.titleEmptyError"));
      return;
    }
    if (next === initialTask.title) {
      setTitleEditing(false);
      return;
    }
    updateTask.mutate(
      { taskId: initialTask.id, body: { title: next } },
      {
        onSuccess: (updated) => {
          void qc.setQueryData(["task", updated.id], updated);
          void qc.invalidateQueries({ queryKey: ["activity", updated.id] });
          setTitleEditing(false);
          push("success", t("detail.page.titleUpdated"));
        },
        onError: (error) =>
          push(
            "error",
            t("detail.page.renameFailed"),
            error instanceof Error ? error.message : undefined,
          ),
      },
    );
  };

  const duplicate = async () => {
    setDuplicating(true);
    try {
      const creationStatus = (
        ["backlog", "todo", "in_progress"] as const
      ).includes(initialTask.status as "backlog")
        ? (initialTask.status as "backlog" | "todo" | "in_progress")
        : "todo";
      const copy = await api.createTask(projectId, {
        title: `${initialTask.title} ${t("detail.page.copySuffix")}`,
        description: initialTask.description ?? undefined,
        status: creationStatus,
        priority: initialTask.priority,
        assignee_id: initialTask.assignee?.id,
        due_date: initialTask.due_date ?? undefined,
        deadline: initialTask.deadline ?? undefined,
        label_ids: initialTask.labels.map((l) => l.id),
      });
      push("success", t("detail.page.duplicated"));
      void qc.invalidateQueries({ queryKey: ["board"] });
      void qc.invalidateQueries({ queryKey: ["tasks"] });
      navigate(taskUrl(copy, teamId, projectId), { state: routeState });
    } catch (error) {
      push(
        "error",
        t("detail.page.duplicateFailed"),
        error instanceof Error ? error.message : undefined,
      );
    } finally {
      setDuplicating(false);
    }
  };

  const copyLink = () => {
    const url = `${window.location.origin}${taskUrl(initialTask, teamId, projectId)}`;
    void navigator.clipboard
      ?.writeText(url)
      .then(() => push("success", t("detail.toast.linkCopied")))
      .catch(() => push("error", t("detail.toast.copyLinkFailed")));
  };

  const confirmDeleteTask = () => {
    deleteTask.mutate(initialTask.id, {
      onSuccess: () => {
        push("info", t("detail.toast.deleted"));
        setDeleteOpen(false);
        void qc.invalidateQueries({ queryKey: ["board"] });
        void qc.invalidateQueries({ queryKey: ["tasks"] });
        navigate(returnUrl);
      },
      onError: (error) =>
        push(
          "error",
          t("detail.toast.deleteFailed"),
          error instanceof Error ? error.message : undefined,
        ),
    });
  };

  return (
    <div className="w-full" data-testid="task-page">
      {/* Full-bleed sticky navigation header (direct child of task-page so sticky sticks cleanly inside #main-content) */}
      <header className="sticky top-0 z-20 border-b border-border/70 bg-background/95 backdrop-blur-sm">
        <div className="mx-auto flex w-full max-w-6xl items-center gap-2 px-4 py-2.5 sm:px-6 lg:px-8">
          <Button
            variant="ghost"
            size="sm"
            aria-label={t("detail.page.backToProject", { project: projectName })}
            onClick={goBack}
            data-testid="task-page-back"
            className="shrink-0 gap-1.5 px-2"
          >
            <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden />
            <span className="hidden sm:inline">{projectName}</span>
          </Button>

          <span className="hidden h-4 w-px bg-border sm:inline-block" aria-hidden />

          <nav
            aria-label={t("detail.page.breadcrumbAria")}
            className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
          >
            <Link
              to={`/projects?team=${teamId}`}
              className="hidden max-w-[10rem] truncate hover:text-foreground hover:underline lg:inline"
            >
              {teamName}
            </Link>
            <ChevronRight className="hidden h-3 w-3 shrink-0 rtl:rotate-180 lg:inline" aria-hidden />
            <Link
              to={returnUrl}
              className="hidden max-w-[12rem] truncate hover:text-foreground hover:underline lg:inline"
            >
              {projectName}
            </Link>
            <ChevronRight className="hidden h-3 w-3 shrink-0 rtl:rotate-180 lg:inline" aria-hidden />
            {initialTask.parent_task_id ? (
              <>
                <Link
                  to={taskUrl({ id: initialTask.parent_task_id }, teamId, projectId)}
                  className="hidden shrink-0 font-mono text-2xs hover:text-foreground hover:underline lg:inline"
                >
                  {t("detail.page.parentTaskLink")}
                </Link>
                <ChevronRight className="hidden h-3 w-3 shrink-0 rtl:rotate-180 lg:inline" aria-hidden />
              </>
            ) : null}
            <span dir="ltr" className="shrink-0 font-mono text-2xs font-medium text-foreground">
              {initialTask.id.slice(0, 8)}
            </span>
          </nav>

          <div className="ms-auto flex shrink-0 items-center gap-1.5">
            <StatusBadge status={initialTask.status} />
            <Button
              variant="outline"
              size="sm"
              onClick={copyLink}
              className="hidden sm:inline-flex"
              data-testid="copy-link-header"
            >
              <Link2 className="h-3.5 w-3.5" aria-hidden />
              {t("detail.page.copyLinkBtn")}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("detail.aria.taskActions")}
                  data-testid="task-actions"
                >
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                {!isClosed ? (
                  <DropdownMenuItem onSelect={() => setEditOpen(true)} data-testid="edit-task">
                    <Pencil /> {t("detail.menu.editFields")}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem
                  onSelect={() => void duplicate()}
                  disabled={duplicating}
                  data-testid="duplicate-task"
                >
                  <Copy /> {t("detail.menu.duplicate")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={copyLink} data-testid="copy-link">
                  <Link2 /> {t("detail.menu.copyLink")}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  destructive
                  onSelect={() => setDeleteOpen(true)}
                  data-testid="delete-task"
                >
                  <Trash2 /> {t("detail.menu.deleteTask")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>

      {/* Main two-region workspace participating in AppShell's single `#main-content` scroll */}
      <div className="mx-auto w-full max-w-6xl px-4 py-6 pb-12 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_310px] xl:grid-cols-[minmax(0,1fr)_340px] xl:gap-8">
          {/* Primary work column */}
          <div className="min-w-0 space-y-5" data-testid="task-detail">
            {/* Task identity & prominent inline-editable title */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2 font-mono text-2xs text-muted-foreground">
                <span dir="ltr">{t("detail.taskId", { id: initialTask.id.slice(0, 8) })}</span>
                {isClosed ? (
                  <span
                    className="inline-flex items-center gap-1 rounded-full border border-border/80 bg-muted px-2 py-0.5 font-sans text-2xs font-medium text-foreground"
                    data-testid="task-locked"
                  >
                    <Lock className="h-2.5 w-2.5" aria-hidden />
                    {t("detail.locked")}
                  </span>
                ) : null}
              </div>

              {titleEditing ? (
                <div className="space-y-2">
                  <Input
                    ref={titleInputRef}
                    dir="auto"
                    value={titleDraft}
                    onChange={(e) => {
                      setTitleDraft(e.target.value);
                      if (titleError) setTitleError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        saveTitle();
                      }
                      if (e.key === "Escape") {
                        setTitleEditing(false);
                        setTitleError(null);
                      }
                    }}
                    maxLength={250}
                    autoFocus
                    className="h-10 text-base font-semibold sm:text-lg"
                    aria-invalid={Boolean(titleError)}
                    aria-label={t("detail.page.titleAria")}
                    data-testid="task-page-title-input"
                  />
                  {titleError ? (
                    <p className="text-2xs text-destructive" role="alert">
                      {titleError}
                    </p>
                  ) : null}
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      onClick={saveTitle}
                      disabled={updateTask.isPending}
                      aria-label={t("detail.page.saveTitleAria")}
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden />
                      {t("detail.description.save")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setTitleEditing(false);
                        setTitleError(null);
                      }}
                      aria-label={t("detail.page.cancelTitleAria")}
                    >
                      {t("detail.description.cancel")}
                    </Button>
                  </div>
                </div>
              ) : (
                <h1 className="text-xl font-semibold leading-snug tracking-[var(--tracking-heading)] text-foreground sm:text-2xl">
                  <button
                    type="button"
                    onClick={startTitleEdit}
                    disabled={isClosed}
                    dir="auto"
                    className="-mx-1.5 block w-[calc(100%+0.75rem)] rounded-md px-1.5 py-0.5 text-start transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent"
                    title={isClosed ? undefined : t("detail.page.renameAria")}
                    data-testid="task-page-title"
                  >
                    {initialTask.title}
                  </button>
                </h1>
              )}
            </div>

            {/* Workflow, Review & Acceptance bar (houses the single StatusControl) */}
            <TaskWorkflowBanner task={initialTask} />

            {/* Structured Task Content & Collaboration */}
            <TaskDetailBody
              task={initialTask}
              readOnly={isClosed}
              onChange={(body, label) => updateTaskBody(initialTask.id, body, label)}
              onAddSubtask={() => setSubtaskOpen(true)}
              variant="page"
            />
          </div>

          {/* Sticky Contextual Properties panel on desktop; stacks cleanly below on tablet/mobile */}
          <aside
            className="min-w-0 lg:sticky lg:top-[64px]"
            data-testid="task-page-rail"
            aria-label={t("detail.page.metadataAria")}
          >
            <TaskPropertiesPanel
              task={initialTask}
              readOnly={isClosed}
              onChange={(body, label) => updateTaskBody(initialTask.id, body, label)}
            />
          </aside>
        </div>
      </div>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t("detail.delete.title")}
        description={t("detail.delete.desc", { title: initialTask.title })}
        confirmLabel={t("detail.menu.deleteTask")}
        pending={deleteTask.isPending}
        onConfirm={confirmDeleteTask}
      />

      {editOpen || subtaskOpen ? (
        <Suspense fallback={null}>
          <LazyTaskDialog
            open={editOpen || subtaskOpen}
            onOpenChange={(open) => {
              if (!open) {
                setEditOpen(false);
                setSubtaskOpen(false);
              }
            }}
            teamId={teamId}
            projectId={projectId}
            task={editOpen ? initialTask : undefined}
            parentTaskId={subtaskOpen ? initialTask.id : undefined}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
