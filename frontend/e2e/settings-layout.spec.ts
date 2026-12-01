import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/**
 * Settings layout, single-scroll ownership, integrated horizontal navigation,
 * and RTL/LTR responsive regression suite.
 *
 * Regression coverage for:
 * - Bug A: Empty lower viewport after navigating to Users/Security/Language.
 * - Bug B: Competing outer document scrollbar alongside `#main-content`.
 * - Bug C: Duplicate vertical Settings sidebar beside AppShell's global sidebar.
 */

const ADMIN = { email: "admin@tasker.local", password: "Admin-Pass-12345!" };

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel(/Email|ایمیل|E-mail/).fill(ADMIN.email);
  await page.getByLabel(/Password|گذرواژه|Mot de passe/).fill(ADMIN.password);
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("my-tasks-page")).toBeVisible({ timeout: 15_000 });
}

async function assertSingleScrollOwner(page: Page, contextLabel: string) {
  const metrics = await page.evaluate(() => {
    const html = document.documentElement;
    const main = document.getElementById("main-content");
    const sidebar = document.querySelector('[data-testid="app-sidebar"]');
    const settingsPage = document.querySelector('[data-testid="settings-page"]');
    const nav = document.querySelector('[data-testid="settings-nav"]');

    const nestedVerticalScrollers: string[] = [];
    if (settingsPage) {
      for (const el of settingsPage.querySelectorAll("*")) {
        const cs = getComputedStyle(el);
        if (
          (cs.overflowY === "auto" || cs.overflowY === "scroll") &&
          el.scrollHeight > el.clientHeight + 2
        ) {
          nestedVerticalScrollers.push(
            `${el.tagName}#${el.id || ""}.${String(el.className).slice(0, 40)}`,
          );
        }
      }
    }

    const navRect = nav?.getBoundingClientRect();
    const sidebarRect = sidebar?.getBoundingClientRect();
    const mainRect = main?.getBoundingClientRect();

    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      windowScrollY: Math.round(window.scrollY),
      htmlScrollHeight: html.scrollHeight,
      htmlScrollWidth: html.scrollWidth,
      mainScrollHeight: main?.scrollHeight ?? 0,
      mainClientHeight: main?.clientHeight ?? 0,
      mainBottom: mainRect ? Math.round(mainRect.bottom) : 0,
      sidebarVisible: Boolean(sidebarRect && sidebarRect.width > 0),
      sidebarBottom: sidebarRect ? Math.round(sidebarRect.bottom) : 0,
      sidebarRight: sidebarRect ? Math.round(sidebarRect.right) : 0,
      sidebarLeft: sidebarRect ? Math.round(sidebarRect.left) : 0,
      mainLeft: mainRect ? Math.round(mainRect.left) : 0,
      mainRight: mainRect ? Math.round(mainRect.right) : 0,
      navWidth: navRect ? Math.round(navRect.width) : 0,
      navHeight: navRect ? Math.round(navRect.height) : 0,
      nestedVerticalScrollers,
    };
  });

  // Document/window must never scroll or develop a competing vertical scrollbar.
  expect(metrics.windowScrollY, `${contextLabel}: window.scrollY`).toBe(0);
  expect(
    metrics.htmlScrollHeight,
    `${contextLabel}: html.scrollHeight must equal viewport`,
  ).toBeLessThanOrEqual(metrics.innerHeight + 1);
  expect(
    metrics.htmlScrollWidth,
    `${contextLabel}: no horizontal page overflow`,
  ).toBeLessThanOrEqual(metrics.innerWidth + 1);

  // AppShell and `#main-content` must fill the full viewport height cleanly.
  expect(
    Math.abs(metrics.mainBottom - metrics.innerHeight),
    `${contextLabel}: #main-content fills to viewport bottom`,
  ).toBeLessThanOrEqual(2);
  if (metrics.sidebarVisible) {
    expect(
      Math.abs(metrics.sidebarBottom - metrics.innerHeight),
      `${contextLabel}: global sidebar fills to viewport bottom`,
    ).toBeLessThanOrEqual(2);
  }

  // Settings must not create nested vertical scroll containers.
  expect(
    metrics.nestedVerticalScrollers,
    `${contextLabel}: no nested vertical scroll containers`,
  ).toEqual([]);

  // Integrated Settings nav must be horizontal, never a second vertical rail.
  expect(metrics.navWidth, `${contextLabel}: settings nav is horizontal`).toBeGreaterThan(
    metrics.navHeight,
  );
  expect(metrics.navHeight, `${contextLabel}: settings nav stays compact`).toBeLessThanOrEqual(64);
}

