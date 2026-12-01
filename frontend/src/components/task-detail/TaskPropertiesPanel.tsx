import { lazy, Suspense, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  CalendarDays,
  Check,
  ChevronDown,
  Flag,
  Link2,
  Plus,
  Search,
  Stamp,
  Tag,
  UserRound,
  X,
} from "lucide-react";
import type { Member, Task } from "@/api/client";
import { useLabels, useMembers, useTemplates } from "@/api/hooks";
import { avatarUrl } from "@/lib/avatar-version";
import { formatJalaliDate } from "@/lib/jalali";
import { cn, PRIORITIES, priorityKey, statusKey, type TaskStatus } from "@/lib/utils";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LabelChip } from "@/components/app/LabelChip";
import { LabelIcon } from "@/components/app/TaskBadges";
import { Timestamp } from "@/components/app/Timestamp";
import { PriorityBars, taskUrl } from "./task-utils";

const DateField = lazy(() =>
  import("@/components/ui/date-field").then((m) => ({ default: m.DateField })),
);

const STATUS_DOT: Record<TaskStatus, string> = {
  backlog: "bg-status-backlog",
  todo: "bg-status-todo",
  in_progress: "bg-status-in-progress",
  in_review: "bg-status-in-review",
  resolved: "bg-status-resolved",
  closed: "bg-status-closed",
};

/** Searchable member picker dropdown menu content shared by Assignee & Reporter. */
function MemberPickerContent({
  members,
  selectedId,
  allowClear,
  clearLabel,
  clearTestId,
  onSelect,
}: {
  members: Member[];
  selectedId?: string | null;
  allowClear?: boolean;
  clearLabel?: string;
  clearTestId?: string;
  onSelect: (userId: string) => void;
}) {
  const { t } = useTranslation("tasks");
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return members;
    return members.filter(
      (m) =>
        m.user.display_name.toLowerCase().includes(q) ||
        m.user.email.toLowerCase().includes(q),
    );
  }, [members, query]);

  return (
    <DropdownMenuContent align="start" className="w-60 p-1">
      {members.length > 4 ? (
        <div
          className="relative mb-1 px-1 pt-1"
          onKeyDown={(e) => e.stopPropagation()}
        >
          <Search
            className="pointer-events-none absolute start-3 top-3 h-3.5 w-3.5 text-muted-foreground"
            aria-hidden
          />
          <input
            type="text"
            dir="auto"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("detail.properties.searchMembers")}
            aria-label={t("detail.properties.searchMembers")}
            className="h-7 w-full rounded-md border border-input bg-background pe-2 ps-7 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
        </div>
      ) : null}

      <div className="max-h-56 overflow-y-auto scrollbar-thin">
        {allowClear && clearLabel ? (
          <DropdownMenuItem
            onSelect={() => onSelect("")}
            data-testid={clearTestId}
          >
            <span className="text-muted-foreground">{clearLabel}</span>
          </DropdownMenuItem>
        ) : null}

        {filtered.length === 0 ? (
          <div className="px-2 py-2 text-center text-2xs text-muted-foreground">
            {t("detail.properties.noMembersMatch")}
          </div>
        ) : (
          filtered.map((m) => (
            <DropdownMenuItem
              key={m.user.id}
              onSelect={() => onSelect(m.user.id)}
              className="justify-between gap-2"
            >
              <span className="flex min-w-0 items-center gap-2">
                <Avatar name={m.user.display_name} size="xs" src={avatarUrl(m.user.id)} />
                <span className="truncate">{m.user.display_name}</span>
              </span>
              {selectedId === m.user.id ? <Check className="h-3.5 w-3.5 shrink-0 text-primary" /> : null}
            </DropdownMenuItem>
          ))
        )}
      </div>
    </DropdownMenuContent>
  );
}

/**
 * Structured Contextual Properties Panel for the full-page Task Detail workspace.
 * Replaces the cramped horizontal pill strip on desktop while preserving every
 * existing `data-testid` (`task-metadata`, `chip-assignee`, `chip-reporter`,
 * `chip-priority`, `chip-due`, `chip-deadline`, `chip-labels`, `from-template-badge`).
 */
