import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { CalendarClock, AtSign, ListTodo, Search, X } from "lucide-react";
import { api, type Task } from "@/api/client";
import { useMyTasks } from "@/api/hooks";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { useTranslation } from "react-i18next";
import { useToast } from "@/components/ui/toast";
import { EmptyState, ErrorState } from "@/components/app/EmptyState";
import { Skeleton } from "@/components/ui/badge";
// Lazy: the detail panel (with the status control and inline editors) is
// loaded on first selection; the skeleton below covers the hop.
const TaskDetailPanel = lazy(() =>
  import("@/components/app/TaskDetailPanel").then((m) => ({ default: m.TaskDetailPanel })),
);
import { TaskTable } from "@/components/app/TaskTable";
import { DetailSidebar } from "@/components/app/DetailSidebar";
import { PRIORITIES, TASK_STATUSES, priorityKey, statusKey, formatNumber } from "@/lib/utils";

export function MyTasksPage() {
  const { t } = useTranslation("common");
  const { push } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  // "/" focuses search (see shortcuts.tsx).
  useEffect(() => {
    const focus = () => searchRef.current?.focus();
    window.addEventListener("tasker:focus-search", focus);
    return () => window.removeEventListener("tasker:focus-search", focus);
  }, []);
  // Status filter syncs with the URL so My Work Summary tiles can deep-link
  // into a filtered list (e.g. /?status=in_progress).
  const urlStatus = searchParams.get("status");
  const [statusFilter, setStatusFilter] = useState(urlStatus ?? "all");
  useEffect(() => {
    setStatusFilter(urlStatus ?? "all");
    setPage(1);
  }, [urlStatus]);
  // Overdue / mentioned are read-only URL filters with a dismiss chip: they
  // are entry points, not primary controls.
  const overdueOnly = searchParams.get("overdue") === "1";
  const mentionedOnly = searchParams.get("mentioned") === "1";

  const [priorityFilter, setPriorityFilter] = useState("all");

  const filters = useMemo(
    () => ({
      q: search || undefined,
      status: statusFilter !== "all" ? statusFilter : undefined,
      priority: priorityFilter !== "all" ? priorityFilter : undefined,
      overdue: overdueOnly || undefined,
      mentioned: mentionedOnly ? "unread" : undefined,
      sort: "due_date",
      order: "asc",
      page,
      page_size: 25,
    }),
    [search, statusFilter, priorityFilter, overdueOnly, mentionedOnly, page],
  );

  const tasks = useMyTasks(filters);
  const qc = useQueryClient();
  // Manual ordering (Phase 11): optimistic local move, server PATCH, rollback.
  const reorder = useMutation({
    mutationFn: ({ taskId, beforeTaskId }: { taskId: string; beforeTaskId?: string }) =>
      api.setTaskPosition(taskId, beforeTaskId),
    onError: () => {
      void tasks.refetch();
      push("error", t("myTasks.reorderFailed"), t("myTasks.reorderRestored"));
    },
  });
  const reorderTask = (dragged: Task, beforeTaskId?: string) => {
    const current = tasks.data?.items ?? [];
    const from = current.findIndex((t) => t.id === dragged.id);
    const to = beforeTaskId ? current.findIndex((t) => t.id === beforeTaskId) : current.length - 1;
    if (from < 0 || to < 0) return;
    const next = [...current];
    next.splice(to, 0, ...next.splice(from, 1));
    qc.setQueryData(["my-tasks", filters], { ...tasks.data, items: next });
    reorder.mutate({ taskId: dragged.id, beforeTaskId });
  };
  const detail = useQuery({
    queryKey: ["task", selectedTaskId],
    queryFn: () => api.getTask(selectedTaskId!),
    enabled: Boolean(selectedTaskId),
  });

  const totalPages = tasks.data ? Math.max(1, Math.ceil(tasks.data.total / 25)) : 1;

  return (
    <div className="flex h-full min-h-0" data-testid="my-tasks-page">
      <div className="min-w-0 flex-1 overflow-y-auto scrollbar-thin p-6">
        <header className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold">{t("nav.myTasks")}</h1>
            <p className="text-xs text-muted-foreground">
              {t("myTasks.subtitle")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2" data-testid="my-tasks-filters">
            {overdueOnly ? (
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-md border border-warning/40 bg-warning/10 px-2 py-1 text-2xs font-medium text-warning-foreground"
                data-testid="filter-overdue"
                onClick={() => {
                  const next = new URLSearchParams(searchParams);
                  next.delete("overdue");
                  setSearchParams(next, { replace: true });
                }}
                aria-label={t("myTasks.clearOverdueAria")}
              >
                <CalendarClock className="h-3 w-3" /> {t("myTasks.overdue")} <X className="h-3 w-3" />
              </button>
            ) : null}
            {mentionedOnly ? (
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-md border border-info/40 bg-info/10 px-2 py-1 text-2xs font-medium text-info"
                data-testid="filter-mentioned"
                onClick={() => {
                  const next = new URLSearchParams(searchParams);
                  next.delete("mentioned");
                  setSearchParams(next, { replace: true });
                }}
                aria-label={t("myTasks.clearMentionsAria")}
              >
                <AtSign className="h-3 w-3" /> {t("myTasks.unreadMentions")} <X className="h-3 w-3" />
              </button>
            ) : null}
            <div className="relative">
              <Search className="pointer-events-none absolute start-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={searchRef}
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder={t("myTasks.searchPlaceholder")}
                className="w-48 ps-7"
                dir="auto"
                aria-label={t("myTasks.searchAria")}
                data-testid="task-search"
              />
            </div>
            <Select
              value={statusFilter}
              onValueChange={(v) => {
                setStatusFilter(v);
                setPage(1);
              }}
            >
              <SelectTrigger className="w-auto min-w-[7.5rem]" aria-label={t("myTasks.filterStatusAria")}>
                <SelectValue placeholder={t("myTasks.status")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("myTasks.allStatuses")}</SelectItem>
                {TASK_STATUSES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {t(statusKey(s))}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={priorityFilter}
              onValueChange={(v) => {
                setPriorityFilter(v);
                setPage(1);
              }}
            >
              <SelectTrigger className="w-auto min-w-[7.5rem]" aria-label={t("myTasks.filterPriorityAria")}>
                <SelectValue placeholder={t("myTasks.priority")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("myTasks.allPriorities")}</SelectItem>
                {PRIORITIES.map((p) => (
                  <SelectItem key={p} value={p}>
                    {t(priorityKey(p))}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </header>

        {tasks.isError ? (
          <ErrorState title={t("myTasks.loadFailed")} onRetry={() => void tasks.refetch()} />
        ) : !tasks.isLoading && (tasks.data?.items.length ?? 0) === 0 ? (
          <EmptyState
            icon={<ListTodo className="h-8 w-8" />}
            title={t("myTasks.caughtUp")}
            description={t("myTasks.caughtUpDesc")}
          />
        ) : (
          <TaskTable
            tasks={tasks.data?.items ?? []}
            total={tasks.data?.total}
            selectedId={selectedTaskId ?? undefined}
            onSelect={(task) => setSelectedTaskId(task.id)}
            isLoading={tasks.isLoading}
            onReorder={reorderTask}
            renderContext={(task) => {
              const row = task as typeof task & { team_name?: string; project_name?: string };
              return [row.team_name, row.project_name].filter(Boolean).join(" · ");
            }}
          />
        )}

        {totalPages > 1 ? (
          <nav className="mt-3 flex items-center justify-end gap-2" aria-label={t("myTasks.paginationAria")}>
            <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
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
      </div>

      {selectedTaskId ? (
        <DetailSidebar>
          {detail.isLoading ? (
            <div className="flex h-full flex-col gap-3 p-4" aria-busy="true" data-testid="task-detail-loading">
              <Skeleton className="h-6 w-3/4" />
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-1/2" />
            </div>
          ) : (
            <Suspense
              fallback={
                <div className="flex h-full flex-col gap-3 p-4" aria-busy="true">
                  <Skeleton className="h-6 w-3/4" />
                  <Skeleton className="h-4 w-1/2" />
                  <Skeleton className="h-20 w-full" />
                </div>
              }
            >
              <TaskDetailPanel task={detail.data} onClose={() => setSelectedTaskId(null)} />
            </Suspense>
          )}
        </DetailSidebar>
      ) : null}
    </div>
  );
}
