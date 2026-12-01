import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Play, SendHorizonal, Undo2 } from "lucide-react";
import { api, ApiError, type Task } from "@/api/client";
import { useAuth } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label, Textarea } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { statusKey, type TaskStatus } from "@/lib/utils";
import { cn } from "@/lib/utils";

/**
 * StatusControl (Phase 10.5 §3.2): the professional replacement for the
 * single-button workflow actions.
 *
 * Left: the current status as a dot + label pill that opens a transition
 * menu — every lifecycle state is listed; the ones the backend would accept
 * for this user are enabled, everything else is disabled with a native
 * tooltip explaining why. The backend remains authoritative: the menu only
 * *predicts* what the API accepts, it cannot bypass it.
 *
 * Right: at most two contextual primary actions (assignee pickup / resolve /
 * submit, or accept + reject for the reviewer). Accept shows a confirmation
 * with consequences; reject requires a reason (Phase 2 backend contract).
 *
 * Motion: 150ms ease-out transitions only (button component contract);
 * dialogs/dropdowns animate via the shared Radix primitives.
 */

const STATUS_DOT: Record<TaskStatus, string> = {
  backlog: "bg-status-backlog",
  todo: "bg-status-todo",
  in_progress: "bg-status-in-progress",
  in_review: "bg-status-in-review",
  resolved: "bg-status-resolved",
  closed: "bg-status-closed",
};

/** Why a (task, actor) pair cannot move to `target` — i18n key shown as the tooltip. */
function transitionBlocker(
  task: Task,
  isAssignee: boolean,
  isReporter: boolean,
  target: TaskStatus,
): string | null {
  if (target === task.status) return "status.currentStatus";
  const pair = `${task.status}->${target}` as const;
  const actorOk =
    (pair === "backlog->todo" ||
      pair === "todo->in_progress" ||
      pair === "in_progress->resolved")
      ? isAssignee
      : pair === "resolved->in_review" || pair === "in_review->closed" || pair === "in_review->in_progress"
        ? isReporter && !isAssignee
        : false;
  if (!actorOk) {
    return pair === "in_review->closed"
      ? "status.blocker.onlyReporterAccept"
      : pair === "resolved->in_review"
        ? "status.blocker.onlyReporterSubmit"
        : pair === "in_review->in_progress"
          ? "status.blocker.onlyReporterReject"
          : "status.blocker.onlyAssignee";
  }
  return null;
}

const LEGAL_TARGETS: Record<TaskStatus, TaskStatus[]> = {
  backlog: ["todo"],
  todo: ["in_progress"],
  in_progress: ["resolved"],
  resolved: ["in_review"],
  in_review: ["closed", "in_progress"],
  closed: [],
};

