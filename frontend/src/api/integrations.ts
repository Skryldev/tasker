/**
 * Integration API surface (Phase 8B/8C). Each method maps to one OpenAPI
 * operation under `/teams/{teamId}/integrations` and
 * `/tasks/{taskId}/development-links`; shapes follow the generated schema
 * (`src/api/schema.d.ts`).
 *
 * Secrets handling: the webhook secret is disclosed exactly once by the
 * backend (create / rotate / re-provision). This module never caches or
 * persists it — callers must clear any transient state after disclosure.
 */

import { request } from "./client";

export interface Integration {
  id: string;
  team_id: string;
  provider: "github" | "gitlab";
  name: string;
  description: string | null;
  enabled: boolean;
  created_by: string;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
  webhook_url_path: string;
  credential: {
    credential_version: number;
    revoked_at: number | null;
    active: boolean;
  } | null;
  webhook_secret?: string;
}

export interface IntegrationPage {
  items: Integration[];
  page: number;
  page_size: number;
  total: number;
}

export interface IntegrationRepository {
  id: string;
  integration_id: string;
  external_repo_id: string;
  full_name: string;
  created_at: number;
  owner?: string | null;
  default_branch?: string | null;
  visibility?: string | null;
  is_archived?: number;
  sync_status?: string | null;
  last_sync_error?: string | null;
}

export interface Delivery {
  id: string;
  delivery_id: string;
  event_type: string;
  status: "pending" | "processing" | "processed" | "retryable_failed" | "dead_letter" | "unsupported";
  attempts: number;
  next_attempt_at: number;
  created_at: number;
  updated_at: number;
  completed_at: number | null;
  last_error_category: string | null;
  last_error_detail: string | null;
  claim_token: string | null;
  worker_id: string | null;
}

export interface DeliveryPage {
  items: Delivery[];
  page: number;
  page_size: number;
  total: number;
}

export interface SyncSummary {
  pages: number;
  fetched: number;
  registered: number;
  updated: number;
  marked_stale: number;
  partial_error: string | null;
}

export interface DevelopmentLink {
  id: string;
  artifact_type: "pull_request" | "workflow_run" | "release";
  artifact_row_id: string;
  integration_id: string;
  linked_by: string | null;
  created_at: number;
  artifact: {
    number?: number;
    title?: string | null;
    state?: string;
    is_merged?: boolean;
    head_sha?: string | null;
    html_url?: string | null;
    repository?: string;
    external_run_id?: string;
    run_attempt?: number;
    workflow_name?: string | null;
    branch?: string | null;
    status?: string;
    conclusion?: string | null;
    tag_name?: string | null;
    name?: string | null;
    is_prerelease?: boolean;
  };
}

export const integrationsApi = {
  list(teamId: string, page = 1, pageSize = 25): Promise<IntegrationPage> {
    return request("get", `/teams/${teamId}/integrations`, {
      query: { page, page_size: pageSize },
    }) as Promise<IntegrationPage>;
  },
  get(teamId: string, integrationId: string): Promise<Integration> {
    return request(
      "get",
      `/teams/${teamId}/integrations/${integrationId}`,
      {},
    ) as Promise<Integration>;
  },
  create(
    teamId: string,
    body: { name: string; provider: string; description?: string },
  ): Promise<Integration> {
    return request("post", `/teams/${teamId}/integrations`, {
      body,
    }) as Promise<Integration>;
  },
  update(
    teamId: string,
    integrationId: string,
    body: { name?: string; description?: string },
  ): Promise<Integration> {
    return request(
      "patch",
      `/teams/${teamId}/integrations/${integrationId}`,
      { body },
    ) as Promise<Integration>;
  },
  archive(teamId: string, integrationId: string): Promise<Integration> {
    return request(
      "delete",
      `/teams/${teamId}/integrations/${integrationId}`,
      {},
    ) as Promise<Integration>;
  },
  enable(teamId: string, integrationId: string): Promise<Integration> {
    return request(
      "post",
      `/teams/${teamId}/integrations/${integrationId}/enable`,
      {},
    ) as Promise<Integration>;
  },
  disable(teamId: string, integrationId: string): Promise<Integration> {
    return request(
      "post",
      `/teams/${teamId}/integrations/${integrationId}/disable`,
      {},
    ) as Promise<Integration>;
  },
  rotateSecret(
    teamId: string,
    integrationId: string,
    expectedVersion: number,
  ): Promise<Integration> {
    return request(
      "post",
      `/teams/${teamId}/integrations/${integrationId}/secret/rotate`,
      { body: { expected_version: expectedVersion } },
    ) as Promise<Integration>;
  },
  revokeSecret(teamId: string, integrationId: string): Promise<Integration> {
    return request(
      "post",
      `/teams/${teamId}/integrations/${integrationId}/secret/revoke`,
      {},
    ) as Promise<Integration>;
  },
  reProvisionSecret(teamId: string, integrationId: string): Promise<Integration> {
    return request(
      "post",
      `/teams/${teamId}/integrations/${integrationId}/secret`,
      {},
    ) as Promise<Integration>;
  },
  configureApp(
    teamId: string,
    integrationId: string,
    body: { app_id: string; installation_id: string; private_key_pem: string },
  ): Promise<{ status: string }> {
    return request(
      "post",
      `/teams/${teamId}/integrations/${integrationId}/app`,
      { body },
    ) as Promise<{ status: string }>;
  },
  sync(teamId: string, integrationId: string): Promise<SyncSummary> {
    return request(
      "post",
      `/teams/${teamId}/integrations/${integrationId}/sync`,
      {},
    ) as Promise<SyncSummary>;
  },
  repositories(
    teamId: string,
    integrationId: string,
    page = 1,
    pageSize = 50,
  ): Promise<{ items: IntegrationRepository[]; total: number }> {
    return request(
      "get",
      `/teams/${teamId}/integrations/${integrationId}/repositories`,
      { query: { page, page_size: pageSize } },
    ) as Promise<{ items: IntegrationRepository[]; total: number }>;
  },
  deliveries(
    teamId: string,
    integrationId: string,
    query: { page?: number; page_size?: number; status?: string },
  ): Promise<DeliveryPage> {
    return request(
      "get",
      `/teams/${teamId}/integrations/${integrationId}/deliveries`,
      { query },
    ) as Promise<DeliveryPage>;
  },
  replay(
    teamId: string,
    integrationId: string,
    deliveryRowId: string,
    reason?: string,
  ): Promise<{ status: string }> {
    return request(
      "post",
      `/teams/${teamId}/integrations/${integrationId}/deliveries/${deliveryRowId}/replay`,
      { body: reason ? { reason } : {} },
    ) as Promise<{ status: string }>;
  },
  developmentLinks(taskId: string): Promise<{ items: DevelopmentLink[] }> {
    return request("get", `/tasks/${taskId}/development-links`, {}) as Promise<{
      items: DevelopmentLink[];
    }>;
  },
  createDevelopmentLink(
    taskId: string,
    body: { integration_id: string; artifact_type: string; artifact_row_id: string },
  ): Promise<{ id: string; created: boolean }> {
    return request("post", `/tasks/${taskId}/development-links`, {
      body,
    }) as Promise<{ id: string; created: boolean }>;
  },
  removeDevelopmentLink(taskId: string, linkId: string): Promise<void> {
    return request(
      "delete",
      `/tasks/${taskId}/development-links/${linkId}`,
      {},
    ) as Promise<void>;
  },
};
