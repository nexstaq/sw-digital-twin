import { expect, test } from "@playwright/test";
import { mapRepo, tiles } from "./helpers";

test("a private repo asks you to sign in, brings you straight back, and then maps it", async ({ page }) => {
  await page.goto("/scan");
  await page.getByLabel("GitHub repository").fill("acme/vault");
  await page.getByRole("button", { name: "Map it" }).click();
  const button = page.getByTestId("scan-signin");
  await expect(button).toBeVisible();
  await expect(button).toHaveText("Sign in with GitHub");
  await button.click();
  await expect(page).toHaveURL(/\/signin\?returnTo=/);
  await page.getByRole("button", { name: "Continue to GitHub" }).click();
  // back on the scan page, which starts by itself because the repo is in the address
  await expect(page).toHaveURL(/\/scan\?repo=acme\/vault/);
  await expect(tiles(page).first()).toBeVisible({ timeout: 30_000 });
});

test("a deployment that cannot sign anyone in says so, instead of showing a raw error", async ({ page }) => {
  await page.route("**/api/auth/me", (route) => route.fulfill({ json: { configured: false, user: null, installUrl: null } }));
  await page.goto("/signin?returnTo=%2Fscan%3Frepo%3Dacme%2Fvault");
  await expect(page.getByTestId("signin-unavailable")).toContainText("isn't available at this address");
  await expect(page.getByRole("button", { name: "Continue to GitHub" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Map a public repository" })).toBeVisible();
});

test("when no flow can be traced the map says why and offers a draft flows file built from its own blocks", async ({ page }) => {
  // the same scan, with its flows removed, as a repo whose handlers show nothing would produce
  await page.route("**/api/scan?*", async (route) => {
    const res = await route.fetch();
    const body = (await res.text()).split("\n").map((l) => {
      if (!l.startsWith("data: ")) return l;
      const ev = JSON.parse(l.slice(6));
      if (ev.graph) delete ev.graph.flows;
      return `data: ${JSON.stringify(ev)}`;
    }).join("\n");
    await route.fulfill({ response: res, body });
  });
  await mapRepo(page, "acme/flows");
  await page.getByRole("tab", { name: "Architecture" }).click();
  const panel = page.getByTestId("no-flows");
  await expect(panel).toContainText("No flows traced");
  await expect(page.getByTestId("flow-picker")).toHaveCount(0);
  await panel.getByRole("button", { name: /Why\?/ }).click();
  const yaml = panel.getByTestId("starter-yaml");
  await expect(yaml).toContainText("flows:");
  await expect(yaml).toContainText("steps: [");
  await expect(yaml).toContainText("acme-shop");
  await expect(yaml).toContainText("PostgreSQL");
  await expect(panel).toContainText("Commit it to the repository and rescan");
});
