/**
 * Rules (automation) API surface. Each method maps to one OpenAPI
 * operation under `/teams/{teamId}/rules` and `/rules/{ruleId}`; shapes
 * follow the generated schema (`src/api/schema.d.ts`).
 *
 * The condition and action payloads are the typed DSL documented in
 * docs/rules-engine.md — the backend re-validates every write, so this
 * module only types what the builder produces. Trigger vocabularies are
 * namespace-locked: task triggers pair with `task.*`/`event.*` condition
 * fields, integration (git) triggers with `integration.*` fields and
 * taskless-compatible actions.
 */

import { request } from "./client";

export type TaskTrigger =
  | "task_status_changed"
  | "task_priority_changed"
  | "task_assigned";

export type IntegrationTrigger =
  | "git_push"
  | "git_pull_request_opened"
  | "git_pull_request_merged"
  | "git_pull_request_closed"
  | "git_branch_created"
  | "git_branch_deleted"
  | "git_release_published";

export type RuleTrigger = TaskTrigger | IntegrationTrigger | "schedule";

export const TASK_TRIGGERS: TaskTrigger[] = [
  "task_status_changed",
  "task_priority_changed",
  "task_assigned",
];

export const INTEGRATION_TRIGGERS: IntegrationTrigger[] = [
  "git_push",
  "git_pull_request_opened",
  "git_pull_request_merged",
  "git_pull_request_closed",
  "git_branch_created",
  "git_branch_deleted",
  "git_release_published",
];

export function triggerNamespace(trigger: RuleTrigger): "task" | "integration" {
  return (TASK_TRIGGERS as string[]).includes(trigger) ? "task" : "integration";
}

/** Compare leaf: strictly typed against the closed field registry. */
export interface RuleCompare {
  field: string;
  op: "EQ" | "NEQ" | "IN" | "NOT_IN";
  value?: string | null;
  values?: string[];
}

/** Nested logical groups (discriminated by their single key, mirroring the
    backend grammar: `not` wraps exactly one condition). */
export interface RuleAllGroup {
  all: RuleCondition[];
}
export interface RuleAnyGroup {
  any: RuleCondition[];
}
export interface RuleNotGroup {
  not: RuleCondition;
}
export type RuleGroup = RuleAllGroup | RuleAnyGroup | RuleNotGroup;

export type RuleCondition = RuleGroup | RuleCompare;

export type RuleAction =
  | { body: string }
  | { recipients: { selectors: string[]; users: string[] } }
  | {
      message: {
        connection_ref: string;
        destination_ref: string;
        format: "plain_text" | "markdown_like";
        body: string;
      };
    };

export interface Rule {
  id: string;
  team_id: string;
  name: string;
  description: string | null;
  trigger_type: RuleTrigger;
  enabled: boolean;
  current_version: number;
  condition: RuleCondition;
  actions: RuleAction[];
  created_by: string;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
}

export interface RulePage {
  items: Rule[];
  page: number;
  page_size: number;
  total: number;
}

export interface RuleVersion {
  version: number;
  trigger_type: RuleTrigger;
  condition: RuleCondition;
  actions: RuleAction[];
  created_by: string;
  created_at: number;
}

export interface RuleExecutionAction {
  action_type: "add_comment" | "send_notification" | "send_message";
  outcome: "completed" | "skipped";
  outbox_status: string;
  detail: string | null;
}

export interface RuleExecution {
  id: string;
  rule_version: number;
  event_id: string;
  event_type: RuleTrigger;
  event_origin: "user" | "automation" | "integration";
  occurred_at?: number;
  actor_id: string | null;
  trigger_type: RuleTrigger;
  condition_result: "matched" | "not_matched";
  status: "planned" | "completed" | "failed";
  planned_actions: string | null;
  error_category: string | null;
  error_detail: string | null;
  created_at: number;
  completed_at: number | null;
  actions: RuleExecutionAction[];
}

export interface RuleHistoryPage {
  items: RuleExecution[];
  page: number;
  page_size: number;
  total: number;
}

export interface RuleUpsert {
  name: string;
  description?: string;
  trigger_type: RuleTrigger;
  condition: RuleCondition;
  actions: RuleAction[];
  enabled?: boolean;
}

export interface RuleUpdate {
  name?: string;
  description?: string | null;
  trigger_type?: RuleTrigger;
  condition?: RuleCondition;
  actions?: RuleAction[];
  enabled?: boolean;
  expected_version: number;
}


export interface DryRunSample {
  fields: Record<string, string | null>;
}

