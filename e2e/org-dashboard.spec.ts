import { expect, test, type Page } from "@playwright/test";
import { mapRepo, signIn } from "./helpers";

const posture = (page: Page) => page.getByLabel("Security posture");

async function scanShop(page: Page) {
  await signIn(page);
  await mapRepo(page, "acme/shop");
  await page.goto("/security?repo=acme/shop");
  await posture(page).getByRole("button", { name: /Run security scan|Scan again/ }).click();
  await expect(posture(page).getByRole("button", { name: "Scan again" })).toBeEnabled({ timeout: 30_000 });
}

test("an org admin (the fixture's own test user is admin of acme) sees every connected repo", async ({ page }) => {
  await scanShop(page);
  await page.goto("/org?org=acme");
  await expect(page.getByRole("heading", { name: "acme" })).toBeVisible();
  const list = page.getByRole("list", { name: "Connected repositories" });
  await expect(list).toContainText("acme/shop");
  await expect(list).toContainText("acme/vault");
});

test("a link to it is on the repo picker, grouped by owner", async ({ page }) => {
  await signIn(page);
  await page.goto("/repos");
  await expect(page.getByRole("link", { name: "acme" })).toHaveAttribute("href", "/org?org=acme");
});

test("signed out: asked to sign in, never shown repo data", async ({ page }) => {
  await page.goto("/org?org=acme");
  await expect(page.getByRole("link", { name: /Sign in with GitHub/ }).first()).toBeVisible();
  await expect(page.getByRole("list", { name: "Connected repositories" })).toHaveCount(0);
});

test("the API needs org admin, and never leaks another org's repos even if the token could see them", async ({ page, request }) => {
  expect((await request.get("/api/org/dashboard?org=acme")).status()).toBe(401);
  await scanShop(page);
  // "other" is not an org this test user administers in the fixture
  const forbidden = await page.request.get("/api/org/dashboard?org=other");
  expect(forbidden.status()).toBe(403);
  const ok = await page.request.get("/api/org/dashboard?org=acme");
  expect(ok.status()).toBe(200);
  const body = await ok.json();
  expect(body.repos.every((r: { repo: string }) => r.repo.startsWith("acme/"))).toBe(true);
});

test("a repo's own findings never leak into the dashboard: only id, grade and counts", async ({ page }) => {
  await scanShop(page);
  const r = await page.request.get("/api/org/dashboard?org=acme");
  const body = await r.json();
  const text = JSON.stringify(body);
  expect(text).not.toMatch(/AWS access key|lodash@|pull_request_target checks out/);
});
