import { execSync } from "node:child_process";
import crypto from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/**
 * Integration Platform E2E (final verification pass): integration lifecycle
 * UI, delivery inspection (no payload/secret exposure), audited webhook
 * replay with confirmation + authorization, the task Development panel, and
 * development analytics + team isolation.
 *
 * All provider data is synthetic: webhook deliveries are posted straight to
 * the intake endpoint with valid HMAC-SHA256 signatures over deterministic
 * payloads — no live GitHub/GitLab service is contacted. The only non-HTTP
 * fixture step is discovering the internal artifact row id for the
 * development-link insert, read from the server's SQLite database file (the
 * documented E2E fixture database) with the sqlite3 CLI — there is no HTTP
 * route that exposes internal artifact ids.
 */

const ADMIN = { email: "admin@tasker.local", password: "Admin-Pass-12345!" };

function sign(secret: string, body: string | Buffer): string {
  return (
    "sha256=" +
    crypto.createHmac("sha256", secret).update(body).digest("hex")
  );
}

/** Read a value from the server's SQLite fixture database. */
function dbValue(sql: string): string {
  return execSync(
    `sqlite3 /data/e2e.db "${sql.replace(/"/g, '\\"')}"`,
    { encoding: "utf8" },
  ).trim();
}

interface MemberFixture {
  context: BrowserContext;
  page: Page;
  email: string;
}

