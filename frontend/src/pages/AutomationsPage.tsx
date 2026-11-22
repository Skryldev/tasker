/**
 * Automation management (rules). Team-scoped lifecycle UI over the
 * `/rules` API: list, create, edit (builder with nested conditions and
 * ordered actions), enable/disable/archive, immutable version history, and
 * execution history. Authorization is enforced by the backend
 * (Owner/Admin manage; Manager reads history); the UI reflects responses
 * without reimplementing policy.
 *
 * Follows the established page patterns (manual loading state, ApiError
 * surfacing, design-system primitives); the `automations` namespace is
 * registered in i18n/config.ts (ADR-0024 §5).
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Zap, Plus, Pencil, History, Layers } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input, Label } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ApiError } from "@/api/client";
import { useCanManageProjects, useIsAdmin, useWorkspace } from "@/lib/workspace";
import RuleConditionBuilder, { revalidateForNamespace } from "@/components/app/RuleConditionBuilder";
import RuleActionsBuilder, {
  actionType,
  allowedActionTypes,
} from "@/components/app/RuleActionsBuilder";
import RuleDryRunDialog from "@/components/app/RuleDryRunDialog";
import RuleScheduleCard from "@/components/app/RuleScheduleCard";
import { TimezoneSelect, timezoneValue } from "@/components/app/TimezoneSelect";
import {
  INTEGRATION_TRIGGERS,
  TASK_TRIGGERS,
  rulesApi,
  triggerNamespace,
  type Rule,
  type RuleAction,
  type RuleCondition,
  type RuleExecution,
  type RuleTrigger,
  type RuleVersion,
  type ScheduleKind,
  type SchedulePutRequest,
} from "@/api/rules";

const PAGE_SIZE = 25;

export default function AutomationsPage({ teamId: teamIdProp }: { teamId?: string }) {
  const { t } = useTranslation("automations");
  const { teamId: workspaceTeamId } = useWorkspace();
  const teamId = teamIdProp ?? workspaceTeamId ?? "";
  const isAdmin = useIsAdmin();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rules, setRules] = useState<Rule[]>([]);
  const [total, setTotal] = useState(0);
  const [triggerFilter, setTriggerFilter] = useState("");
  const [selected, setSelected] = useState<Rule | null>(null);
  const [editing, setEditing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<Rule | null>(null);

  const isAdminView = isAdmin;

  const load = useCallback(async () => {
    if (!teamId || !isAdminView) return;
    setLoading(true);
    setError(null);
    try {
      const page = await rulesApi.list(teamId, {
        page_size: PAGE_SIZE,
        trigger_type: triggerFilter || undefined,
      });
      setRules(page.items);
      setTotal(page.total);
      setSelected((prev) => page.items.find((r) => r.id === prev?.id) ?? null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [teamId, isAdminView, triggerFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const refreshSelected = useCallback(async (ruleId: string) => {
    try {
      setSelected(await rulesApi.get(ruleId));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }, []);

  const act = async (fn: () => Promise<unknown>, ruleId?: string) => {
    setError(null);
    try {
      await fn();
      if (ruleId) await refreshSelected(ruleId);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  };

  if (!teamId) {
    return <RestrictedCard message={t("noTeam")} />;
  }
  if (!isAdmin) {
    return <RestrictedCard message={t("restricted")} />;
  }

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 p-4" data-testid="automations-page">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="flex items-center gap-2 text-lg font-semibold">
          <Zap className="h-5 w-5" /> {t("title")}
        </h1>
        <p className="text-sm text-muted-foreground">{t("subtitle")}</p>
        <div className="ms-auto flex items-center gap-2">
          <Select
            value={triggerFilter === "" ? "all-triggers" : triggerFilter}
            onValueChange={(v) => setTriggerFilter(v === "all-triggers" ? "" : v)}
          >
            <SelectTrigger className="h-9 w-48" aria-label={t("filter")}>
              <SelectValue placeholder={t("filterAll")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all-triggers">{t("filterAll")}</SelectItem>
              {TASK_TRIGGERS.map((tr) => (
                <SelectItem key={tr} value={tr}>
                  {t(`triggers.${tr}`)}
                </SelectItem>
              ))}
              {INTEGRATION_TRIGGERS.map((tr) => (
                <SelectItem key={tr} value={tr}>
                  {t(`triggers.${tr}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button onClick={() => setCreating(true)} data-testid="automation-create">
            <Plus className="h-4 w-4" /> {t("new")}
          </Button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="rounded-sg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {loading ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : rules.length === 0 ? (
        <div className="rounded-sg border border-border/70 p-8 text-center" data-testid="automations-empty">
          <p className="text-sm font-medium">{t("empty")}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t("emptyHint")}</p>
        </div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
          <RuleList
            rules={rules}
            total={total}
            selectedId={selected?.id ?? null}
            onSelect={setSelected}
          />
          {selected ? (
            <RuleDetail
              rule={selected}
              onEdit={() => setEditing(true)}
              onToggleEnabled={() =>
                act(
                  () =>
                    selected.enabled
                      ? rulesApi.disable(selected.id)
                      : rulesApi.enable(selected.id),
                  selected.id,
                )
              }
              onArchive={() => setArchiveTarget(selected)}
            />
          ) : (
            <div className="rounded-sg border border-border/70 p-8 text-center text-sm text-muted-foreground">
              {t("selectHint")}
            </div>
          )}
        </div>
      )}

      {creating || (editing && selected) ? (
        <RuleEditorDialog
          teamId={teamId}
          rule={editing ? selected : null}
          onClose={() => {
            setCreating(false);
            setEditing(false);
          }}
          onSaved={async (ruleId) => {
            setCreating(false);
            setEditing(false);
            await refreshSelected(ruleId);
            await load();
          }}
        />
      ) : null}

      {versionsOpen && selected ? (
        <VersionsDialog rule={selected} onClose={() => setVersionsOpen(false)} />
      ) : null}

      <ConfirmDialog
        open={archiveTarget !== null}
        onOpenChange={(open) => !open && setArchiveTarget(null)}
        title={t("archiveTitle")}
        description={t("confirmArchive")}
        confirmLabel={t("archive")}
        onConfirm={() => {
          const target = archiveTarget;
          setArchiveTarget(null);
          if (target) void act(() => rulesApi.archive(target.id));
        }}
      />
    </div>
  );
}

function RestrictedCard({ message }: { message: string }) {
  const { t } = useTranslation("automations");
  // Managers can operate (dashboard/inspector) even though authoring is
  // Owner/Admin — offer the operations view when the team context exists.
  const { teamId } = useWorkspace();
  const isManagerPlus = useCanManageProjects();
  return (
    <div className="mx-auto w-full max-w-6xl space-y-2 p-4" data-testid="automations-restricted">
      <p className="text-sm text-muted-foreground">{message}</p>
      {isManagerPlus && teamId ? (
        <p className="text-sm">
          <Link
            className="text-primary underline"
            to={`/teams/${teamId}/automations/operations`}
            data-testid="automations-to-ops"
          >
            {t("dashboard.backToRules")}
          </Link>
        </p>
      ) : null}
    </div>
  );
}

function TriggerChip({ trigger }: { trigger: RuleTrigger }) {
  const { t } = useTranslation("automations");
  const integration = triggerNamespace(trigger) === "integration";
  return (
    <Badge variant={integration ? "muted" : "outline"} className="text-xs">
      {t(`triggers.${trigger}`)}
    </Badge>
  );
}

function RuleList({
  rules,
  total,
  selectedId,
  onSelect,
}: {
  rules: Rule[];
  total: number;
  selectedId: string | null;
  onSelect: (rule: Rule) => void;
}) {
  const { t } = useTranslation("automations");
  return (
    <div className="space-y-2" data-testid="automation-list">
      <p className="text-xs text-muted-foreground">{t("count", { count: total })}</p>
      {rules.map((rule) => (
        <button
          key={rule.id}
          type="button"
          onClick={() => onSelect(rule)}
          className={`w-full rounded-sg border p-3 text-start transition-colors hover:bg-muted/50 ${
            rule.id === selectedId ? "border-ring" : "border-border/70"
          }`}
          data-testid={`automation-row-${rule.id}`}
        >
          <div className="flex items-center gap-2">
            <span className="font-medium">{rule.name}</span>
            <Badge
              variant={rule.enabled ? "default" : "muted"}
              className="text-xs"
            >
              {rule.enabled ? t("enabled") : t("disabled")}
            </Badge>
            {rule.archived_at ? (
              <Badge variant="muted" className="text-xs">
                {t("archived")}
              </Badge>
            ) : null}
          </div>
          <div className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
            <TriggerChip trigger={rule.trigger_type} />
            <span>
              {t("versionShort", { version: rule.current_version })}
            </span>
          </div>
        </button>
      ))}
    </div>
  );
}

function RuleDetail({
  rule,
  onEdit,
  onToggleEnabled,
  onArchive,
}: {
  rule: Rule;
  onEdit: () => void;
  onToggleEnabled: () => void;
  onArchive: () => void;
}) {
  const { t } = useTranslation("automations");
  const [historyPage, setHistoryPage] = useState(1);
  const [history, setHistory] = useState<{ items: RuleExecution[]; total: number } | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [dryRunOpen, setDryRunOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setHistory(null);
    setHistoryError(null);
    rulesApi
      .history(rule.id, { page: historyPage, page_size: 10 })
      .then((page) => {
        if (!cancelled) setHistory({ items: page.items, total: page.total });
      })
      .catch((err) => {
        if (!cancelled) setHistoryError(err instanceof ApiError ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [rule.id, rule.current_version, historyPage]);

  return (
    <div className="space-y-4 rounded-sg border border-border/70 p-4" data-testid="automation-detail">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">{rule.name}</h2>
        <Badge variant={rule.enabled ? "default" : "muted"} className="text-xs">
          {rule.enabled ? t("enabled") : t("disabled")}
        </Badge>
        <span className="text-xs text-muted-foreground">
          {t("versionShort", { version: rule.current_version })}
        </span>
        <div className="ms-auto flex gap-1.5">
          {!rule.archived_at ? (
            <>
              <Button size="sm" variant="outline" onClick={onToggleEnabled}>
                {rule.enabled ? t("disable") : t("enable")}
              </Button>
              <Button size="sm" variant="outline" onClick={onEdit} data-testid="automation-edit">
                <Pencil className="h-3.5 w-3.5" /> {t("edit")}
              </Button>
              <Button size="sm" variant="outline" onClick={onArchive}>
                {t("archive")}
              </Button>
            </>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            onClick={() => setVersionsOpen(true)}
            data-testid="automation-versions"
          >
            <Layers className="h-3.5 w-3.5" /> {t("versions.open")}
          </Button>
        </div>
      </div>
      {rule.description ? (
        <p className="text-sm text-muted-foreground">{rule.description}</p>
      ) : null}

      <section className="space-y-2">
        <h3 className="flex items-center gap-1.5 text-sm font-medium">
          <Zap className="h-3.5 w-3.5" /> {t("trigger.label")}
        </h3>
        <TriggerChip trigger={rule.trigger_type} />
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-medium">{t("condition.title")}</h3>
        <ConditionSummary condition={rule.condition} />
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-medium">{t("actions.title")}</h3>
        <ol className="space-y-1.5">
          {rule.actions.map((action, i) => (
            <li key={i} className="flex items-center gap-2 text-sm">
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-muted text-xs">
                {i + 1}
              </span>
              {t(`actionTypes.${actionType(action)}`)}
            </li>
          ))}
        </ol>
      </section>

      <section className="space-y-2">
        <h3 className="flex items-center gap-1.5 text-sm font-medium">
          <History className="h-3.5 w-3.5" /> {t("history.title")}
        </h3>
        {historyError ? (
          <p role="alert" className="text-sm text-destructive">{historyError}</p>
        ) : !history ? (
          <p className="text-sm text-muted-foreground">{t("loading")}</p>
        ) : history.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("history.empty")}</p>
        ) : (
          <ExecutionTable
            items={history.items}
            total={history.total}
            page={historyPage}
            onPage={setHistoryPage}
          />
        )}
      </section>

      {rule.trigger_type === "schedule" ? <RuleScheduleCard ruleId={rule.id} /> : null}
      {versionsOpen ? <VersionsDialog rule={rule} onClose={() => setVersionsOpen(false)} /> : null}
      {dryRunOpen ? (
        <RuleDryRunDialog
          teamId={rule.team_id}
          ruleId={rule.id}
          onClose={() => setDryRunOpen(false)}
        />
      ) : null}
    </div>
  );
}

/** Read-only, compact rendering of a condition tree. */
function ConditionSummary({ condition }: { condition: RuleCondition }) {
  const { t } = useTranslation("automations");
  const render = (node: RuleCondition): ReactNode => {
    if ("all" in node || "any" in node || "not" in node) {
      const children: RuleCondition[] =
        "not" in node ? [node.not] : "all" in node ? node.all : node.any;
      const kind: "all" | "any" | "not" = "all" in node ? "all" : "any" in node ? "any" : "not";
      return (
        <span key={`${kind}-${children.length}`} className="inline-flex flex-wrap items-center gap-1">
          <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-medium">
            {t(`condition.${kind}`)}
          </span>
          {children.map((c, i) => (
            <span key={i} className="inline-flex items-center gap-1">
              {i > 0 ? <span className="text-xs text-muted-foreground">/</span> : null}
              {render(c)}
            </span>
          ))}
        </span>
      );
    }
    const values = node.values ?? (node.value !== undefined && node.value !== null ? [node.value] : []);
    return (
      <span className="inline-flex items-center gap-1 rounded-sg border border-border/70 px-1.5 py-0.5 text-xs">
        {t(`fields.${node.field}`)} <span className="text-muted-foreground">{t(`ops.${node.op}`)}</span>{" "}
        <code className="max-w-40 truncate">{values.join(", ") || "—"}</code>
      </span>
    );
  };
  return <div className="flex flex-wrap items-center gap-1.5" data-testid="condition-summary">{render(condition)}</div>;
}