export function TaskPropertiesPanel({
  task,
  readOnly,
  onChange,
}: {
  task: Task;
  readOnly: boolean;
  onChange: (body: Record<string, unknown>, label: string) => void;
}) {
  const { t } = useTranslation("tasks");
  const membersQuery = useMembers(task.team_id);
  const labelsQuery = useLabels(task.team_id);
  const templates = useTemplates(task.project_id);
  const [dueEditing, setDueEditing] = useState(false);
  const [deadlineEditing, setDeadlineEditing] = useState(false);
  const [labelsOpen, setLabelsOpen] = useState(false);

  const members = membersQuery.data?.items ?? [];
  const allLabels = labelsQuery.data?.items ?? [];
  const selectedLabelIds = new Set(task.labels.map((l) => l.id));

  const priorityLabel = (PRIORITIES as readonly string[]).includes(task.priority)
    ? t(priorityKey(task.priority))
    : task.priority;

  const status = task.status as TaskStatus;
  const statusLabel = t(statusKey(status));

  const today = new Date().toISOString().slice(0, 10);
  const dueOverdue = Boolean(task.due_date && task.due_date < today && task.status !== "closed");
  const deadlinePassed =
    Boolean(task.deadline && task.due_date && task.deadline < task.due_date) ||
    Boolean(task.deadline && task.deadline < today && task.status !== "closed");

  const templateName = task.from_template_id
    ? templates.data?.items.find((tpl) => tpl.id === task.from_template_id)?.name ??
      t("detail.templateFallback")
    : null;

  const toggleLabel = (id: string) => {
    const next = task.labels.some((l) => l.id === id)
      ? task.labels.filter((l) => l.id !== id).map((l) => l.id)
      : [...task.labels.map((l) => l.id), id];
    onChange({ label_ids: next }, t("detail.chips.labelsUpdated"));
  };

  const controlTriggerClass =
    "flex min-h-8 w-full items-center justify-between gap-2 rounded-md border border-transparent bg-transparent px-2 py-1 text-start text-xs font-medium text-foreground transition-colors hover:border-border/80 hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <div
      className="divide-y divide-border/70 rounded-lg border border-border/80 bg-card/50"
      data-testid="task-metadata"
    >
      {/* Header + Core classification */}
      <div className="space-y-3 p-4">
        <h2 className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t("detail.properties.title")}
        </h2>

        <div className="space-y-2">
          {/* Status readout (StatusControl lives prominently in TaskWorkflowBanner) */}
          <PropertyRow label={t("detail.properties.status")}>
            <div className="flex items-center gap-2 px-2 py-1 text-xs font-medium text-foreground">
              <span className={cn("h-2 w-2 shrink-0 rounded-full", STATUS_DOT[status])} aria-hidden />
              <span>{statusLabel}</span>
            </div>
          </PropertyRow>

          {/* Priority */}
          <PropertyRow label={t("detail.properties.priority")}>
            {readOnly ? (
              <div className="flex items-center gap-2 px-2 py-1 text-xs font-medium" data-testid="chip-priority">
                <PriorityBars priority={task.priority} />
                <span>{priorityLabel}</span>
              </div>
            ) : (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className={controlTriggerClass} data-testid="chip-priority">
                    <span className="flex items-center gap-2">
                      <PriorityBars priority={task.priority} />
                      <span>{priorityLabel}</span>
                    </span>
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-56">
                  {PRIORITIES.map((p) => (
                    <DropdownMenuItem
                      key={p}
                      onSelect={() => onChange({ priority: p }, t("detail.chips.priorityUpdated"))}
                      className="justify-between gap-2"
                      data-testid={`priority-${p}`}
                    >
                      <span className="flex items-center gap-2">
                        <PriorityBars priority={p} />
                        <span>{t(priorityKey(p))}</span>
                      </span>
                      {task.priority === p ? <Check className="h-3.5 w-3.5 text-primary" /> : null}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </PropertyRow>
        </div>
      </div>

      {/* People */}
      <div className="space-y-2.5 p-4">
        <h3 className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t("detail.properties.peopleGroup")}
        </h3>

        <div className="space-y-2">
          {/* Assignee */}
          <PropertyRow label={t("detail.properties.assignee")}>
            {readOnly ? (
              <div className="flex items-center gap-2 px-2 py-1 text-xs" data-testid="chip-assignee">
                {task.assignee ? (
                  <>
                    <Avatar name={task.assignee.display_name} size="xs" src={avatarUrl(task.assignee.id)} />
                    <span className="truncate font-medium">{task.assignee.display_name}</span>
                  </>
                ) : (
                  <span className="text-muted-foreground">{t("detail.chips.unassigned")}</span>
                )}
              </div>
            ) : (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className={controlTriggerClass} data-testid="chip-assignee">
                    <span className="flex min-w-0 items-center gap-2">
                      {task.assignee ? (
                        <>
                          <Avatar name={task.assignee.display_name} size="xs" src={avatarUrl(task.assignee.id)} />
                          <span className="truncate">{task.assignee.display_name}</span>
                        </>
                      ) : (
                        <>
                          <UserRound className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                          <span className="font-normal text-muted-foreground">{t("detail.chips.unassigned")}</span>
                        </>
                      )}
                    </span>
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  </button>
                </DropdownMenuTrigger>
                <MemberPickerContent
                  members={members}
                  selectedId={task.assignee?.id}
                  allowClear
                  clearLabel={t("detail.chips.unassigned")}
                  clearTestId="assignee-none"
                  onSelect={(id) =>
                    onChange(
                      { assignee_id: id },
                      id ? t("detail.chips.assigneeUpdated") : t("detail.chips.assigneeCleared"),
                    )
                  }
                />
              </DropdownMenu>
            )}
          </PropertyRow>

          {/* Reporter */}
          <PropertyRow label={t("detail.properties.reporter")}>
            {readOnly ? (
              <div className="flex items-center gap-2 px-2 py-1 text-xs" data-testid="chip-reporter">
                {task.reporter ? (
                  <>
                    <Avatar name={task.reporter.display_name} size="xs" src={avatarUrl(task.reporter.id)} />
                    <span className="truncate font-medium">{task.reporter.display_name}</span>
                  </>
                ) : (
                  <span className="text-muted-foreground">{t("detail.chips.noReporter")}</span>
                )}
              </div>
            ) : (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className={controlTriggerClass} data-testid="chip-reporter">
                    <span className="flex min-w-0 items-center gap-2">
                      {task.reporter ? (
                        <>
                          <Avatar name={task.reporter.display_name} size="xs" src={avatarUrl(task.reporter.id)} />
                          <span className="truncate">{task.reporter.display_name}</span>
                        </>
                      ) : (
                        <>
                          <UserRound className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                          <span className="font-normal text-muted-foreground">{t("detail.chips.noReporter")}</span>
                        </>
                      )}
                    </span>
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  </button>
                </DropdownMenuTrigger>
                <MemberPickerContent
                  members={members}
                  selectedId={task.reporter?.id}
                  onSelect={(id) => onChange({ reporter_id: id }, t("detail.chips.reporterUpdated"))}
                />
              </DropdownMenu>
            )}
          </PropertyRow>

          {task.created_by ? (
            <PropertyRow label={t("detail.properties.createdBy")}>
              <div className="flex items-center gap-2 px-2 py-1 text-xs text-muted-foreground">
                <Avatar name={task.created_by.display_name} size="xs" src={avatarUrl(task.created_by.id)} />
                <span className="truncate">{task.created_by.display_name}</span>
              </div>
            </PropertyRow>
          ) : null}
        </div>
      </div>

      {/* Schedule (id="task-dates" preserves notification ?focus=dates deep link) */}
      <div className="space-y-2.5 p-4" id="task-dates">
        <h3 className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t("detail.properties.scheduleGroup")}
        </h3>

        <div className="space-y-2">
          {/* Due date */}
          <PropertyRow label={t("detail.properties.dueDate")}>
            {readOnly ? (
              <div className="flex items-center gap-1.5 px-2 py-1 text-xs">
                <CalendarDays className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                <span>{task.due_date ? formatJalaliDate(task.due_date) : t("detail.properties.notSet")}</span>
              </div>
            ) : dueEditing ? (
              <div className="flex items-center gap-1">
                <Suspense fallback={<Skeleton className="h-8 flex-1" />}>
                  <DateField
                    id="chip-due-edit"
                    value={task.due_date}
                    onChange={(value) => {
                      onChange(
                        { due_date: value || null },
                        value ? t("detail.chips.dueUpdated") : t("detail.chips.dueCleared"),
                      );
                      setDueEditing(false);
                    }}
                    ariaLabel={t("detail.chips.editDueAria")}
                  />
                </Suspense>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("detail.chips.cancelDueAria")}
                  onClick={() => setDueEditing(false)}
                >
                  <X />
                </Button>
              </div>
            ) : (
              <button
                type="button"
                className={controlTriggerClass}
                onClick={() => setDueEditing(true)}
                title={
                  task.due_date
                    ? t("detail.chips.dueTitle", { date: formatJalaliDate(task.due_date) })
                    : t("detail.chips.setDue")
                }
                data-testid="chip-due"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <CalendarDays
                    className={cn("h-3.5 w-3.5 shrink-0", dueOverdue ? "text-warning" : "text-muted-foreground")}
                    aria-hidden
                  />
                  {task.due_date ? (
                    <span className="truncate">{formatJalaliDate(task.due_date)}</span>
                  ) : (
                    <span className="font-normal text-muted-foreground">{t("detail.properties.notSet")}</span>
                  )}
                </span>
                {dueOverdue ? (
                  <span className="shrink-0 rounded-full border border-warning/40 bg-warning/15 px-1.5 py-px text-[10px] font-medium text-foreground">
                    {t("detail.properties.overdue")}
                  </span>
                ) : null}
              </button>
            )}
          </PropertyRow>

          {/* Deadline */}
          <PropertyRow label={t("detail.properties.deadline")}>
            {readOnly ? (
              <div className="flex items-center gap-1.5 px-2 py-1 text-xs" data-testid="chip-deadline">
                <Flag className={cn("h-3.5 w-3.5", task.deadline ? "text-destructive" : "text-muted-foreground")} aria-hidden />
                <span>{task.deadline ? formatJalaliDate(task.deadline) : t("detail.properties.notSet")}</span>
              </div>
            ) : deadlineEditing ? (
              <div className="flex items-center gap-1">
                <Suspense fallback={<Skeleton className="h-8 flex-1" />}>
                  <DateField
                    id="chip-deadline-edit"
                    value={task.deadline}
                    onChange={(value) => {
                      onChange(
                        { deadline: value || null },
                        value ? t("detail.chips.deadlineUpdated") : t("detail.chips.deadlineCleared"),
                      );
                      setDeadlineEditing(false);
                    }}
                    ariaLabel={t("detail.chips.editDeadlineAria")}
                  />
                </Suspense>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("detail.chips.cancelDeadlineAria")}
                  onClick={() => setDeadlineEditing(false)}
                >
                  <X />
                </Button>
              </div>
            ) : (
              <button
                type="button"
                className={cn(
                  controlTriggerClass,
                  task.deadline && "border-destructive/30 bg-destructive/[0.06] hover:bg-destructive/10",
                  deadlinePassed && "border-destructive/50 bg-destructive/15",
                )}
                onClick={() => setDeadlineEditing(true)}
                title={
                  task.deadline
                    ? t("detail.chips.deadlineTitle", { date: formatJalaliDate(task.deadline) })
                    : t("detail.chips.setDeadline")
                }
                data-testid="chip-deadline"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Flag
                    className={cn("h-3.5 w-3.5 shrink-0", task.deadline ? "text-destructive" : "text-muted-foreground")}
                    aria-hidden
                  />
                  {task.deadline ? (
                    <span className="truncate">{formatJalaliDate(task.deadline)}</span>
                  ) : (
                    <span className="font-normal text-muted-foreground">{t("detail.properties.notSet")}</span>
                  )}
                </span>
                {deadlinePassed ? (
                  <span className="shrink-0 rounded-full border border-destructive/45 bg-destructive/15 px-1.5 py-px text-[10px] font-medium text-foreground">
                    {t("detail.properties.overdue")}
                  </span>
                ) : null}
              </button>
            )}
          </PropertyRow>
        </div>
      </div>

      {/* Labels */}
      <div className="space-y-2.5 p-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
            <Tag className="h-3 w-3" aria-hidden />
            {t("detail.properties.labels")}
          </h3>
          {!readOnly ? (
            <DropdownMenu open={labelsOpen} onOpenChange={setLabelsOpen}>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-2xs"
                  data-testid="chip-labels"
                >
                  <Plus className="h-3 w-3" aria-hidden />
                  {t("detail.chips.label")}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                {allLabels.length === 0 ? (
                  <DropdownMenuItem disabled className="text-2xs">
                    {t("detail.chips.noLabels")}
                  </DropdownMenuItem>
                ) : (
                  allLabels.map((l) => (
                    <DropdownMenuItem
                      key={l.id}
                      onSelect={() => toggleLabel(l.id)}
                      className="justify-between gap-2"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        {l.icon ? (
                          <LabelIcon icon={l.icon} />
                        ) : (
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: l.color }}
                            aria-hidden
                          />
                        )}
                        <span className="truncate">{l.name}</span>
                      </span>
                      {selectedLabelIds.has(l.id) ? <Check className="h-3.5 w-3.5 text-primary" /> : null}
                    </DropdownMenuItem>
                  ))
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>

        {task.labels.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {task.labels.map((l) => (
              <LabelChip key={l.id} name={l.name} color={l.color} icon={l.icon} />
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{t("detail.properties.noLabelsSelected")}</p>
        )}
      </div>

      {/* Relations, template & timestamps */}
      <div className="space-y-2.5 p-4">
        <h3 className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t("detail.properties.detailsGroup")}
        </h3>

        <dl className="space-y-2 text-xs">
          {task.parent_task_id ? (
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted-foreground">{t("detail.properties.parentTask")}</dt>
              <dd>
                <Link
                  to={taskUrl({ id: task.parent_task_id }, task.team_id, task.project_id)}
                  className="inline-flex items-center gap-1 font-mono text-2xs text-primary hover:underline"
                  data-testid="parent-task-link"
                >
                  <Link2 className="h-3 w-3" aria-hidden />
                  {task.parent_task_id.slice(0, 8)}
                </Link>
              </dd>
            </div>
          ) : null}

          {templateName ? (
            <div className="flex items-center justify-between gap-2" data-testid="from-template-badge">
              <dt className="text-muted-foreground">{t("detail.properties.template")}</dt>
              <dd className="inline-flex items-center gap-1 truncate text-2xs font-medium text-foreground">
                <Stamp className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate">{templateName}</span>
              </dd>
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">{t("detail.page.created")}</dt>
            <dd className="text-foreground">
              <Timestamp value={task.created_at} />
            </dd>
          </div>

          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">{t("detail.page.updated")}</dt>
            <dd className="text-foreground">
              <Timestamp value={task.updated_at} />
            </dd>
          </div>

          {task.completed_at ? (
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted-foreground">{t("detail.properties.completed")}</dt>
              <dd className="text-foreground">
                <Timestamp value={task.completed_at} />
              </dd>
            </div>
          ) : null}
        </dl>
      </div>
    </div>
  );
}

function PropertyRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-2">
      <span className="truncate text-2xs font-medium text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/**
 * Compact inline chip band used inside the Quick Preview Rightbar (`TaskDetailPanel`).
 * Shares the same searchable member picker and mutation semantics as `TaskPropertiesPanel`.
 */
export function MetadataBand({
  task,
  readOnly,
  onChange,
}: {
  task: Task;
  readOnly: boolean;
  onChange: (body: Record<string, unknown>, label: string) => void;
}) {
  const membersQuery = useMembers(task.team_id);
  const labelsQuery = useLabels(task.team_id);
  const { t } = useTranslation("tasks");
  const [dueEditing, setDueEditing] = useState(false);
  const [deadlineEditing, setDeadlineEditing] = useState(false);
  const [labelsOpen, setLabelsOpen] = useState(false);

  const members = membersQuery.data?.items ?? [];
  const labels = labelsQuery.data?.items ?? [];
  const selectedLabelIds = new Set(task.labels.map((l) => l.id));

  const chipClass =
    "inline-flex max-w-[14rem] items-center gap-1.5 rounded-full border px-2 py-1 text-2xs transition-colors duration-100 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  const staticChipClass =
    "inline-flex max-w-[14rem] items-center gap-1.5 rounded-full border px-2 py-1 text-2xs";

  const priorityLabel = (PRIORITIES as readonly string[]).includes(task.priority)
    ? t(priorityKey(task.priority))
    : task.priority;

  const toggleLabel = (id: string) => {
    const next = task.labels.some((l) => l.id === id)
      ? task.labels.filter((l) => l.id !== id).map((l) => l.id)
      : [...task.labels.map((l) => l.id), id];
    onChange({ label_ids: next }, t("detail.chips.labelsUpdated"));
  };

  const today = new Date().toISOString().slice(0, 10);
  const deadlinePassed =
    Boolean(task.deadline && task.due_date && task.deadline < task.due_date) ||
    Boolean(task.deadline && task.deadline < today);
  const deadlineChipClass = cn(
    readOnly ? staticChipClass : chipClass,
    task.deadline && "border-destructive/40 bg-destructive/10 text-foreground hover:bg-destructive/15",
    deadlinePassed && "border-destructive/60 bg-destructive/20",
  );

  return (
    <div className="flex flex-wrap items-center gap-1.5" id="task-dates" data-testid="task-metadata">
      {/* Reporter */}
      {readOnly ? (
        <span className={staticChipClass} data-testid="chip-reporter">
          {task.reporter ? (
            <>
              <Avatar name={task.reporter.display_name} size="xs" src={avatarUrl(task.reporter.id)} />
              <span className="truncate">{task.reporter.display_name}</span>
            </>
          ) : (
            <span className="text-muted-foreground">{t("detail.chips.noReporter")}</span>
          )}
        </span>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className={chipClass} data-testid="chip-reporter">
              {task.reporter ? (
                <>
                  <Avatar name={task.reporter.display_name} size="xs" src={avatarUrl(task.reporter.id)} />
                  <span className="truncate">{task.reporter.display_name}</span>
                </>
              ) : (
                <span className="text-muted-foreground">{t("detail.chips.noReporter")}</span>
              )}
              <ChevronDown className="h-3 w-3 text-muted-foreground" aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <MemberPickerContent
            members={members}
            selectedId={task.reporter?.id}
            onSelect={(id) => onChange({ reporter_id: id }, t("detail.chips.reporterUpdated"))}
          />
        </DropdownMenu>
      )}

      {/* Assignee */}
      {readOnly ? (
        <span className={staticChipClass} data-testid="chip-assignee">
          {task.assignee ? (
            <>
              <Avatar name={task.assignee.display_name} size="xs" src={avatarUrl(task.assignee.id)} />
              <span className="truncate">{task.assignee.display_name}</span>
            </>
          ) : (
            <span className="text-muted-foreground">{t("detail.chips.unassigned")}</span>
          )}
        </span>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className={chipClass} data-testid="chip-assignee">
              {task.assignee ? (
                <>
                  <Avatar name={task.assignee.display_name} size="xs" src={avatarUrl(task.assignee.id)} />
                  <span className="truncate">{task.assignee.display_name}</span>
                </>
              ) : (
                <span className="text-muted-foreground">
                  <Plus className="me-0.5 inline h-3 w-3" aria-hidden /> {t("detail.chips.assign")}
                </span>
              )}
              <ChevronDown className="h-3 w-3 text-muted-foreground" aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <MemberPickerContent
            members={members}
            selectedId={task.assignee?.id}
            allowClear
            clearLabel={t("detail.chips.unassigned")}
            clearTestId="assignee-none"
            onSelect={(id) =>
              onChange(
                { assignee_id: id },
                id ? t("detail.chips.assigneeUpdated") : t("detail.chips.assigneeCleared"),
              )
            }
          />
        </DropdownMenu>
      )}

      {/* Priority */}
      {readOnly ? (
        <span className={staticChipClass} data-testid="chip-priority">
          <PriorityBars priority={task.priority} />
          {priorityLabel}
        </span>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className={chipClass} data-testid="chip-priority">
              <PriorityBars priority={task.priority} />
              {priorityLabel}
              <ChevronDown className="h-3 w-3 text-muted-foreground" aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {PRIORITIES.map((p) => (
              <DropdownMenuItem
                key={p}
                onSelect={() => onChange({ priority: p }, t("detail.chips.priorityUpdated"))}
                className="justify-between gap-2"
                data-testid={`priority-${p}`}
              >
                <span className="flex items-center gap-2">
                  <PriorityBars priority={p} />
                  {t(priorityKey(p))}
                </span>
                {task.priority === p ? <Check className="h-3.5 w-3.5" /> : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      {/* Due date */}
      {readOnly ? (
        task.due_date ? (
          <span className={staticChipClass}>
            <CalendarDays className="h-3 w-3 text-muted-foreground" aria-hidden />
            {formatJalaliDate(task.due_date)}
          </span>
        ) : null
      ) : dueEditing ? (
        <span className="inline-flex items-center gap-1">
          <Suspense fallback={<Skeleton className="h-8 w-36" />}>
            <DateField
              id="chip-due-edit"
              value={task.due_date}
              onChange={(value) => {
                onChange(
                  { due_date: value || null },
                  value ? t("detail.chips.dueUpdated") : t("detail.chips.dueCleared"),
                );
                setDueEditing(false);
              }}
              ariaLabel={t("detail.chips.editDueAria")}
            />
          </Suspense>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("detail.chips.cancelDueAria")}
            onClick={() => setDueEditing(false)}
          >
            <X />
          </Button>
        </span>
      ) : (
        <button
          type="button"
          className={chipClass}
          onClick={() => setDueEditing(true)}
          title={
            task.due_date
              ? t("detail.chips.dueTitle", { date: formatJalaliDate(task.due_date) })
              : t("detail.chips.setDue")
          }
          data-testid="chip-due"
        >
          <CalendarDays className="h-3 w-3 text-muted-foreground" aria-hidden />
          {task.due_date ? (
            formatJalaliDate(task.due_date)
          ) : (
            <span className="text-muted-foreground">{t("detail.chips.dueDate")}</span>
          )}
        </button>
      )}

      {/* Deadline */}
      {task.deadline || !readOnly ? (
        readOnly ? (
          task.deadline ? (
            <span className={deadlineChipClass} data-testid="chip-deadline">
              <Flag className="h-3 w-3 text-destructive" aria-hidden />
              {formatJalaliDate(task.deadline)}
            </span>
          ) : null
        ) : deadlineEditing ? (
          <span className="inline-flex items-center gap-1">
            <Suspense fallback={<Skeleton className="h-8 w-36" />}>
              <DateField
                id="chip-deadline-edit"
                value={task.deadline}
                onChange={(value) => {
                  onChange(
                    { deadline: value || null },
                    value ? t("detail.chips.deadlineUpdated") : t("detail.chips.deadlineCleared"),
                  );
                  setDeadlineEditing(false);
                }}
                ariaLabel={t("detail.chips.editDeadlineAria")}
              />
            </Suspense>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("detail.chips.cancelDeadlineAria")}
              onClick={() => setDeadlineEditing(false)}
            >
              <X />
            </Button>
          </span>
        ) : (
          <button
            type="button"
            className={deadlineChipClass}
            onClick={() => setDeadlineEditing(true)}
            title={
              task.deadline
                ? t("detail.chips.deadlineTitle", { date: formatJalaliDate(task.deadline) })
                : t("detail.chips.setDeadline")
            }
            data-testid="chip-deadline"
          >
            <Flag className={cn("h-3 w-3", task.deadline && "text-destructive")} aria-hidden />
            {task.deadline ? (
              formatJalaliDate(task.deadline)
            ) : (
              <span>{t("detail.chips.deadline")}</span>
            )}
          </button>
        )
      ) : null}

      {/* Labels */}
      {readOnly ? (
        task.labels.length > 0 ? (
          <span className="inline-flex items-center gap-1">
            {task.labels.map((l) => (
              <LabelChip key={l.id} name={l.name} color={l.color} icon={l.icon} />
            ))}
          </span>
        ) : null
      ) : (
        <DropdownMenu open={labelsOpen} onOpenChange={setLabelsOpen}>
          <DropdownMenuTrigger asChild>
            <button type="button" className={chipClass} data-testid="chip-labels">
              {task.labels.length > 0 ? (
                <>
                  {task.labels[0]?.icon ? (
                    <LabelIcon icon={task.labels[0].icon} />
                  ) : (
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: task.labels[0]?.color }}
                      aria-hidden
                    />
                  )}
                  <span className="truncate">
                    {task.labels[0]?.name}
                    {task.labels.length > 1 ? ` +${task.labels.length - 1}` : ""}
                  </span>
                </>
              ) : (
                <span className="text-muted-foreground">
                  <Plus className="me-0.5 inline h-3 w-3" aria-hidden /> {t("detail.chips.label")}
                </span>
              )}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-52">
            {labels.length === 0 ? (
              <DropdownMenuItem disabled className="text-2xs">
                {t("detail.chips.noLabels")}
              </DropdownMenuItem>
            ) : null}
            {labels.map((l) => (
              <DropdownMenuItem key={l.id} onSelect={() => toggleLabel(l.id)} className="justify-between">
                <span className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: l.color }} aria-hidden />
                  {l.name}
                </span>
                {selectedLabelIds.has(l.id) ? <Check className="h-3.5 w-3.5" /> : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
