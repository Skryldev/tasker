import { Suspense, lazy, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Link2, ListTree, Plus, Trash2, Users, Network } from "lucide-react";
import { api, ApiError, type DependencyRef2, type DependencyType, type Task } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/toast";
import { cn, statusKey, TASK_STATUSES } from "@/lib/utils";

/**
 * Dependency panel (Phase 14 WS6, ADR-0023): grouped edges by type, a
 * searchable command-menu picker with type selection and opt-in
 * auto-scheduling, an At Risk badge for overdue dependencies, and a lazy
 * graph modal for the blocks-only visualization.
 */

export const DEPENDENCY_TYPES: {
  id: DependencyType;
  labelKey: string;
  descriptionKey: string;
  color: string;
}[] = [
  {
    id: "blocks",
    labelKey: "deps.type.blocks",
    descriptionKey: "deps.type.blocksDesc",
    color: "#ef4444",
  },
  {
    id: "relates_to",
    labelKey: "deps.type.relates_to",
    descriptionKey: "deps.type.relates_toDesc",
    color: "#3b82f6",
  },
  {
    id: "duplicates",
    labelKey: "deps.type.duplicates",
    descriptionKey: "deps.type.duplicatesDesc",
    color: "#8b5cf6",
  },
  {
    id: "causes",
    labelKey: "deps.type.causes",
    descriptionKey: "deps.type.causesDesc",
    color: "#f59e0b",
  },
];

const TYPE_META: Record<DependencyType, (typeof DEPENDENCY_TYPES)[number]> = {
  blocks: DEPENDENCY_TYPES[0]!,
  relates_to: DEPENDENCY_TYPES[1]!,
  duplicates: DEPENDENCY_TYPES[2]!,
  causes: DEPENDENCY_TYPES[3]!,
};

