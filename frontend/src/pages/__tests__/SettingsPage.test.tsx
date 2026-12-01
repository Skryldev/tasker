import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import i18next from "i18next";
import faSettings from "@/locales/fa/settings.json";
import faTasks from "@/locales/fa/tasks.json";
import faCommon from "@/locales/fa/common.json";
import frSettings from "@/locales/fr/settings.json";
import frTasks from "@/locales/fr/tasks.json";
import frCommon from "@/locales/fr/common.json";
import type * as apiClientModule from "@/api/client";
import type * as adminClientModule from "@/api/admin-client";
import type * as localeModule from "@/i18n/locale";
import { api } from "@/api/client";
import { adminApi } from "@/api/admin-client";
import { switchLocale } from "@/i18n/locale";
import { AuthProvider } from "@/lib/auth";
import { ToastProvider } from "@/components/ui/toast";
import SettingsPage from "@/pages/SettingsPage";

vi.mock("@/api/client", async (importOriginal) => {
  const original = (await importOriginal()) as typeof apiClientModule;
  return {
    ...original,
    api: {
      ...original.api,
      me: vi.fn(),
      updateProfile: vi.fn(),
      mySummary: vi.fn(),
      listSessions: vi.fn(),
      revokeSession: vi.fn(),
      logout: vi.fn(),
      changePassword: vi.fn(),
      mfaSetup: vi.fn(),
      mfaEnable: vi.fn(),
      mfaDisable: vi.fn(),
      mfaRecoveryCodes: vi.fn(),
    },
  };
});

vi.mock("@/api/admin-client", async (importOriginal) => {
  const original = (await importOriginal()) as typeof adminClientModule;
  return {
    ...original,
    adminApi: {
      ...original.adminApi,
      adminUsers: vi.fn(),
      createAdminUser: vi.fn(),
      updateAdminUser: vi.fn(),
      deleteAdminUser: vi.fn(),
    },
  };
});

vi.mock("@/i18n/locale", async (importOriginal) => {
  const original = (await importOriginal()) as typeof localeModule;
  return {
    ...original,
    switchLocale: vi.fn(),
  };
});

const OWNER_USER = {
  id: "u-owner",
  email: "owner@tasker.local",
  display_name: "Sara Owner",
  username: "sara_owner",
  bio: "Product lead",
  timezone: "Europe/Berlin",
  created_at: 1_700_000_000_000,
  mfa_enabled: false,
  capacity_limit: 12,
  instance_role: "owner" as const,
  notification_prefs: {
    task_assigned: true,
    comment_mention: true,
    task_submitted: true,
    task_accepted: true,
    task_rejected: true,
    task_status_changed: true,
  },
};

const MEMBER_USER = {
  ...OWNER_USER,
  id: "u-member",
  email: "member@tasker.local",
  display_name: "Ali Member",
  username: "ali_member",
  instance_role: "member" as const,
};

const ADMIN_USERS_RESPONSE = {
  items: [
    {
      id: "u-owner",
      email: "owner@tasker.local",
      display_name: "Sara Owner",
      username: "sara_owner",
      instance_role: "owner" as const,
      active: true,
      created_at: 1_700_000_000_000,
      teams: [
        { id: "t1", name: "Core" },
        { id: "t2", name: "Design" },
        { id: "t3", name: "Platform" },
      ],
    },
    {
      id: "u-2",
      email: "inactive@tasker.local",
      display_name: "Nadia Inactive",
      username: "nadia",
      instance_role: "member" as const,
      active: false,
      created_at: 1_700_100_000_000,
      teams: [],
    },
  ],
  page: 1,
  page_size: 50,
  total: 2,
};

function HistoryControls() {
  const navigate = useNavigate();
  return (
    <div>
      <button type="button" data-testid="history-back" onClick={() => navigate(-1)}>
        Back
      </button>
      <button type="button" data-testid="history-forward" onClick={() => navigate(1)}>
        Forward
      </button>
    </div>
  );
}

