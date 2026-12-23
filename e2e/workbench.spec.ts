import { expect, test } from "@playwright/test";
import { mapRepo } from "./helpers";

test("workbench: edit a process, see each handoff's verdict as you go, and copy the file; a private repository is not offered", async ({ page }) => {
  await mapRepo(page, "acme/flows");
  await page.goto("/workspace/process/edit?home=acme/flows");
  await expect(page.getByTestId("editor-step-client")).toBeVisible();
  await expect(page.getByTestId("editor-diff")).toContainText("No changes");

  // only repositories this viewer can read can be picked
  const repos = await page.getByLabel("Repository of Checkout page").locator("option").allTextContents();
  expect(repos.join("|")).toContain("acme/flows");
  expect(repos.join("|")).not.toContain("acme/vault");

  // the existing handoff client -> api is already found and a mismatch
  await expect(page.getByTestId("editor-handoff-status-client-api")).toContainText("Mismatch");
  await expect(page.getByTestId("editor-step-status-ghost")).toContainText("No block matching");

  // add a step by keyboard-reachable controls and connect it
  await page.getByTestId("editor-add-step").click();
  const added = page.locator('[data-testid^="editor-step-step-"]').first();
  await expect(added).toBeVisible();
  await page.getByLabel("Name of step 5").fill("Second ledger call");
  await page.getByLabel("Repository of Second ledger call").selectOption("acme/flows");
  await page.getByLabel("Block of Second ledger call").fill("POST /api/ledger");
  await expect(page.getByTestId("editor-step-status-step-5")).toContainText("Found at");
  await page.getByTestId("editor-add-handoff").click();
  await page.getByLabel("From, handoff 4").selectOption("client");
  await page.getByLabel("To, handoff 4").selectOption("step-5");
  await expect(page.getByTestId("editor-handoff-status-client-step-5")).toContainText("Found in the code");

  // the output: a diff of what changed, and the whole file
  await expect(page.getByTestId("editor-diff")).toContainText("Second ledger call");
  await page.getByRole("tab", { name: ".twin/process.yml" }).click();
  const file = page.getByTestId("editor-file");
  await expect(file).toContainText('name: "Second ledger call"');
  await expect(file).toContainText('block: "POST /api/ledger"');
  await expect(file).toContainText("processes:");

  // a problem is reported at once: a step nothing connects to
  await page.getByTestId("editor-add-step").click();
  await expect(page.getByTestId("editor-problems")).toContainText("has no handoff to or from it");
});

test("workbench: dragging from one step to another adds a handoff", async ({ page }) => {
  await mapRepo(page, "acme/flows");
  await page.goto("/workspace/process/edit?home=acme/flows");
  await expect(page.getByTestId("editor-step-client")).toBeVisible();
  await page.getByTestId("editor-add-step").click();
  await page.getByLabel("Name of step 5").fill("Extra");
  await expect(page.locator(".react-flow__node").filter({ hasText: "Extra" })).toBeVisible();
  await page.waitForTimeout(600);
  const from = page.locator(".react-flow__node").filter({ hasText: "Checkout page" }).locator(".react-flow__handle.source");
  const to = page.locator(".react-flow__node").filter({ hasText: "Extra" }).locator(".react-flow__handle.target");
  const a = (await from.boundingBox())!, b = (await to.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(page.getByTestId("editor-handoff-client-step-5")).toBeVisible();
});

test("workbench: someone who cannot see the workspace gets nothing", async ({ page }) => {
  await page.goto("/workspace/process/edit?home=acme/vault");
  await expect(page.getByTestId("editor-error")).toBeVisible();
});

test("workbench: the process page links to it", async ({ page }) => {
  await mapRepo(page, "acme/flows");
  await page.goto("/workspace/process?home=acme/flows");
  await page.getByTestId("to-workbench").click();
  await expect(page).toHaveURL(/process\/edit\?home=acme(%2F|\/)flows/);
});