test.describe.serial("Settings layout, single-scroll & navigation regression", () => {
  let context: BrowserContext;
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await context.newPage();
    await login(page);
  });

  test.afterAll(async () => {
    await context.close();
  });

  test("repeated section navigation, bottom scrolling, and back/forward preserve single scroll owner", async () => {
    await page.goto("/en/settings");
    await expect(page.getByTestId("settings-page")).toBeVisible();
    await expect(page.getByTestId("admin-users-table")).toBeVisible();

    await assertSingleScrollOwner(page, "initial load");

    for (let cycle = 1; cycle <= 2; cycle += 1) {
      // Users -> scroll to bottom
      await page.getByTestId("settings-nav-users").click();
      await expect(page.getByTestId("settings-nav-users")).toHaveAttribute("aria-current", "true");
      await page.waitForTimeout(450);
      await assertSingleScrollOwner(page, `cycle ${cycle}: after Users`);

      await page.evaluate(() => {
        const main = document.getElementById("main-content");
        if (main) main.scrollTop = main.scrollHeight;
      });
      await page.waitForTimeout(150);
      await assertSingleScrollOwner(page, `cycle ${cycle}: scrolled to bottom`);

      // Verify no empty dead region below the last section at the bottom.
      const bottomGap = await page.evaluate(() => {
        const main = document.getElementById("main-content");
        const users = document.getElementById("users");
        if (!main || !users) return 999;
        return Math.round(main.getBoundingClientRect().bottom - users.getBoundingClientRect().bottom);
      });
      expect(bottomGap, `cycle ${cycle}: bottom gap after Users`).toBeLessThanOrEqual(48);

      // Security -> scroll to bottom
      await page.getByTestId("settings-nav-security").click();
      await expect(page.getByTestId("settings-nav-security")).toHaveAttribute("aria-current", "true");
      await page.waitForTimeout(450);
      await assertSingleScrollOwner(page, `cycle ${cycle}: after Security`);

      await page.evaluate(() => {
        const main = document.getElementById("main-content");
        if (main) main.scrollTop = main.scrollHeight;
      });
      await page.waitForTimeout(150);
      await assertSingleScrollOwner(page, `cycle ${cycle}: Security bottom scroll`);

      // Language -> Account
      await page.getByTestId("settings-nav-language").click();
      await expect(page.getByTestId("settings-nav-language")).toHaveAttribute("aria-current", "true");
      await page.waitForTimeout(450);
      await assertSingleScrollOwner(page, `cycle ${cycle}: after Language`);

      await page.getByTestId("settings-nav-account").click();
      await expect(page.getByTestId("settings-nav-account")).toHaveAttribute("aria-current", "true");
      await page.waitForTimeout(450);
      await assertSingleScrollOwner(page, `cycle ${cycle}: after Account`);

      // Browser Back -> Language, Browser Forward -> Account
      await page.goBack();
      await expect(page).toHaveURL(/#language$/);
      await expect(page.getByTestId("settings-nav-language")).toHaveAttribute("aria-current", "true");
      await page.waitForTimeout(350);
      await assertSingleScrollOwner(page, `cycle ${cycle}: after Back`);

      await page.goForward();
      await expect(page).toHaveURL(/#account$/);
      await expect(page.getByTestId("settings-nav-account")).toHaveAttribute("aria-current", "true");
      await page.waitForTimeout(350);
      await assertSingleScrollOwner(page, `cycle ${cycle}: after Forward`);
    }

    // Manual scroll from top to bottom updates scroll-spy without history spam
    await page.evaluate(() => {
      const main = document.getElementById("main-content");
      if (!main) return;
      main.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
      main.scrollTop = main.scrollHeight;
    });
    await expect(page.getByTestId("settings-nav-users")).toHaveAttribute("aria-current", "true");
    await assertSingleScrollOwner(page, "after manual scroll to bottom");
  });

  test("responsive viewports and fa/en/fr locales keep single scroll and zero overflow", async () => {
    const viewports = [
      { width: 1920, height: 1080 },
      { width: 1440, height: 900 },
      { width: 1280, height: 800 },
      { width: 768, height: 1024 },
      { width: 390, height: 844 },
    ];

    for (const locale of ["en", "fa", "fr"] as const) {
      await page.goto(`/${locale}/settings`);
      await expect(page.getByTestId("settings-page")).toBeVisible();
      await expect(page.getByTestId("admin-users-table")).toBeVisible();
      for (const vp of viewports) {
        await page.setViewportSize(vp);
        await page.waitForTimeout(100);
        await assertSingleScrollOwner(page, `${locale} ${vp.width}x${vp.height}`);
      }
    }
  });
});