export function StatusControl({ task }: { task: Task }) {
  const { t } = useTranslation("tasks");
  const { user } = useAuth();
  const { push } = useToast();
  const qc = useQueryClient();
  const [rejectOpen, setRejectOpen] = useState(false);
  const [acceptOpen, setAcceptOpen] = useState(false);
  const [blockersOpen, setBlockersOpen] = useState(false);
  const [blockersNote, setBlockersNote] = useState<string | null>(null);
  const [overrideReason, setOverrideReason] = useState("");
  const [overrideError, setOverrideError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);

  const isAssignee = task.assignee?.id === user?.id;
  const isReporter = task.reporter?.id === user?.id;

  const refresh = (updated: Task) => {
    void qc.setQueryData(["task", updated.id], updated);
    void qc.invalidateQueries({ queryKey: ["board"] });
    void qc.invalidateQueries({ queryKey: ["tasks"] });
    void qc.invalidateQueries({ queryKey: ["my-tasks"] });
    void qc.invalidateQueries({ queryKey: ["notifications"] });
    void qc.invalidateQueries({ queryKey: ["activity", updated.id] });
  };

  const onError = (error: unknown) => {
    push(
      "error",
      t("status.toast.notAllowed"),
      error instanceof ApiError ? error.message : t("status.toast.stateChanged"),
    );
  };

  const transition = (to: string, why?: string) => api.transitionTask(task.id, to, why);

  const startProgress = useMutation({
    mutationFn: () => transition(task.status === "backlog" ? "todo" : "in_progress"),
    onSuccess: refresh,
    onError,
  });
  const resolve = useMutation({
    mutationFn: () => transition("resolved"),
    onSuccess: refresh,
    onError,
  });
  const submit = useMutation({
    mutationFn: () => transition("in_review"),
    onSuccess: refresh,
    onError,
  });
  const accept = useMutation({
    mutationFn: () => transition("closed"),
    onSuccess: (updated) => {
      setAcceptOpen(false);
      refresh(updated);
    },
    onError: (error) => {
      // Phase 14 WS6 (ADR-0023): the server refuses to close a task with
      // open `blocks` dependencies unless an override reason is given —
      // surface the blocker modal instead of a dead-end toast.
      if (error instanceof ApiError && error.status === 409) {
        setAcceptOpen(false);
        setBlockersNote(error.message);
        setBlockersOpen(true);
        return;
      }
      onError(error);
    },
  });
  const acceptWithOverride = useMutation({
    mutationFn: (why: string) => transition("closed", why),
    onSuccess: (updated) => {
      setBlockersOpen(false);
      setOverrideReason("");
      refresh(updated);
    },
    onError,
  });
  const reject = useMutation({
    mutationFn: () => transition("in_progress", reason.trim()),
    onSuccess: (updated) => {
      setRejectOpen(false);
      setReason("");
      refresh(updated);
    },
    onError,
  });

  const perform = (target: TaskStatus) => {
    if (target === "in_progress" && task.status === "in_review") {
      setRejectOpen(true);
      return;
    }
    if (target === "closed") {
      setAcceptOpen(true);
      return;
    }
    if (task.status === "backlog" || task.status === "todo") startProgress.mutate();
    else if (target === "resolved") resolve.mutate();
    else if (target === "in_review") submit.mutate();
  };

  const pending =
    startProgress.isPending || resolve.isPending || submit.isPending || accept.isPending || reject.isPending;

  const status = task.status as TaskStatus;
  const targets = LEGAL_TARGETS[status] ?? [];

  // Contextual primary actions (max 2) + the menu for everything else.
  const actions: {
    testId: string;
    label: string;
    icon: React.ReactNode;
    onClick: () => void;
    tone: "default" | "destructive";
  }[] = [];
  if (isAssignee && (status === "backlog" || status === "todo")) {
    actions.push({
      testId: "start-task",
      label: status === "backlog" ? t("status.pickUp") : t("status.startWork"),
      icon: <Play className="rtl:rotate-180" />,
      onClick: () => startProgress.mutate(),
      tone: "default",
    });
  }
  if (isAssignee && status === "in_progress") {
    actions.push({
      testId: "resolve-task",
      label: t("status.markResolved"),
      icon: <SendHorizonal className="rtl:rotate-180" />,
      onClick: () => resolve.mutate(),
      tone: "default",
    });
  }
  if (status === "resolved" && isReporter && !isAssignee) {
    actions.push({
      testId: "submit-task",
      label: t("status.submitForReview"),
      icon: <SendHorizonal className="rtl:rotate-180" />,
      onClick: () => submit.mutate(),
      tone: "default",
    });
  }
  if (status === "in_review" && isReporter && !isAssignee) {
    actions.push({
      testId: "accept-task",
      label: t("status.acceptClose"),
      icon: <Check />,
      onClick: () => setAcceptOpen(true),
      tone: "default",
    });
    actions.push({
      testId: "reject-task",
      label: t("workflow.reject"),
      icon: <Undo2 className="text-destructive rtl:rotate-180" />,
      onClick: () => setRejectOpen(true),
      tone: "destructive",
    });
  }

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2"
      data-testid="status-control"
      data-status={status}
    >
      {/* Current status + transition menu */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className="gap-2 font-medium"
            aria-label={t("status.aria.menu", { status: t(statusKey(status)) })}
            data-testid="status-control-trigger"
            disabled={pending}
          >
            <span className={cn("h-1.5 w-1.5 rounded-full", STATUS_DOT[status])} aria-hidden />
            {t(statusKey(status))}
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-60">
          <DropdownMenuLabel>{t("status.moveTo")}</DropdownMenuLabel>
          {targets.length === 0 ? (
            <DropdownMenuItem disabled className="text-2xs">
              {t("status.closedTerminal")}
            </DropdownMenuItem>
          ) : null}
          {(Object.keys(STATUS_DOT) as TaskStatus[]).map((target) => {
            const blocker = transitionBlocker(task, isAssignee, isReporter, target);
            const isCurrent = target === status;
            const isTarget = targets.includes(target) && !blocker;
            return (
              <DropdownMenuItem
                key={target}
                disabled={isCurrent || !isTarget}
                title={isCurrent ? t("status.currentStatus") : blocker ? t(blocker) : undefined}
                onSelect={() => perform(target)}
                data-testid={`transition-${target.replaceAll("_", "-")}`}
                className={cn("justify-between", target === "in_progress" && status === "in_review" && "text-destructive focus:text-destructive")}
              >
                <span className="flex items-center gap-2">
                  <span className={cn("h-1.5 w-1.5 rounded-full", STATUS_DOT[target])} aria-hidden />
                  {t(statusKey(target))}
                </span>
                {isCurrent ? <Check className="h-3.5 w-3.5" /> : null}
              </DropdownMenuItem>
            );
          })}
          <DropdownMenuSeparator />
          <p className="px-2 py-1.5 text-2xs text-muted-foreground">
            {t("status.serverValidates")}
          </p>
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Contextual actions (max two) */}
      <div className="flex flex-wrap items-center gap-2">
        {actions.map((a) => (
          <Button
            key={a.testId}
            size="sm"
            variant={a.tone === "destructive" ? "outline" : "default"}
            className={
              a.tone === "destructive"
                ? "border-destructive/50 bg-destructive/15 text-foreground hover:bg-destructive/25"
                : undefined
            }
            onClick={a.onClick}
            disabled={pending}
            data-testid={a.testId}
          >
            {a.icon} {a.label}
          </Button>
        ))}
        {status === "in_review" && isReporter && isAssignee ? (
          <p className="text-2xs text-muted-foreground">
            {t("status.overlapWarning")}
          </p>
        ) : null}
      </div>

      <AcceptDialog
        open={acceptOpen}
        onOpenChange={setAcceptOpen}
        pending={accept.isPending}
        assigneeName={task.assignee?.display_name}
        onSubmit={() => accept.mutate()}
      />
      <BlockersDialog
        open={blockersOpen}
        onOpenChange={setBlockersOpen}
        note={blockersNote}
        reason={overrideReason}
        setReason={setOverrideReason}
        error={overrideError}
        pending={acceptWithOverride.isPending}
        onSubmit={() => {
          if (!overrideReason.trim()) {
            setOverrideError(t("status.blockers.overrideRequired"));
            return;
          }
          setOverrideError(null);
          acceptWithOverride.mutate(overrideReason.trim());
        }}
      />
      <RejectDialog
        open={rejectOpen}
        onOpenChange={setRejectOpen}
        reason={reason}
        setReason={setReason}
        error={reasonError}
        pending={reject.isPending}
        onSubmit={() => {
          if (!reason.trim()) {
            setReasonError(t("status.reject.reasonRequired"));
            return;
          }
          setReasonError(null);
          reject.mutate();
        }}
      />
    </div>
  );
}

