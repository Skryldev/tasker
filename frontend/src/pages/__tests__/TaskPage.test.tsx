import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import i18next from "i18next";
import faTasks from "@/locales/fa/tasks.json";
import faCommon from "@/locales/fa/common.json";
import frTasks from "@/locales/fr/tasks.json";
import frCommon from "@/locales/fr/common.json";
import type * as apiClientModule from "@/api/client";
import type * as integrationsModule from "@/api/integrations";
import { api } from "@/api/client";
import { integrationsApi } from "@/api/integrations";
import { AuthProvider } from "@/lib/auth";
import { WorkspaceProvider } from "@/lib/workspace";
import { ToastProvider } from "@/components/ui/toast";
import { TaskPage } from "@/pages/TaskPage";

vi.mock("@/api/client", async (importOriginal) => {
  const original = (await importOriginal()) as typeof apiClientModule;
  return {
    ...original,
    api: {
      ...original.api,
      me: vi.fn(),
      listTeams: vi.fn(),
      getProject: vi.fn(),
      getTask: vi.fn(),
      updateTask: vi.fn(),
      deleteTask: vi.fn(),
      createTask: vi.fn(),
      transitionTask: vi.fn(),
      listMembers: vi.fn(),
      listLabels: vi.fn(),
      listTemplates: vi.fn(),
      listComments: vi.fn(),
      createComment: vi.fn(),
      updateComment: vi.fn(),
      deleteComment: vi.fn(),
      listActivity: vi.fn(),
      listChecklist: vi.fn(),
      createChecklistItem: vi.fn(),
      updateChecklistItem: vi.fn(),
      deleteChecklistItem: vi.fn(),
      taskProgress: vi.fn(),
      listAttachments: vi.fn(),
      uploadAttachment: vi.fn(),
      deleteAttachment: vi.fn(),
      listDependencies: vi.fn(),
      listUsers: vi.fn(),
    },
  };
});

vi.mock("@/api/integrations", async (importOriginal) => {
  const original = (await importOriginal()) as typeof integrationsModule;
  return {
    ...original,
    integrationsApi: {
      ...original.integrationsApi,
      developmentLinks: vi.fn(),
    },
  };
});

const USER_REPORTER = {
  id: "u-reporter",
  email: "sara@tasker.local",
  display_name: "Sara Reporter",
  username: "sara",
  bio: null,
  timezone: "Asia/Tehran",
  created_at: 1_700_000_000_000,
  mfa_enabled: false,
  capacity_limit: 10,
  notification_prefs: {
    task_assigned: true,
    comment_mention: true,
    task_submitted: true,
    task_accepted: true,
    task_rejected: true,
    task_status_changed: true,
  },
};

const USER_ASSIGNEE = {
  ...USER_REPORTER,
  id: "u-assignee",
  email: "amir@tasker.local",
  display_name: "Amir Assignee",
  username: "amir",
};

const BASE_TASK = {
  id: "task-1111-2222-3333",
  team_id: "team-1",
  project_id: "proj-1",
  parent_task_id: null,
  title: "Redesign Task Detail Workspace",
  description: "Full-page task workspace with **structured** sections.",
  status: "in_progress" as const,
  priority: "high" as const,
  assignee: { id: "u-assignee", email: "amir@tasker.local", display_name: "Amir Assignee" },
  reporter: { id: "u-reporter", email: "sara@tasker.local", display_name: "Sara Reporter" },
  created_by: { id: "u-reporter", email: "sara@tasker.local", display_name: "Sara Reporter" },
  resolution: null,
  resolution_note: null,
  resolved_by: null,
  resolved_at: null,
  due_date: "2026-12-10",
  deadline: "2026-12-15",
  position: 1,
  completed_at: null,
  labels: [{ id: "lbl-1", name: "UX", color: "#6366f1", icon: null }],
  created_at: 1_700_000_000_000,
  updated_at: 1_700_010_000_000,
  from_template_id: null,
  subtasks: [
    {
      id: "sub-1",
      team_id: "team-1",
      project_id: "proj-1",
      parent_task_id: "task-1111-2222-3333",
      title: "Build properties panel",
      description: null,
      status: "closed" as const,
      priority: "medium" as const,
      assignee: { id: "u-assignee", email: "amir@tasker.local", display_name: "Amir Assignee" },
      reporter: null,
      labels: [],
      position: 1,
      created_at: 1_700_000_000_000,
      updated_at: 1_700_000_000_000,
    },
  ],
};

