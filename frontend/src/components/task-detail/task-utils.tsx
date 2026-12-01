import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { useUpdateTask } from "@/api/hooks";
import { useToast } from "@/components/ui/toast";
import { cn, PRIORITIES, priorityKey } from "@/lib/utils";

/** Canonical dedicated full-page URL for a task. */
export function taskUrl(
  task: { id: string; team_id?: string | null; project_id?: string | null },
  fallbackTeamId?: string,
  fallbackProjectId?: string,
): string {
  const teamId = task.team_id ?? fallbackTeamId;
  const projectId = task.project_id ?? fallbackProjectId;
  if (teamId && projectId) {
    return `/teams/${teamId}/projects/${projectId}/tasks/${task.id}`;
  }
  return `/tasks/${task.id}`;
}

/** Shared task update helper: persists changes and updates the task cache + toast. */
export function useUpdateTaskBody() {
  const updateTask = useUpdateTask();
  const { push } = useToast();
  const { t } = useTranslation("tasks");
  const qc = useQueryClient();
  return (taskId: string, body: Record<string, unknown>, label?: string) =>
    updateTask.mutate(
      { taskId, body },
      {
        onSuccess: (updated) => {
          void qc.setQueryData(["task", updated.id], updated);
          void qc.invalidateQueries({ queryKey: ["activity", updated.id] });
          if (label) push("success", label);
        },
        onError: (error) =>
          push(
            "error",
            t("detail.toast.updateFailed"),
            error instanceof Error ? error.message : undefined,
          ),
      },
    );
}

/** Format byte sizes compactly for attachment rows. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Three-bar priority visual indicator shared across properties, chips, and subtasks. */
export function PriorityBars({ priority }: { priority: string }) {
  const level: Record<string, number> = {
    none: 0,
    low: 1,
    medium: 2,
    high: 3,
    urgent: 3,
    critical: 3,
  };
  const color: Record<string, string> = {
    none: "bg-muted-foreground/40",
    low: "bg-priority-low",
    medium: "bg-priority-medium",
    high: "bg-priority-high",
    urgent: "bg-priority-urgent",
    critical: "bg-priority-urgent",
  };
  const filled = level[priority] ?? 1;
  const tone = color[priority] ?? "bg-muted-foreground";
  return (
    <span
      className={cn("inline-flex items-end gap-0.5", priority === "critical" && "animate-pulse")}
      aria-hidden
    >
      {[4, 6, 9].map((h, i) => (
        <span
          key={h}
          style={{ height: `${h}px` }}
          className={cn("w-0.5 rounded-sm", i < filled ? tone : "bg-border")}
        />
      ))}
    </span>
  );
}

export function PriorityBadgeInline({
  priority,
  className,
}: {
  priority: string;
  className?: string;
}) {
  const { t } = useTranslation("tasks");
  const label = (PRIORITIES as readonly string[]).includes(priority)
    ? t(priorityKey(priority))
    : priority;
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-2xs text-muted-foreground", className)}>
      <PriorityBars priority={priority} />
      <span>{label}</span>
    </span>
  );
}
