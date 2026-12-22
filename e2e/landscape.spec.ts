import { expect, test } from "@playwright/test";
import { mapRepo, signIn } from "./helpers";

/** acme/flows is the home repo (public). Its code calls api.acme-ledger.io, which the workspace file says is the Vault app's address (acme/vault, private). */
test("landscape: applications and the links between them, each with its evidence, and a private app stays private", async ({ page }) => {
  await mapRepo(page, "acme/flows"); // stores the map and the workspace it declares
  await page.goto("/workspace/landscape?home=acme/flows");
  await expect(page.getByTestId("landscape-app-shop")).toBeVisible();
  await expect(page.getByTestId("landscape-app-vault")).toContainText("Not visible to you");
  await expect(page.getByTestId("landscape-hidden")).toContainText("1 repository");

  // found in the code, waiting for review; and one a person declared
  const detected = page.getByTestId("landscape-link-shop-vault-http");
  await expect(detected).toBeVisible();
  await expect(page.getByTestId("landscape-link-vault-shop-other")).toBeVisible();
  await detected.click();
  const details = page.getByTestId("link-details");
  await expect(details.getByTestId("link-status")).toContainText("Found in the code, not yet reviewed");
  await expect(details.getByTestId("link-evidence")).toContainText("calls api.acme-ledger.io");
  await expect(details.getByTestId("link-evidence")).toContainText("acme/flows: app/api/ledger/route.ts");
  await expect(details.getByTestId("link-confirm")).toHaveCount(0); // signed out: nobody to decide
  await expect(details).toContainText("Only people with write access");

  await page.getByTestId("landscape-link-vault-shop-other").click();
  await expect(details.getByTestId("link-status")).toContainText("Declared by a person");
  await expect(details).toContainText(".twin/workspace.yml");

  // nothing from the private repository reached the page
  const api = await (await page.request.get("/api/workspace/links?home=acme/flows")).text();
  expect(api).not.toContain("acme/vault\",\"path");
});

test("landscape: a maintainer confirms a link with their own wording, it is remembered with their name, and they can put it back", async ({ page }) => {
  await mapRepo(page, "acme/flows");
  await signIn(page);
  await page.goto("/workspace/landscape?home=acme/flows");
  await page.getByTestId("landscape-link-shop-vault-http").click();
  const details = page.getByTestId("link-details");
  await details.getByLabel("Say it in your own words").fill("Posts ledger entries");
  await details.getByTestId("link-confirm").click();
  await expect(details.getByTestId("link-status")).toContainText("Confirmed by a person");
  await expect(details.getByTestId("link-audit")).toContainText("alice");
  await expect(details.getByTestId("link-audit")).toContainText("label edited");
  await expect(page.getByTestId("landscape-edge-shop-vault-http")).toHaveText("Posts ledger entries");

  // remembered after a reload
  await page.reload();
  await page.getByTestId("landscape-link-shop-vault-http").click();
  await expect(page.getByTestId("link-details").getByTestId("link-audit")).toContainText("alice");

  // rejecting takes it off the map; putting it back returns it to the queue
  await page.getByTestId("link-details").getByTestId("link-reject").click();
  await expect(page.getByTestId("landscape-edge-shop-vault-http")).toHaveCount(0);
  await expect(page.getByTestId("link-details").getByTestId("link-status")).toContainText("Rejected by a person");
  await page.getByRole("button", { name: "Put back in the queue" }).click();
  await expect(page.getByTestId("link-details").getByTestId("link-status")).toContainText("Found in the code, not yet reviewed");
  await expect(page.getByTestId("landscape-edge-shop-vault-http")).toBeVisible();
});
