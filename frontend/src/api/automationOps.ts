/**
 * Automation operations API surface (Increment 18): team-scoped dashboard
 * aggregations, the execution explorer, intent/DLQ inspection, and guarded
 * dead-letter replay. Shapes come from the generated schema
 * (`src/api/schema.d.ts`) — never hand-maintained.
 */

import type { components } from "./schema";
import { request } from "./client";

export type AutomationOverview = components["schemas"]["AutomationOverview"];
export type AutomationExecution = components["schemas"]["AutomationExecution"];
export type AutomationExecutionPage = components["schemas"]["AutomationExecutionPage"];
export type AutomationExecutionDetail = components["schemas"]["AutomationExecutionDetail"];
export type AutomationIntent = components["schemas"]["AutomationIntent"];
export type AutomationIntentPage = components["schemas"]["AutomationIntentPage"];
export type AutomationIntentReplay = components["schemas"]["AutomationIntentReplay"];

export interface ExecutionFilters {
  rule_id?: string;
  trigger_type?: string;
  status?: string;
  condition_result?: string;
  origin?: string;
  from_ms?: number;
  to_ms?: number;
  sort?: "created_at:asc" | "created_at:desc";
  page?: number;
  page_size?: number;
}

export interface IntentFilters {
  status?: string;
  action_type?: string;
  dlq?: boolean;
  page?: number;
  page_size?: number;
}

export const automationOpsApi = {
  overview: (teamId: string, windowHours?: number) =>
    request("GET", `/teams/${teamId}/automation/overview`, {
      query: { window_hours: windowHours },
    }) as Promise<AutomationOverview>,
  executions: (teamId: string, filters: ExecutionFilters = {}) =>
    request("GET", `/teams/${teamId}/automation/executions`, {
      query: { ...filters },
    }) as Promise<AutomationExecutionPage>,
  execution: (teamId: string, executionId: string) =>
    request("GET", `/teams/${teamId}/automation/executions/${executionId}`) as Promise<AutomationExecutionDetail>,
  intents: (teamId: string, filters: IntentFilters = {}) =>
    request("GET", `/teams/${teamId}/automation/intents`, {
      query: { ...filters },
    }) as Promise<AutomationIntentPage>,
  replayIntent: (teamId: string, intentId: string) =>
    request("POST", `/teams/${teamId}/automation/intents/${intentId}/replay`) as Promise<AutomationIntentReplay>,
};
