import { expect, test, type Page } from "@playwright/test";
import { mapRepo, signIn, watchProblems } from "./helpers";

const AWS = "AK" + "IA" + "IOSFODNN7" + "EXAMPLE";
const posture = (page: Page) => page.getByLabel("Security posture");

async function scanVault(page: Page) {
  await signIn(page);
  await mapRepo(page, "acme/vault");
  await page.goto("/security?repo=acme/vault");
  await posture(page).getByRole("button", { name: /Run security scan|Scan again/ }).click();
  await expect(posture(page).getByRole("button", { name: "Scan again" })).toBeEnabled({ timeout: 30_000 });
}

async function verify(page: Page) {
  const sim = posture(page).getByRole("region", { name: "Verify by simulation" });
  await sim.getByRole("button", { name: /Verify by simulation|Verify again/ }).click();
  await expect(sim.getByRole("status")).toBeVisible({ timeout: 30_000 });
}

test("the continuous-assurance report lists a real run, with its audit chain independently re-verified", async ({ page }) => {
  const problems = watchProblems(page);
  await scanVault(page);
  await verify(page);

  const report = await (await page.request.get("/api/security/report?repo=acme/vault&format=compliance")).text();
  expect(report).toContain("Continuous-assurance report");
  expect(report).toMatch(/\d+ of \d+ audit chains verify cleanly/);
  expect(report).not.toContain("NOT VERIFIED");
  expect(report).toMatch(/Verify by simulation/);
  expect(problems).toEqual([]);
});

test("a link to the report is on the Security page, and works even listing a repo that was mapped but never scanned", async ({ page }) => {
  await signIn(page);
  await mapRepo(page, "acme/shop");
  await page.goto("/security?repo=acme/shop");
  const link = page.getByRole("link", { name: "Continuous-assurance report" });
  await expect(link).toBeVisible();
  const href = await link.getAttribute("href");
  const report = await (await page.request.get(href!)).text();
  expect(report).toContain("Continuous-assurance report");
});

test("the report never contains source, a secret value, or a patch", async ({ page }) => {
  await scanVault(page);
  await verify(page);
  const report = await (await page.request.get("/api/security/report?repo=acme/vault&format=compliance")).text();
  expect(report).not.toContain(AWS);
  expect(report).not.toMatch(/--- a\/|\+\+\+ b\//); // a diff hunk
  expect(report).not.toContain("<script");
});

test("needs push access, like every other report format", async ({ page, request }) => {
  await scanVault(page);
  await verify(page);
  expect((await request.get("/api/security/report?repo=acme/vault&format=compliance")).status()).toBe(401);
});

test("rejects an inverted date range rather than silently answering with an empty one", async ({ page }) => {
  await scanVault(page);
  const now = Date.now();
  const r = await page.request.get(`/api/security/report?repo=acme/vault&format=compliance&from=${now}&to=${now - 100_000}`);
  expect(r.status()).toBe(400);
});

test("a share link never carries the compliance report", async ({ page, browser }) => {
  await scanVault(page);
  await verify(page);
  await page.goto("/scan?repo=acme/vault");
  await page.getByRole("button", { name: "Share" }).click();
  await page.getByRole("button", { name: "New link" }).click();
  const link = (await page.locator("button", { hasText: /\/s\/acme\/vault\// }).innerText()).trim();
  const stranger = await browser.newContext();
  const body = await (await stranger.request.get(`/api/shared/acme/vault/${link.split("/").pop()}`)).text();
  expect(body).not.toMatch(/continuous-assurance|audit chain|roe hash/i);
  await stranger.close();
});
