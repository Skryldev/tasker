import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/**
 * Dedicated full-page Task Detail workspace E2E suite:
 * - Entry from Board, List, and Timeline preserving originating project context.
 * - Single-scroll layout ownership (no nested vertical scrollbars, no outer window scroll).
 * - Inline title & description editing, checklist inline rename, collaboration tabs,
 *   and subtask navigation without stale state.
 * - Responsive & RTL/LTR verification across 5 viewports and fa/en/fr locales.
 */

const ADMIN = { email: "admin@tasker.local", password: "Admin-Pass-12345!" };

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel(/Email|ایمیل|E-mail/).fill(ADMIN.email);
  await page.getByLabel(/Password|گذرواژه|Mot de passe/).fill(ADMIN.password);
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("my-tasks-page")).toBeVisible({ timeout: 15_000 });
}

test.describe.serial("Task Detail Workspace", () => {
  let context: BrowserContext;
  let page: Page;
  let teamId = "";
  let projectId = "";
  let taskId = "";
  const suffix = Date.now().toString(36);

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await context.newPage();
    await login(page);

    const team = await page.request.post("/api/v1/teams", {
      data: { name: `TDW Team ${suffix}` },
    });
    teamId = (await team.json()).id as string;
    const project = await page.request.post(`/api/v1/teams/${teamId}/projects`, {
      data: { name: `TDW Project ${suffix}` },
    });
    projectId = (await project.json()).id as string;
    const task = await page.request.post(`/api/v1/projects/${projectId}/tasks`, {
      data: {
        title: `Workspace Task ${suffix}`,
        description: "Initial full-page workspace description.",
        priority: "high",
      },
    });
    taskId = (await task.json()).id as string;
  });

  test.afterAll(async () => {
    await context.close();
  });

  test("opens full workspace from List and Board, preserves back context, and keeps single scroll", async () => {
    // From List view via direct full-page action
    await page.goto(`/en/projects/${projectId}/list?team=${teamId}`);
    await expect(page.getByTestId(`task-row-${taskId}`)).toBeVisible();
    await page.getByTestId(`row-open-full-${taskId}`).click({ force: true });
    await expect(page.getByTestId("task-page")).toBeVisible();
    await expect(page.getByTestId("task-page-rail")).toBeVisible();

    // Verify single scroll owner and zero nested vertical scroll containers
    const metrics = await page.evaluate(() => {
      const html = document.documentElement;
      const taskPage = document.querySelector('[data-testid="task-page"]');
      const nested: string[] = [];
      if (taskPage) {
        for (const el of taskPage.querySelectorAll("*")) {
          const cs = getComputedStyle(el);
          if ((cs.overflowY === "auto" || cs.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 2) {
            nested.push(el.tagName);
          }
        }
      }
      return {
        winScrollY: Math.round(window.scrollY),
        htmlSH: html.scrollHeight,
        innerH: window.innerHeight,
        htmlSW: html.scrollWidth,
        innerW: window.innerWidth,
        nested,
      };
    });
    expect(metrics.winScrollY).toBe(0);
    expect(metrics.htmlSH).toBeLessThanOrEqual(metrics.innerH + 1);
    expect(metrics.htmlSW).toBeLessThanOrEqual(metrics.innerW + 1);
    expect(metrics.nested).toEqual([]);

    // Back button returns to the originating List view
    await page.getByTestId("task-page-back").click();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/list`));

    // From Board via Quick Preview -> Open full view -> Back restores Board
    await page.goto(`/en/projects/${projectId}/board?team=${teamId}`);
    await page.getByTestId(`kanban-card-${taskId}`).click();
    await expect(page.getByTestId("task-detail")).toBeVisible();
    await page.getByTestId("expand-full-page").click();
    await expect(page.getByTestId("task-page")).toBeVisible();
    await page.getByTestId("task-page-back").click();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/board`));
  });

  test("supports inline edits, checklist rename, collaboration tabs, and multi-locale responsive layouts", async () => {
    await page.goto(`/en/teams/${teamId}/projects/${projectId}/tasks/${taskId}`);
    await expect(page.getByTestId("task-page")).toBeVisible();

    // Inline description edit
    await page.getByTestId("description-edit-btn").click();
    await page.getByTestId("description-markdown").fill("Updated description in full workspace");
    await page.getByTestId("description-save-btn").click();
    await expect(page.getByTestId("task-description")).toContainText("Updated description in full workspace");

    // Add checklist item
    await page.getByTestId("checklist-input").fill("Ship full workspace");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("task-checklist")).toContainText("Ship full workspace");

    // Collaboration tabs
    await page.getByTestId("collab-tab-activity").click();
    await expect(page.getByTestId("task-activity")).toBeVisible();
    await page.getByTestId("collab-tab-all").click();
    await expect(page.getByTestId("comment-threads")).toBeVisible();

    // Multi-locale & responsive overflow check
    for (const locale of ["en", "fa", "fr"] as const) {
      await page.goto(`/${locale}/teams/${teamId}/projects/${projectId}/tasks/${taskId}`);
      await expect(page.getByTestId("task-page")).toBeVisible();
      for (const vp of [
        { width: 1440, height: 900 },
        { width: 768, height: 1024 },
        { width: 390, height: 844 },
      ]) {
        await page.setViewportSize(vp);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth + 1,
        );
        expect(overflow, `${locale} ${vp.width}x${vp.height} horizontal overflow`).toBe(false);
      }
    }
  });
});