export interface DryRunResult {
  mode: "validate" | "simulate";
  trigger_type: RuleTrigger;
  rule_version: number | null;
  valid: boolean;
  errors: { field: string; message: string }[];
  matched: boolean | null;
  trace: DryRunTrace | null;
  planned_actions: {
    index: number;
    action_type: string;
    valid: boolean;
    detail: string | null;
  }[];
  warnings: string[];
  executed: false;
  simulated_at: number;
}

export interface DryRunTrace {
  kind: "all" | "any" | "not" | "compare";
  result: boolean;
  children?: DryRunTrace[];
  child?: DryRunTrace;
  field?: string;
  op?: string;
  operand?: string | null;
  values?: string[] | null;
  context?: string | null;
}

export interface DryRunDraftRequest {
  trigger_type: RuleTrigger;
  condition: RuleCondition;
  actions: RuleAction[];
  mode?: "validate" | "simulate";
  sample?: DryRunSample;
}

export interface DryRunSavedRequest {
  version?: number;
  mode?: "validate" | "simulate";
  sample?: DryRunSample;
}


export type ScheduleKind = "once" | "daily" | "weekly" | "monthly" | "interval";

export interface ScheduleDefinition {
  kind: ScheduleKind;
  time?: string;
  weekdays?: number[];
  day_of_month?: number;
  at?: string;
  every_minutes?: number;
  start_at?: string;
}

export interface AutomationSchedule {
  id: string;
  rule_id: string;
  team_id: string;
  definition: ScheduleDefinition;
  timezone: string;
  state: "active" | "paused" | "completed" | "cancelled";
  next_due_at: number | null;
  next_due_in_ms: number | null;
  last_fired_at: number | null;
  created_by: string;
  created_at: number;
  updated_at: number;
}

export interface SchedulePutRequest extends ScheduleDefinition {
  timezone: string;
}

export interface ScheduleOccurrence {
  id: string;
  scheduled_at: number;
  state: "fired" | "skipped";
  skip_reason: string | null;
  rule_version: number;
  execution_id: string | null;
  materialized_at: number;
  fired_at: number | null;
}

export const rulesApi = {
  list: (teamId: string, query?: { page?: number; page_size?: number; trigger_type?: string; enabled?: boolean }) =>
    request("GET", `/teams/${teamId}/rules`, { query }) as Promise<RulePage>,
  create: (teamId: string, body: RuleUpsert) =>
    request("POST", `/teams/${teamId}/rules`, { body }) as Promise<Rule>,
  get: (ruleId: string) =>
    request("GET", `/rules/${ruleId}`) as Promise<Rule>,
  update: (ruleId: string, body: RuleUpdate) =>
    request("PATCH", `/rules/${ruleId}`, { body }) as Promise<Rule>,
  enable: (ruleId: string) =>
    request("POST", `/rules/${ruleId}/enable`) as Promise<Rule>,
  disable: (ruleId: string) =>
    request("POST", `/rules/${ruleId}/disable`) as Promise<Rule>,
  archive: (ruleId: string) =>
    request("POST", `/rules/${ruleId}/archive`) as Promise<Rule>,
  versions: (ruleId: string) =>
    request("GET", `/rules/${ruleId}/versions`) as Promise<{ items: RuleVersion[] }>,
  history: (ruleId: string, query?: { page?: number; page_size?: number }) =>
    request("GET", `/rules/${ruleId}/history`, { query }) as Promise<RuleHistoryPage>,
  dryRunDraft: (teamId: string, body: DryRunDraftRequest) =>
    request("POST", `/teams/${teamId}/rules/dry-run`, { body }) as Promise<DryRunResult>,
  dryRunSaved: (ruleId: string, body: DryRunSavedRequest) =>
    request("POST", `/rules/${ruleId}/dry-run`, { body }) as Promise<DryRunResult>,
  getSchedule: (ruleId: string) =>
    request("GET", `/rules/${ruleId}/schedule`) as Promise<AutomationSchedule>,
  putSchedule: (ruleId: string, body: SchedulePutRequest) =>
    request("PUT", `/rules/${ruleId}/schedule`, { body }) as Promise<AutomationSchedule>,
  cancelSchedule: (ruleId: string) =>
    request("DELETE", `/rules/${ruleId}/schedule`) as Promise<AutomationSchedule>,
  pauseSchedule: (ruleId: string) =>
    request("POST", `/rules/${ruleId}/schedule/pause`) as Promise<AutomationSchedule>,
  resumeSchedule: (ruleId: string) =>
    request("POST", `/rules/${ruleId}/schedule/resume`) as Promise<AutomationSchedule>,
  scheduleOccurrences: (ruleId: string, query?: { page?: number; page_size?: number }) =>
    request("GET", `/rules/${ruleId}/schedule/occurrences`, { query }) as Promise<{
      items: ScheduleOccurrence[];
      total: number;
    }>,
};
