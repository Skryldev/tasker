/**
 * Team development analytics panel (Phase 8C, Workstream 4): KPI tiles over
 * the team-scoped analytics endpoint. Metrics are observational — the panel
 * presents counts and rates with documented definitions (see
 * docs/integrations.md); it never implies task-state changes.
 */

import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ApiError } from "@/api/client";
import { useWorkspace } from "@/lib/workspace";

interface Metrics {
  pr_created: number;
  pr_merged: number;
  pr_open: number;
  merge_time_days: { avg: number | null; median: number | null };
  ci: {
    success: number;
    failure: number;
    cancelled: number;
    success_rate: number | null;
  };
  releases_published: number;
  tasks: { with_links: number; with_merged_pr: number };
}

function KpiTile({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  detail?: string;
}) {
  return (
    <div
      className="rounded-lg border p-4"
      data-testid={`kpi-${label.replace(/\s+/g, "-").toLowerCase()}`}
    >
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold" aria-live="polite">
        {value}
      </div>
      {detail && <div className="mt-1 text-xs text-muted-foreground">{detail}</div>}
    </div>
  );
}

function formatDays(days: number | null): string {
  if (days === null) return "—";
  return `${days.toFixed(1)}d`;
}

function formatRate(rate: number | null): string {
  if (rate === null) return "—";
  return `${Math.round(rate * 100)}%`;
}

export function DevelopmentAnalyticsPanel({
  teamId: teamIdProp,
  windowDays = 30,
}: {
  teamId?: string;
  windowDays?: number;
}) {
  const { t } = useTranslation("integrations");
  const { teamId: workspaceTeamId } = useWorkspace();
  const teamId = teamIdProp ?? workspaceTeamId ?? "";

  const query = useQuery({
    queryKey: ["development-analytics", teamId, windowDays],
    queryFn: () => apiGet(teamId, windowDays),
    retry: (count, error) => error instanceof ApiError && error.status >= 500 && count < 2,
    enabled: Boolean(teamId),
  });

  if (!teamId) return null;
  if (query.isLoading) {
    return (
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="analytics-loading">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-24 animate-pulse rounded bg-muted" />
        ))}
      </div>
    );
  }
  if (query.isError) {
    return (
      <div className="text-sm text-red-600" role="alert">
        {query.error instanceof ApiError ? query.error.message : String(query.error)}
      </div>
    );
  }
  const metrics: Metrics = query.data?.metrics ?? {
    pr_created: 0,
    pr_merged: 0,
    pr_open: 0,
    merge_time_days: { avg: null, median: null },
    ci: { success: 0, failure: 0, cancelled: 0, success_rate: null },
    releases_published: 0,
    tasks: { with_links: 0, with_merged_pr: 0 },
  };
  const ratePct = formatRate(metrics.ci.success_rate);

  return (
    <div className="space-y-3" data-testid="development-analytics">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiTile label={t("analytics.prCreated")} value={String(metrics.pr_created)} />
        <KpiTile
          label={t("analytics.prMerged")}
          value={String(metrics.pr_merged)}
          detail={`${t("analytics.mergeTime")}: ${formatDays(metrics.merge_time_days.median)} (${t("analytics.median")})`}
        />
        <KpiTile
          label={t("analytics.ciSuccessRate")}
          value={ratePct}
          detail={`${metrics.ci.success}✓ / ${metrics.ci.failure}✗`}
        />
        <KpiTile label={t("analytics.releasesPublished")} value={String(metrics.releases_published)} />
        <KpiTile label={t("analytics.prOpen")} value={String(metrics.pr_open)} />
        <KpiTile
          label={t("analytics.tasksLinked")}
          value={String(metrics.tasks.with_links)}
          detail={`${t("analytics.withMergedPr")}: ${metrics.tasks.with_merged_pr}`}
        />
      </div>
    </div>
  );
}

async function apiGet(teamId: string, windowDays: number): Promise<{ metrics: Metrics }> {
  // Direct fetch through the generated-client request helper keeps auth +
  // error shapes consistent with the rest of the app.
  const { request } = await import("@/api/client");
  return (await request("get", `/teams/${teamId}/analytics/development`, {
    query: { window_days: windowDays },
  })) as { metrics: Metrics };
}
