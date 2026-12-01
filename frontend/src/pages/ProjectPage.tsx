import { lazy, Suspense, useDeferredValue, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  CalendarRange,
  KanbanSquare,
  ListFilter,
  ListTodo,
  Plus,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { api } from "@/api/client";
import { TemplateManager } from "@/components/app/TemplateManager";
import { DetailSidebar } from "@/components/app/DetailSidebar";
import { setOpenFullPageHandler } from "@/components/app/shortcut-refs";
import { useLabels, useMembers, useBoard, useTasks, useProject, useUpdateTask } from "@/api/hooks";
import { useTaskQuery } from "@/api/hooks-search";
import { FilterBuilder } from "@/components/app/FilterBuilder";
import { SavedViewsBar } from "@/components/app/SavedViewsBar";
import type { SavedView } from "@/api/search";
import type { FilterGroup } from "@/lib/filters";
import { useWorkspace } from "@/lib/workspace";
import type { Task } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { KanbanBoard } from "@/components/app/KanbanBoard";
// Bug 5 (ADR-0019): the timeline is its own lazy chunk — it mounts only
// on the /timeline route and stays out of the project chunk entirely.
const TimelinePageInner = lazy(() =>
  import("@/pages/TimelinePage").then((m) => ({ default: m.TimelinePage })),
);
import type { SwimlaneMode } from "@/components/app/KanbanBoard";
import { TaskTable } from "@/components/app/TaskTable";
import { TaskDetailPanel } from "@/components/app/TaskDetailPanel";
import { TaskDialog } from "@/components/app/TaskDialog";
import { useTranslation } from "react-i18next";
import { useApiErrorMessage } from "@/i18n/useApiError";
import { useToast } from "@/components/ui/toast";
import { EmptyState, ErrorState } from "@/components/app/EmptyState";
import { PRIORITIES, TASK_STATUSES, priorityKey, statusKey, formatNumber } from "@/lib/utils";
import { cn } from "@/lib/utils";

type View = "list" | "board" | "timeline";

export function ProjectPage() {
  const { t } = useTranslation(["common", "search"]);
  const errorMessage = useApiErrorMessage();
  const { projectId } = useParams<{ projectId: string }>();
  const [params, setParams] = useSearchParams();
  const updateTask = useUpdateTask();
  const { push } = useToast();
  // Bug 6 (ADR-0019): List / Board / Timeline are separate routes. The view
  // comes from the URL path (`/projects/:id/board`); `?view=` survives as a
  // legacy alias for old bookmarks. Default: board (the primary planning
  // surface — list is for triage, timeline for scheduling).
  const { pathname } = useLocation();
  const rawView =
    pathname.endsWith("/board")
      ? "board"
      : pathname.endsWith("/timeline")
        ? "timeline"
        : pathname.endsWith("/list")
          ? "list"
          : (params.get("view") ?? "board");
  const view: View =
    rawView === "board" || rawView === "timeline" ? rawView : "list";
  // Swimlane grouping (Phase 11): URL first, localStorage fallback.
  const swimlaneRaw = params.get("swimlane");
  const swimlane = (["none", "assignee", "priority", "label"] as const).includes(
    swimlaneRaw as "assignee",
  )
    ? (swimlaneRaw as SwimlaneMode)
    : ((localStorage.getItem("tasker-swimlane") as SwimlaneMode) ?? "none");
  const setSwimlane = (mode: SwimlaneMode) => {
    localStorage.setItem("tasker-swimlane", mode);
    const next = new URLSearchParams(params);
    if (mode === "none") next.delete("swimlane");
    else next.set("swimlane", mode);
    setParams(next, { replace: true });
  };

  const project = useProject(projectId);
  const teamId = project.data?.team_id;

  const [search, setSearch] = useState("");
  // Keystrokes stay instant; the (server-side) query uses the settled value.
  // The server filter and pagination semantics are unchanged.
  const deferredSearch = useDeferredValue(search);
  const [statusFilter, setStatusFilter] = useState("all");
  const [priorityFilter, setPriorityFilter] = useState("all");
  const [assigneeFilter, setAssigneeFilter] = useState("all");
  const [labelFilter, setLabelFilter] = useState("all");
  const [sort, setSort] = useState("created_at");
  const [order, setOrder] = useState("desc");
  const [page, setPage] = useState(1);
  // Bug 3: the quick-view selection survives the full-page round trip —
  // the task page is a separate route, so the project page remounts on
  // back; sessionStorage restores which task was open (drafts live in the
  // task query cache). `fullPageOpen` is intentionally NOT restored: back
  // means "show the panel again".
  const [selectedTask, setSelectedTask] = useState<Task | null>(() => {
    const stored = sessionStorage.getItem(`tasker.quickview.${projectId ?? ""}`);
    return stored ? ({ id: stored } as Task) : null;
  });
  const [fullPageOpen, setFullPageOpen] = useState(false);
  const selectTask = (task: Task | null) => {
    setSelectedTask(task);
    const key = `tasker.quickview.${projectId ?? ""}`;
    if (task) sessionStorage.setItem(key, task.id);
    else sessionStorage.removeItem(key);
  };
  const [dialogOpen, setDialogOpen] = useState(() => params.get("new") === "task");
  // The `?new=task` param opens the create dialog — including on SPA
  // navigation (the "C" shortcut), where the useState initializer above has
  // already run. The param is consumed after opening so back/refresh does
  // not reopen the dialog. (Phase 12.5: the shortcut regression caught by
  // E2E.)
  const createParam = params.get("new");
  useEffect(() => {
    if (createParam !== "task") return;
    setDialogOpen(true);
    const next = new URLSearchParams(params);
    next.delete("new");
    setParams(next, { replace: true });
  }, [createParam, params, setParams]);

  const members = useMembers(teamId);
  const labels = useLabels(teamId);
  const { myRole } = useWorkspace();

  // --- Saved views & advanced filtering (Phase 16 WS A1) ----------------
  // An active advanced filter switches the list to the structured query
  // endpoint; a selected saved view seeds it (and owns sort + page).
  const [advancedFilter, setAdvancedFilter] = useState<FilterGroup | null>(null);
  const [activeView, setActiveView] = useState<SavedView | null>(null);
  const [builderOpen, setBuilderOpen] = useState(false);
  const advancedQuery = useTaskQuery(
    view === "list" && projectId && advancedFilter ? projectId : undefined,
    {
      filter: advancedFilter,
      sort,
      order,
      page,
      page_size: 25,
    },
  );

  const applyView = (v: SavedView | null) => {
    setActiveView(v);
    setPage(1);
    if (!v) {
      setAdvancedFilter(null);
      return;
    }
    const filter = (v.filter ?? null) as FilterGroup | null;
    setAdvancedFilter(filter);
    if (v.sort) setSort(v.sort);
    if (v.order_dir) setOrder(v.order_dir);
  };

  const filters = useMemo(
    () => ({
      q: deferredSearch || undefined,
      status: statusFilter !== "all" ? statusFilter : undefined,
      priority: priorityFilter !== "all" ? priorityFilter : undefined,
      assignee_id:
        assigneeFilter !== "all" ? (assigneeFilter === "none" ? "none" : assigneeFilter) : undefined,
      label_id: labelFilter !== "all" ? labelFilter : undefined,
      sort,
      order,
      page,
      page_size: 25,
    }),
    [deferredSearch, statusFilter, priorityFilter, assigneeFilter, labelFilter, sort, order, page],
  );

  const simpleTasks = useTasks(view === "list" ? projectId : undefined, filters);
  const tasks =
    view === "list" && advancedFilter
      ? {
          ...advancedQuery,
          data: advancedQuery.data ?? undefined,
          refetch: advancedQuery.refetch,
        }
      : simpleTasks;
  const board = useBoard(projectId);

  const isGuestProject = project.data?.is_guest === true;

  // Phase 13 (Bug 2, ADR-0017): defensive team-consistency guard. A URL
  // pointing at a project with a mismatched `?team=` (stale bookmark,
  // legacy link) would render one team's data under the other's context.
  // The project's own team wins; the URL is corrected with a redirect.
  const urlTeam = params.get("team");
  const projectTeam = project.data?.team_id;
  useEffect(() => {
    if (projectTeam && urlTeam && urlTeam !== projectTeam) {
      const next = new URLSearchParams(params);
      next.set("team", projectTeam);
      setParams(next, { replace: true });
    }
  }, [projectTeam, urlTeam, params, setParams]);

  if (project.isLoading) {
    return (
      <div className="p-6">
        <div className="h-6 w-48 animate-pulse rounded bg-muted" />
      </div>
    );
  }
  if (project.isError) {
    return (
      <div className="p-6">
        <ErrorState
          title={t("project.unavailable")}
          detail={t("project.unavailableDetail")}
          onRetry={() => void project.refetch()}
        />
      </div>
    );
  }


  const totalPages = tasks.data ? Math.max(1, Math.ceil(tasks.data.total / 25)) : 1;

  const openCreate = (_status?: string) => {
    setDialogOpen(true);
  };

  const openTaskDetail = async (task: Task) => {
    // Fetch fresh detail (with subtasks) when selecting.
    selectTask(task);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="border-b px-6 pb-3 pt-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h1 className="text-lg font-semibold">{project.data!.name}</h1>
            {project.data!.status === "archived" ? (
              <span className="rounded-full bg-muted px-2 py-0.5 text-2xs text-muted-foreground">
                {t("projects.archived")}
              </span>
            ) : null}
          </div>
          {view === "board" ? (
            <Select value={swimlane} onValueChange={(v) => setSwimlane(v as SwimlaneMode)}>
              <SelectTrigger className="h-8 w-[10.5rem]" aria-label={t("project.groupBoardBy")} data-testid="swimlane-selector">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{t("project.swimlaneNone")}</SelectItem>
                <SelectItem value="assignee">{t("project.swimlaneAssignee")}</SelectItem>
                <SelectItem value="priority">{t("project.swimlanePriority")}</SelectItem>
                <SelectItem value="label">{t("project.swimlaneLabel")}</SelectItem>
              </SelectContent>
            </Select>
          ) : null}
          <div className="flex items-center gap-1 rounded-sg bg-muted p-0.5" role="tablist" aria-label={t("project.viewSwitcher")}>
            {(
              [
                ["list", t("project.viewList"), <ListTodo key="l" />],
                ["board", t("project.viewBoard"), <KanbanSquare key="k" />],
                ["timeline", t("project.viewTimeline"), <CalendarRange key="c" />],
              ] as const
            ).map(([key, label, icon]) => (
              <Link
                key={key}
                role="tab"
                aria-selected={view === key}
                to={{
                  // The legacy ?view= alias must NOT ride along: it would
                  // override the new path segment (Bug 5 regression).
                  pathname: `${pathname.replace(/\/(list|board|timeline)$/, "")}/${key}`,
                  search: (() => {
                    const next = new URLSearchParams(window.location.search);
                    next.delete("view");
                    return next.toString();
                  })(),
                }}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                  view === key
                    ? "bg-background shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
                data-testid={`view-${key}`}
              >
                {icon}
                {label}
              </Link>
            ))}
          </div>
        </div>

        {view === "list" ? (
          <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="task-filters">
            <div className="relative">
              <Search className="pointer-events-none absolute start-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder={t("project.searchTasks")}
                className="w-52 ps-7"
                dir="auto"
                aria-label={t("project.searchTasksAria")}
              />
            </div>
            <FilterSelect
              label={t("myTasks.status")}
              value={statusFilter}
              onChange={(v) => {
                setStatusFilter(v);
                setPage(1);
              }}
              allLabel={t("myTasks.allStatuses")}
              options={TASK_STATUSES.map((s) => [s, t(statusKey(s))])}
            />
            <FilterSelect
              label={t("myTasks.priority")}
              value={priorityFilter}
              onChange={(v) => {
                setPriorityFilter(v);
                setPage(1);
              }}
              allLabel={t("myTasks.allPriorities")}
              options={PRIORITIES.map((p) => [p, t(priorityKey(p))])}
            />
            <FilterSelect
              label={t("project.assignee")}
              value={assigneeFilter}
              onChange={(v) => {
                setAssigneeFilter(v);
                setPage(1);
              }}
              allLabel={t("project.anyone")}
              options={[
                ["none", t("project.unassigned")],
                ...(members.data?.items.map((m) => [m.user.id, m.user.display_name] as const) ?? []),
              ]}
            />
            {labels.data && labels.data.items.length > 0 ? (
              <FilterSelect
                label={t("project.label")}
                value={labelFilter}
                onChange={(v) => {
                  setLabelFilter(v);
                  setPage(1);
                }}
                allLabel={t("project.allLabels")}
                options={labels.data.items.map((l) => [l.id, l.name])}
              />
            ) : null}
            {!isGuestProject && teamId ? (
              <>
                <SavedViewsBar
                  teamId={teamId}
                  activeViewId={activeView?.id ?? null}
                  activeFilter={advancedFilter}
                  sort={sort}
                  order={order === "asc" ? "asc" : "desc"}
                  onApplyView={applyView}
                  onClear={() => applyView(null)}
                  canManageTeamViews={["owner", "admin", "manager"].includes(myRole ?? "")}
                />
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1.5"
                  onClick={() => setBuilderOpen(true)}
                  data-testid="advanced-filter"
                  aria-label={t("search:chip.advancedFilter")}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  {advancedFilter ? t("search:chip.advancedFilter") : t("search:chip.advancedFilter")}
                </Button>
                {advancedFilter ? (
                  <button
                    type="button"
                    onClick={() => applyView(null)}
                    className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-xs text-primary"
                    data-testid="clear-advanced-filter"
                    aria-label={t("search:chip.clear")}
                  >
                    {t("search:chip.advancedFilter")}
                    <X className="h-3 w-3" />
                  </button>
                ) : null}
              </>
            ) : null}
            <FilterSelect
              label={t("project.sort")}
              value={`${sort}:${order}`}
              onChange={(v) => {
                const [s, o] = v.split(":");
                setSort(s ?? "created_at");
                setOrder(o ?? "desc");
              }}
              allLabel={undefined}
              options={[
                ["created_at:desc", t("project.sortNewest")],
                ["created_at:asc", t("project.sortOldest")],
                ["due_date:asc", t("project.sortDueSoon")],
                ["priority:asc", t("project.sortPriorityUp")],
                ["priority:desc", t("project.sortPriorityDown")],
                ["title:asc", t("project.sortTitleAZ")],
                ["updated_at:desc", t("project.sortRecentlyUpdated")],
              ]}
            />
            <div className="ms-auto flex items-center gap-2">
              <span className="text-2xs text-muted-foreground">
                {tasks.data
                  ? t("project.taskCount", { count: tasks.data.total })
                  : ""}
              </span>
              {isGuestProject ? null : (
                <Button size="sm" onClick={() => openCreate()} data-testid="create-task">
                  <Plus /> {t("project.newTask")}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className="mt-3 flex justify-end">
            {isGuestProject ? null : (
              <Button size="sm" onClick={() => openCreate()} data-testid="create-task-board">
                <Plus /> {t("project.newTask")}
              </Button>
            )}
          </div>
        )}
      </header>

      {isGuestProject ? (
        <div
          className="border-b bg-primary/5 px-6 py-2 text-xs text-muted-foreground"
          data-testid="guest-banner"
        >
          {t("project.guestBanner")}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-y-auto scrollbar-thin p-4">
          {view === "timeline" ? null : view === "list" ? (
            tasks.isError ? (
              <ErrorState title={t("project.loadFailed")} onRetry={() => void tasks.refetch()} />
            ) : (tasks.data?.items.length ?? 0) === 0 && !tasks.isLoading ? (
              <EmptyState
                icon={<ListFilter className="h-8 w-8" />}
                title={t("project.noTasksMatch")}
                description={t("project.noTasksMatchDesc")}
                action={
                  <Button onClick={() => openCreate()}>
                    <Plus /> {t("project.newTask")}
                  </Button>
                }
              />
            ) : (
              <>
                <TaskTable
                  tasks={tasks.data?.items ?? []}
                  total={tasks.data?.total}
                  selectedId={selectedTask?.id}
                  onSelect={(task) => void openTaskDetail(task)}
                  isLoading={tasks.isLoading}
                />
                {totalPages > 1 ? (
                  <nav className="mt-3 flex items-center justify-end gap-2" aria-label={t("myTasks.paginationAria")}>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => p - 1)}
                    >
                      {t("myTasks.previous")}
                    </Button>
                    <span className="text-2xs text-muted-foreground">
                      {t("myTasks.pageOf", { page: formatNumber(page), total: formatNumber(totalPages) })}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={page >= totalPages}
                      onClick={() => setPage((p) => p + 1)}
                    >
                      {t("myTasks.next")}
                    </Button>
                  </nav>
                ) : null}
              </>
            )
          ) : (
            <div className="min-h-0 flex-1" data-testid="board-view">
            <KanbanBoard
              projectId={projectId!}
              columns={board.data?.columns}
              isLoading={board.isLoading}
              onOpenTask={(task) => void openTaskDetail(task)}
              onCreateTask={(status) => openCreate(status)}
              swimlane={swimlane}
              onSwimlaneDrag={(task, field, value) => {
                if (field === "assignee") {
                  const previous = task.assignee?.id ?? "";
                  updateTask.mutate(
                    { taskId: task.id, body: { assignee_id: value ?? "" } },
                    {
                      onSuccess: () => {
                        void board.refetch();
                        push("success", t("project.taskReassigned"), undefined, {
                          action: {
                            label: t("projects.undo"),
                            onClick: () => {
                              updateTask.mutate(
                                { taskId: task.id, body: { assignee_id: previous } },
                                { onSuccess: () => void board.refetch() },
                              );
                            },
                          },
                          duration: 5000,
                        });
                      },
                      onError: (error) =>
                        push("error", t("project.reassignFailed"), errorMessage(error)),
                    },
                  );
                } else if (field === "priority") {
                  updateTask.mutate(
                    { taskId: task.id, body: { priority: (value ?? "medium") as "low" | "medium" | "high" | "urgent" } },
                    {
                      onSuccess: () => {
                        void board.refetch();
                        push("success", t("project.priorityUpdated"));
                      },
                      onError: (error) =>
                        push("error", t("project.priorityFailed"), errorMessage(error)),
                    },
                  );
                } else if (field === "label" && value) {
                  updateTask.mutate(
                    { taskId: task.id, body: { label_ids: [...task.labels.map((l) => l.id), value] } },
                    {
                      onSuccess: () => {
                        void board.refetch();
                        push("success", t("project.labelAdded"));
                      },
                      onError: (error) =>
                        push("error", t("project.labelFailed"), errorMessage(error)),
                    },
                  );
                }
              }}
            />
            </div>
          )}
          {view === "timeline" ? (
            <div className="min-h-0 flex-1">
              <Suspense fallback={<div className="p-6 animate-pulse rounded-sg bg-muted" />}>
                <TimelinePageInner projectId={projectId!} />
              </Suspense>
            </div>
          ) : null}
          {view !== "timeline" && !isGuestProject ? (
            <TemplateManager projectId={projectId!} />
          ) : null}
        </div>

        {selectedTask ? (
          <DetailSidebar hidden={fullPageOpen}>
            <TaskDetailLoader
              taskId={selectedTask.id}
              hidden={fullPageOpen}
              onOpenFullPage={() => setFullPageOpen(true)}
              onClose={() => {
                selectTask(null);
                setFullPageOpen(false);
              }}
            />
          </DetailSidebar>
        ) : null}
      </div>

      {dialogOpen && teamId ? (
        <TaskDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          teamId={teamId}
          projectId={projectId!}
        />
      ) : null}

      {!isGuestProject && teamId ? (
        <FilterBuilder
          open={builderOpen}
          onOpenChange={setBuilderOpen}
          initial={advancedFilter}
          members={members.data?.items ?? []}
          labels={labels.data?.items ?? []}
          onApply={(filter) => {
            setAdvancedFilter(filter);
            setActiveView(null);
            setPage(1);
          }}
        />
      ) : null}
    </div>
  );
}

/** Load the full task (with subtasks) for the detail panel. */
function TaskDetailLoader({
  taskId,
  onClose,
  hidden,
  onOpenFullPage,
}: {
  taskId: string;
  onClose: () => void;
  hidden?: boolean;
  onOpenFullPage?: () => void;
}) {
  const query = useQuery({
    queryKey: ["task", taskId],
    queryFn: () => api.getTask(taskId),
  });
  const navigate = useNavigate();
  const location = useLocation();
  const originState = { from: `${location.pathname}${location.search}` };
  const openFullPage = () => {
    const task = query.data;
    if (!task) return;
    // The full page mounts as its own route; the quick view hides (Bug 3)
    // and history-back restores it.
    onOpenFullPage?.();
    navigate(`/teams/${task.team_id}/projects/${task.project_id}/tasks/${task.id}`, {
      state: originState,
    });
  };
  // The ⌘⇧O shortcut handler lives for as long as a task is in the quick
  // view — registered on mount/data, cleared on unmount (previously it was
  // only registered on click, which left the shortcut dead after coming
  // back from the full page).
  const openTask = query.data;
  useEffect(() => {
    if (!openTask) return undefined;
    setOpenFullPageHandler(() =>
      navigate(`/teams/${openTask.team_id}/projects/${openTask.project_id}/tasks/${openTask.id}`, {
        state: { from: `${location.pathname}${location.search}` },
      }),
    );
    return () => {
      setOpenFullPageHandler(null);
    };
  }, [openTask, navigate, location.pathname, location.search]);
  return (
    <TaskDetailPanel
      task={query.data}
      onClose={onClose}
      hidden={hidden}
      onOpenFullPage={openFullPage}
    />
  );
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
  allLabel,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly (readonly [string, string])[];
  allLabel?: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-auto min-w-[7.5rem]" aria-label={`Filter by ${label}`}>
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent>
        {allLabel ? <SelectItem value="all">{allLabel}</SelectItem> : null}
        {options.map(([value_, label_]) => (
          <SelectItem key={value_} value={value_}>
            {label_}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}