import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import i18next from "i18next";
import { api } from "@/api/client";
import type * as apiClientModule from "@/api/client";
import { ToastProvider } from "@/components/ui/toast";
import { WorkspaceProvider } from "@/lib/workspace";
import { TaskDialog } from "@/components/app/TaskDialog";
import { initI18n } from "@/i18n/config";

vi.mock("@/api/client", async (importOriginal) => {
  const original = (await importOriginal()) as typeof apiClientModule;
  return {
    ...original,
    api: {
      ...original.api,
      createTask: vi.fn(),
      createTaskFromTemplate: vi.fn(),
    },
  };
});

function renderDialog() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <WorkspaceProvider>
          <ToastProvider>
            <TaskDialog open onOpenChange={() => undefined} teamId="t1" projectId="p1" />
          </ToastProvider>
        </WorkspaceProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openPriorityList(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId("task-priority-trigger"));
  const listbox = await screen.findByRole("listbox");
  return listbox;
}

describe("TaskDialog priority localization", () => {
  beforeEach(async () => {
    vi.mocked(api.createTask).mockReset();
    vi.mocked(api.createTask).mockResolvedValue({
      id: "t-new",
      team_id: "t1",
      project_id: "p1",
      title: "x",
      status: "backlog",
      priority: "medium",
      position: 0,
      labels: [],
      created_at: 0,
      updated_at: 0,
    });
    await initI18n("en");
  });

  afterEach(cleanup);

  it("English: the closed trigger shows the English label without any Persian text", async () => {
    renderDialog();
    const trigger = screen.getByTestId("task-priority-trigger");
    expect(trigger).toHaveTextContent(/Medium/i);
    expect(trigger).not.toHaveTextContent(/[\u0600-\u06FF]/);
  });

  it("English: options render the English label and the English description only", async () => {
    const user = userEvent.setup();
    renderDialog();
    const listbox = await openPriorityList(user);
    expect(listbox).toHaveTextContent(/Important — should be done in the current sprint/i);
    expect(listbox).not.toHaveTextContent(/اهمیت/);
  });

  it("Persian: options render the Persian label and description only, no Latin text", async () => {
    await initI18n("fa");
    const user = userEvent.setup();
    renderDialog();
    const listbox = await openPriorityList(user);
    expect(listbox).toHaveTextContent(/اسپرینت/);
    expect(listbox).toHaveTextContent(/بحرانی/);
    // No English guidance text leaks into the Persian rows.
    expect(listbox).not.toHaveTextContent(/should be done in the current sprint/i);
    expect(listbox).not.toHaveTextContent(/blocking the team/i);
  });
});

describe("TaskDialog deadline constraint", () => {
  beforeEach(async () => {
    vi.mocked(api.createTask).mockReset();
    await initI18n("en");
  });

  afterEach(cleanup);

  async function fillDates(due: string, deadline: string) {
    const user = userEvent.setup();
    renderDialog();
    await user.type(screen.getByTestId("task-title-input"), "Deadline task");
    const dueInput = screen.getByLabelText("Due date") as HTMLInputElement;
    const deadlineInput = screen.getByLabelText("Deadline") as HTMLInputElement;
    await user.type(dueInput, due);
    await user.type(deadlineInput, deadline);
    await user.tab();
    return { user, dueInput, deadlineInput };
  }

  it("submitting a deadline before the due date is rejected with a translated message", async () => {
    const { user } = await fillDates("1405/08/20", "1405/08/10");
    await user.click(screen.getByTestId("task-submit"));
    expect(screen.getByRole("alert")).toHaveTextContent(/on or after the due date/i);
    expect(api.createTask).not.toHaveBeenCalled();
  });

  it("moving the due date past an existing deadline surfaces the invalid state live", async () => {
    const { user, dueInput } = await fillDates("1405/08/05", "1405/08/10");
    // The pair starts valid; pull the due date past the deadline.
    await user.clear(dueInput);
    await user.type(dueInput, "1405/08/20");
    await user.tab();
    await expect(screen.getByRole("alert")).toHaveTextContent(/on or after the due date/i);
    // The deadline value is never silently rewritten.
    expect((screen.getByLabelText("Deadline") as HTMLInputElement).value).not.toBe("");
  });

  it("a valid pair submits and the deadline reaches the API in Gregorian ISO", async () => {
    vi.mocked(api.createTask).mockResolvedValue({
      id: "t-dl",
      team_id: "t1",
      project_id: "p1",
      title: "Deadline task",
      status: "backlog",
      priority: "medium",
      position: 0,
      labels: [],
      created_at: 0,
      updated_at: 0,
    });
    const { user } = await fillDates("1405/08/05", "1405/08/10");
    await user.click(screen.getByTestId("task-submit"));
    // Deadline 10 Aban is after due 5 Aban: 1405/08/10 = 2026-11-01.
    await waitFor(() => expect(api.createTask).toHaveBeenCalledOnce());
    expect(vi.mocked(api.createTask).mock.calls[0]![1].deadline).toBe("2026-11-01");
  });

  it("double-clicking the submit button sends the create request once", async () => {
    // The mutation never resolves during the test, so a second enabled click
    // would double-submit if the button were not disabled while pending.
    vi.mocked(api.createTask).mockImplementation(
      () => new Promise(() => undefined),
    );
    const user = userEvent.setup();
    renderDialog();
    await user.type(screen.getByTestId("task-title-input"), "Once only");
    const submit = screen.getByTestId("task-submit");
    await user.click(submit);
    // A second click on the now-disabled button must be a no-op.
    await user.click(submit).catch(() => undefined);
    expect(submit).toBeDisabled();
    expect(api.createTask).toHaveBeenCalledTimes(1);
  });

  it("the dialog body is the scroll container; header and footer stay fixed regions", () => {
    renderDialog();
    // The dialog root itself must not scroll (fixed popovers escape it).
    const dialogRoot = document.querySelector('[role="dialog"]');
    expect(dialogRoot).not.toHaveClass("overflow-y-auto");
    expect(dialogRoot).toHaveClass("overflow-hidden");
    // A dedicated scrollable body exists between header and footer.
    const body = dialogRoot!.querySelector(".overflow-y-auto.min-h-0");
    expect(body).not.toBeNull();
    const footer = screen.getByTestId("task-submit").closest("[class*='border-t']");
    expect(footer).not.toBeNull();
  });
});

// i18n wiring sanity: descriptions resolve under every supported locale.
describe("priority description keys exist", () => {
  it.each(["en", "fa", "fr"] as const)("resolves all six descriptions in %s", async (lng) => {
    await initI18n(lng);
    for (const level of ["none", "low", "medium", "high", "urgent", "critical"] as const) {
      const text = i18next.t(`tasks:priorityDescription.${level}`);
      expect(text).toBeTruthy();
      expect(text).not.toMatch(/^tasks:/);
    }
  });
});