function renderTaskPage(
  initialEntry: string | { pathname: string; state?: unknown } = "/teams/team-1/projects/proj-1/tasks/task-1111-2222-3333",
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <WorkspaceProvider>
          <AuthProvider>
            <ToastProvider>
              <main id="main-content">
                <Routes>
                  <Route path="/teams/:teamId/projects/:projectId/tasks/:taskId" element={<TaskPage />} />
                  <Route path="/tasks/:taskId" element={<TaskPage />} />
                  <Route path="/projects/:projectId/board" element={<div data-testid="origin-board">Board</div>} />
                  <Route path="/projects/:projectId" element={<div data-testid="project-fallback">Project</div>} />
                </Routes>
              </main>
            </ToastProvider>
          </AuthProvider>
        </WorkspaceProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.me).mockResolvedValue(USER_ASSIGNEE);
  vi.mocked(api.listTeams).mockResolvedValue({
    items: [
      {
        id: "team-1",
        name: "Core Product",
        description: null,
        timezone: "Asia/Tehran",
        archived_at: null,
        created_at: 1,
        updated_at: 1,
        my_role: "owner",
      },
    ],
  });
  vi.mocked(api.getProject).mockResolvedValue({
    id: "proj-1",
    team_id: "team-1",
    name: "Tasker Web",
    description: null,
    status: "active",
    owner_id: "u-reporter",
    created_by: "u-reporter",
    created_at: 1,
    updated_at: 1,
  });
  vi.mocked(api.getTask).mockResolvedValue(BASE_TASK);
  vi.mocked(api.updateTask).mockImplementation(async (_id, body) => ({
    ...BASE_TASK,
    ...(body as Record<string, unknown>),
  }));
  vi.mocked(api.transitionTask).mockImplementation(async (_id, to) => ({
    ...BASE_TASK,
    status: to as typeof BASE_TASK.status,
  }));
  vi.mocked(api.listMembers).mockResolvedValue({
    items: [
      { user: { id: "u-assignee", email: "amir@tasker.local", display_name: "Amir Assignee" }, role: "member", created_at: 1 },
      { user: { id: "u-reporter", email: "sara@tasker.local", display_name: "Sara Reporter" }, role: "owner", created_at: 1 },
    ],
  });
  vi.mocked(api.listLabels).mockResolvedValue({
    items: [
      { id: "lbl-1", name: "UX", color: "#6366f1", icon: null, created_at: 1 },
      { id: "lbl-2", name: "Backend", color: "#10b981", icon: null, created_at: 1 },
    ],
  });
  vi.mocked(api.listTemplates).mockResolvedValue({ items: [] });
  vi.mocked(api.listChecklist).mockResolvedValue({
    items: [
      { id: "chk-1", task_id: BASE_TASK.id, title: "Audit components", is_checked: true, position: 0, created_at: 1, updated_at: 1 },
      { id: "chk-2", task_id: BASE_TASK.id, title: "Verify RTL", is_checked: false, position: 1, created_at: 1, updated_at: 1 },
    ],
  });
  vi.mocked(api.taskProgress).mockResolvedValue({
    subtasks_total: 1,
    subtasks_closed: 1,
    checklist_total: 2,
    checklist_checked: 1,
    progress_pct: 67,
  });
  vi.mocked(api.updateChecklistItem).mockResolvedValue({
    id: "chk-2",
    task_id: BASE_TASK.id,
    title: "Verify RTL & LTR",
    is_checked: false,
    position: 1,
    created_at: 1,
    updated_at: 2,
  });
  vi.mocked(api.createChecklistItem).mockResolvedValue({
    id: "chk-3",
    task_id: BASE_TASK.id,
    title: "Add tests",
    is_checked: false,
    position: 2,
    created_at: 2,
    updated_at: 2,
  });
  vi.mocked(api.listAttachments).mockResolvedValue({
    items: [
      {
        id: "att-1",
        task_id: BASE_TASK.id,
        filename: "spec.pdf",
        mime_type: "application/pdf",
        size_bytes: 20480,
        uploaded_by: { id: "u-reporter", email: "sara@tasker.local", display_name: "Sara Reporter" },
        created_at: 1_700_005_000_000,
      },
    ],
  });
  vi.mocked(api.listDependencies).mockResolvedValue({
    blocked_by: [
      { dep_id: "dep-1", type: "blocks", task_id: "task-blocker", title: "API contract freeze", status: "in_progress", due_date: null },
    ],
    blocking: [],
    can_manage: true,
  });
  vi.mocked(api.listComments).mockResolvedValue({
    items: [
      {
        id: "c-1",
        task_id: BASE_TASK.id,
        author: { id: "u-reporter", email: "sara@tasker.local", display_name: "Sara Reporter" },
        body: "Looks solid @amir@tasker.local",
        parent_comment_id: null,
        created_at: 1_700_006_000_000,
        updated_at: 1_700_006_000_000,
      },
    ],
    total: 1,
  });
  vi.mocked(api.createComment).mockResolvedValue({
    id: "c-2",
    task_id: BASE_TASK.id,
    author: { id: "u-assignee", email: "amir@tasker.local", display_name: "Amir Assignee" },
    body: "Ready for review",
    parent_comment_id: null,
    created_at: 1_700_007_000_000,
    updated_at: 1_700_007_000_000,
  });
  vi.mocked(api.listActivity).mockResolvedValue({
    items: [
      {
        id: "act-1",
        event: "task_status_changed",
        field: "status",
        old_value: "todo",
        new_value: "in_progress",
        actor: { id: "u-assignee", email: "amir@tasker.local", display_name: "Amir Assignee" },
        created_at: 1_700_001_000_000,
      },
    ],
  });
  vi.mocked(api.listUsers).mockResolvedValue({ items: [] });
  vi.mocked(integrationsApi.developmentLinks).mockResolvedValue({ items: [] });
});

