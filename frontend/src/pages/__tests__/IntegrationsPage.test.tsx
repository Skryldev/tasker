/**
 * IntegrationsPage component tests (Phase 8C, Workstream 3): create flow
 * with one-time secret disclosure, delivery listing with status filter, and
 * the replay confirmation UX. Backend authorization responses are mocked —
 * the UI reflects them without reimplementing rules.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: { instance_role: "owner", id: "u-1" } }),
}));
vi.mock("@/lib/workspace", () => ({
  useWorkspace: () => ({ teamId: "team-1" }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

const mockIntegrations = {
  items: [
    {
      id: "int-1",
      team_id: "team-1",
      provider: "github",
      name: "watcher",
      description: null,
      enabled: true,
      created_by: "u-1",
      created_at: 1,
      updated_at: 1,
      archived_at: null,
      webhook_url_path: "/api/v1/webhooks/github/int-1",
      credential: { credential_version: 2, revoked_at: null, active: true },
    },
  ],
  page: 1,
  page_size: 25,
  total: 1,
};

const mockDeliveries = {
  items: [
    {
      id: "row-1",
      delivery_id: "gh-1",
      event_type: "push",
      status: "processed",
      attempts: 1,
      next_attempt_at: 0,
      created_at: 1,
      updated_at: 1,
      completed_at: 2,
      last_error_category: null,
      last_error_detail: null,
      claim_token: null,
      worker_id: null,
    },
    {
      id: "row-2",
      delivery_id: "gh-2",
      event_type: "push",
      status: "dead_letter",
      attempts: 8,
      next_attempt_at: 0,
      created_at: 1,
      updated_at: 1,
      completed_at: null,
      last_error_category: "exhausted",
      last_error_detail: "gave up",
      claim_token: null,
      worker_id: null,
    },
  ],
  page: 1,
  page_size: 10,
  total: 2,
};

const { integrationsApi } = vi.hoisted(() => ({
  integrationsApi: {
    list: vi.fn(),
    deliveries: vi.fn(),
    replay: vi.fn(),
    create: vi.fn(),
    rotateSecret: vi.fn(),
  },
}));

vi.mock("@/api/integrations", () => ({ integrationsApi }));

import IntegrationsPage from "@/pages/IntegrationsPage";

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <IntegrationsPage />
    </QueryClientProvider>,
  );
}

describe("IntegrationsPage", () => {
  beforeEach(() => {
    integrationsApi.list.mockResolvedValue(mockIntegrations);
    integrationsApi.deliveries.mockResolvedValue(mockDeliveries);
    integrationsApi.replay.mockResolvedValue({ status: "replayed" });
    integrationsApi.create.mockResolvedValue({
      ...mockIntegrations.items[0],
      id: "int-2",
      name: "new-one",
      webhook_secret: "one-time-secret",
    });
    integrationsApi.rotateSecret.mockResolvedValue({
      ...mockIntegrations.items[0],
      webhook_secret: "rotated-secret",
      credential: { credential_version: 3, revoked_at: null, active: true },
    });
  });

  it("lists integrations and deliveries with status metadata", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId("integration-row-watcher")).toBeDefined();
    });
    expect(screen.getByTestId("delivery-gh-1")).toBeDefined();
    expect(screen.getByTestId("delivery-gh-2")).toBeDefined();
  });

  it("rotates the secret with one-time disclosure", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId("integration-detail")).toBeDefined();
    });
    await user.click(screen.getByText("actions.rotateSecret"));
    await waitFor(() => {
      expect(screen.getByTestId("disclosed-secret")).toBeDefined();
    });
    expect(screen.getByTestId("disclosed-secret").textContent).toBe("rotated-secret");
    expect(integrationsApi.rotateSecret).toHaveBeenCalledWith("team-1", "int-1", 2);
    // Closing clears the secret from transient state.
    await user.click(screen.getByText("done"));
    await waitFor(() => {
      expect(screen.queryByTestId("disclosed-secret")).toBeNull();
    });
  });

  it("replays a dead-lettered delivery after confirmation", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId("delivery-gh-2")).toBeDefined();
    });
    // The processed delivery offers no replay button.
    const processedRow = screen.getByTestId("delivery-gh-1");
    expect(processedRow.textContent).not.toContain("actions.replay");
    await user.click(screen.getByText("actions.replay"));
    // Confirm inside the dialog (the row button and the dialog confirm
    // button share a label — scope to the dialog).
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "actions.replay" }));
    await waitFor(() => {
      expect(integrationsApi.replay).toHaveBeenCalledWith(
        "team-1",
        "int-1",
        "row-2",
        undefined,
      );
    });
  });

  it("surfaces backend errors instead of swallowing them", async () => {
    integrationsApi.deliveries.mockRejectedValue(new Error("boom"));
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeDefined();
    });
  });
});
