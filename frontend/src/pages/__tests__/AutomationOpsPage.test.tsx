/**
 * AutomationOpsPage component tests (Increment 18): overview metrics
 * rendering from authoritative backend data, execution explorer filtering,
 * the persisted-facts timeline dialog, DLQ replay gating + confirmation,
 * and permission-based rendering. The API layer is mocked; authorization
 * logic lives in the backend.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { useIsAdmin } = vi.hoisted(() => ({
  useIsAdmin: vi.fn(() => true),
}));
const mockedOpsApi = vi.hoisted(() => ({
  overview: vi.fn(),
  executions: vi.fn(),
  execution: vi.fn(),
  intents: vi.fn(),
  replayIntent: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: { instance_role: "owner", id: "u-1" } }),
}));
vi.mock("@/lib/workspace", () => ({
  useWorkspace: () => ({ teamId: "team-1" }),
  useIsAdmin: () => useIsAdmin(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/api/automationOps", () => ({
  automationOpsApi: mockedOpsApi,
}));

import AutomationOpsPage from "@/pages/AutomationOpsPage";

const overview = {
  window_hours: 168,
  rules: { active: 2, disabled: 1 },
  executions: {
    total: 12,
    matched: 9,
    not_matched: 3,
    completed: 10,
    failed: 2,
    planned: 0,
  },
  window: { total: 5, completed: 4, failed: 1 },
  intents: {
    pending: 2,
    processing: 0,
    delivered: 8,
    retryable_failed: 1,
    dead_letter: 1,
  },
  oldest_pending_intent_age_ms: 120000,
  actions: { send_notification: 10, add_comment: 2 },
  triggers: { git_push: 7, task_status_changed: 5 },
  series: [{ date: "2026-11-21", total: 5, failed: 1 }],
};

const execution = {
  id: "exec-1",
  rule_id: "rule-1",
  rule_name: "Notify on push",
  rule_version: 2,
  trigger_type: "git_push",
  event_type: "git_push",
  event_origin: "integration",
  occurred_at: 1,
  actor_id: null,
  condition_result: "matched",
  status: "completed",
  error_category: null,
  error_detail: null,
  created_at: 2,
  completed_at: 5,
  duration_ms: 3,
};

const detail = {
  ...execution,
  event_id: "evt-1",
  planned_actions: null,
  actions: [
    {
      action_type: "send_notification",
      outcome: "completed",
      outbox_status: "delivered",
      detail: null,
      recorded_at: 3,
    },
  ],
  intents: [
    {
      id: "intent-1",
      execution_id: "exec-1",
      rule_id: "rule-1",
      rule_name: "Notify on push",
      action_type: "send_notification",
      status: "delivered",
      attempts: 1,
      next_attempt_at: 0,
      worker_id: "w",
      claimed_at: 2,
      lease_expires_at: 3,
      last_error_category: null,
      last_error_detail: null,
      created_at: 2,
      updated_at: 4,
      completed_at: 4,
    },
  ],
  timeline: [
    { at: 1, kind: "event_recorded", event_type: "git_push", origin: "integration" },
    { at: 2, kind: "execution_created" },
    { at: 3, kind: "action_recorded", action_type: "send_notification", outcome: "completed" },
    { at: 4, kind: "intent_settled", intent_id: "intent-1", status: "delivered" },
  ],
};

const intent = {
  id: "intent-dlq",
  execution_id: "exec-2",
  rule_id: "rule-2",
  rule_name: "Comment on push",
  action_type: "add_comment",
  status: "dead_letter",
  attempts: 2,
  next_attempt_at: 0,
  worker_id: null,
  claimed_at: null,
  lease_expires_at: null,
  last_error_category: "permanent",
  last_error_detail: "add_comment requires a task context",
  created_at: 1,
  updated_at: 2,
  completed_at: 2,
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AutomationOpsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useIsAdmin.mockReturnValue(true);
  mockedOpsApi.overview.mockResolvedValue(overview);
  mockedOpsApi.executions.mockResolvedValue({
    items: [execution],
    page: 1,
    page_size: 25,
    total: 1,
  });
  mockedOpsApi.execution.mockResolvedValue(detail);
  mockedOpsApi.intents.mockResolvedValue({
    items: [intent],
    page: 1,
    page_size: 25,
    total: 1,
  });
  mockedOpsApi.replayIntent.mockResolvedValue({
    id: "intent-dlq",
    status: "pending",
    replayed_at: 9,
    prior_attempts: 2,
  });
});

describe("AutomationOpsPage", () => {
  it("renders authoritative overview metrics", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId("stat-executions")).toBeDefined();
    });
    expect(screen.getByTestId("stat-executions").textContent).toContain("12");
    expect(screen.getByTestId("stat-dlq").textContent).toContain("1");
    // Series bars carry the date in the title attribute (bar chart).
    expect(screen.getByTestId("ops-series").querySelector("div[title^=\"2026-11-21\"]")).not.toBeNull();
    expect(screen.getByTestId("ops-triggers").textContent).toContain("7");
    expect(mockedOpsApi.overview).toHaveBeenCalledWith("team-1", 168);
  });

  it("explorer: lists executions, opens the timeline, applies filters", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByTestId("ops-tab-executions"));
    await waitFor(() => {
      expect(screen.getByTestId("executions-table")).toBeDefined();
    });
    await user.click(screen.getByTestId("exec-row-exec-1"));
    const dialog = await screen.findByTestId("execution-detail");
    const timeline = within(dialog).getByTestId("execution-timeline");
    expect(timeline.textContent).toContain("dashboard.timelineKinds.event_recorded");
    expect(timeline.textContent).toContain("dashboard.timelineKinds.intent_settled");
    // Close the dialog first: the modal hides background content from the
    // accessibility tree, so the filters are unreachable while open.
    await user.click(within(dialog).getByRole("button", { name: "done" }));

    mockedOpsApi.executions.mockClear();
    await user.click(screen.getByRole("combobox", { name: "dashboard.filterStatus" }));
    // The Select filter opens a portal; choose "failed" from it.
    const option = await screen.findByRole("option", { name: "execStatus.failed" });
    await user.click(option);
    await waitFor(() => {
      expect(mockedOpsApi.executions).toHaveBeenCalled();
    });
    const query = mockedOpsApi.executions.mock.calls[0]![1] as Record<string, unknown>;
    expect(query.status).toBe("failed");
  });

  it("DLQ: lists dead letters, gates replay to admins, confirms", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByTestId("ops-tab-intents"));
    await waitFor(() => {
      expect(screen.getByTestId("intents-table")).toBeDefined();
    });
    expect(screen.getByTestId("intent-row-intent-dlq").textContent).toContain(
      "add_comment requires a task context",
    );
    await user.click(screen.getByRole("button", { name: "dashboard.replay" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "dashboard.replay" }));
    await waitFor(() => {
      expect(mockedOpsApi.replayIntent).toHaveBeenCalledWith("team-1", "intent-dlq");
    });
  });

  it("hides the replay affordance from non-admins", async () => {
    const user = userEvent.setup();
    useIsAdmin.mockReturnValue(false);
    renderPage();
    await user.click(screen.getByTestId("ops-tab-intents"));
    await waitFor(() => {
      expect(screen.getByTestId("intents-table")).toBeDefined();
    });
    expect(screen.queryByRole("button", { name: "dashboard.replay" })).toBeNull();
  });

  it("surfaces backend errors", async () => {
    mockedOpsApi.overview.mockRejectedValue(Object.assign(new Error("boom"), { status: 500 }));
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeDefined();
    });
  });
});
