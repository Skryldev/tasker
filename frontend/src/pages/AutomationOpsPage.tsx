/**
 * Automation operations dashboard (Increment 18): team-scoped operational
 * visibility over executions, intents, and the dead-letter queue. Every
 * metric originates from the backend overview endpoint — the browser only
 * formats and derives display ratios. Reads are Manager+ (backend
 * enforced); dead-letter replay is Owner/Admin with confirmation and audit.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Activity, Inbox, Layers, Zap } from "lucide-react";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ApiError } from "@/api/client";
import { useIsAdmin, useWorkspace } from "@/lib/workspace";
import {
  automationOpsApi,
  type AutomationExecution,
  type AutomationExecutionDetail,
  type AutomationIntent,
} from "@/api/automationOps";

const PAGE_SIZE = 25;

type Tab = "overview" | "executions" | "intents";

const INTENT_STATUSES = [
  "pending",
  "processing",
  "delivered",
  "retryable_failed",
  "dead_letter",
] as const;

const EXECUTION_STATUSES = ["planned", "completed", "failed"] as const;
const ORIGINS = ["user", "automation", "integration"] as const;
const RESULTS = ["matched", "not_matched"] as const;

function intentTone(status: string): string {
  switch (status) {
    case "delivered":
      return "text-emerald-600";
    case "dead_letter":
      return "text-red-600";
    case "retryable_failed":
      return "text-amber-600";
    case "processing":
      return "text-blue-600";
    default:
      return "";
  }
}

export default function AutomationOpsPage({ teamId: teamIdProp }: { teamId?: string }) {
  const { t } = useTranslation("automations");
  const { teamId: workspaceTeamId } = useWorkspace();
  const teamId = teamIdProp ?? workspaceTeamId ?? "";
  const isAdmin = useIsAdmin();

  const [tab, setTab] = useState<Tab>("overview");
  const [error, setError] = useState<string | null>(null);
  const [restricted, setRestricted] = useState(false);

  if (!teamId) {
    return <Restricted message={t("noTeam")} />;
  }
  if (restricted) {
    return <Restricted message={t("opsRestricted")} backToAutomations />;
  }

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 p-4" data-testid="automation-ops-page">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="flex items-center gap-2 text-lg font-semibold">
          <Activity className="h-5 w-5" /> {t("dashboard.title")}
        </h1>
        <p className="text-sm text-muted-foreground">{t("dashboard.subtitle")}</p>
        <div className="ms-auto flex items-center gap-1.5">
          {(
            [
              ["overview", t("dashboard.tabOverview"), <Layers className="h-4 w-4" key="o" />],
              ["executions", t("dashboard.tabExecutions"), <Zap className="h-4 w-4" key="e" />],
              ["intents", t("dashboard.tabIntents"), <Inbox className="h-4 w-4" key="i" />],
            ] as const
          ).map(([key, label, icon]) => (
            <Button
              key={key}
              size="sm"
              variant={tab === key ? "default" : "outline"}
              onClick={() => setTab(key)}
              data-testid={`ops-tab-${key}`}
            >
              {icon} {label}
            </Button>
          ))}
        </div>
      </div>

      {error ? (
        <p role="alert" className="rounded-sg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {tab === "overview" ? (
        <OpsOverview teamId={teamId} onError={setError} onRestricted={() => setRestricted(true)} />
      ) : tab === "executions" ? (
        <ExecutionsExplorer teamId={teamId} isAdmin={isAdmin} onError={setError} onRestricted={() => setRestricted(true)} />
      ) : (
        <IntentsInspector teamId={teamId} isAdmin={isAdmin} onError={setError} onRestricted={() => setRestricted(true)} />
      )}
    </div>
  );
}

function Restricted({ message, backToAutomations }: { message: string; backToAutomations?: boolean }) {
  const { t } = useTranslation("automations");
  return (
    <div className="mx-auto w-full max-w-6xl space-y-2 p-4" data-testid="automation-ops-restricted">
      <p className="text-sm text-muted-foreground">{message}</p>
      {backToAutomations ? (
        <p className="text-sm">
          <Link className="text-primary underline" to="..">
            {t("dashboard.backToRules")}
          </Link>
        </p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

function StatCard({
  label,
  value,
  tone,
  hint,
  testId,
}: {
  label: string;
  value: ReactNode;
  tone?: string;
  hint?: string;
  testId?: string;
}) {
  return (
    <div className="rounded-sg border border-border/70 p-3" data-testid={testId}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`mt-1 text-xl font-semibold ${tone ?? ""}`}>{value}</p>
      {hint ? <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function OpsOverview({
  teamId,
  onError,
  onRestricted,
}: {
  teamId: string;
  onError: (message: string) => void;
  onRestricted: () => void;
}) {
  const { t } = useTranslation("automations");
  const [windowHours, setWindowHours] = useState(168);
  const [data, setData] = useState<import("@/api/automationOps").AutomationOverview | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await automationOpsApi.overview(teamId, windowHours));
      onError("");
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 403 || err.status === 404) onRestricted();
        else onError(err.message);
      } else {
        onError(String(err));
      }
    } finally {
      setLoading(false);
    }
  }, [teamId, windowHours, onError, onRestricted]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !data) {
    return <p className="text-sm text-muted-foreground">{t("loading")}</p>;
  }
  if (!data) return null;

  const exec = data.executions;
  const completed = exec.completed ?? 0;
  const failed = exec.failed ?? 0;
  const settled = completed + failed;
  const successRate =
    settled > 0 ? Math.round((completed / settled) * 100) : null;
  const maxSeries = Math.max(1, ...(data.series ?? []).map((s) => s.total ?? 0));

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <p className="text-xs text-muted-foreground">{t("dashboard.windowLabel")}</p>
        <Select
          value={String(windowHours)}
          onValueChange={(v) => setWindowHours(Number(v))}
        >
          <SelectTrigger className="h-8 w-40" aria-label={t("dashboard.windowLabel")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="24">{t("dashboard.window24")}</SelectItem>
            <SelectItem value="168">{t("dashboard.window168")}</SelectItem>
            <SelectItem value="720">{t("dashboard.window720")}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label={t("dashboard.rulesActive")}
          value={data.rules.active ?? 0}
          hint={t("dashboard.rulesDisabled", { count: data.rules.disabled ?? 0 })}
          testId="stat-rules"
        />
        <StatCard
          label={t("dashboard.executionsTotal")}
          value={exec.total ?? 0}
          hint={t("dashboard.executionsMatched", { count: exec.matched ?? 0 })}
          testId="stat-executions"
        />
        <StatCard
          label={t("dashboard.successRate")}
          value={successRate === null ? t("dashboard.noData") : `${successRate}%`}
          hint={t("dashboard.windowStats", {
            total: data.window.total ?? 0,
            failed: data.window.failed ?? 0,
          })}
          testId="stat-success-rate"
        />
        <StatCard
          label={t("schedule.dashboardActive")}
          value={data.scheduler?.active ?? 0}
          hint={t("schedule.dashboardDue", { count: data.scheduler?.due_now ?? 0 })}
          testId="stat-schedules"
        />
        <StatCard
          label={t("dashboard.dlqCount")}
          value={data.intents.dead_letter ?? 0}
          tone={
            (data.intents.dead_letter ?? 0) > 0 ? "text-red-600" : undefined
          }
          hint={t("dashboard.pendingIntents", {
            count: (data.intents.pending ?? 0) + (data.intents.retryable_failed ?? 0),
          })}
          testId="stat-dlq"
        />
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-sg border border-border/70 p-3" data-testid="ops-series">
          <p className="text-sm font-medium">{t("dashboard.seriesTitle")}</p>
          {(data.series ?? []).length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">{t("dashboard.emptySeries")}</p>
          ) : (
            <div className="mt-2 flex h-24 items-end gap-1">
              {(data.series ?? []).map((s) => (
                <div
                  key={s.date}
                  className="group relative flex h-full flex-1 flex-col justify-end"
                  title={`${s.date}: ${s.total ?? 0}`}
                >
                  <div
                    className="rounded-t bg-primary/80"
                    style={{ height: `${Math.max(4, ((s.total ?? 0) / maxSeries) * 100)}%` }}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="space-y-3">
          <div className="rounded-sg border border-border/70 p-3" data-testid="ops-triggers">
            <p className="text-sm font-medium">{t("dashboard.triggerDistribution")}</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {Object.entries(data.triggers ?? {}).length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("dashboard.noData")}</p>
              ) : (
                Object.entries(data.triggers ?? {}).map(([trigger, count]) => (
                  <Badge key={trigger} variant="muted" className="text-xs">
                    {t(`triggers.${trigger}`)}: {count}
                  </Badge>
                ))
              )}
            </div>
          </div>
          <div className="rounded-sg border border-border/70 p-3" data-testid="ops-intents">
            <p className="text-sm font-medium">{t("dashboard.intentHealth")}</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {INTENT_STATUSES.map((status) => (
                <span key={status} className={`text-xs ${intentTone(status)}`}>
                  {t(`intentStatus.${status}`)}: {data.intents[status] ?? 0}
                </span>
              ))}
            </div>
            {data.scheduler?.next_fire_at ? (
              <p className="text-xs text-muted-foreground">
                {t("schedule.dashboardNext", {
                  time: new Date(data.scheduler.next_fire_at).toLocaleString(),
                })}
              </p>
            ) : null}
            <p className="mt-1.5 text-xs text-muted-foreground">
              {data.oldest_pending_intent_age_ms === null ||
              data.oldest_pending_intent_age_ms === undefined
                ? t("dashboard.queueClean")
                : t("dashboard.oldestPending", {
                    minutes: Math.round(data.oldest_pending_intent_age_ms / 60000),
                  })}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Execution explorer
// ---------------------------------------------------------------------------

function SelectFilter({
  label,
  value,
  onChange,
  options,
  allLabel,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  options: { value: string; label: string }[];
  allLabel: string;
}) {
  const sentinel = "__all__";
  return (
    <Select
      value={value === "" ? sentinel : value}
      onValueChange={(v) => onChange(v === sentinel ? "" : v)}
    >
      <SelectTrigger className="h-8 w-40" aria-label={label}>
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={sentinel}>{allLabel}</SelectItem>
        {options.map((opt) => (
          <SelectItem key={opt.value} value={opt.value}>
            {opt.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function ExecutionsExplorer({
  teamId,
  isAdmin,
  onError,
  onRestricted,
}: {
  teamId: string;
  isAdmin: boolean;
  onError: (message: string) => void;
  onRestricted: () => void;
}) {
  const { t } = useTranslation("automations");
  const [items, setItems] = useState<AutomationExecution[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState("");
  const [result, setResult] = useState("");
  const [origin, setOrigin] = useState("");
  const [selected, setSelected] = useState<AutomationExecutionDetail | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await automationOpsApi.executions(teamId, {
        page,
        page_size: PAGE_SIZE,
        status: status || undefined,
        condition_result: result || undefined,
        origin: origin || undefined,
      });
      setItems(resp.items);
      setTotal(resp.total);
      onError("");
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        onRestricted();
      } else {
        onError(err instanceof ApiError ? err.message : String(err));
      }
    } finally {
      setLoading(false);
    }
  }, [teamId, page, status, result, origin, onError, onRestricted]);

  useEffect(() => {
    void load();
  }, [load]);

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <SelectFilter
          label={t("dashboard.filterStatus")}
          value={status}
          onChange={(v) => {
            setPage(1);
            setStatus(v);
          }}
          options={EXECUTION_STATUSES.map((s) => ({ value: s, label: t(`execStatus.${s}`) }))}
          allLabel={t("dashboard.filterAll")}
        />
        <SelectFilter
          label={t("dashboard.filterResult")}
          value={result}
          onChange={(v) => {
            setPage(1);
            setResult(v);
          }}
          options={RESULTS.map((s) => ({ value: s, label: t(`history.${s}`) }))}
          allLabel={t("dashboard.filterAll")}
        />
        <SelectFilter
          label={t("dashboard.filterOrigin")}
          value={origin}
          onChange={(v) => {
            setPage(1);
            setOrigin(v);
          }}
          options={ORIGINS.map((s) => ({ value: s, label: t(`history.origin.${s}`) }))}
          allLabel={t("dashboard.filterAll")}
        />
        <span className="ms-auto text-xs text-muted-foreground">
          {t("count", { count: total })}
        </span>
      </div>

      {loading ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : items.length === 0 ? (
        <p className="rounded-sg border border-border/70 p-6 text-center text-sm text-muted-foreground" data-testid="executions-empty">
          {t("dashboard.noExecutions")}
        </p>
      ) : (
        <table className="w-full text-sm" data-testid="executions-table">
          <thead>
            <tr className="text-xs text-muted-foreground">
              <th className="p-1.5 text-start">{t("history.time")}</th>
              <th className="p-1.5 text-start">{t("dashboard.rule")}</th>
              <th className="p-1.5 text-start">{t("history.event")}</th>
              <th className="p-1.5 text-start">{t("history.result")}</th>
              <th className="p-1.5 text-start">{t("history.status")}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((exec) => (
              <tr
                key={exec.id}
                className="cursor-pointer border-t border-border/60 hover:bg-muted/50"
                data-testid={`exec-row-${exec.id}`}
                onClick={() =>
                  automationOpsApi
                    .execution(teamId, exec.id)
                    .then(setSelected)
                    .catch((err) =>
                      onError(err instanceof ApiError ? err.message : String(err)),
                    )
                }
              >
                <td className="p-1.5 text-xs text-muted-foreground">
                  {new Date(exec.created_at).toLocaleString()}
                </td>
                <td className="p-1.5">{exec.rule_name}</td>
                <td className="p-1.5 text-xs">
                  {t(`triggers.${exec.event_type}`)}
                  <span className="ms-1 text-muted-foreground">
                    ({t(`history.origin.${exec.event_origin}`)})
                  </span>
                </td>
                <td className="p-1.5 text-xs">{t(`history.${exec.condition_result}`)}</td>
                <td
                  className={`p-1.5 text-xs ${
                    exec.status === "failed"
                      ? "text-red-600"
                      : exec.status === "completed"
                        ? "text-emerald-600"
                        : ""
                  }`}
                >
                  {t(`execStatus.${exec.status}`)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {pages > 1 ? (
        <div className="flex items-center gap-2 text-xs">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            {t("history.prev")}
          </Button>
          <span className="text-muted-foreground">{t("history.pageOf", { page, pages })}</span>
          <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            {t("history.next")}
          </Button>
        </div>
      ) : null}

      {selected ? (
        <ExecutionDetailDialog
          detail={selected}
          isAdmin={isAdmin}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </div>
  );
}

function ExecutionDetailDialog({
  detail,
  isAdmin,
  onClose,
}: {
  detail: AutomationExecutionDetail;
  isAdmin: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation("automations");
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-2xl overflow-y-auto" data-testid="execution-detail">
        <DialogHeader>
          <DialogTitle>{detail.rule_name}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground">
            <span>{t("dashboard.execVersion", { version: detail.rule_version })}</span>
            <span>{t(`triggers.${detail.trigger_type}`)}</span>
            <span>{t(`history.origin.${detail.event_origin}`)}</span>
            <span>
              {detail.duration_ms === null || detail.duration_ms === undefined
                ? t("dashboard.stillRunning")
                : t("dashboard.duration", { ms: detail.duration_ms })}
            </span>
          </div>
          {detail.error_detail ? (
            <p className="rounded-sg border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
              {detail.error_detail}
            </p>
          ) : null}

          <section>
            <p className="text-sm font-medium">{t("dashboard.timeline")}</p>
            <ol className="mt-1.5 space-y-1.5" data-testid="execution-timeline">
              {(detail.timeline ?? []).map((entry, i) => (
                <li key={i} className="flex items-center gap-2 text-xs">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted text-2xs">
                    {i + 1}
                  </span>
                  <span className="font-medium">{t(`dashboard.timelineKinds.${entry.kind}`)}</span>
                  {entry.event_type ? (
                    <span className="text-muted-foreground">{t(`triggers.${entry.event_type}`)}</span>
                  ) : null}
                  {entry.status ? (
                    <span className={`text-muted-foreground ${intentTone(entry.status)}`}>
                      {t(`intentStatus.${entry.status}`)}
                    </span>
                  ) : null}
                  <span className="ms-auto text-muted-foreground">
                    {new Date(entry.at ?? 0).toLocaleTimeString()}
                  </span>
                </li>
              ))}
            </ol>
          </section>

          <section>
            <p className="text-sm font-medium">{t("dashboard.actionsLedger")}</p>
            <ul className="mt-1.5 space-y-1">
              {(detail.actions ?? []).map((action, i) => (
                <li key={i} className="flex items-center gap-2 text-xs">
                  <span>{t(`actionTypes.${action.action_type}`)}</span>
                  <span className="text-muted-foreground">
                    {t(`dashboard.outcome.${action.outcome ?? ""}`)}
                  </span>
                  <span className={`ms-auto ${intentTone(action.outbox_status ?? "")}`}>
                    {t(`intentStatus.${action.outbox_status ?? ""}`)}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <p className="text-sm font-medium">{t("dashboard.intents")}</p>
            <ul className="mt-1.5 space-y-1.5">
              {(detail.intents ?? []).map((intent: AutomationIntent) => (
                <li key={intent.id} className="rounded-sg border border-border/70 p-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span>{t(`actionTypes.${intent.action_type}`)}</span>
                    <span className={`font-medium ${intentTone(intent.status)}`}>
                      {t(`intentStatus.${intent.status}`)}
                    </span>
                    <span className="ms-auto text-muted-foreground">
                      {t("dashboard.attempts", { count: intent.attempts })}
                    </span>
                  </div>
                  {intent.last_error_detail ? (
                    <p className="mt-1 text-xs text-muted-foreground">{intent.last_error_detail}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
          {!isAdmin ? (
            <p className="text-xs text-muted-foreground">{t("dashboard.replayAdminOnly")}</p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t("done")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Intent inspector / DLQ
// ---------------------------------------------------------------------------

function IntentsInspector({
  teamId,
  isAdmin,
  onError,
  onRestricted,
}: {
  teamId: string;
  isAdmin: boolean;
  onError: (message: string) => void;
  onRestricted: () => void;
}) {
  const { t } = useTranslation("automations");
  const [items, setItems] = useState<AutomationIntent[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState("");
  const [dlqOnly, setDlqOnly] = useState(false);
  const [replayTarget, setReplayTarget] = useState<AutomationIntent | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await automationOpsApi.intents(teamId, {
        page,
        page_size: PAGE_SIZE,
        status: dlqOnly ? undefined : status || undefined,
        dlq: dlqOnly || undefined,
      });
      setItems(resp.items);
      setTotal(resp.total);
      onError("");
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        onRestricted();
      } else {
        onError(err instanceof ApiError ? err.message : String(err));
      }
    } finally {
      setLoading(false);
    }
  }, [teamId, page, status, dlqOnly, onError, onRestricted]);

  useEffect(() => {
    void load();
  }, [load]);

  const replay = async () => {
    if (!replayTarget) return;
    try {
      await automationOpsApi.replayIntent(teamId, replayTarget.id);
      setReplayTarget(null);
      await load();
    } catch (err) {
      setReplayTarget(null);
      onError(err instanceof ApiError ? err.message : String(err));
    }
  };

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <SelectFilter
          label={t("dashboard.filterStatus")}
          value={dlqOnly ? "" : status}
          onChange={(v) => {
            setPage(1);
            setDlqOnly(false);
            setStatus(v);
          }}
          options={INTENT_STATUSES.map((s) => ({ value: s, label: t(`intentStatus.${s}`) }))}
          allLabel={t("dashboard.filterAll")}
        />
        <label className="flex items-center gap-1.5 text-xs">
          <input
            type="checkbox"
            className="h-3.5 w-3.5"
            checked={dlqOnly}
            onChange={(e) => {
              setPage(1);
              setDlqOnly(e.target.checked);
            }}
            data-testid="dlq-toggle"
          />
          {t("dashboard.dlqOnly")}
        </label>
        <span className="ms-auto text-xs text-muted-foreground">{t("count", { count: total })}</span>
      </div>

      {loading ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : items.length === 0 ? (
        <p className="rounded-sg border border-border/70 p-6 text-center text-sm text-muted-foreground" data-testid="intents-empty">
          {dlqOnly ? t("dashboard.dlqEmpty") : t("dashboard.noIntents")}
        </p>
      ) : (
        <table className="w-full text-sm" data-testid="intents-table">
          <thead>
            <tr className="text-xs text-muted-foreground">
              <th className="p-1.5 text-start">{t("dashboard.rule")}</th>
              <th className="p-1.5 text-start">{t("dashboard.action")}</th>
              <th className="p-1.5 text-start">{t("history.status")}</th>
              <th className="p-1.5 text-start">{t("dashboard.attemptsShort")}</th>
              <th className="p-1.5 text-start">{t("dashboard.lastError")}</th>
              <th className="p-1.5" />
            </tr>
          </thead>
          <tbody>
            {items.map((intent) => (
              <tr key={intent.id} className="border-t border-border/60" data-testid={`intent-row-${intent.id}`}>
                <td className="p-1.5">{intent.rule_name}</td>
                <td className="p-1.5 text-xs">{t(`actionTypes.${intent.action_type}`)}</td>
                <td className={`p-1.5 text-xs font-medium ${intentTone(intent.status)}`}>
                  {t(`intentStatus.${intent.status}`)}
                </td>
                <td className="p-1.5 text-xs">{intent.attempts}</td>
                <td className="max-w-48 truncate p-1.5 text-xs text-muted-foreground" title={intent.last_error_detail ?? ""}>
                  {intent.last_error_detail ?? "—"}
                </td>
                <td className="p-1.5 text-end">
                  {isAdmin && intent.status === "dead_letter" ? (
                    <Button size="sm" variant="outline" onClick={() => setReplayTarget(intent)}>
                      {t("dashboard.replay")}
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {pages > 1 ? (
        <div className="flex items-center gap-2 text-xs">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            {t("history.prev")}
          </Button>
          <span className="text-muted-foreground">{t("history.pageOf", { page, pages })}</span>
          <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            {t("history.next")}
          </Button>
        </div>
      ) : null}

      <ConfirmDialog
        open={replayTarget !== null}
        onOpenChange={(open) => !open && setReplayTarget(null)}
        title={t("dashboard.replayTitle")}
        description={t("dashboard.replayConfirm", {
          attempts: replayTarget?.attempts ?? 0,
        })}
        confirmLabel={t("dashboard.replay")}
        onConfirm={() => void replay()}
      />
    </div>
  );
}