function renderSettings(initialEntry = "/settings") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <AuthProvider>
          <ToastProvider>
            <HistoryControls />
            <main id="main-content">
              <Routes>
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="/login" element={<div data-testid="login-screen">Login</div>} />
              </Routes>
            </main>
          </ToastProvider>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.me).mockResolvedValue(OWNER_USER);
  vi.mocked(api.updateProfile).mockResolvedValue(OWNER_USER);
  vi.mocked(api.mySummary).mockResolvedValue({
    by_status: {
      backlog: 2,
      todo: 4,
      in_progress: 3,
      resolved: 1,
      in_review: 1,
      closed: 9,
    },
    overdue: 1,
    unread_mentions_7d: 2,
  });
  vi.mocked(api.listSessions).mockResolvedValue({
    items: [
      {
        id: "s-current",
        created_at: Date.now() - 60_000,
        last_seen_at: Date.now(),
        ip_address: "127.0.0.1",
        user_agent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/120.0",
        current: true,
      },
      {
        id: "s-other",
        created_at: Date.now() - 3_600_000,
        last_seen_at: Date.now() - 1_800_000,
        ip_address: "10.0.0.4",
        user_agent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/605.1",
        current: false,
      },
    ],
  });
  vi.mocked(api.revokeSession).mockResolvedValue(undefined);
  vi.mocked(api.logout).mockResolvedValue(undefined);
  vi.mocked(api.changePassword).mockResolvedValue(undefined);
  vi.mocked(adminApi.adminUsers).mockResolvedValue(ADMIN_USERS_RESPONSE);
  vi.mocked(adminApi.updateAdminUser).mockResolvedValue({
    ...ADMIN_USERS_RESPONSE.items[0]!,
    active: false,
  });
  vi.mocked(adminApi.createAdminUser).mockResolvedValue({
    id: "u-new",
    email: "new@tasker.local",
    display_name: "New User",
    username: "new_user",
    instance_role: "member",
    active: true,
    created_at: Date.now(),
    teams: [],
  });
  vi.mocked(adminApi.deleteAdminUser).mockResolvedValue(undefined);
});

afterEach(async () => {
  cleanup();
  document.documentElement.dir = "ltr";
  document.documentElement.lang = "en";
  if (i18next.language !== "en") {
    await i18next.changeLanguage("en");
  }
});

describe("SettingsPage shell and navigation", () => {
  it("renders sections in exact nav order with a single h1 and owner-gated Users section", async () => {
    renderSettings();
    await screen.findByTestId("profile-identity-form");
    await screen.findByTestId("admin-users-table");

    // Strict heading hierarchy: only one h1 ("Settings") on the entire page.
    const h1s = screen.getAllByRole("heading", { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0]).toHaveTextContent("Settings");

    // DOM section order strictly matches Account -> Language -> Security -> Users.
    const page = screen.getByTestId("settings-page");
    const sectionIds = Array.from(page.querySelectorAll("section[id]")).map((el) => el.id);
    expect(sectionIds).toEqual(["account", "language", "security", "users"]);
  });

  it("hides Users nav item and section for non-owner users", async () => {
    vi.mocked(api.me).mockResolvedValue(MEMBER_USER);
    renderSettings();
    await screen.findByTestId("profile-identity-form");

    expect(screen.queryByTestId("settings-nav-users")).toBeNull();
    expect(screen.queryByTestId("admin-users-page")).toBeNull();
    expect(screen.getByTestId("settings-nav-security")).toBeInTheDocument();
  });

  it("updates active state via click and keyboard navigation without calling scrollIntoView", async () => {
    const user = userEvent.setup();
    const scrollIntoViewSpy = vi.spyOn(Element.prototype, "scrollIntoView");
    renderSettings();
    await screen.findByTestId("profile-identity-form");

    const main = document.getElementById("main-content")!;
    const scrollToSpy = vi.fn();
    main.scrollTo = scrollToSpy;

    // Single integrated horizontal nav — never a second desktop+mobile split sidebar
    expect(screen.getAllByTestId("settings-nav")).toHaveLength(1);

    const accountBtn = screen.getByTestId("settings-nav-account");
    const languageBtn = screen.getByTestId("settings-nav-language");
    const securityBtn = screen.getByTestId("settings-nav-security");

    expect(accountBtn).toHaveAttribute("aria-current", "true");

    await user.click(securityBtn);
    expect(securityBtn).toHaveAttribute("aria-current", "true");
    expect(accountBtn).not.toHaveAttribute("aria-current");
    expect(scrollToSpy).toHaveBeenCalled();
    expect(scrollIntoViewSpy).not.toHaveBeenCalled();

    // Keyboard ArrowLeft moves focus and selection from Security to Language in LTR.
    securityBtn.focus();
    await user.keyboard("{ArrowLeft}");
    expect(languageBtn).toHaveFocus();
    expect(languageBtn).toHaveAttribute("aria-current", "true");
  });
});

