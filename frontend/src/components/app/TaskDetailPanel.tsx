import { lazy, Suspense, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import {
  History,
  Link2,
  Lock,
  Maximize2,
  MoreHorizontal,
  Pencil,
  Trash2,
  X,
} from "lucide-react";
import { api, type Task } from "@/api/client";
import { useDeleteTask } from "@/api/hooks";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { StatusControl } from "./StatusControl";
import { TaskDetailBody } from "@/components/task-detail/TaskDetailBody";
import { MetadataBand } from "@/components/task-detail/TaskPropertiesPanel";
import { taskUrl, useUpdateTaskBody } from "@/components/task-detail/task-utils";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

const TaskDialog = lazy(() => import("./TaskDialog").then((m) => ({ default: m.TaskDialog })));

export { MetadataBand, TaskDetailBody, useUpdateTaskBody };

/**
 * Lightweight Quick Preview Rightbar (`DetailSidebar` content).
 *
 * Reuses the exact same shared `MetadataBand`, `TaskDetailBody` (`variant="compact"`),
 * `StatusControl`, and `useUpdateTaskBody` as the dedicated full-page workspace
 * (`TaskPage`), while prominently promoting the transition to the full workspace
 * via a labeled "Open full view" action in the header (`⌘⇧O`).
 */
export function TaskDetailPanel({
  task,
  onClose,
  hidden,
  onOpenFullPage,
}: {
  task: Task | undefined;
  onClose: () => void;
  /** When the full page opens, the preview yields layout while preserving state on Back. */
  hidden?: boolean;
  /** Optional navigation override owned by the parent project page. */
  onOpenFullPage?: () => void;
}) {
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const { t } = useTranslation("tasks");
  const navigate = useNavigate();
  const location = useLocation();
  const { push } = useToast();
  const qc = useQueryClient();
  const isClosed = task?.status === "closed";
  const deleteTask = useDeleteTask();
  const updateTaskBody = useUpdateTaskBody();

  const [pulseOnce, setPulseOnce] = useState(
    () => localStorage.getItem("tasker.fullPageHintShown") !== "1",
  );
  const markHintShown = () => {
    if (pulseOnce) {
      localStorage.setItem("tasker.fullPageHintShown", "1");
      setPulseOnce(false);
    }
  };
  const openFullPage = () => {
    markHintShown();
    if (!task) return;
    if (onOpenFullPage) {
      onOpenFullPage();
    } else {
      navigate(taskUrl(task), {
        state: { from: `${location.pathname}${location.search}` },
      });
    }
  };

  if (!task) {
    return (
      <div className="flex w-full flex-col items-center justify-center gap-3 p-10 text-sm text-muted-foreground">
        <History className="h-8 w-8 opacity-40" />
        {t("detail.empty")}
      </div>
    );
  }

  const confirmDeleteTask = () => {
    deleteTask.mutate(task.id, {
      onSuccess: () => {
        push("info", t("detail.toast.deleted"));
        setDeleteOpen(false);
        onClose();
      },
      onError: (error) =>
        push(
          "error",
          t("detail.toast.deleteFailed"),
          error instanceof Error ? error.message : undefined,
        ),
    });
  };

  const copyLink = () => {
    const url = `${window.location.origin}${taskUrl(task)}`;
    void navigator.clipboard
      ?.writeText(url)
      .then(() => push("success", t("detail.toast.linkCopied")))
      .catch(() => push("error", t("detail.toast.copyLinkFailed")));
  };

  return (
    <div
      className={cn("flex h-full flex-col", hidden && "hidden")}
      data-testid="task-detail"
      aria-hidden={hidden || undefined}
    >
      {/* Compact Quick Preview header with prominent full-workspace transition */}
      <header className="shrink-0 border-b border-border/80 bg-card/50 px-4 py-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 font-mono text-2xs text-muted-foreground">
            <span className="truncate">{t("detail.taskId", { id: task.id.slice(0, 8) })}</span>
            {isClosed ? (
              <span
                className="inline-flex items-center gap-1 rounded-full border border-border/80 bg-muted px-1.5 py-0.5 font-sans text-2xs font-medium text-foreground"
                data-testid="task-locked"
              >
                <Lock className="h-2.5 w-2.5" aria-hidden /> {t("detail.locked")}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="outline"
              size="sm"
              aria-label={t("detail.aria.openFullPage")}
              title={t("detail.aria.openFullPageTitle")}
              onClick={openFullPage}
              data-testid="expand-full-page"
              className={cn(
                "h-7 gap-1.5 px-2 text-2xs",
                pulseOnce && "animate-[tasker-pulse_150ms_ease-out_2]",
              )}
            >
              <Maximize2 className="h-3 w-3" aria-hidden />
              <span>{t("detail.preview.openWorkspace")}</span>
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
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem onSelect={openFullPage} data-testid="open-full-page">
                  <Maximize2 /> {t("detail.menu.openFullPage")}
                </DropdownMenuItem>
                {isClosed ? null : (
                  <DropdownMenuItem onSelect={() => setEditOpen(true)} data-testid="edit-task">
                    <Pencil /> {t("detail.menu.editFields")}
                  </DropdownMenuItem>
                )}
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

            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("detail.preview.closeAria")}
              onClick={onClose}
              data-testid="close-preview"
            >
              <X />
            </Button>
          </div>
        </div>

        <h2 dir="auto" className="line-clamp-2 text-base font-semibold leading-snug text-foreground">
          {task.title}
        </h2>
      </header>

      {/* Scrollable compact preview body */}
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin p-4">
        <MetadataBand
          task={task}
          readOnly={isClosed}
          onChange={(body, label) => updateTaskBody(task.id, body, label)}
        />
        <TaskDetailBody
          task={task}
          readOnly={isClosed}
          onChange={(body, label) => updateTaskBody(task.id, body, label)}
          variant="compact"
        />
      </div>

      {/* Sticky footer: status control always within reach */}
      <footer className="shrink-0 border-t border-border/80 bg-card p-3" data-testid="task-detail-footer">
        <StatusControl task={task} />
      </footer>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t("detail.delete.title")}
        description={t("detail.delete.desc", { title: task.title })}
        confirmLabel={t("detail.menu.deleteTask")}
        pending={deleteTask.isPending}
        onConfirm={confirmDeleteTask}
      />

      {editOpen ? (
        <Suspense fallback={null}>
          <TaskDialogResolver
            open={editOpen}
            onOpenChange={setEditOpen}
            taskId={task.id}
            onSaved={async () => {
              const fresh = await api.getTask(task.id);
              void qc.setQueryData(["task", task.id], fresh);
            }}
          />
        </Suspense>
      ) : null}
    </div>
  );
}

function TaskDialogResolver({
  open,
  onOpenChange,
  taskId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  taskId: string;
  onSaved: () => Promise<unknown>;
}) {
  const qc = useQueryClient();
  const task = qc.getQueryData<Task>(["task", taskId]);
  if (!task) return null;
  return (
    <TaskDialog
      open={open}
      onOpenChange={(v) => {
        if (!v) void onSaved();
        onOpenChange(v);
      }}
      teamId={task.team_id}
      projectId={task.project_id}
      task={task}
    />
  );
}