function ExecutionTable({
  items,
  total,
  page,
  onPage,
}: {
  items: RuleExecution[];
  total: number;
  page: number;
  onPage: (page: number) => void;
}) {
  const { t } = useTranslation("automations");
  const pages = Math.max(1, Math.ceil(total / 10));
  return (
    <div className="space-y-2" data-testid="execution-table">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-start text-xs text-muted-foreground">
            <th className="p-1 text-start">{t("history.time")}</th>
            <th className="p-1 text-start">{t("history.event")}</th>
            <th className="p-1 text-start">{t("history.result")}</th>
            <th className="p-1 text-start">{t("history.status")}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((exec) => (
            <tr key={exec.id} className="border-t border-border/60" data-testid={`execution-${exec.id}`}>
              <td className="p-1.5 text-xs text-muted-foreground">
                {new Date(exec.created_at).toLocaleString()}
              </td>
              <td className="p-1.5">
                <span className="text-xs">{t(`triggers.${exec.event_type}`)}</span>
                <span className="ms-1 text-xs text-muted-foreground">
                  ({t(`history.origin.${exec.event_origin}`)})
                </span>
              </td>
              <td className="p-1.5 text-xs">
                {t(`history.${exec.condition_result}`)}
              </td>
              <td className={`p-1.5 text-xs ${exec.status === "failed" ? "text-red-600" : exec.status === "completed" ? "text-emerald-600" : ""}`}>
                {t(`history.statuses.${exec.status}`)}
                {exec.error_detail ? (
                  <span className="block max-w-48 truncate text-xs text-muted-foreground" title={exec.error_detail}>
                    {exec.error_detail}
                  </span>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {pages > 1 ? (
        <div className="flex items-center gap-2 text-xs">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => onPage(page - 1)}>
            {t("history.prev")}
          </Button>
          <span className="text-muted-foreground">{t("history.pageOf", { page, pages })}</span>
          <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => onPage(page + 1)}>
            {t("history.next")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function VersionsDialog({ rule, onClose }: { rule: Rule; onClose: () => void }) {
  const { t } = useTranslation("automations");
  const [items, setItems] = useState<RuleVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    rulesApi
      .versions(rule.id)
      .then((page) => setItems(page.items))
      .catch((err) => setError(err instanceof ApiError ? err.message : String(err)));
  }, [rule.id, rule.current_version]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl" data-testid="versions-dialog">
        <DialogHeader>
          <DialogTitle>
            <Layers className="me-1 inline h-4 w-4" /> {t("versions.title", { name: rule.name })}
          </DialogTitle>
        </DialogHeader>
        {error ? (
          <p role="alert" className="text-sm text-destructive">{error}</p>
        ) : !items ? (
          <p className="text-sm text-muted-foreground">{t("loading")}</p>
        ) : (
          <ul className="max-h-80 space-y-2 overflow-y-auto">
            {items.map((v) => (
              <li key={v.version} className="rounded-sg border border-border/70 p-2.5 text-sm">
                <div className="flex items-center gap-2">
                  <span className="font-medium">
                    {t("versions.versionN", { version: v.version })}
                  </span>
                  {v.version === rule.current_version ? (
                    <Badge variant="default" className="text-xs">{t("versions.current")}</Badge>
                  ) : null}
                  <span className="text-xs text-muted-foreground">
                    {new Date(v.created_at).toLocaleString()}
                  </span>
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  {t(`triggers.${v.trigger_type}`)} · {v.actions.length}{" "}
                  {t("versions.actionsCount")}
                </div>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t("done")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Create / edit dialog
// ---------------------------------------------------------------------------

function RuleEditorDialog({
  teamId,
  rule,
  onClose,
  onSaved,
}: {
  teamId: string;
  rule: Rule | null;
  onClose: () => void;
  onSaved: (ruleId: string) => void | Promise<void>;
}) {
  const { t } = useTranslation("automations");
  const [name, setName] = useState(rule?.name ?? "");
  const [description, setDescription] = useState(rule?.description ?? "");
  const [trigger, setTrigger] = useState<RuleTrigger>(rule?.trigger_type ?? "task_status_changed");
  const [condition, setCondition] = useState<RuleCondition | null>(rule?.condition ?? null);
  const [actions, setActions] = useState<RuleAction[]>(rule?.actions ?? []);
  const [enabled, setEnabled] = useState(rule?.enabled ?? false);
  const [busy, setBusy] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [dryRunOpen, setDryRunOpen] = useState(false);
  const [schedule, setSchedule] = useState<{
    kind: ScheduleKind;
    time: string;
    weekdays: string;
    day_of_month: string;
    at: string;
    every_minutes: string;
    timezone: string;
  }>({
    kind: "daily",
    time: "09:00",
    weekdays: "1",
    day_of_month: "1",
    at: "",
    every_minutes: "60",
    timezone: "UTC",
  });

  const namespace = triggerNamespace(trigger);

  const switchTrigger = (next: RuleTrigger) => {
    setTrigger(next);
    const nextNamespace = triggerNamespace(next);
    if (nextNamespace !== namespace) {
      setCondition((prev) => (prev ? revalidateForNamespace(prev, nextNamespace) : prev));
      setActions((prev) =>
        prev.filter((a) => allowedActionTypes(nextNamespace).includes(actionType(a))),
      );
    }
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    setFieldErrors({});
    try {
      // The save button is disabled until a condition exists; the payload
      // below always carries a validated tree.
      const conditionPayload = condition as RuleCondition;
      let savedId: string;
      if (rule) {
        const updated = await rulesApi.update(rule.id, {
          name,
          description: description || null,
          trigger_type: trigger,
          condition: conditionPayload,
          actions,
          enabled,
          expected_version: rule.current_version,
        });
        savedId = updated.id;
      } else {
        const created = await rulesApi.create(teamId, {
          name,
          description: description || undefined,
          trigger_type: trigger,
          condition: conditionPayload,
          actions,
          enabled,
        });
        savedId = created.id;
      }
      if (trigger === "schedule") {
        const def: SchedulePutRequest = {
          kind: schedule.kind,
          timezone: schedule.timezone,
        };
        if (schedule.kind === "once") def.at = schedule.at;
        if (
          schedule.kind === "daily" ||
          schedule.kind === "weekly" ||
          schedule.kind === "monthly"
        ) {
          def.time = schedule.time;
        }
        if (schedule.kind === "weekly") {
          def.weekdays = schedule.weekdays
            .split(",")
            .map((v) => Number(v.trim()))
            .filter((v) => v >= 1 && v <= 7);
        }
        if (schedule.kind === "monthly") {
          def.day_of_month = Number(schedule.day_of_month) || 1;
        }
        if (schedule.kind === "interval") {
          def.every_minutes = Number(schedule.every_minutes) || 60;
          if (schedule.at) def.start_at = schedule.at;
        }
        await rulesApi.putSchedule(savedId, def);
      }
      await onSaved(savedId);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        setFieldErrors(err.fieldMessages());
      } else {
        setError(String(err));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-2xl overflow-y-auto" data-testid="rule-editor">
        <DialogHeader>
          <DialogTitle>{rule ? t("editTitle", { name: rule.name }) : t("createTitle")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          {error ? (
            <p role="alert" className="rounded-sg border border-destructive/40 bg-destructive/10 p-2.5 text-sm text-destructive">
              {error}
            </p>
          ) : null}

          <div className="grid gap-1.5">
            <Label htmlFor="rule-name">{t("name")}</Label>
            <Input
              id="rule-name"
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={Boolean(fieldErrors.name)}
            />
            {fieldErrors.name ? <p className="text-xs text-destructive">{fieldErrors.name}</p> : null}
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="rule-description">{t("description")}</Label>
            <Input
              id="rule-description"
              value={description}
              maxLength={500}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="rule-trigger">{t("trigger.label")}</Label>
            <Select value={trigger} onValueChange={(v) => switchTrigger(v as RuleTrigger)}>
              <SelectTrigger id="rule-trigger" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TASK_TRIGGERS.map((tr) => (
                  <SelectItem key={tr} value={tr}>
                    {t(`triggers.${tr}`)}
                  </SelectItem>
                ))}
                {INTEGRATION_TRIGGERS.map((tr) => (
                  <SelectItem key={tr} value={tr}>
                    {t(`triggers.${tr}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {trigger === "schedule" ? (
            <div
              className="grid gap-2 rounded-sg border border-border/70 p-3"
              data-testid="schedule-editor"
            >
              <Label>{t("schedule.editorTitle")}</Label>
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={schedule.kind}
                  onValueChange={(v) =>
                    setSchedule((prev) => ({ ...prev, kind: v as ScheduleKind }))
                  }
                >
                  <SelectTrigger className="h-8 w-40" aria-label={t("schedule.kind")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(["once", "daily", "weekly", "monthly", "interval"] as ScheduleKind[]).map(
                      (kind) => (
                        <SelectItem key={kind} value={kind}>
                          {t(`schedule.kinds.${kind}`)}
                        </SelectItem>
                      ),
                    )}
                  </SelectContent>
                </Select>
                {schedule.kind === "once" ? (
                  <Input
                    className="h-8 w-64"
                    dir="ltr"
                    placeholder={t("schedule.atPlaceholder")}
                    aria-label={t("schedule.at")}
                    value={schedule.at}
                    onChange={(e) => setSchedule((prev) => ({ ...prev, at: e.target.value }))}
                  />
                ) : null}
                {schedule.kind === "daily" ||
                schedule.kind === "weekly" ||
                schedule.kind === "monthly" ? (
                  <Input
                    className="h-8 w-24"
                    dir="ltr"
                    placeholder="HH:MM"
                    aria-label={t("schedule.time")}
                    value={schedule.time}
                    onChange={(e) => setSchedule((prev) => ({ ...prev, time: e.target.value }))}
                  />
                ) : null}
                {schedule.kind === "weekly" ? (
                  <Input
                    className="h-8 w-28"
                    dir="ltr"
                    placeholder={t("schedule.weekdaysPlaceholder")}
                    aria-label={t("schedule.weekdays")}
                    value={schedule.weekdays}
                    onChange={(e) => setSchedule((prev) => ({ ...prev, weekdays: e.target.value }))}
                  />
                ) : null}
                {schedule.kind === "monthly" ? (
                  <Input
                    className="h-8 w-20"
                    dir="ltr"
                    aria-label={t("schedule.dayOfMonth")}
                    value={schedule.day_of_month}
                    onChange={(e) =>
                      setSchedule((prev) => ({ ...prev, day_of_month: e.target.value }))
                    }
                  />
                ) : null}
                {schedule.kind === "interval" ? (
                  <Input
                    className="h-8 w-28"
                    dir="ltr"
                    aria-label={t("schedule.everyMinutes")}
                    value={schedule.every_minutes}
                    onChange={(e) =>
                      setSchedule((prev) => ({ ...prev, every_minutes: e.target.value }))
                    }
                  />
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">
                  {t("schedule.timezoneLabel")}
                </span>
                <TimezoneSelect
                  id="schedule-timezone"
                  value={schedule.timezone}
                  onChange={(v) =>
                    setSchedule((prev) => ({ ...prev, timezone: timezoneValue(v) ?? "UTC" }))
                  }
                />
              </div>
              <p className="text-xs text-muted-foreground">{t("schedule.editorHint")}</p>
            </div>
          ) : null}

          <div className="grid gap-1.5">
            <Label>{t("condition.title")}</Label>
            <RuleConditionBuilder
              namespace={namespace}
              value={condition}
              onChange={setCondition}
            />
            {fieldErrors.condition ? (
              <p className="text-xs text-destructive">{fieldErrors.condition}</p>
            ) : null}
          </div>

          <div className="grid gap-1.5">
            <Label>{t("actions.title")}</Label>
            <RuleActionsBuilder namespace={namespace} actions={actions} onChange={setActions} />
            {fieldErrors.actions ? (
              <p className="text-xs text-destructive">{fieldErrors.actions}</p>
            ) : null}
          </div>

          {rule ? (
            <div className="flex items-center gap-2">
              <input
                id="rule-enabled"
                type="checkbox"
                className="h-4 w-4"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              <Label htmlFor="rule-enabled">{t("enabledOnSave")}</Label>
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => setDryRunOpen(true)}
            disabled={condition === null || actions.length === 0}
            data-testid="rule-dry-run"
          >
            {t("dryRun.open")}
          </Button>
          <Button variant="outline" onClick={onClose}>{t("cancel")}</Button>
          <Button
            onClick={() => void save()}
            disabled={busy || !name.trim() || actions.length === 0 || condition === null}
            data-testid="rule-save"
          >
            {busy ? t("saving") : t("save")}
          </Button>
        </DialogFooter>
        {dryRunOpen ? (
          <RuleDryRunDialog
            teamId={teamId}
            draft={{ trigger_type: trigger, condition, actions }}
            onClose={() => setDryRunOpen(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