describe("Settings — Account & Profile", () => {
  it("tracks dirty changes, supports Discard, validates, and submits profile updates", async () => {
    const user = userEvent.setup();
    renderSettings();
    await screen.findByTestId("profile-identity-form");

    const nameInput = screen.getByLabelText(/Display name/i);
    await user.clear(nameInput);
    await user.type(nameInput, "Sara Updated");
    expect(screen.getByText("Unsaved changes")).toBeVisible();

    // Discard restores original value.
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(nameInput).toHaveValue("Sara Owner");
    expect(screen.getByText("All changes saved")).toBeVisible();

    // Validation catches invalid username format before API mutation.
    const usernameInput = screen.getByTestId("username-input");
    await user.clear(usernameInput);
    await user.type(usernameInput, "Invalid Name!");
    await user.click(screen.getByTestId("profile-save"));
    expect(await screen.findByText(/3-32 characters/i)).toBeVisible();
    expect(api.updateProfile).not.toHaveBeenCalled();

    // Valid edit submits expected payload.
    await user.clear(usernameInput);
    await user.type(usernameInput, "sara_dev");
    await user.click(screen.getByTestId("profile-save"));
    await waitFor(() =>
      expect(vi.mocked(api.updateProfile).mock.calls[0]?.[0]).toEqual({
        display_name: "Sara Owner",
        username: "sara_dev",
        bio: "Product lead",
        timezone: "Europe/Berlin",
        capacity_limit: 12,
      }),
    );
  });

  it("confirms before removing the user avatar", async () => {
    const user = userEvent.setup();
    renderSettings();
    await screen.findByTestId("profile-identity-form");

    await user.click(screen.getByTestId("avatar-remove"));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Remove profile photo?")).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(vi.mocked(api.updateProfile).mock.calls[0]?.[0]).toEqual({ avatar: null }),
    );
  });
});

describe("Settings — Language", () => {
  it("renders all three locales with active selection and calls switchLocale on selection", async () => {
    const user = userEvent.setup();
    renderSettings();
    await screen.findByTestId("settings-language-group");

    const enRadio = screen.getByTestId("settings-locale-en");
    const faRadio = screen.getByTestId("settings-locale-fa");
    const frRadio = screen.getByTestId("settings-locale-fr");

    expect(enRadio).toHaveAttribute("aria-checked", "true");
    expect(faRadio).toHaveAttribute("aria-checked", "false");
    expect(frRadio).toHaveAttribute("aria-checked", "false");

    await user.click(faRadio);
    expect(switchLocale).toHaveBeenCalledWith("fa");
  });
});

describe("Settings — Security", () => {
  it("lists sessions, revokes other session directly, and confirms before signing out current session", async () => {
    const user = userEvent.setup();
    renderSettings();
    const list = await screen.findByTestId("session-list");

    expect(list).toHaveTextContent("This device");
    expect(list).toHaveTextContent("127.0.0.1");

    // Revoking another device fires DELETE directly.
    await user.click(screen.getByTestId("revoke-session-other"));
    await waitFor(() => expect(api.revokeSession).toHaveBeenCalledWith("s-other"));

    // Revoking current device opens a confirmation dialog first.
    await user.click(screen.getByTestId("revoke-session-current"));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Sign out of this device?")).toBeVisible();
    expect(api.logout).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(api.logout).toHaveBeenCalledOnce());
  });

  it("renders live strength meter with checklist and submits password change", async () => {
    const user = userEvent.setup();
    renderSettings();
    await screen.findByTestId("change-password-form");

    await user.type(screen.getByLabelText("Current password"), "Old-Pass-1234!");
    await user.type(screen.getByLabelText("New password"), "Strong-Pass-9876!");
    expect(screen.getByTestId("password-strength")).toBeVisible();
    expect(screen.getByText("Very strong")).toBeVisible();

    await user.click(screen.getByTestId("change-password-submit"));
    await waitFor(() =>
      expect(api.changePassword).toHaveBeenCalledWith("Old-Pass-1234!", "Strong-Pass-9876!"),
    );
  });
});

