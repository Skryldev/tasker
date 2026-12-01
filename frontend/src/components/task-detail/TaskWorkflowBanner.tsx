import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2, Lock, Sparkles } from "lucide-react";
import type { Task } from "@/api/client";
import { useAuth } from "@/lib/auth";
import { StatusControl } from "@/components/app/StatusControl";
import { Timestamp } from "@/components/app/Timestamp";
import { cn, resolutionKey } from "@/lib/utils";

/**
 * Full-page Workflow, Review & Acceptance bar.
 *
 * Houses the single `StatusControl` instance for `TaskPage`, surfaces who is
 * responsible for the next workflow transition (assignee vs. reporter), and
 * renders acceptance/rejection resolution outcomes prominently.
 */
export function TaskWorkflowBanner({ task }: { task: Task }) {
  const { t } = useTranslation("tasks");
  const { user } = useAuth();

  const isAssignee = Boolean(user?.id && task.assignee?.id === user.id);
  const isReporter = Boolean(user?.id && task.reporter?.id === user.id);
  const status = task.status;

  let guidance: string;
  let emphasis: "action" | "waiting" | "closed" = "waiting";

  if (status === "closed") {
    guidance = t("detail.workflowBanner.closedBanner");
    emphasis = "closed";
  } else if (status === "in_review") {
    if (isReporter && !isAssignee) {
      guidance = t("detail.workflowBanner.yourTurnReview");
      emphasis = "action";
    } else {
      guidance = t("detail.workflowBanner.waitingOnReporterReview", {
        name: task.reporter?.display_name ?? t("workflow.theReporter"),
      });
    }
  } else if (status === "resolved") {
    if (isReporter && !isAssignee) {
      guidance = t("detail.workflowBanner.yourTurnSubmit");
      emphasis = "action";
    } else {
      guidance = t("detail.workflowBanner.waitingOnReporterSubmit", {
        name: task.reporter?.display_name ?? t("workflow.theReporter"),
      });
    }
  } else if (isAssignee) {
    guidance = t("detail.workflowBanner.yourTurnAssignee");
    emphasis = "action";
  } else if (task.assignee) {
    guidance = t("detail.workflowBanner.waitingOnAssignee", {
      name: task.assignee.display_name,
    });
  } else {
    guidance = t("detail.workflowBanner.waitingOnUnassigned");
  }

  return (
    <div className="space-y-3" data-testid="task-workflow-banner">
      <div
        className={cn(
          "rounded-lg border px-4 py-3 sm:px-5",
          emphasis === "action"
            ? "border-primary/35 bg-primary/[0.05]"
            : emphasis === "closed"
              ? "border-border/80 bg-muted/35"
              : "border-border/80 bg-card/50",
        )}
      >
        <div className="flex flex-col gap-2.5">
          <StatusControl task={task} />
          {guidance ? (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {emphasis === "closed" ? (
                <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden />
              ) : emphasis === "action" ? (
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
              ) : null}
              <span>{guidance}</span>
            </p>
          ) : null}
        </div>
      </div>

      {task.resolution ? <TaskResolutionBanner task={task} /> : null}
    </div>
  );
}

/** Shared acceptance / rejection outcome banner used in full page and quick preview. */
export function TaskResolutionBanner({
  task,
  className,
}: {
  task: Task;
  className?: string;
}) {
  const { t } = useTranslation("tasks");
  if (!task.resolution) return null;
  const accepted = task.resolution === "accepted";

  return (
    <div
      className={cn(
        "flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs text-foreground",
        accepted
          ? "border-success/40 bg-success/10"
          : "border-destructive/45 bg-destructive/10",
        className,
      )}
      data-testid="resolution-banner"
    >
      {accepted ? (
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />
      ) : (
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden />
      )}
      <div className="min-w-0 leading-relaxed">
        {accepted ? (
          <>
            <span className="font-medium">
              {task.resolved_by
                ? t("detail.acceptedBy", { name: task.resolved_by.display_name })
                : t(resolutionKey("accepted"))}
            </span>
            {task.resolved_at ? (
              <span className="text-muted-foreground">
                {" · "}
                <Timestamp value={task.resolved_at} />
              </span>
            ) : null}
          </>
        ) : (
          <span className="font-medium">
            {task.resolution_note
              ? t("detail.rejectedWithNote", { note: task.resolution_note })
              : t(resolutionKey("rejected"))}
          </span>
        )}
      </div>
    </div>
  );
}