function AcceptDialog({
  open,
  onOpenChange,
  pending,
  assigneeName,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  pending: boolean;
  assigneeName?: string;
  onSubmit: () => void;
}) {
  const { t } = useTranslation("tasks");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent role="alertdialog">
        <DialogHeader>
          <DialogTitle>{t("status.accept.title")}</DialogTitle>
          <DialogDescription>
            {assigneeName ? t("status.accept.descNamed", { name: assigneeName }) : t("status.accept.descUnnamed")}
            {t("status.accept.descClosed")}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            {t("status.accept.cancel")}
          </Button>
          <Button onClick={onSubmit} disabled={pending} data-testid="confirm-accept">
            {pending ? t("status.accept.closing") : t("status.acceptClose")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Close-with-blockers (Phase 14 WS6, ADR-0023): the server returned 409
 * because open `blocks` dependencies exist. Closing anyway requires an
 * explicit override reason, which the server records in the audit trail.
 */
function BlockersDialog({
  open,
  onOpenChange,
  note,
  reason,
  setReason,
  error,
  pending,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  note: string | null;
  reason: string;
  setReason: (v: string) => void;
  error: string | null;
  pending: boolean;
  onSubmit: () => void;
}) {
  const { t } = useTranslation("tasks");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent role="alertdialog">
        <DialogHeader>
          <DialogTitle>{t("status.blockers.title")}</DialogTitle>
          <DialogDescription>
            {note ?? t("status.blockers.desc")}{" "}
            {t("status.blockers.reasonPrompt")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit();
          }}
          noValidate
          data-testid="blockers-override-form"
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="blockers-override-reason">{t("status.blockers.overrideReason")}</Label>
            <Textarea
              id="blockers-override-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t("status.blockers.overridePlaceholder")}
              rows={3}
              autoFocus
              aria-invalid={Boolean(error)}
              data-testid="blockers-reason-input"
            />
            {error ? (
              <p className="text-2xs text-destructive" role="alert">{error}</p>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
              {t("status.blockers.cancel")}
            </Button>
            <Button type="submit" disabled={pending} data-testid="blockers-override-submit">
              {pending ? t("status.blockers.closing") : t("status.blockers.closeWithOverride")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RejectDialog({
  open,
  onOpenChange,
  reason,
  setReason,
  error,
  pending,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  reason: string;
  setReason: (v: string) => void;
  error: string | null;
  pending: boolean;
  onSubmit: () => void;
}) {
  const { t } = useTranslation("tasks");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("status.reject.title")}</DialogTitle>
          <DialogDescription>
            {t("status.reject.desc")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit();
          }}
          noValidate
          data-testid="reject-form"
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="reject-reason">{t("status.reject.reasonLabel")}</Label>
            <Textarea
              id="reject-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t("status.reject.reasonPlaceholder")}
              rows={3}
              autoFocus
              aria-invalid={Boolean(error)}
              data-testid="reject-reason-input"
            />
            {error ? (
              <p className="text-2xs text-destructive" role="alert">{error}</p>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {t("status.reject.cancel")}
            </Button>
            <Button type="submit" variant="destructive" disabled={pending} data-testid="reject-submit">
              {pending ? t("status.reject.rejecting") : t("status.reject.confirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