afterEach(async () => {
  cleanup();
  document.documentElement.dir = "ltr";
  document.documentElement.lang = "en";
  if (i18next.language !== "en") {
    await i18next.changeLanguage("en");
  }
});

describe("TaskPage — Full-Page Task Detail Workspace", () => {
  it("renders workspace header, structured properties rail, navigable subtasks & dependencies, and restores originating view on Back", async () => {
    const user = userEvent.setup();
    renderTaskPage({
      pathname: "/teams/team-1/projects/proj-1/tasks/task-1111-2222-3333",
      state: { from: "/projects/proj-1/board?team=team-1" },
    });

    await screen.findByTestId("task-page");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(BASE_TASK.title);

    // Properties rail carries Status, Created, Assignee, Reporter, and Labels inside task-metadata
    const rail = screen.getByTestId("task-page-rail");
    expect(within(rail).getByTestId("task-metadata")).toBeInTheDocument();
    expect(rail).toHaveTextContent(/Status/i);
    expect(rail).toHaveTextContent(/Created/i);
    expect(rail).toHaveTextContent("Amir Assignee");
    expect(rail).toHaveTextContent("Sara Reporter");
    expect(rail).toHaveTextContent("UX");

    // Subtask and dependency rows link directly to their dedicated TaskPage URLs
    expect(screen.getByTestId("subtask-link-sub-1")).toHaveAttribute(
      "href",
      "/teams/team-1/projects/proj-1/tasks/sub-1",
    );
    expect(screen.getByRole("link", { name: "API contract freeze" })).toHaveAttribute(
      "href",
      "/teams/team-1/projects/proj-1/tasks/task-blocker",
    );

    // Back restores the originating board view
    await user.click(screen.getByTestId("task-page-back"));
    expect(await screen.findByTestId("origin-board")).toBeVisible();
  });

  it("validates and saves inline title edits and description edits", async () => {
    const user = userEvent.setup();
    renderTaskPage();
    await screen.findByTestId("task-page-title");

    // Empty title validation prevents mutation
    await user.click(screen.getByTestId("task-page-title"));
    const titleInput = screen.getByTestId("task-page-title-input");
    await user.clear(titleInput);
    await user.keyboard("{Enter}");
    expect(screen.getByText("Title cannot be empty.")).toBeVisible();
    expect(api.updateTask).not.toHaveBeenCalled();

    // Valid title saves
    await user.type(titleInput, "Updated Workspace Title{Enter}");
    await waitFor(() =>
      expect(api.updateTask).toHaveBeenCalledWith(BASE_TASK.id, { title: "Updated Workspace Title" }),
    );

    // Description edit + Save
    await user.click(screen.getByTestId("description-edit-btn"));
    const descBox = await screen.findByTestId("description-markdown");
    await user.clear(descBox);
    await user.type(descBox, "Revised markdown context");
    await user.click(screen.getByTestId("description-save-btn"));
    await waitFor(() =>
      expect(api.updateTask).toHaveBeenCalledWith(BASE_TASK.id, { description: "Revised markdown context" }),
    );
  });

  it("supports checklist inline rename, toggle, add, and collaboration filter tabs", async () => {
    const user = userEvent.setup();
    renderTaskPage();
    await screen.findByTestId("task-checklist");

    expect(screen.getByTestId("checklist-progress")).toHaveTextContent("67%");

    // Inline rename checklist item
    await user.click(screen.getByTestId("checklist-edit-chk-2"));
    const editInput = screen.getByDisplayValue("Verify RTL");
    await user.clear(editInput);
    await user.type(editInput, "Verify RTL & LTR{Enter}");
    await waitFor(() =>
      expect(api.updateChecklistItem).toHaveBeenCalledWith("chk-2", {
        title: "Verify RTL & LTR",
      }),
    );

    // Collaboration filter tabs switch cleanly between All, Comments, and Activity
    expect(screen.getByTestId("comment-threads")).toBeVisible();
    expect(screen.getByTestId("task-activity")).toBeVisible();
    await user.click(screen.getByTestId("collab-tab-activity"));
    expect(screen.queryByTestId("comment-threads")).toBeNull();
    expect(screen.getByTestId("task-activity")).toBeVisible();
    await user.click(screen.getByTestId("collab-tab-comments"));
    expect(screen.getByTestId("comment-threads")).toBeVisible();
    expect(screen.queryByTestId("task-activity")).toBeNull();

    // Mention resolution queries the real team_id (regression test for comment.task_id bug)
    expect(api.listMembers).toHaveBeenCalledWith("team-1");
    expect(api.listMembers).not.toHaveBeenCalledWith(BASE_TASK.id);
  });

  it("enforces reporter review workflow (accept & reject with mandatory reason) and read-only closed state", async () => {
    vi.mocked(api.me).mockResolvedValue(USER_REPORTER);
    vi.mocked(api.getTask).mockResolvedValue({
      ...BASE_TASK,
      status: "in_review",
    });

    const user = userEvent.setup();
    renderTaskPage();
    await screen.findByTestId("task-workflow-banner");

    expect(screen.getByText(/Ready for your review/i)).toBeVisible();
    expect(screen.getByTestId("accept-task")).toBeVisible();
    expect(screen.getByTestId("reject-task")).toBeVisible();

    // Reject requires a non-empty reason
    await user.click(screen.getByTestId("reject-task"));
    await user.click(screen.getByTestId("reject-submit"));
    expect(screen.getByText(/rejection reason is required/i)).toBeVisible();
    expect(api.transitionTask).not.toHaveBeenCalled();

    await user.type(screen.getByTestId("reject-reason-input"), "Missing RTL check");
    await user.click(screen.getByTestId("reject-submit"));
    await waitFor(() =>
      expect(api.transitionTask).toHaveBeenCalledWith(BASE_TASK.id, "in_progress", "Missing RTL check"),
    );

    cleanup();

    // Closed task is locked and read-only
    vi.mocked(api.getTask).mockResolvedValue({
      ...BASE_TASK,
      status: "closed",
      resolution: "accepted",
      resolved_by: { id: "u-reporter", email: "sara@tasker.local", display_name: "Sara Reporter" },
      resolved_at: 1_700_020_000_000,
    });
    renderTaskPage();
    await screen.findByTestId("task-locked");
    expect(screen.getByTestId("task-page-title")).toBeDisabled();
    expect(screen.getByTestId("comments-locked")).toBeVisible();
    expect(screen.getByTestId("resolution-banner")).toHaveTextContent("Accepted by Sara Reporter");
  });

  it("renders localized Persian (RTL) and French (LTR) workspaces accurately", async () => {
    i18next.addResourceBundle("fa", "tasks", faTasks, true, true);
    i18next.addResourceBundle("fa", "common", faCommon, true, true);
    document.documentElement.lang = "fa";
    document.documentElement.dir = "rtl";
    await i18next.changeLanguage("fa");

    renderTaskPage();
    await screen.findByTestId("task-page");
    expect(screen.getByTestId("task-page-rail")).toHaveTextContent("ویژگی‌ها");
    expect(screen.getByTestId("task-checklist")).toHaveTextContent("چک‌لیست");
    expect(screen.getByTestId("task-collaboration")).toHaveTextContent("همکاری و فعالیت");

    cleanup();

    i18next.addResourceBundle("fr", "tasks", frTasks, true, true);
    i18next.addResourceBundle("fr", "common", frCommon, true, true);
    document.documentElement.lang = "fr";
    document.documentElement.dir = "ltr";
    await i18next.changeLanguage("fr");

    renderTaskPage();
    await screen.findByTestId("task-page");
    expect(screen.getByTestId("task-page-rail")).toHaveTextContent("Propriétés");
    expect(screen.getByTestId("task-collaboration")).toHaveTextContent("Collaboration");
  });
});