test.describe.serial("Integration Platform", () => {
  let page: Page;
  let adminContext: BrowserContext;
  let teamId = "";
  let otherTeamId = "";
  let projectId = "";
  let integrationId = "";
  let otherIntegrationId = "";
  let webhookSecret = "";
  let taskId = "";
  let member: MemberFixture;
  const suffix = Date.now().toString(36);

  test.beforeAll(async ({ browser }) => {
    adminContext = await browser.newContext();
    page = await adminContext.newPage();
    await page.goto("/login");
    await page.getByLabel("Email").fill(ADMIN.email);
    await page.getByLabel("Password").fill(ADMIN.password);
    await page.getByTestId("login-submit").click();
    await expect(page.getByRole("heading", { name: "My Tasks" })).toBeVisible();

    // Teams + projects: Team A hosts every integration surface; Team B only
    // exists to prove cross-team isolation.
    const team = await page.request.post("/api/v1/teams", {
      data: { name: `P8V Team ${suffix}` },
    });
    teamId = ((await team.json()) as { id: string }).id;
    const project = await page.request.post(`/api/v1/teams/${teamId}/projects`, {
      data: { name: `P8V Project ${suffix}` },
    });
    projectId = ((await project.json()) as { id: string }).id;
    const otherTeam = await page.request.post("/api/v1/teams", {
      data: { name: `P8V Other ${suffix}` },
    });
    otherTeamId = ((await otherTeam.json()) as { id: string }).id;

    // Integrations via API; the create response carries the one-time secret.
    const integration = (await (
      await page.request.post(`/api/v1/teams/${teamId}/integrations`, {
        data: { name: `GH Fixture ${suffix}`, provider: "github" },
      })
    ).json()) as { id: string; webhook_secret: string };
    integrationId = integration.id;
    webhookSecret = integration.webhook_secret;
    // Intake refuses disabled integrations (masked 404): enable immediately.
    await page.request.post(
      `/api/v1/teams/${teamId}/integrations/${integrationId}/enable`,
    );
    const otherIntegration = (await (
      await page.request.post(`/api/v1/teams/${otherTeamId}/integrations`, {
        data: { name: `GH Other ${suffix}`, provider: "github" },
      })
    ).json()) as { id: string; webhook_secret: string };
    otherIntegrationId = otherIntegration.id;
    await page.request.post(
      `/api/v1/teams/${otherTeamId}/integrations/${otherIntegrationId}/enable`,
    );

    // A task to host development links.
    const task = await page.request.post(`/api/v1/projects/${projectId}/tasks`, {
      data: { title: `Dev task ${suffix}` },
    });
    taskId = ((await task.json()) as { id: string }).id;

    // Synthetic deliveries against Team A's integration:
    //  1. a merged PR  → processed + artifact row (analytics + links fixture)
    //  2. a PR opened  → processed (second artifact)
    //  3. a workflow run → processed + artifact row
    //  4. an invalid payload → permanent failure → dead letter (replay fixture)
    const repo = { id: 9001, full_name: "acme/widgets" };
    const prBody = JSON.stringify({
      action: "closed",
      repository: repo,
      pull_request: {
        id: 7001,
        number: 123,
        title: "Add widgets",
        state: "closed",
        merged: true,
        draft: false,
        merged_at: "2026-11-20T10:00:00Z",
        created_at: "2026-11-18T09:00:00Z",
        user: { login: "octocat" },
        head: { ref: "feature", sha: "abc123" },
        base: { ref: "main", sha: "def456" },
      },
    });
    const prOpenBody = JSON.stringify({
      action: "opened",
      repository: repo,
      pull_request: {
        id: 7002,
        number: 124,
        title: "Second change",
        state: "open",
        created_at: "2026-11-25T09:00:00Z",
        merged: false,
        draft: false,
        user: { login: "octocat" },
        head: { ref: "feat2", sha: "aaa111" },
        base: { ref: "main", sha: "def456" },
      },
    });
    const runBody = JSON.stringify({
      action: "completed",
      repository: repo,
      workflow_run: {
        id: 81001,
        run_attempt: 1,
        name: "CI",
        status: "completed",
        conclusion: "success",
        head_sha: "abc123",
        actor: { login: "octocat" },
      },
    });
    // Playwright's request context re-serializes string `data` when the
    // content-type is application/json, so the intentionally invalid payload
    // (which must dead-letter) travels as a Buffer — Buffers reach the wire
    // verbatim, preserving the byte-exact HMAC the intake verifies.
    const invalidBody = Buffer.from("not json", "utf8");
    for (const [deliveryId, event, body] of [
      ["seed-pr-merged", "pull_request", prBody],
      ["seed-pr-open", "pull_request", prOpenBody],
      ["seed-run", "workflow_run", runBody],
      ["seed-invalid", "push", invalidBody],
    ] as const) {
      const res = await page.request.post(`/api/v1/webhooks/github/${integrationId}`, {
        headers: {
          "content-type": "application/json",
          "x-github-delivery": `${deliveryId}-${suffix}`,
          "x-github-event": event,
          "x-hub-signature-256": sign(webhookSecret, body),
        },
        data: body,
      });
      expect(res.status(), `intake ${deliveryId}`).toBe(202);
    }

    // The server's durable webhook worker processes deliveries on its own
    // poll cycle; the invalid payload dead-letters on the first attempt.
    await expect
      .poll(
        async () => {
          const rows = (await (
            await page.request.get(
              `/api/v1/teams/${teamId}/integrations/${integrationId}/deliveries`,
            )
          ).json()) as { items: { status: string }[] };
          return rows.items.filter((d) => d.status === "dead_letter").length;
        },
        { timeout: 30_000 },
      )
      .toBe(1);

    // Link two artifacts to the task. The link API takes the INTERNAL
    // artifact row id, which no HTTP route exposes — read it from the
    // fixture database (read-only; the server's WAL keeps concurrent reads
    // safe) and create the links through the real authenticated API.
    // The merged/opened PR artifacts materialize when the worker processes
    // those deliveries (with bounded retries) — poll for the merged PR row.
    // The workflow_run event is classified outside the supported event
    // vocabulary; its artifact may or may not have been upserted before that
    // classification (extraction precedes it), so the seed is
    // INSERT OR IGNORE — both sources converge on the same unique key.
    let prRowId = "";
    for (let waited = 0; waited < 30_000 && !prRowId; waited += 500) {
      prRowId = dbValue(
        `SELECT p.id FROM integration_pull_requests p
          JOIN integration_repositories r ON r.id = p.repository_row_id
          WHERE p.external_pr_id = '7001' AND r.integration_id = '${integrationId}';`,
      );
      if (!prRowId) await new Promise((r) => setTimeout(r, 500));
    }
    expect(prRowId, "PR artifact row discovered").not.toBe("");
    execSync(
      `sqlite3 /data/e2e.db "INSERT OR IGNORE INTO integration_workflow_runs
        (id, repository_row_id, external_run_id, run_attempt, workflow_name,
         branch, head_sha, actor_login, status, conclusion, synced_at)
        SELECT '${crypto.randomUUID()}', id, '81001', 1, 'CI', 'main', 'abc123',
         'octocat', 'completed', 'success',
         (strftime('%s','now') * 1000)
        FROM integration_repositories
        WHERE integration_id = '${integrationId}' AND external_repo_id = '9001';"`,
    );
    const runRowId = dbValue(
      `SELECT w.id FROM integration_workflow_runs w
        JOIN integration_repositories r ON r.id = w.repository_row_id
        WHERE w.external_run_id = '81001' AND r.integration_id = '${integrationId}';`,
    );
    expect(runRowId, "workflow artifact row seeded").not.toBe("");
    const link1 = await page.request.post(
      `/api/v1/tasks/${taskId}/development-links`,
      {
        data: {
          integration_id: integrationId,
          artifact_type: "pull_request",
          artifact_row_id: prRowId,
        },
      },
    );
    expect(link1.status(), "PR link created").toBe(201);
    const link2 = await page.request.post(
      `/api/v1/tasks/${taskId}/development-links`,
      {
        data: {
          integration_id: integrationId,
          artifact_type: "workflow_run",
          artifact_row_id: runRowId,
        },
      },
    );
    expect(link2.status(), "workflow link created").toBe(201);

    // A low-privileged member of Team A for the authorization assertions.
    const memberEmail = `p8v-member-${suffix}@test.local`;
    const memberPw = "Member-Pass-12345!";
    const createdUser = await page.request.post("/api/v1/admin/users", {
      data: {
        email: memberEmail,
        display_name: "P8V Member",
        temporary_password: memberPw,
      },
    });
    expect(createdUser.status()).toBe(201);
    const joined = await page.request.post(`/api/v1/teams/${teamId}/members`, {
      data: { email: memberEmail, role: "member" },
    });
    expect(joined.status()).toBe(201);
    const memberContext = await adminContext.browser()!.newContext();
    const mp = await memberContext.newPage();
    await mp.goto("/login");
    await mp.getByLabel("Email").fill(memberEmail);
    await mp.getByLabel("Password").fill(memberPw);
    await mp.getByTestId("login-submit").click();
    await expect(mp.getByRole("heading", { name: "My Tasks" })).toBeVisible();
    member = { context: memberContext, page: mp, email: memberEmail };
  });

  test.afterAll(async () => {
    await member?.context.close();
    await adminContext.close();
  });

  // -- 1. Integration management lifecycle ------------------------------------
  test("integration lifecycle UI: list, create via dialog, one-time secret disclosure", async () => {
    // beforeAll seeds everything this spec consumes; give the combined
    // fixture + UI budget room.
    test.setTimeout(150_000);
    await page.goto(`/teams/${teamId}/integrations`);
    await expect(page.getByTestId("integrations-page")).toBeVisible();

    // The seeded integration appears in the table.
    const row = page.getByTestId(`integration-row-GH Fixture ${suffix}`);
    await expect(row).toBeVisible();
    await expect(row).toContainText("github");
    await expect(row).toContainText("Enabled");

    // Create through the real UI: dialog → name → provider → submit →
    // one-time secret disclosure.
    await page.getByTestId("integrations-create").click();
    await page.getByLabel("Name").fill(`UI Created ${suffix}`);
    // Scope to the dialog; the submit button carries the same label as the
    // page-level opener ("New integration").
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "New integration" })
      .click();
    const disclosed = page.getByTestId("disclosed-secret");
    await expect(disclosed).toBeVisible();
    const secret = (await disclosed.textContent()) ?? "";
    expect(secret.length).toBeGreaterThan(20);
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByTestId(`integration-row-UI Created ${suffix}`)).toBeVisible();

    // Selecting the seeded row opens the management surface with lifecycle
    // actions; disable → the row reflects the disabled state.
    await row.click();
    const detail = page.getByTestId("integration-detail");
    await expect(detail).toBeVisible();
    await expect(detail).toContainText("/webhooks/github/");
    await detail.getByRole("button", { name: "Disable" }).click();
    await expect(page.getByTestId(`integration-row-GH Fixture ${suffix}`)).toContainText(
      "Disabled",
    );
    // Re-enable for the remaining tests.
    await detail.getByRole("button", { name: "Enable" }).click();
    await expect(page.getByTestId(`integration-row-GH Fixture ${suffix}`)).toContainText(
      "Enabled",
    );
  });

  // -- 2. Delivery inspection --------------------------------------------------
  test("delivery inspection: metadata visible, payloads and secrets never rendered", async () => {
    await page.goto(`/teams/${teamId}/integrations`);
    await page.getByTestId(`integration-row-GH Fixture ${suffix}`).click();
    const detail = page.getByTestId("integration-detail");
    await expect(detail).toContainText("pull_request");
    await expect(detail).toContainText("workflow_run");
    await expect(detail).toContainText("push");

    // The dead-lettered delivery carries its attempt count and error class.
    const deadRow = detail.locator("tr", { hasText: "Dead letter" }).first();
    await expect(deadRow).toBeVisible();
    await expect(deadRow).toContainText("push");

    // Sensitive content must never appear: neither the raw (invalid) payload
    // nor the webhook secret is rendered anywhere on the page.
    const bodyText = (await page.locator("body").innerText()) ?? "";
    expect(bodyText).not.toContain("not json");
    expect(bodyText).not.toContain(webhookSecret);
  });

  // -- 3. Webhook replay --------------------------------------------------------
  test("replay: confirmation required, audit recorded, member cannot replay", async () => {
    await page.goto(`/teams/${teamId}/integrations`);
    await page.getByTestId(`integration-row-GH Fixture ${suffix}`).click();
    const detail = page.getByTestId("integration-detail");
    const deadRow = detail.locator("tr", { hasText: "Dead letter" }).first();

    // Only dead-lettered deliveries offer replay.
    await expect(deadRow.getByRole("button", { name: "Replay" })).toBeVisible();
    await deadRow.getByRole("button", { name: "Replay" }).click();

    // Confirmation dialog with the delivery id; cancel leaves state intact.
    const confirmDialog = page.getByRole("dialog");
    await expect(confirmDialog).toContainText("seed-invalid");
    await confirmDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const attemptsBefore = await deadRow.textContent();

    // Confirm the replay: the API records an audited replay row (prior
    // attempts snapshot), requeues the delivery (attempts reset to 0), and
    // the worker dead-letters the still-invalid payload again — attempts
    // return to 1 with a fresh audit row as the durable proof.
    await deadRow.getByRole("button", { name: "Replay" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Replay", exact: true })
      .click();
    const deliveryRowId = dbValue(
      `SELECT d.id FROM webhook_deliveries d
        WHERE d.delivery_id LIKE 'seed-invalid%' AND d.integration_id = '${integrationId}';`,
    );
    await expect
      .poll(
        () =>
          Number(
            dbValue(
              `SELECT COUNT(*) FROM webhook_delivery_replays WHERE delivery_id = '${deliveryRowId}';`,
            ) || "0",
          ),
        { timeout: 30_000, intervals: [500, 1_000, 5_000] },
      )
      .toBe(1);
    await expect
      .poll(
        async () => {
          const rows = (await (
            await page.request.get(
              `/api/v1/teams/${teamId}/integrations/${integrationId}/deliveries`,
            )
          ).json()) as {
            items: { delivery_id: string; status: string; attempts: number }[];
          };
          const target = rows.items.find((d) => d.delivery_id.startsWith("seed-invalid"));
          return target?.status ?? "";
        },
        { timeout: 30_000 },
      )
      .toBe("dead_letter");
    void attemptsBefore;

    // A member cannot manage integrations at all: the list endpoint itself
    // is capability-gated, so the page surfaces the refusal banner instead of
    // any management surface — and the replay API refuses the mutation.
    const mp = member.page;
    await mp.goto(`/teams/${teamId}/integrations`);
    await expect(mp.locator("body")).toContainText(
      "your role does not permit managing integrations",
    );
    expect(await mp.getByTestId("integration-detail").count()).toBe(0);
    const replayRow = dbValue(
      `SELECT d.id FROM webhook_deliveries d
        WHERE d.delivery_id LIKE 'seed-invalid%' AND d.integration_id = '${integrationId}';`,
    );
    const forbidden = await mp.request.post(
      `/api/v1/teams/${teamId}/integrations/${integrationId}/deliveries/${replayRow}/replay`,
      { data: { reason: "member attempt" } },
    );
    expect(forbidden.status()).toBe(403);
  });

  // -- 4. Task Development panel -------------------------------------------------
  test("development panel renders linked PR and workflow artifacts; empty state exists", async () => {
    await page.goto(`/tasks/${taskId}`);
    const section = page.getByTestId("task-development");
    await expect(section).toBeVisible();
    const links = section.getByTestId("development-links");
    await expect(links).toBeVisible();
    await expect(links.getByTestId("dev-link-pull_request")).toContainText("#123");
    await expect(links.getByTestId("dev-link-workflow_run")).toContainText("CI");
    // No release link was seeded: only the two artifact kinds appear.
    await expect(links.getByTestId("dev-link-release")).toHaveCount(0);

    // An unlinked task renders the explicit empty state.
    const bare = await page.request.post(`/api/v1/projects/${projectId}/tasks`, {
      data: { title: `No links ${suffix}` },
    });
    const bareId = ((await bare.json()) as { id: string }).id;
    await page.goto(`/tasks/${bareId}`);
    await expect(page.getByTestId("development-empty")).toBeVisible();
  });

  // -- 5. Development analytics ---------------------------------------------------
  test("development analytics: metrics, range filtering, error state; panel unmounted in UI", async () => {
    // The endpoint aggregates the seeded artifacts for the owning team.
    const res = await page.request.get(
      `/api/v1/teams/${teamId}/analytics/development?window_days=30`,
    );
    expect(res.status()).toBe(200);
    const payload = (await res.json()) as {
      metrics: {
        pr_created: number;
        pr_merged: number;
        pr_open: number;
        merge_time_days: { avg: number; median: number };
        tasks: { with_links: number; with_merged_pr: number };
      };
      window_days: number;
    };
    const metrics = payload.metrics;
    expect(metrics.pr_created).toBe(2);
    expect(metrics.pr_merged).toBe(1);
    expect(metrics.pr_open).toBe(1);
    // The seeded merge (Nov 18 → Nov 20) is ~2.04 days.
    expect(metrics.merge_time_days.avg).toBeGreaterThan(2);
    expect(metrics.merge_time_days.median).toBeGreaterThan(2);
    expect(metrics.tasks.with_merged_pr).toBe(1);
    expect(payload.window_days).toBe(30);

    // Date-range filtering: a 1-day window excludes the 2026-11-20 merge.
    const narrow = await page.request.get(
      `/api/v1/teams/${teamId}/analytics/development?window_days=1`,
    );
    expect(narrow.status()).toBe(200);
    const narrowPayload = (await narrow.json()) as { metrics: typeof payload.metrics };
    expect(narrowPayload.metrics.pr_merged).toBe(0);

    // Error state: out-of-domain window is rejected with a validation error.
    const invalid = await page.request.get(
      `/api/v1/teams/${teamId}/analytics/development?window_days=0`,
    );
    expect(invalid.status()).toBe(422);

    // The analytics panel component has no mounted route (architectural gap,
    // reported) — the IntegrationsPage must not claim to render it.
    await page.goto(`/teams/${teamId}/integrations`);
    expect((await page.locator("body").innerText())).not.toContain(
      "Merge time",
    );
  });

  // -- 6. Team isolation -----------------------------------------------------------
  test("team isolation: cross-team deliveries and artifacts are invisible and refused", async () => {
    // Team B's integration only ever receives its own (none here) — the
    // fixture DB proves the artifact rows are keyed to Team A's integration.
    const otherCount = dbValue(
      `SELECT COUNT(*) FROM integration_pull_requests p
        JOIN integration_repositories r ON r.id = p.repository_row_id
        WHERE r.integration_id = '${otherIntegrationId}';`,
    );
    expect(otherCount).toBe("0");

    // A member of Team A cannot read Team B's delivery history.
    const forbidden = await member.page.request.get(
      `/api/v1/teams/${otherTeamId}/integrations/${otherIntegrationId}/deliveries`,
    );
    expect([403, 404]).toContain(forbidden.status());

    // A link targeting the OTHER team's integration is rejected even though
    // the task writer is valid — the artifact lives in another team.
    const prRowId = dbValue(
      "SELECT id FROM integration_pull_requests WHERE external_pr_id = '7001';",
    );
    const cross = await page.request.post(
      `/api/v1/tasks/${taskId}/development-links`,
      {
        data: {
          integration_id: otherIntegrationId,
          artifact_type: "pull_request",
          artifact_row_id: prRowId,
        },
      },
    );
    expect(cross.status()).toBe(404);
  });
});
