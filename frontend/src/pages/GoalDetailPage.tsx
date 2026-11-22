import { useState } from "react";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  CheckCircle2,
  History,
  Pencil,
  Plus,
  Target,
  Trash2,
  TrendingDown,
  TrendingUp,
  XCircle,
} from "lucide-react";
import { api, ApiError, type Goal, type KeyResult } from "@/api/client";
import { Avatar, Separator } from "@/components/ui/avatar";
import { Skeleton } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { EmptyState, ErrorState } from "@/components/app/EmptyState";
import { useToast } from "@/components/ui/toast";
import { useWorkspace } from "@/lib/workspace";
import { cn, timeAgo } from "@/lib/utils";
import { formatJalaliDate } from "@/lib/jalali";
import { GoalFormDialog, GoalStatusBadge, ProgressBar } from "@/pages/GoalsPage";
import { ContributionPicker } from "@/components/app/ContributionPicker";

type KrMetricType = "increase" | "decrease" | "boolean";

/** Metric + activity labels as i18n keys; rendered via t() inside the components. */
const METRIC_LABELS: Record<KrMetricType, string> = {
  increase: "kr.metricIncrease",
  decrease: "kr.metricDecrease",
  boolean: "kr.metricBoolean",
};

const EVENT_LABELS: Record<string, string> = {
  goal_created: "activity.goalCreated",
  goal_updated: "activity.goalUpdated",
  goal_status_changed: "activity.statusChanged",
  goal_deleted: "activity.goalDeleted",
  goal_key_result_created: "activity.krCreated",
  goal_key_result_updated: "activity.krUpdated",
  goal_key_result_deleted: "activity.krDeleted",
  goal_project_associated: "activity.projectAssociated",
  goal_project_disassociated: "activity.projectDisassociated",
  goal_task_associated: "activity.taskAssociated",
  goal_task_disassociated: "activity.taskDisassociated",
};

/** Goal detail: metadata, lifecycle controls, key results, associations,
 *  execution stats (clearly separated from key-result progress). */
