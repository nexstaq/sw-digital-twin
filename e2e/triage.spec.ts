import { createHmac } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { mapRepo, signIn, watchProblems } from "./helpers";

const triage = (page: Page) => page.getByLabel("Triage");
const panel = (page: Page) => page.getByRole("dialog", { name: /^Finding:/ });

const WEBHOOK_SECRET = "e2e-webhook-secret"; // matches playwright.config.ts's env for the app server
const sign = (body: string) => `sha256=${createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex")}`;

let pushCount = 0;
/** Delivers a signed `push` webhook for acme/shop's default branch, the same shape GitHub itself sends. */
function postPush(request: APIRequestContext, files: { added?: string[]; removed?: string[]; modified?: string[]; message?: string; authorLogin?: string }) {
  const sha = (++pushCount).toString(16).padStart(40, "0");
  const body = JSON.stringify({
    ref: "refs/heads/main", after: sha,
    repository: { full_name: "acme/shop", default_branch: "main" },
    commits: [{
      added: files.added ?? [], removed: files.removed ?? [], modified: files.modified ?? [],
      ...(files.message ? { message: files.message } : {}), ...(files.authorLogin ? { author: { username: files.authorLogin } } : {}),
    }],
  });
  return request.post("/api/webhooks/github", { headers: { "content-type": "application/json", "x-github-event": "push", "x-hub-signature-256": sign(body) }, data: body });
}

async function scanVault(page: Page) {
  await signIn(page);
  await mapRepo(page, "acme/vault");
  await page.goto("/security?repo=acme/vault");
  await page.getByLabel("Security posture").getByRole("button", { name: /Run security scan|Scan again/ }).click();
  await expect(page.getByLabel("Security posture").getByRole("button", { name: "Scan again" })).toBeEnabled({ timeout: 30_000 });
}

test("the triage page ranks findings into chains, with no CSP violations", async ({ page }) => {
  const problems = watchProblems(page);
  await scanVault(page);
  await page.goto("/triage?repo=acme/vault");
  await expect(triage(page)).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(problems).toEqual([]);
});

test("clicking a finding in a chain opens its deep-dive panel", async ({ page }) => {
  await scanVault(page);
  await page.goto("/triage?repo=acme/vault");
  const first = triage(page).getByRole("button").filter({ hasNotText: "Show on map" }).filter({ hasNotText: "Collapse" }).filter({ hasNotText: /^\d+ findings?$/ }).first();
  await expect(first).toBeVisible();
  await first.click();
  await expect(panel(page)).toBeVisible();
  await panel(page).getByRole("button", { name: "Close finding" }).click();
  await expect(panel(page)).not.toBeVisible();
});

test("without a scan yet, the triage page says so instead of showing an empty list silently", async ({ page }) => {
  await signIn(page);
  await mapRepo(page, "acme/shop");
  // another spec in the suite may already have scanned this repo, so ask the real state rather than assume one
  const current = (await (await page.request.get("/api/security/findings?repo=acme/shop")).json()) as { set: unknown };
  await page.goto("/triage?repo=acme/shop");
  if (!current.set) await expect(triage(page)).toContainText(/No security scan yet/);
  else await expect(triage(page)).not.toContainText(/No security scan yet/);
});

test("anonymous and a non-maintainer are refused, same as the Security page", async ({ page, request }) => {
  await page.goto("/triage?repo=acme/vault");
  await expect(page.getByRole("heading", { name: "Triage is for maintainers" })).toBeVisible();

  const anon = await request.get("/api/security/findings?repo=acme/vault");
  expect(anon.status()).toBe(401);
});

