import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ChevronRight, ListTree, Plus } from "lucide-react";
import type { Task } from "@/api/client";
import { avatarUrl } from "@/lib/avatar-version";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/app/TaskBadges";
import { cn, formatNumber } from "@/lib/utils";
import { PriorityBadgeInline, taskUrl } from "./task-utils";

/**
 * First-class Subtasks section.
 * Every subtask row navigates directly to its dedicated full-page workspace,
 * and open top-level tasks can create subtasks inline via TaskDialog.
 */
export function TaskSubtasksSection({
  task,
  readOnly,
  onAddSubtask,
  variant = "page",
}: {
  task: Task;
  readOnly: boolean;
  onAddSubtask?: () => void;
  variant?: "page" | "compact";
}) {
  const { t } = useTranslation("tasks");
  const subtasks = task.subtasks ?? [];
  const isPage = variant === "page";
  const canCreate = !readOnly && !task.parent_task_id && Boolean(onAddSubtask);

  if (subtasks.length === 0 && (!isPage || !canCreate)) {
    return null;
  }

  const closedCount = subtasks.filter((s) => s.status === "closed").length;
  const pct = subtasks.length > 0 ? Math.round((closedCount / subtasks.length) * 100) : 0;

  return (
    <section
      className={cn(
        isPage
          ? "rounded-lg border border-border/80 bg-card/40"
          : "mt-5",
      )}
      aria-label={t("detail.subtasks.aria")}
      data-testid="task-subtasks"
    >
      <div
        className={cn(
          "flex items-center justify-between gap-2",
          isPage
            ? "border-b border-border/70 px-4 py-2.5 sm:px-5"
            : "mb-2",
        )}
      >
        <h3
          className={cn(
            "flex items-center gap-2 font-semibold",
            isPage
              ? "text-xs uppercase tracking-wide text-muted-foreground"
              : "text-xs text-foreground",
          )}
        >
          <ListTree className="h-3.5 w-3.5" aria-hidden />
          <span>{t("detail.subtasks.title", { count: subtasks.length })}</span>
          {subtasks.length > 0 && isPage ? (
            <span className="font-normal normal-case tracking-normal text-2xs tabular-nums text-muted-foreground">
              · {t("detail.subtasks.completedOf", { closed: closedCount, total: subtasks.length })}
            </span>
          ) : null}
        </h3>
        {canCreate ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onAddSubtask}
            data-testid="add-subtask-btn"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
            {t("detail.subtasks.add")}
          </Button>
        ) : null}
      </div>

      <div className={cn(isPage ? "space-y-2.5 px-4 py-3.5 sm:px-5" : "")}>
        {subtasks.length > 0 && isPage ? (
          <div className="flex items-center gap-2.5">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-success transition-[width] duration-200"
                style={{ width: `${pct}%` }}
              />
            </div>
            <span className="text-2xs tabular-nums text-muted-foreground">
              {formatNumber(pct)}%
            </span>
          </div>
        ) : null}

        {subtasks.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("detail.subtasks.empty")}</p>
        ) : (
          <ul className="divide-y divide-border/60 rounded-md border border-border/70 bg-background/40">
            {subtasks.map((sub) => (
              <li key={sub.id}>
                <Link
                  to={taskUrl(sub, task.team_id, task.project_id)}
                  title={t("detail.subtasks.openAria", { title: sub.title })}
                  className="group flex items-center gap-2.5 px-3 py-2 text-sm transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  data-testid={`subtask-link-${sub.id}`}
                >
                  <StatusBadge status={sub.status} />
                  <span
                    dir="auto"
                    className={cn(
                      "min-w-0 flex-1 truncate font-medium",
                      sub.status === "closed" && "text-muted-foreground line-through",
                    )}
                  >
                    {sub.title}
                  </span>
                  <PriorityBadgeInline priority={sub.priority} className="hidden sm:inline-flex" />
                  {sub.assignee ? (
                    <Avatar
                      name={sub.assignee.display_name}
                      size="xs"
                      src={avatarUrl(sub.assignee.id)}
                    />
                  ) : null}
                  <ChevronRight
                    className="h-3.5 w-3.5 shrink-0 text-muted-foreground opacity-60 transition-transform group-hover:translate-x-0.5 rtl:rotate-180 rtl:group-hover:-translate-x-0.5"
                    aria-hidden
                  />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