export function GoalDetailPage() {
  const { t } = useTranslation("goals");
  const { goalId } = useParams<{ goalId: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { push } = useToast();
  const { myRole } = useWorkspace();
  const canManage = myRole !== undefined && ["owner", "admin", "manager"].includes(myRole);

  const { confirm, element: confirmElement } = useConfirmDialog();
  const [editOpen, setEditOpen] = useState(false);
  const [krDialogOpen, setKrDialogOpen] = useState(false);
  const [editingKr, setEditingKr] = useState<KeyResult | null>(null);

  const detail = useQuery({
    queryKey: ["goal", goalId],
    queryFn: () => api.getGoal(goalId!),
    enabled: Boolean(goalId),
  });
  const activity = useQuery({
    queryKey: ["goal-activity", goalId],
    queryFn: () => api.goalActivity(goalId!),
    enabled: Boolean(goalId),
  });

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ["goal", goalId] });
    void qc.invalidateQueries({ queryKey: ["goals"] });
    void qc.invalidateQueries({ queryKey: ["goal-activity", goalId] });
  };

  const transition = useMutation({
    mutationFn: (status: string) => api.transitionGoal(goalId!, status),
    onSuccess: () => {
      push("success", t("toast.statusUpdated"));
      invalidate();
    },
    onError: (err) =>
      push("error", t("toast.transitionRejected"), err instanceof Error ? err.message : undefined),
  });

  const removeKr = useMutation({
    mutationFn: (krId: string) => api.deleteKeyResult(krId),
    onSuccess: () => {
      push("info", t("toast.krDeleted"));
      invalidate();
    },
    onError: (err) =>
      push("error", t("toast.krDeleteFailed"), err instanceof Error ? err.message : undefined),
  });

  // Bug 6: association mutations — the API existed but had no UI. Success
  // feedback comes from the picker/list wiring; errors toast here.
  const associateProject = useMutation({
    mutationFn: (projectId: string) => api.associateProjectWithGoal(goalId!, projectId),
    onSuccess: invalidate,
  });
  const removeProject = useMutation({
    mutationFn: (projectId: string) => api.removeProjectFromGoal(goalId!, projectId),
    onSuccess: invalidate,
  });
  const associateTask = useMutation({
    mutationFn: (taskId: string) => api.associateTaskWithGoal(goalId!, taskId),
    onSuccess: invalidate,
  });
  const removeTask = useMutation({
    mutationFn: (taskId: string) => api.removeTaskFromGoal(goalId!, taskId),
    onSuccess: invalidate,
  });

  if (detail.isLoading) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <Skeleton className="mb-4 h-8 w-64" />
        <Skeleton className="mb-4 h-20 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (detail.isError) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <ErrorState
          title={t("error.unavailable")}
          detail={t("error.unavailableDetail")}
          onRetry={() => void detail.refetch()}
        />
      </div>
    );
  }

  const data = detail.data!;
  const goal: Goal = data.goal;
  const krs: KeyResult[] = data.key_results;
  const execution = data.execution;

  const confirmDelete = () => {
    api
      .deleteGoal(goal.id)
      .then(() => {
        push("info", t("toast.deleted"));
        void qc.invalidateQueries({ queryKey: ["goals"] });
        navigate(`/teams/${goal.team_id}/goals`);
      })
      .catch((err) =>
        push("error", t("toast.deleteFailed"), err instanceof Error ? err.message : undefined),
      );
  };

  return (
    <div className="mx-auto max-w-3xl p-6" data-testid="goal-detail">
      {confirmElement}
      <div className="mb-4">
        <Button variant="ghost" size="sm" onClick={() => navigate(-1)}>
          <ArrowLeft className="rtl:rotate-180" /> {t("page.back")}
        </Button>
      </div>

      <header className="mb-5">
        <div className="mb-2 flex items-center gap-3">
          <Target className="h-5 w-5 text-primary" />
          <h1 className="text-lg font-semibold">{goal.title}</h1>
          <GoalStatusBadge status={goal.status} />
        </div>
        {goal.description ? (
          <p className="text-sm text-muted-foreground">{goal.description}</p>
        ) : null}
        <div className="mt-3 flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
          {goal.owner ? (
            <span className="inline-flex items-center gap-1.5">
              <Avatar name={goal.owner.display_name} size="xs" />{" "}
              {t("page.owner", { name: goal.owner.display_name })}
            </span>
          ) : null}
          {goal.start_date ? (
            <span>{t("page.start", { date: formatJalaliDate(goal.start_date) })}</span>
          ) : null}
          {goal.due_date ? (
            <span>{t("page.due", { date: formatJalaliDate(goal.due_date) })}</span>
          ) : null}
          <span>{t("page.created", { when: timeAgo(goal.created_at) })}</span>
        </div>

        {/* Measured progress — distinct from task execution stats below */}
        <div className="mt-4 rounded-sg border p-3.5" data-testid="goal-progress-section">
          <p className="mb-2 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
            {t("progress.title")}
          </p>
          {goal.progress !== undefined && goal.progress !== null ? (
            <ProgressBar progress={goal.progress} />
          ) : (
            <p className="text-xs italic text-muted-foreground">
              {t("progress.none")}
            </p>
          )}
        </div>

        {canManage ? (
          <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="goal-lifecycle">
            <Button variant="outline" size="sm" onClick={() => setEditOpen(true)} data-testid="edit-goal">
              <Pencil /> {t("actions.edit")}
            </Button>
            {goal.status === "draft" ? (
              <Button
                size="sm"
                onClick={() => transition.mutate("active")}
                disabled={transition.isPending}
                data-testid="activate-goal"
              >
                {t("actions.activate")}
              </Button>
            ) : null}
            {goal.status === "active" ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => transition.mutate("completed")}
                disabled={transition.isPending}
                data-testid="complete-goal"
              >
                <CheckCircle2 /> {t("actions.markCompleted")}
              </Button>
            ) : null}
            {goal.status === "completed" || goal.status === "cancelled" ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => transition.mutate("active")}
                disabled={transition.isPending}
                data-testid="reopen-goal"
              >
                {t("actions.reopen")}
              </Button>
            ) : null}
            {(goal.status === "draft" || goal.status === "active") ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => transition.mutate("cancelled")}
                disabled={transition.isPending}
                className="text-destructive hover:bg-destructive/10"
                data-testid="cancel-goal"
              >
                <XCircle /> {t("actions.cancelGoal")}
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              className="ms-auto text-destructive hover:bg-destructive/10"
              onClick={() =>
                confirm({
                  title: t("confirm.deleteGoalTitle"),
                  description: t("confirm.deleteGoalDesc", { title: goal.title }),
                  confirmLabel: t("confirm.deleteGoalLabel"),
                  action: confirmDelete,
                })
              }
              data-testid="delete-goal"
            >
              <Trash2 /> {t("actions.delete")}
            </Button>
          </div>
        ) : null}
      </header>

      <Separator className="mb-6" />

      {/* ---------------- Key results ---------------- */}
      <section aria-label={t("kr.sectionAria")} className="mb-8">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold">{t("kr.count", { count: krs.length })}</h2>
          {canManage ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setEditingKr(null);
                setKrDialogOpen(true);
              }}
              data-testid="add-kr"
            >
              <Plus /> {t("kr.add")}
            </Button>
          ) : null}
        </div>
        {krs.length === 0 ? (
          <EmptyState
            icon={<Target className="h-6 w-6" />}
            title={t("kr.emptyTitle")}
            description={t("kr.emptyDesc")}
          />
        ) : (
          <ul className="flex flex-col gap-3" data-testid="kr-list">
            {krs.map((kr) => (
              <li key={kr.id} className="rounded-sg border p-3.5" data-testid={`kr-${kr.id}`}>
                <div className="mb-1.5 flex items-start gap-2">
                  <span
                    className={cn(
                      "mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-2xs font-medium",
                      kr.metric_type === "increase"
                        ? "bg-success/10 text-success"
                        : kr.metric_type === "decrease"
                          ? "bg-info/10 text-info"
                          : "bg-status-in-review/10 text-status-in-review",
                    )}
                    title={t("kr.metricTooltip", { type: kr.metric_type })}
                  >
                    {kr.metric_type === "increase" ? (
                      <TrendingUp className="h-3 w-3" />
                    ) : kr.metric_type === "decrease" ? (
                      <TrendingDown className="h-3 w-3" />
                    ) : (
                      <CheckCircle2 className="h-3 w-3" />
                    )}
                    {kr.metric_type}
                  </span>
                  <span className="min-w-0 flex-1 text-sm font-medium">{kr.title}</span>
                  {canManage ? (
                    <span className="flex shrink-0 gap-1">
                      <button
                        type="button"
                        aria-label={t("kr.editAria", { title: kr.title })}
                        className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                        onClick={() => {
                          setEditingKr(kr);
                          setKrDialogOpen(true);
                        }}
                        data-testid={`edit-kr-${kr.id}`}
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        aria-label={t("kr.deleteAria", { title: kr.title })}
                        className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        onClick={() =>
                          confirm({
                            title: t("confirm.deleteKrTitle"),
                            description: t("confirm.deleteKrDesc", { title: kr.title }),
                            confirmLabel: t("confirm.deleteKrLabel"),
                            action: () => removeKr.mutate(kr.id),
                          })
                        }
                        data-testid={`delete-kr-${kr.id}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </span>
                  ) : null}
                </div>
                {kr.description ? (
                  <p className="mb-2 text-xs text-muted-foreground">{kr.description}</p>
                ) : null}
                <ProgressBar progress={kr.progress} />
                <p className="mt-1.5 text-2xs text-muted-foreground">
                  {t("kr.currentValue", {
                    value: kr.current_value,
                    unit: kr.unit ? ` ${kr.unit}` : "",
                  })}
                  {kr.start_value !== null && kr.start_value !== undefined
                    ? ` ${t("kr.fromValue", { value: kr.start_value })}`
                    : ""}
                  {kr.target_value !== null && kr.target_value !== undefined
                    ? ` ${t("kr.targetValue", { value: kr.target_value })}`
                    : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Separator className="mb-6" />

      {/* ---------------- Associations + execution ---------------- */}
      <section aria-label={t("work.sectionAria")} className="mb-8">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("work.title")}</h2>
          {canManage ? (
            <div className="flex items-center gap-2">
              <ContributionPicker
                teamId={goal.team_id}
                kind="projects"
                excludedIds={new Set(data.projects.map((p) => p.id))}
                label={t("work.addProject")}
                onPick={(projectId) =>
                  associateProject.mutateAsync(projectId).then(
                    () => push("success", t("toast.projectLinked")),
                    (error) =>
                      push("error", t("toast.projectLinkFailed"), error instanceof Error ? error.message : undefined),
                  )
                }
              />
              <ContributionPicker
                teamId={goal.team_id}
                kind="tasks"
                excludedIds={new Set(data.tasks.map((t) => t.id))}
                label={t("work.addTask")}
                onPick={(taskId) =>
                  associateTask.mutateAsync(taskId).then(
                    () => push("success", t("toast.taskLinked")),
                    (error) =>
                      push("error", t("toast.taskLinkFailed"), error instanceof Error ? error.message : undefined),
                  )
                }
              />
            </div>
          ) : null}
        </div>

        <div
          className="mb-4 rounded-sg border border-dashed p-3.5"
          data-testid="execution-summary"
        >
          <p className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
            {t("execution.title")}
          </p>
          <p className="mt-1 text-sm">
            {t("execution.summary", {
              count: execution.total,
              completed: execution.completed,
            })}
            {execution.completion_percent !== null &&
            execution.completion_percent !== undefined
              ? ` (${Math.round(execution.completion_percent)}%)`
              : ""}
          </p>
          {Object.entries(execution.by_status).length > 0 ? (
            <div className="mt-1.5 flex flex-wrap gap-2">
              {Object.entries(execution.by_status).map(([status, count]) => (
                <span key={status} className="text-2xs text-muted-foreground">
                  {status.replaceAll("_", " ")}:{" "}
                  <span className="font-medium text-foreground">{count}</span>
                </span>
              ))}
            </div>
          ) : null}
        </div>

        {data.projects.length === 0 && data.tasks.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {t("work.none")}
          </p>
        ) : null}
        {data.projects.length > 0 ? (
          <>
            <h3 className="mb-2 text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
              {t("work.projects")}
            </h3>
            <ul className="mb-4 flex flex-col gap-1.5" data-testid="goal-project-list">
              {data.projects.map((p) => (
                <li key={p.id} className="group flex items-center gap-2">
                  <Link
                    to={`/projects/${p.id}`}
                    className="flex min-w-0 flex-1 items-center justify-between rounded-md border px-3 py-2 text-sm hover:bg-accent"
                  >
                    <span className="truncate">{p.name}</span>
                    <span
                      className="rounded-full border bg-muted/50 px-2 py-0.5 text-2xs text-muted-foreground"
                      data-status={p.status}
                    >
                      {p.status.replaceAll("_", " ")}
                    </span>
                  </Link>
                  {canManage ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("work.removeProjectAria", { name: p.name })}
                      onClick={() =>
                        removeProject.mutateAsync(p.id).then(
                          () => push("success", t("toast.projectRemoved")),
                          (error) =>
                            push("error", t("toast.projectRemoveFailed"), error instanceof Error ? error.message : undefined),
                        )
                      }
                      data-testid={`remove-goal-project-${p.id}`}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-muted-foreground hover:text-destructive" />
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {data.tasks.length > 0 ? (
          <>
            <h3 className="mb-2 text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
              {t("work.tasks")}
            </h3>
            <ul className="flex flex-col gap-1.5" data-testid="goal-task-list">
              {data.tasks.map((task) => (
                <li key={task.id} className="group flex items-center gap-2">
                  <Link
                    to={`/tasks/${task.id}`}
                    className="flex min-w-0 flex-1 items-center justify-between rounded-md border px-3 py-2 text-sm hover:bg-accent"
                  >
                    <span className="truncate">{task.title}</span>
                    <span
                      className="rounded-full border bg-muted/50 px-2 py-0.5 text-2xs text-muted-foreground"
                      data-status={task.status}
                    >
                      {task.status.replaceAll("_", " ")}
                    </span>
                  </Link>
                  {canManage ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("work.removeTaskAria", { title: task.title })}
                      onClick={() =>
                        removeTask.mutateAsync(task.id).then(
                          () => push("success", t("toast.taskRemoved")),
                          (error) =>
                            push("error", t("toast.taskRemoveFailed"), error instanceof Error ? error.message : undefined),
                        )
                      }
                      data-testid={`remove-goal-task-${task.id}`}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-muted-foreground hover:text-destructive" />
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </section>

      <Separator className="mb-6" />

      {/* ---------------- Activity ---------------- */}
      <section aria-label={t("activity.sectionAria")}>
        <h2 className="mb-3 flex items-center gap-1.5 text-sm font-semibold">
          <History className="h-4 w-4" /> {t("activity.title")}
        </h2>
        {activity.isLoading ? (
          <Skeleton className="h-20 w-full" />
        ) : (
          <ol className="flex flex-col gap-2.5">
            {(activity.data?.items ?? []).map((event) => {
              const eventLabel = EVENT_LABELS[event.event];
              return (
              <li key={event.id} className="flex items-start gap-2.5 text-xs">
                {event.actor ? (
                  <Avatar name={event.actor.display_name} size="xs" />
                ) : (
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-muted text-[9px]">
                    ?
                  </span>
                )}
                <div>
                  <span className="font-medium">
                    {event.actor?.display_name ?? t("activity.someone")}
                  </span>{" "}
                  <span className="text-muted-foreground">
                    {eventLabel ? t(eventLabel) : event.event}
                  </span>
                  {event.new_value ? (
                    <div className="text-2xs text-muted-foreground">{event.new_value}</div>
                  ) : null}
                  <div className="text-2xs text-muted-foreground">{timeAgo(event.created_at)}</div>
                </div>
              </li>
              );
            })}
            {(activity.data?.items.length ?? 0) === 0 ? (
              <li className="text-xs text-muted-foreground">{t("activity.none")}</li>
            ) : null}
          </ol>
        )}
      </section>

      {editOpen ? (
        <GoalFormDialog
          open={editOpen}
          onOpenChange={setEditOpen}
          teamId={goal.team_id}
          goal={goal}
        />
      ) : null}
      {krDialogOpen ? (
        <KrDialog
          open={krDialogOpen}
          onOpenChange={setKrDialogOpen}
          goalId={goal.id}
          existing={editingKr}
        />
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Key result add/edit dialog
// ---------------------------------------------------------------------------

function KrDialog({
  open,
  onOpenChange,
  goalId,
  existing,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  goalId: string;
  existing: KeyResult | null;
}) {
  const { t } = useTranslation("goals");
  const { push } = useToast();
  const qc = useQueryClient();
  const [title, setTitle] = useState(existing?.title ?? "");
  const [description] = useState(existing?.description ?? "");
  const [metricType, setMetricType] = useState<KrMetricType>(
    (existing?.metric_type as KrMetricType) ?? "increase",
  );
  const [startValue, setStartValue] = useState(
    existing?.start_value !== null && existing?.start_value !== undefined
      ? String(existing.start_value)
      : "",
  );
  const [currentValue, setCurrentValue] = useState(
    existing ? String(existing.current_value) : "",
  );
  const [targetValue, setTargetValue] = useState(
    existing?.target_value !== null && existing?.target_value !== undefined
      ? String(existing.target_value)
      : "",
  );
  const [unit, setUnit] = useState(existing?.unit ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});

  const save = useMutation({
    mutationFn: () => {
      const num = (v: string): number | undefined => (v === "" ? undefined : Number(v));
      const body = {
        title: title.trim(),
        description: description || undefined,
        metric_type: metricType,
        start_value: metricType === "boolean" ? undefined : num(startValue),
        current_value: metricType === "boolean" ? Number(currentValue === "1" ? 1 : 0) : num(currentValue) ?? undefined,
        target_value: metricType === "boolean" ? undefined : num(targetValue),
        unit: unit || undefined,
      };
      return existing
        ? api.updateKeyResult(existing.id, body)
        : api.createKeyResult(goalId, body);
    },
    onSuccess: () => {
      push("success", existing ? t("toast.krUpdated") : t("toast.krAdded"));
      void qc.invalidateQueries({ queryKey: ["goal", goalId] });
      void qc.invalidateQueries({ queryKey: ["goals"] });
      onOpenChange(false);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.problem.errors) {
        const map: Record<string, string> = {};
        for (const e of err.problem.errors) map[e.field] = e.message;
        setErrors(map);
      } else {
        push("error", t("toast.krSaveFailed"), err instanceof Error ? err.message : undefined);
      }
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{existing ? t("kr.editTitle") : t("kr.newTitle")}</DialogTitle>
          <DialogDescription>
            {t("kr.dialogDesc")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setErrors({});
            if (!title.trim()) {
              setErrors({ title: t("kr.titleRequired") });
              return;
            }
            if (metricType !== "boolean" && (!startValue || !targetValue)) {
              setErrors({ start_value: t("kr.valuesRequired") });
              return;
            }
            save.mutate();
          }}
          noValidate
          data-testid="kr-form"
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="kr-title">{t("kr.title")}</Label>
            <Input
              id="kr-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("kr.titlePlaceholder")}
              autoFocus
            />
            {errors.title ? (
              <p className="text-2xs text-destructive" role="alert">{errors.title}</p>
            ) : null}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="kr-metric">{t("kr.metricType")}</Label>
            <Select
              value={metricType}
              onValueChange={(v) => setMetricType(v as KrMetricType)}
            >
              <SelectTrigger id="kr-metric">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(METRIC_LABELS) as KrMetricType[]).map((m) => (
                  <SelectItem key={m} value={m}>
                    {t(METRIC_LABELS[m])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {metricType === "boolean" ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="kr-achieved">{t("kr.achievedLabel")}</Label>
              <Select
                value={currentValue === "1" ? "1" : "0"}
                onValueChange={(v) => setCurrentValue(v)}
              >
                <SelectTrigger id="kr-achieved">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="0">{t("kr.notAchieved")}</SelectItem>
                  <SelectItem value="1">{t("kr.achieved")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="kr-start">{t("kr.startLabel")}</Label>
                <Input
                  id="kr-start"
                  type="number"
                  step="any"
                  value={startValue}
                  onChange={(e) => setStartValue(e.target.value)}
                />
                {errors.start_value ? (
                  <p className="text-2xs text-destructive" role="alert">{errors.start_value}</p>
                ) : null}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="kr-current">{t("kr.currentLabel")}</Label>
                <Input
                  id="kr-current"
                  type="number"
                  step="any"
                  value={currentValue}
                  onChange={(e) => setCurrentValue(e.target.value)}
                />
                {errors.current_value ? (
                  <p className="text-2xs text-destructive" role="alert">{errors.current_value}</p>
                ) : null}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="kr-target">{t("kr.targetLabel")}</Label>
                <Input
                  id="kr-target"
                  type="number"
                  step="any"
                  value={targetValue}
                  onChange={(e) => setTargetValue(e.target.value)}
                />
                {errors.target_value ? (
                  <p className="text-2xs text-destructive" role="alert">{errors.target_value}</p>
                ) : null}
              </div>
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="kr-unit">{t("kr.unitLabel")}</Label>
            <Input
              id="kr-unit"
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
              placeholder={t("kr.unitPlaceholder")}
            />
            {errors.unit ? (
              <p className="text-2xs text-destructive" role="alert">{errors.unit}</p>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {t("actions.cancel")}
            </Button>
            <Button type="submit" disabled={save.isPending} data-testid="kr-submit">
              {save.isPending ? t("actions.saving") : existing ? t("actions.saveChanges") : t("kr.add")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