/** A dependency is At Risk when it is overdue and not finished. */
function isAtRisk(ref: DependencyRef2, today: string): boolean {
  return Boolean(
    ref.due_date &&
      ref.due_date < today &&
      ref.status !== "closed" &&
      ref.status !== "resolved",
  );
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function DependencyCard({
  dep,
  teamId,
  projectId,
  onRemove,
  direction,
}: {
  dep: DependencyRef2;
  teamId: string;
  projectId: string;
  onRemove?: () => void;
  direction: "blocked_by" | "blocking";
}) {
  const { t } = useTranslation("tasks");
  const meta = TYPE_META[dep.type] ?? TYPE_META.blocks;
  const atRisk = isAtRisk(dep, todayIso());
  const closed = dep.status === "closed";
  const statusLabel = (TASK_STATUSES as readonly string[]).includes(dep.status)
    ? t(statusKey(dep.status))
    : dep.status;
  return (
    <div
      className="group flex flex-wrap items-center gap-2 rounded-md border border-border/80 bg-background/40 px-3 py-2 text-sm transition-colors hover:bg-accent/35"
      data-testid={`dep-${dep.task_id}`}
      style={{ borderInlineStart: `3px solid ${meta.color}` }}
    >
      <span
        className={cn(
          "h-2 w-2 shrink-0 rounded-full",
          closed ? "bg-status-closed" : "bg-status-in-progress",
        )}
        aria-hidden
      />
      <Link
        to={`/teams/${teamId}/projects/${projectId}/tasks/${dep.task_id}`}
        dir="auto"
        className={cn(
          "min-w-0 flex-1 truncate font-medium hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm",
          closed && "text-muted-foreground line-through",
        )}
      >
        {dep.title}
      </Link>
      <span
        className="shrink-0 rounded-full border border-border/70 bg-muted/50 px-2 py-0.5 text-2xs font-medium text-foreground"
        title={t(meta.descriptionKey)}
      >
        {t(meta.labelKey)}
      </span>
      {atRisk ? (
        <Badge
          className="shrink-0 border-warning/45 bg-warning/15 text-foreground"
          data-testid="dep-at-risk"
        >
          {t("deps.atRisk")}
        </Badge>
      ) : null}
      <span className="shrink-0 text-2xs text-muted-foreground">
        {direction === "blocked_by" ? t("deps.mustFinishFirst") : t("deps.waitsOnThis")}
        {" · "}
        {statusLabel}
      </span>
      {onRemove ? (
        <button
          type="button"
          onClick={onRemove}
          aria-label={t("deps.removeAria")}
          className="shrink-0 rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid={`dep-remove-${dep.dep_id}`}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  );
}

/** Searchable command-menu picker: query + arrow/enter keyboard support. */
function TaskPicker({
  candidates,
  value,
  onPick,
  placeholder,
  testId,
}: {
  candidates: { id: string; title: string; status: string }[];
  value: string | null;
  onPick: (id: string) => void;
  placeholder: string;
  testId: string;
}) {
  const { t } = useTranslation("tasks");
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return candidates
      .filter((c) => !q || c.title.toLowerCase().includes(q))
      .slice(0, 8);
  }, [candidates, query]);
  return (
    <div className="flex flex-col gap-1.5" data-testid={testId}>
      <input
        ref={inputRef}
        autoFocus
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, filtered.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === "Enter" && filtered[active]) {
            e.preventDefault();
            onPick(filtered[active].id);
          } else if (e.key === "Escape") {
            setQuery("");
          }
        }}
        placeholder={placeholder}
        aria-label={t("deps.picker.searchAria")}
        className="h-8 w-full rounded-md border bg-background px-2.5 text-xs outline-none focus:ring-1 focus:ring-primary"
        data-testid={`${testId}-search`}
      />
      <ul
        className="max-h-40 overflow-y-auto rounded-md border scrollbar-thin"
        role="listbox"
        aria-label={t("deps.picker.listAria")}
      >
        {filtered.length === 0 ? (
          <li className="p-2 text-center text-2xs text-muted-foreground">{t("deps.picker.noMatch")}</li>
        ) : (
          filtered.map((c, i) => (
            <li key={c.id} role="none">
              <button
                type="button"
                role="option"
                aria-selected={value === c.id}
                onClick={() => onPick(c.id)}
                onMouseEnter={() => setActive(i)}
                className={cn(
                  "flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-start text-xs hover:bg-accent",
                  i === active && "bg-accent",
                )}
              >
                <span className="min-w-0 truncate">{c.title}</span>
                <span className="shrink-0 text-2xs text-muted-foreground">
                  {(TASK_STATUSES as readonly string[]).includes(c.status) ? t(statusKey(c.status)) : c.status}
                </span>
              </button>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}

/** The graph modal is code-split: the eager task views never carry it. */
const DependencyGraphModal = lazy(() =>
  import("./DependencyGraphModal").then((m) => ({ default: m.DependencyGraphModal })),
);

export function DependenciesPanel({
  task,
  variant = "compact",
}: {
  task: Task;
  variant?: "page" | "compact";
}) {
  const { t } = useTranslation("tasks");
  const qc = useQueryClient();
  const { push } = useToast();
  const [addOpen, setAddOpen] = useState(false);
  const [candidate, setCandidate] = useState<string | null>(null);
  const [depType, setDepType] = useState<DependencyType>("blocks");
  const [autoSchedule, setAutoSchedule] = useState(false);
  const [graphOpen, setGraphOpen] = useState(false);

  const deps = useQuery({
    queryKey: ["dependencies", task.id],
    queryFn: () => api.listDependencies(task.id),
  });

  const candidates = useQuery({
    queryKey: ["tasks", task.project_id, "all-for-deps"],
    queryFn: () => api.listTasks(task.project_id, { page_size: 100 }),
    enabled: addOpen,
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["dependencies", task.id] });
  };

  const add = async () => {
    if (!candidate || candidate === task.id) return;
    try {
      await api.createDependency(task.id, {
        from_task_id: candidate,
        dep_type: depType,
        auto_schedule: depType === "blocks" ? autoSchedule : false,
      });
      setAddOpen(false);
      setCandidate(null);
      setAutoSchedule(false);
      refresh();
      push("success", t("deps.toast.added"));
    } catch (error) {
      push(
        "error",
        t("deps.toast.addFailed"),
        error instanceof ApiError ? error.message : t("deps.toast.checkSelection"),
      );
    }
  };

  const remove = async (depId: string) => {
    try {
      await api.removeDependency(task.id, depId);
      refresh();
    } catch (error) {
      push("error", t("deps.toast.removeFailed"), error instanceof Error ? error.message : undefined);
    }
  };

  const blockedBy = deps.data?.blocked_by ?? [];
  const blocking = deps.data?.blocking ?? [];
  const canManage = deps.data?.can_manage ?? false;
  const openBlockers = blockedBy.filter(
    (b) => b.type === "blocks" && b.status !== "closed" && b.status !== "resolved",
  ).length;
  const isPage = variant === "page";

  if (deps.isLoading) {
    return (
      <div
        className={cn("h-16 animate-pulse rounded-lg bg-muted", !isPage && "mt-5")}
        aria-busy="true"
      />
    );
  }

  return (
    <section
      aria-label={t("deps.aria")}
      className={cn(isPage ? "rounded-lg border border-border/80 bg-card/40" : "mt-5")}
      data-testid="dependencies-panel"
    >
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-2",
          isPage ? "border-b border-border/70 px-4 py-2.5 sm:px-5" : "mb-2",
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
          <Link2 className="h-3.5 w-3.5" aria-hidden />
          <span>{t("deps.title")}</span>
          {openBlockers > 0 ? (
            <Badge
              className="border-destructive/45 bg-destructive/15 text-foreground"
              data-testid="blocked-count"
            >
              {t("deps.openBlockers", { count: openBlockers })}
            </Badge>
          ) : null}
        </h3>
        <div className="flex items-center gap-1">
          {blockedBy.length + blocking.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setGraphOpen(true)}
              data-testid="show-dependency-graph"
            >
              <Network className="h-3.5 w-3.5" aria-hidden /> {t("deps.graph")}
            </Button>
          ) : null}
          {canManage ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setAddOpen((v) => !v)}
              data-testid="add-dependency"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden /> {t("deps.add")}
            </Button>
          ) : null}
        </div>
      </div>

      <div className={cn(isPage ? "px-4 py-3.5 sm:px-5" : "")}>
        {addOpen ? (
          <div className="mb-3 flex flex-col gap-2.5 rounded-md border border-border/80 bg-background/60 p-3" data-testid="dependency-picker">
            <TaskPicker
              candidates={(candidates.data?.items ?? [])
                .filter((c) => c.id !== task.id)
                .map((c) => ({ id: c.id, title: c.title, status: c.status }))}
              value={candidate}
              onPick={setCandidate}
              placeholder={t("deps.picker.placeholder")}
              testId="dependency-task-picker"
            />
            <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label={t("deps.typeAria")}>
              {DEPENDENCY_TYPES.map((dt) => (
                <button
                  key={dt.id}
                  type="button"
                  role="radio"
                  aria-checked={depType === dt.id}
                  title={t(dt.descriptionKey)}
                  onClick={() => setDepType(dt.id)}
                  className={cn(
                    "rounded-full border px-2.5 py-0.5 text-2xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    depType === dt.id
                      ? "border-primary/50 bg-primary/15 text-foreground"
                      : "text-muted-foreground hover:bg-accent",
                  )}
                  data-testid={`dep-type-${dt.id}`}
                >
                  {t(dt.labelKey)}
                </button>
              ))}
            </div>
            {depType === "blocks" ? (
              <label className="flex items-center gap-2 text-2xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={autoSchedule}
                  onChange={(e) => setAutoSchedule(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-input accent-primary"
                  data-testid="auto-schedule-toggle"
                />
                {t("deps.autoSchedule")}
              </label>
            ) : null}
            <div className="flex justify-end">
              <Button
                size="sm"
                onClick={() => void add()}
                disabled={!candidate}
                data-testid="dependency-submit"
              >
                {t("deps.link")}
              </Button>
            </div>
          </div>
        ) : null}

        {blockedBy.length === 0 && blocking.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("deps.none")}</p>
        ) : (
          <div className="flex flex-col gap-3">
            {blockedBy.length > 0 ? (
              <div>
                <p className="mb-1.5 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                  {t("deps.dependsOn", { count: blockedBy.length })}
                </p>
                <div className="flex flex-col gap-1.5">
                  {blockedBy.map((b) => (
                    <DependencyCard
                      key={b.dep_id}
                      dep={b}
                      teamId={task.team_id}
                      projectId={task.project_id}
                      direction="blocked_by"
                      onRemove={canManage ? () => void remove(b.dep_id) : undefined}
                    />
                  ))}
                </div>
              </div>
            ) : null}
            {blocking.length > 0 ? (
              <div>
                <p className="mb-1.5 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                  {t("deps.blocking", { count: blocking.length })}
                </p>
                <div className="flex flex-col gap-1.5">
                  {blocking.map((b) => (
                    <DependencyCard
                      key={b.dep_id}
                      dep={b}
                      teamId={task.team_id}
                      projectId={task.project_id}
                      direction="blocking"
                    />
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>

      {graphOpen ? (
        <Suspense fallback={null}>
          <DependencyGraphModal task={task} onClose={() => setGraphOpen(false)} />
        </Suspense>
      ) : null}
    </section>
  );
}

/** Compact navigation card used on project pages to reach workload & guests. */
export function ProjectToolsLinks({ projectId }: { projectId: string }) {
  const { t } = useTranslation("tasks");
  return (
    <div className="flex gap-2">
      <Link
        to={`/projects/${projectId}?view=workload`}
        className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-accent"
      >
        <ListTree className="h-3.5 w-3.5" /> {t("deps.links.workload")}
      </Link>
      <Link
        to={`/projects/${projectId}/guests`}
        className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-accent"
      >
        <Users className="h-3.5 w-3.5" /> {t("deps.links.guests")}
      </Link>
    </div>
  );
}