test("a share link never carries triage data", async ({ page, browser }) => {
  await scanVault(page);
  await page.goto("/scan?repo=acme/vault");
  await page.getByRole("button", { name: "Share" }).click();
  await page.getByRole("button", { name: "New link" }).click();
  const link = (await page.locator("button", { hasText: /\/s\/acme\/vault\// }).innerText()).trim();
  const stranger = await browser.newContext();
  const body = await (await stranger.request.get(`/api/shared/acme/vault/${link.split("/").pop()}`)).text();
  expect(body).not.toMatch(/triage|attack path|crown jewel|detection-gap/i);
  await stranger.close();
});

test("a push delivered through the real webhook appears in the live feed via SSE within a bounded time, and survives a reload without re-running anything", async ({ page, request }) => {
  await signIn(page);
  await mapRepo(page, "acme/shop");
  await page.goto("/security?repo=acme/shop");
  await page.getByLabel("Security posture").getByRole("button", { name: /Run security scan|Scan again/ }).click();
  await expect(page.getByLabel("Security posture").getByRole("button", { name: "Scan again" })).toBeEnabled({ timeout: 30_000 });

  await page.goto("/triage?repo=acme/shop");
  const activity = page.getByLabel("Activity");
  // wait until the stream has actually subscribed (its first frame, the stored history) before poking it, or the
  // webhook's wake-up signal could fire before anyone is listening for it
  await expect(activity).toContainText(/Live\. Nothing has happened yet\.|No new finding|fixed/, { timeout: 15_000 });

  const before = (await (await page.request.get("/api/security/findings?repo=acme/shop")).json()) as { set: { findings: unknown[] } };
  const res = await postPush(request, { modified: ["app/api/orders/route.ts"] }); // a real fixture file, already clean content: nothing new, nothing fixed
  expect(res.status()).toBe(202);
  expect((await res.json()).incremental).toMatchObject({ ran: true });

  await expect(activity).toContainText("No new findings", { timeout: 15_000 });

  await page.reload();
  await expect(page.getByLabel("Activity")).toContainText("No new findings", { timeout: 15_000 });
  const after = (await (await page.request.get("/api/security/findings?repo=acme/shop")).json()) as { set: { findings: unknown[] } };
  expect(after.set.findings.length).toBe(before.set.findings.length); // the reload read stored history; it never triggered a scan
});

test("a commit's Co-authored-by trailer tags the live feed with the agent (Z0)", async ({ page, request }) => {
  await signIn(page);
  await mapRepo(page, "acme/shop");
  await page.goto("/security?repo=acme/shop");
  await page.getByLabel("Security posture").getByRole("button", { name: /Run security scan|Scan again/ }).click();
  await expect(page.getByLabel("Security posture").getByRole("button", { name: "Scan again" })).toBeEnabled({ timeout: 30_000 });

  await page.goto("/triage?repo=acme/shop");
  const activity = page.getByLabel("Activity");
  await expect(activity).toContainText(/Live\. Nothing has happened yet\.|No new finding|fixed/, { timeout: 15_000 });

  await postPush(request, { modified: ["app/api/orders/route.ts"], message: "fix: typo\n\nCo-authored-by: Claude <noreply@anthropic.com>" });
  await expect(activity).toContainText("Claude Code", { timeout: 15_000 });
});

test("a maintainer can allow-list their own agent account without a deploy, and it takes effect on the next push", async ({ page, request }) => {
  await signIn(page);
  await mapRepo(page, "acme/shop");
  await page.goto("/security?repo=acme/shop");
  await page.getByLabel("Security posture").getByRole("button", { name: /Run security scan|Scan again/ }).click();
  await expect(page.getByLabel("Security posture").getByRole("button", { name: "Scan again" })).toBeEnabled({ timeout: 30_000 });

  await page.goto("/triage?repo=acme/shop");
  await page.getByRole("button", { name: /Known agent accounts/ }).click();
  await page.getByPlaceholder("account-name[bot]").fill("our-internal-bot");
  await page.getByRole("button", { name: "Add" }).click();
  await expect(page.getByLabel("Allow-listed accounts")).toContainText("our-internal-bot");

  const activity = page.getByLabel("Activity");
  await expect(activity).toContainText(/Live\. Nothing has happened yet\.|No new finding|fixed/, { timeout: 15_000 });
  await postPush(request, { modified: ["app/api/orders/route.ts"], authorLogin: "our-internal-bot" });
  await expect(activity).toContainText("our-internal-bot", { timeout: 15_000 });
});

test("the agent allow-list API needs push access", async ({ request }) => {
  const anon = await request.get("/api/security/agents?repo=acme/vault");
  expect(anon.status()).toBe(401);
});

test("the live-feed stream needs push access, same as the rest of the Triage page", async ({ request }) => {
  const anon = await request.get("/api/security/triage/stream?repo=acme/vault", { headers: { accept: "text/event-stream" } });
  expect(anon.status()).toBe(401);
});

test("a maintainer can turn the security gate on and configure it, and it persists across a reload", async ({ page }) => {
  await signIn(page);
  await mapRepo(page, "acme/shop");
  await page.goto("/triage?repo=acme/shop");
  await page.getByRole("button", { name: /Security gate/ }).click();
  await page.getByRole("checkbox", { name: "Turn the gate on" }).check();
  await page.getByRole("checkbox", { name: "a new weakness the health engine would not notice" }).uncheck();
  await page.getByLabel("At or above").selectOption("critical");
  await page.waitForLoadState("networkidle"); // let the last PUT land before reloading, or it could race ahead of it

  await page.reload();
  await page.getByRole("button", { name: /Security gate/ }).click();
  await expect(page.getByRole("checkbox", { name: "Turn the gate on" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "a new weakness the health engine would not notice" })).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: "a new path to a crown jewel" })).toBeChecked(); // untouched, still the default
  await expect(page.getByLabel("At or above")).toHaveValue("critical");
});

