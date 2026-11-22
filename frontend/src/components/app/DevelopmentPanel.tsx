/**
 * Task Development panel (Phase 8C, Workstream 3): the task's linked
 * development artifacts — PRs, workflow runs, releases — with external
 * navigation. Data comes from the backend development-links API; the UI
 * never fabricates entries for unsupported artifact kinds.
 */

import { useQuery } from "@tanstack/react-query";
import { ExternalLink, GitBranch, GitPullRequest, Rocket, Workflow } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ApiError } from "@/api/client";
import { integrationsApi } from "@/api/integrations";
import { Skeleton } from "@/components/ui/badge";

function ArtifactIcon({ kind }: { kind: string }) {
  if (kind === "pull_request") return <GitPullRequest className="h-4 w-4" aria-hidden />;
  if (kind === "workflow_run") return <Workflow className="h-4 w-4" aria-hidden />;
  return <Rocket className="h-4 w-4" aria-hidden />;
}

/** Bounded sha display: first 7 chars + ellipsis when longer. */
function shortSha(sha: string | null | undefined): string | null {
  if (!sha) return null;
  return sha.length > 7 ? `${sha.slice(0, 7)}…` : sha;
}

export function DevelopmentPanel({ taskId }: { taskId: string }) {
  const { t } = useTranslation("integrations");
  const query = useQuery({
    queryKey: ["development-links", taskId],
    queryFn: () => integrationsApi.developmentLinks(taskId),
    retry: (count, error) => error instanceof ApiError && error.status >= 500 && count < 2,
    enabled: Boolean(taskId),
  });

  if (query.isLoading) {
    return (
      <div className="space-y-2" data-testid="development-loading">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-3/4" />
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
  const links = query.data?.items ?? [];
  if (links.length === 0) {
    return (
      <div className="text-sm text-muted-foreground" data-testid="development-empty">
        {t("development.empty")}
      </div>
    );
  }

  return (
    <ul className="space-y-2" data-testid="development-links">
      {links.map((link) => {
        const a = link.artifact ?? {};
        const url = a.html_url ?? null;
        const sha = shortSha(a.head_sha);
        return (
          <li key={link.id} className="flex items-center gap-2 text-sm" data-testid={`dev-link-${link.artifact_type}`}>
            <ArtifactIcon kind={link.artifact_type} />
            <span className="font-medium">
              {link.artifact_type === "pull_request" && (
                <>
                  {t("development.pr")} #{a.number}
                  {a.title ? ` — ${a.title}` : ""}
                  {a.is_merged ? ` · ${t("development.merged")}` : ""}
                </>
              )}
              {link.artifact_type === "workflow_run" && (
                <>
                  {a.workflow_name ?? t("development.workflow")}
                  {a.conclusion ? ` · ${t(`development.conclusion.${a.conclusion}`, a.conclusion)}` : ""}
                </>
              )}
              {link.artifact_type === "release" && (
                <>
                  {t("development.release")} {a.tag_name ?? ""}
                  {a.is_prerelease ? ` · ${t("development.prerelease")}` : ""}
                </>
              )}
            </span>
            <span className="text-muted-foreground">{a.repository}</span>
            {sha && <code className="font-mono text-xs text-muted-foreground">{sha}</code>}
            {url && (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
              >
                <ExternalLink className="h-3 w-3" aria-hidden />
                {t("development.openExternal")}
              </a>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Route icon helper kept for the sidebar/task-tab entry points. */
export function developmentIcon() {
  return <GitBranch className="h-4 w-4" aria-hidden />;
}
