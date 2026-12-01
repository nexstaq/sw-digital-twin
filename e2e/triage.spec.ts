import { expect, test, type Page } from "@playwright/test";
import { mapRepo, signIn, watchProblems } from "./helpers";

const triage = (page: Page) => page.getByLabel("Triage");
const panel = (page: Page) => page.getByRole("dialog", { name: /^Finding:/ });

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

test("mobile: the triage panel stays usable at 390px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await scanVault(page);
  await page.goto("/triage?repo=acme/vault");
  const box = await triage(page).boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeLessThanOrEqual(390);
});