describe("Settings — Users administration", () => {
  it("renders users, compact team overflow, search clear, deactivation confirm, and create dialog", async () => {
    const user = userEvent.setup();
    renderSettings();
    const table = await screen.findByTestId("admin-users-table");

    expect(table).toHaveTextContent("Sara Owner");
    expect(table).toHaveTextContent("owner@tasker.local");
    expect(table).toHaveTextContent("+1 more");

    // Search and clear button
    const search = screen.getByTestId("admin-users-search");
    await user.type(search, "nadia");
    const clearBtn = screen.getByRole("button", { name: "Clear search" });
    await user.click(clearBtn);
    expect(search).toHaveValue("");

    // Deactivating an active user asks for confirmation first
    await user.click(screen.getByTestId("user-toggle-u-owner"));
    const confirm = await screen.findByRole("alertdialog");
    expect(within(confirm).getByText("Deactivate Sara Owner?")).toBeVisible();
    await user.click(within(confirm).getByRole("button", { name: "Deactivate" }));
    await waitFor(() =>
      expect(adminApi.updateAdminUser).toHaveBeenCalledWith("u-owner", { active: false }),
    );

    // Reactivating an inactive user submits directly
    await user.click(screen.getByTestId("user-toggle-u-2"));
    await waitFor(() =>
      expect(adminApi.updateAdminUser).toHaveBeenCalledWith("u-2", { active: true }),
    );

    // Create user dialog submits expected payload
    await user.click(screen.getByTestId("admin-create-user"));
    await user.type(screen.getByTestId("new-user-email"), "new@tasker.local");
    await user.type(screen.getByTestId("new-user-name"), "New User");
    await user.type(screen.getByTestId("new-user-username"), "new_user");
    await user.click(screen.getByTestId("create-user-submit"));
    await waitFor(() =>
      expect(adminApi.createAdminUser).toHaveBeenCalledWith(
        expect.objectContaining({
          email: "new@tasker.local",
          display_name: "New User",
          username: "new_user",
        }),
      ),
    );
  });

  it("shows pagination controls when total exceeds page size", async () => {
    vi.mocked(adminApi.adminUsers).mockResolvedValue({
      ...ADMIN_USERS_RESPONSE,
      total: 120,
    });
    const user = userEvent.setup();
    renderSettings();
    await screen.findByTestId("admin-users-table");

    expect(screen.getByText("Page 1 of 3")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(adminApi.adminUsers).toHaveBeenCalledWith({
        q: undefined,
        page: 2,
        page_size: 50,
      }),
    );
  });

  it("resets delete dialog inputs on cancel and submits hard delete when email and password match", async () => {
    const user = userEvent.setup();
    renderSettings();
    await screen.findByTestId("admin-users-table");

    // Open delete dialog, enter mismatched email, then cancel
    await user.click(screen.getByTestId("user-delete-u-2"));
    await user.type(screen.getByTestId("delete-confirm-email"), "wrong@tasker.local");
    expect(screen.getByText(/Enter the exact email/i)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    // Reopen: stale inputs must be wiped
    await user.click(screen.getByTestId("user-delete-u-2"));
    expect(screen.getByTestId("delete-confirm-email")).toHaveValue("");
    expect(screen.getByTestId("delete-confirm-password")).toHaveValue("");

    // Fill exact email + password -> button switches to Hard delete and submits
    await user.type(screen.getByTestId("delete-confirm-email"), "inactive@tasker.local");
    await user.type(screen.getByTestId("delete-confirm-password"), "Owner-Pass-1234!");
    await user.click(screen.getByRole("button", { name: "Hard delete" }));
    await waitFor(() =>
      expect(adminApi.deleteAdminUser).toHaveBeenCalledWith(
        "u-2",
        "inactive@tasker.local",
        "Owner-Pass-1234!",
      ),
    );
  });
});

describe("Settings — History, Notifications, Summary, MFA hygiene, and Localization", () => {
  it("supports direct hash deep links and browser back/forward navigation", async () => {
    const user = userEvent.setup();
    renderSettings("/settings#users");
    await screen.findByTestId("admin-users-table");

    expect(screen.getByTestId("settings-nav-users")).toHaveAttribute("aria-current", "true");

    await user.click(screen.getByTestId("settings-nav-security"));
    expect(screen.getByTestId("settings-nav-security")).toHaveAttribute("aria-current", "true");

    await user.click(screen.getByTestId("history-back"));
    await waitFor(() =>
      expect(screen.getByTestId("settings-nav-users")).toHaveAttribute("aria-current", "true"),
    );

    await user.click(screen.getByTestId("history-forward"));
    await waitFor(() =>
      expect(screen.getByTestId("settings-nav-security")).toHaveAttribute("aria-current", "true"),
    );
  });

  it("persists notification preference toggles and shows My Work Summary links", async () => {
    const user = userEvent.setup();
    renderSettings();
    await screen.findByTestId("notification-prefs");

    const rejectedSwitch = screen.getByTestId("pref-task-rejected");
    expect(rejectedSwitch).toHaveAttribute("aria-checked", "true");
    await user.click(rejectedSwitch);
    expect(rejectedSwitch).toHaveAttribute("aria-checked", "false");

    await waitFor(
      () =>
        expect(vi.mocked(api.updateProfile).mock.calls[0]?.[0]).toEqual({
          notification_prefs: expect.objectContaining({ task_rejected: false }),
        }),
      { timeout: 1500 },
    );

    const summary = await screen.findByTestId("my-work-summary");
    expect(within(summary).getByTestId("summary-todo")).toHaveAttribute("href", "/?status=todo");
    expect(screen.getByTestId("summary-overdue")).toHaveAttribute("href", "/?overdue=1");
    expect(screen.getByTestId("summary-mentions")).toHaveAttribute("href", "/?mentioned=1");
  });

  it("clears MFA dialog password state when cancelled", async () => {
    vi.mocked(api.me).mockResolvedValue({ ...OWNER_USER, mfa_enabled: true });
    const user = userEvent.setup();
    renderSettings();
    await screen.findByTestId("mfa-enabled");

    await user.click(screen.getByTestId("mfa-disable"));
    await user.type(screen.getByTestId("mfa-disable-password"), "Secret-Pass-123!");
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await user.click(screen.getByTestId("mfa-disable"));
    expect(screen.getByTestId("mfa-disable-password")).toHaveValue("");
  });

  it("renders localized Persian (RTL) copy and reverses mobile nav arrow keys", async () => {
    i18next.addResourceBundle("fa", "settings", faSettings, true, true);
    i18next.addResourceBundle("fa", "tasks", faTasks, true, true);
    i18next.addResourceBundle("fa", "common", faCommon, true, true);
    document.documentElement.lang = "fa";
    document.documentElement.dir = "rtl";
    await i18next.changeLanguage("fa");

    const user = userEvent.setup();
    renderSettings();
    await screen.findByTestId("profile-identity-form");
    await screen.findByTestId("admin-users-table");

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("تنظیمات");
    expect(screen.getByTestId("settings-locale-fa")).toHaveAttribute("aria-checked", "true");
    // Localized task status tile in My Work Summary (no English leakage)
    expect(screen.getByTestId("summary-backlog")).toHaveTextContent("بک‌لاگ");

    // Integrated horizontal nav ArrowLeft moves forward in RTL (account -> language)
    const navAccount = screen.getByTestId("settings-nav-account");
    const navLanguage = screen.getByTestId("settings-nav-language");
    navAccount.focus();
    await user.keyboard("{ArrowLeft}");
    expect(navLanguage).toHaveFocus();
    expect(navLanguage).toHaveAttribute("aria-current", "true");
  });

  it("renders localized French (LTR) copy across all sections", async () => {
    i18next.addResourceBundle("fr", "settings", frSettings, true, true);
    i18next.addResourceBundle("fr", "tasks", frTasks, true, true);
    i18next.addResourceBundle("fr", "common", frCommon, true, true);
    document.documentElement.lang = "fr";
    document.documentElement.dir = "ltr";
    await i18next.changeLanguage("fr");

    renderSettings();
    await screen.findByTestId("profile-identity-form");
    await screen.findByTestId("admin-users-table");

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Paramètres");
    expect(screen.getByTestId("settings-locale-fr")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("summary-todo")).toHaveTextContent("À faire");
  });
});
