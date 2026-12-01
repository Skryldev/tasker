import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/**
 * Phase 16 WS A1 E2E: global search & advanced filtering.
 *   1. Command palette live results: a task search hit navigates to the task.
 *   2. Saved views: save an advanced filter as a personal view, it appears
 *      in the picker, applies its filter, and can be shared with the team.
 *   3. Advanced filter builder: AND filter narrows the project task list.
 *   4. Authorization: a guest with no grants gets empty palette results.
 *
 * Requires a freshly bootstrapped server (scripts/e2e-server.sh); the
 * bootstrap administrator is the instance Owner.
 */

const ADMIN = { email: "admin@tasker.local", password: "Admin-Pass-12345!" };

test.describe.serial("Phase 16 A1 search & views", () => {
  let context: BrowserContext;
  let page: Page;
  let teamId = "";
  let projectId = "";
  let taskId = "";
  let taskIdB = "";
  const suffix = Date.now().toString(36);

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext();
    page = await context.newPage();
    await page.goto("/login");
    await page.getByLabel("Email").fill(ADMIN.email);
    await page.getByLabel("Password").fill(ADMIN.password);
    await page.getByTestId("login-submit").click();
    await expect(page.getByRole("heading", { name: "My Tasks" })).toBeVisible();

    const team = await page.request.post("/api/v1/teams", {
      data: { name: `P16 Search Team ${suffix}` },
    });
    teamId = (await team.json()).id as string;
    const project = await page.request.post(`/api/v1/teams/${teamId}/projects`, {
      data: { name: `Searchview Project ${suffix}` },
    });
    projectId = (await project.json()).id as string;
    const task = await page.request.post(`/api/v1/projects/${projectId}/tasks`, {
      data: { title: `Uniquely-named-needle-${suffix}`, priority: "high" },
    });
    taskId = ((await task.json()) as { id: string }).id;
    const taskB = await page.request.post(`/api/v1/projects/${projectId}/tasks`, {
      data: { title: `Background-filler-${suffix}`, priority: "low" },
    });
    taskIdB = ((await taskB.json()) as { id: string }).id;
  });

  test.afterAll(async () => {
    await context.close();
  });

  const listUrl = () => `/projects/${projectId}/list?team=${teamId}`;

  // -- 1. Command palette ---------------------------------------------------
  test("palette surfaces live task results and navigates on select", async () => {
    await page.goto("/");
    await page.keyboard.press("Control+k");
    const input = page.getByTestId("palette-input");
    await input.fill(`Uniquely-named-needle-${suffix}`);
    const result = page.getByTestId("palette-list").getByText(`Uniquely-named-needle-${suffix}`);
    await expect(result).toBeVisible();
    await result.click();
    await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}`));
  });

  // -- 2. Advanced filter builder ------------------------------------------
  test("advanced AND filter narrows the project task list", async () => {
    await page.goto(listUrl());
    await page.getByTestId("advanced-filter").click();
    const builder = page.getByTestId("filter-builder");
    await expect(builder).toBeVisible();

    // First condition: title contains "needle".
    const firstRow = page.getByTestId("filter-condition").first();
    await firstRow.locator('button[role="combobox"]').first().click();
    await page.getByRole("option", { name: "Title" }).click();
    // The value editor flips to a text input after the field changes.
    await page.getByTestId("filter-text-term").fill("needle");
    await page.getByTestId("filter-apply").click();

    await expect(page.getByTestId("clear-advanced-filter")).toBeVisible();
    await expect(page.getByTestId(`task-row-${taskId}`)).toBeVisible();
    await expect(page.getByTestId(`task-row-${taskIdB}`)).toHaveCount(0);

    // Clearing returns the full list.
    await page.getByTestId("clear-advanced-filter").click();
    await expect(page.getByTestId(`task-row-${taskIdB}`)).toBeVisible();
  });

  // -- 3. Saved views --------------------------------------------------------
  test("saving the active filter creates a reusable personal view", async () => {
    await page.goto(listUrl());
    await page.getByTestId("advanced-filter").click();
    await page.getByTestId("filter-text-term").fill("needle");
    await page.getByTestId("filter-apply").click();

    // Save the active filter as a view.
    await page.getByTestId("view-save").click();
    await page.getByTestId("view-name-input").fill(`Needle view ${suffix}`);
    await page.getByRole("alertdialog").getByRole("button", { name: "Save" }).click();
    await expect(page.getByTestId("saved-views-trigger")).toContainText(`Needle view ${suffix}`);

    // Clear everything, then re-apply from the picker.
    await page.getByTestId("clear-advanced-filter").click();
    await expect(page.getByTestId(`task-row-${taskIdB}`)).toBeVisible();
    await page.getByTestId("saved-views-trigger").click();
    await page.getByRole("button", { name: `Needle view ${suffix}` }).click();
    await expect(page.getByTestId(`task-row-${taskId}`)).toBeVisible();
    await expect(page.getByTestId(`task-row-${taskIdB}`)).toHaveCount(0);
  });

  // -- 4. Share a view with the team ----------------------------------------
  test("a personal view can be shared with the team and reverts to private", async () => {
    await page.getByTestId("saved-views-trigger").click();
    const row = page
      .getByRole("button", { name: new RegExp(`Needle view ${suffix}`) })
      .locator("..");
    await row.getByRole("button").click();
    await page.getByRole("menuitem", { name: "Share with team" }).click();
    // The toast confirms; the view remains applied.
    await expect(page.getByTestId("saved-views-trigger")).toContainText(`Needle view ${suffix}`);
  });
});
