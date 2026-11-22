/**
 * AutomationsPage component tests: list rendering, the create flow (typed
 * payload assembly through the condition/action builders), namespace
 * behavior (taskless gates), and lifecycle actions with confirmation.
 * Backend authorization responses are mocked — the UI reflects them without
 * reimplementing rules.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: { instance_role: "owner", id: "u-1" } }),
}));
const { useIsAdmin } = vi.hoisted(() => ({
  useIsAdmin: vi.fn(() => true),
}));
vi.mock("@/lib/workspace", () => ({
  useWorkspace: () => ({ teamId: "team-1" }),
  useIsAdmin: () => useIsAdmin(),
  useCanManageProjects: () => useIsAdmin(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

const mockedRulesApi = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  get: vi.fn(),
  update: vi.fn(),
  enable: vi.fn(),
  disable: vi.fn(),
  archive: vi.fn(),
  versions: vi.fn(),
  history: vi.fn(),
  dryRunDraft: vi.fn(),
  dryRunSaved: vi.fn(),
  getSchedule: vi.fn(),
  putSchedule: vi.fn(),
  cancelSchedule: vi.fn(),
  pauseSchedule: vi.fn(),
  resumeSchedule: vi.fn(),
  scheduleOccurrences: vi.fn(),
}));
vi.mock("@/api/rules", async () => {
  const actual = await vi.importActual<typeof import("@/api/rules")>("@/api/rules");
  return { ...actual, rulesApi: mockedRulesApi };
});

import AutomationsPage from "@/pages/AutomationsPage";
import RuleScheduleCard from "@/components/app/RuleScheduleCard";
import RuleConditionBuilder from "@/components/app/RuleConditionBuilder";
import RuleActionsBuilder, { allowedActionTypes, actionType } from "@/components/app/RuleActionsBuilder";

const mockRule = {
  id: "rule-1",
  team_id: "team-1",
  name: "Notify on assign",
  description: null,
  trigger_type: "task_assigned",
  enabled: true,
  current_version: 2,
  condition: { field: "task.status", op: "EQ", value: "todo" },
  actions: [{ recipients: { selectors: ["assignee"], users: [] } }],
  created_by: "u-1",
  created_at: 1,
  updated_at: 1,
  archived_at: null,
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AutomationsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useIsAdmin.mockReturnValue(true);
  mockedRulesApi.list.mockResolvedValue({
    items: [mockRule],
    page: 1,
    page_size: 25,
    total: 1,
  });
  mockedRulesApi.history.mockResolvedValue({ items: [], page: 1, page_size: 10, total: 0 });
  mockedRulesApi.get.mockResolvedValue(mockRule);
});

describe("AutomationsPage", () => {
  it("lists rules and shows the selected rule's detail", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId("automation-row-rule-1")).toBeDefined();
    });
    await userEvent.click(screen.getByTestId("automation-row-rule-1"));
    await waitFor(() => {
      expect(screen.getByTestId("automation-detail")).toBeDefined();
    });
    expect(screen.getByTestId("condition-summary").textContent).toContain(
      "fields.task.status",
    );
    expect(mockedRulesApi.history).toHaveBeenCalledWith("rule-1", {
      page: 1,
      page_size: 10,
    });
  });

  it("hides management UI for non-admins", async () => {
    useIsAdmin.mockReturnValue(false);
    renderPage();
    expect(screen.getByTestId("automations-restricted")).toBeDefined();
    expect(mockedRulesApi.list).not.toHaveBeenCalled();
  });

  it("creates a rule with a builder-assembled payload", async () => {
    const user = userEvent.setup();
    mockedRulesApi.create.mockResolvedValue({ ...mockRule, id: "rule-2" });
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId("automation-create")).toBeDefined();
    });
    await user.click(screen.getByTestId("automation-create"));
    const dialog = screen.getByTestId("rule-editor");
    await user.type(within(dialog).getByLabelText("name"), "Fresh rule");
    await user.click(within(dialog).getByTestId("condition-add-root"));
    await user.click(within(dialog).getAllByRole("button", { name: "actionTypes.send_notification" })[0]!);
    await user.click(within(dialog).getByTestId("rule-save"));
    await waitFor(() => {
      expect(mockedRulesApi.create).toHaveBeenCalledTimes(1);
    });
    const payload = mockedRulesApi.create.mock.calls[0]![1];
    expect(payload.name).toBe("Fresh rule");
    expect(payload.trigger_type).toBe("task_status_changed");
    expect(payload.condition).toEqual({ field: "task.status", op: "EQ", value: null });
    expect(payload.actions).toEqual([{ recipients: { selectors: [], users: [] } }]);
  });

  it("toggles enable/disable and archives with confirmation", async () => {
    const user = userEvent.setup();
    mockedRulesApi.enable.mockResolvedValue({ ...mockRule, enabled: true });
    mockedRulesApi.archive.mockResolvedValue({ ...mockRule, archived_at: 5 });
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId("automation-row-rule-1")).toBeDefined();
    });
    await user.click(screen.getByTestId("automation-row-rule-1"));
    await waitFor(() => {
      expect(screen.getByTestId("automation-detail")).toBeDefined();
    });
    // The rule is enabled, so the detail shows the disable affordance.
    await user.click(screen.getByRole("button", { name: "disable" }));
    await waitFor(() => {
      expect(mockedRulesApi.disable).toHaveBeenCalledWith("rule-1");
    });
    await user.click(screen.getByRole("button", { name: "archive" }));
    const dialog = screen.getByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "archive" }));
    await waitFor(() => {
      expect(mockedRulesApi.archive).toHaveBeenCalledWith("rule-1");
    });
  });

  it("surfaces backend errors instead of swallowing them", async () => {
    mockedRulesApi.list.mockRejectedValue(
      Object.assign(new Error("rejected"), { status: 403 }),
    );
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeDefined();
    });
  });
});

describe("RuleConditionBuilder", () => {
  it("adds a compare node and mirrors namespace field sets", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(
      <RuleConditionBuilder namespace="task" value={null} onChange={onChange} />,
    );
    await user.click(screen.getByTestId("condition-add-root"));
    expect(onChange).toHaveBeenCalledWith({ field: "task.status", op: "EQ", value: null });

    rerender(
      <RuleConditionBuilder namespace="integration" value={null} onChange={onChange} />,
    );
    await user.click(screen.getByTestId("condition-add-root"));
    expect(onChange).toHaveBeenLastCalledWith({
      field: "integration.provider",
      op: "EQ",
      value: null,
    });
  });
});

describe("RuleActionsBuilder taskless gates", () => {
  it("offers all three actions for task rules", () => {
    const onChange = vi.fn();
    render(<RuleActionsBuilder namespace="task" actions={[]} onChange={onChange} />);
    for (const type of allowedActionTypes("task")) {
      expect(screen.getByRole("button", { name: `actionTypes.${type}` })).toBeDefined();
    }
  });

  it("hides task-scoped affordances for integration rules", () => {
    const onChange = vi.fn();
    render(
      <RuleActionsBuilder
        namespace="integration"
        actions={[{ recipients: { selectors: [], users: ["u-9"] } }]}
        onChange={onChange}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "actionTypes.add_comment" }),
    ).toBeNull();
    // Selector checkboxes never render on the taskless namespace.
    expect(screen.queryByLabelText("selectors.assignee")).toBeNull();
    expect(screen.getByTestId("action-notification-users")).toBeDefined();
    expect(actionType({ recipients: { selectors: [], users: [] } })).toBe(
      "send_notification",
    );
  });
});

describe("RuleScheduleCard", () => {
  const schedule = {
    id: "sched-1",
    rule_id: "rule-1",
    team_id: "team-1",
    definition: { kind: "daily", time: "09:00" },
    timezone: "Asia/Tehran",
    state: "active",
    next_due_at: 1795300000000,
    next_due_in_ms: 3600000,
    last_fired_at: null,
    created_by: "u-1",
    created_at: 1,
    updated_at: 1,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockedRulesApi.getSchedule.mockResolvedValue(schedule);
    mockedRulesApi.pauseSchedule.mockResolvedValue({ ...schedule, state: "paused" });
    mockedRulesApi.scheduleOccurrences.mockResolvedValue({
      items: [
        {
          id: "occ-1",
          scheduled_at: 1,
          state: "fired",
          skip_reason: null,
          rule_version: 2,
          execution_id: "exec-9",
          materialized_at: 1,
          fired_at: 2,
        },
      ],
      total: 1,
    });
  });

  it("renders state, recurrence description, and lifecycle controls", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RuleScheduleCard ruleId="rule-1" />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("schedule-card")).toBeDefined();
    });
    expect(screen.getByTestId("schedule-state").textContent).toBe("schedule.state.active");
    expect(screen.getByTestId("schedule-description").textContent).toContain(
      "schedule.daily",
    );
    expect(screen.getByTestId("schedule-pause")).toBeDefined();
    expect(screen.getByTestId("schedule-cancel")).toBeDefined();
  });

  it("pauses via the backend and reflects the new state", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RuleScheduleCard ruleId="rule-1" />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("schedule-pause")).toBeDefined();
    });
    await user.click(screen.getByTestId("schedule-pause"));
    await waitFor(() => {
      expect(mockedRulesApi.pauseSchedule).toHaveBeenCalledWith("rule-1");
    });
    await waitFor(() => {
      expect(screen.getByTestId("schedule-state").textContent).toBe("schedule.state.paused");
    });
  });

  it("shows the occurrence history with pinned versions", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RuleScheduleCard ruleId="rule-1" />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "schedule.occurrences" })).toBeDefined();
    });
    await user.click(screen.getByRole("button", { name: "schedule.occurrences" }));
    await waitFor(() => {
      expect(screen.getByTestId("schedule-occurrences")).toBeDefined();
    });
    expect(screen.getByTestId("schedule-occurrences").textContent).toContain(
      "schedule.versionN",
    );
    expect(mockedRulesApi.scheduleOccurrences).toHaveBeenCalledWith("rule-1", {
      page_size: 10,
    });
  });

  it("shows the empty state when no schedule exists", async () => {
    mockedRulesApi.getSchedule.mockRejectedValue(
      Object.assign(new Error("not found"), { status: 404 }),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RuleScheduleCard ruleId="rule-1" />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("schedule-none")).toBeDefined();
    });
  });
});