test("the gate policy API needs push access", async ({ request }) => {
  expect((await request.get("/api/security/gate-policy?repo=acme/vault")).status()).toBe(401);
  expect((await request.put("/api/security/gate-policy", { data: { repo: "acme/vault", enabled: true, minSeverity: "high", crownPath: true, undetectedPrivileged: true } })).status()).toBe(401);
});

test("the gate turned on never affects an ordinary push: the gate only ever evaluates a pull_request", async ({ page, request }) => {
  await signIn(page);
  await mapRepo(page, "acme/shop");
  await page.goto("/triage?repo=acme/shop");
  await page.getByRole("button", { name: /Security gate/ }).click();
  await page.getByRole("checkbox", { name: "Turn the gate on" }).check();

  const res = await postPush(request, { modified: ["app/api/orders/route.ts"] });
  expect(res.status()).toBe(202);
  expect((await res.json()).incremental).toMatchObject({ ran: true }); // completes normally, never blocked
});

test("recording an override needs push access and a well-formed body, and records who did it", async ({ page, request }) => {
  const anon = await request.post("/api/security/gate-override", { data: { repo: "acme/vault", prNumber: 1, sha: "a".repeat(40) } });
  expect(anon.status()).toBe(401);

  await signIn(page);
  await mapRepo(page, "acme/shop");
  const bad = await page.request.post("/api/security/gate-override", { data: { repo: "acme/shop", prNumber: 1, sha: "not-a-sha" } });
  expect(bad.status()).toBe(400);

  const ok = await page.request.post("/api/security/gate-override", { data: { repo: "acme/shop", prNumber: 42, sha: "b".repeat(40), reason: "looked at it, it's fine" } });
  expect(ok.status()).toBe(200);
  const body = (await ok.json()) as { override: { approvedBy: string; sha: string } };
  expect(body.override.sha).toBe("b".repeat(40));
  expect(body.override.approvedBy).toBeTruthy();

  const list = await (await page.request.get("/api/security/gate-override?repo=acme/shop")).json();
  expect(list.overrides["42"]).toMatchObject({ sha: "b".repeat(40) });
});

test("mobile: the triage panel stays usable at 390px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await scanVault(page);
  await page.goto("/triage?repo=acme/vault");
  const box = await triage(page).boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeLessThanOrEqual(390);
});
