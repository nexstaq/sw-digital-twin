import { expect, test } from "@playwright/test";
import { mapRepo, signIn } from "./helpers";

/** acme/flows holds a route (POST /api/ledger, returns { ok: true }) and a client that expects { ok: string }; the declared process also names a private repo and a route that does not exist. */
test("process: each step and handoff is placed against the code, a private repository stays private, and a mismatch shows its field", async ({ page }) => {
  await mapRepo(page, "acme/flows"); // the scan also reads the data shapes
  await page.goto("/workspace/process?home=acme/flows");
  await expect(page.getByTestId("process-step-client")).toBeVisible();
  await expect(page.getByTestId("process-step-api")).toContainText("Found in the code");
  await expect(page.getByTestId("process-step-vault")).toContainText("Not visible to you");
  await expect(page.getByTestId("process-step-ghost")).toContainText("Not found in the code");
  await expect(page.getByTestId("process-hidden")).toContainText("1 repository");

  await expect(page.getByTestId("process-handoff-client-api")).toContainText("Mismatch");
  await expect(page.getByTestId("process-link-api-vault")).toContainText("Hidden: not visible to you");
  await expect(page.getByTestId("process-handoff-api-ghost")).toContainText("broken");

  await page.getByTestId("process-link-client-api").click();
  const details = page.getByTestId("handoff-details");
  await expect(details.getByTestId("handoff-status")).toContainText("Found in the code");
  await expect(details.getByTestId("check-verdict").first()).toHaveText("Mismatch");
  const response = details.getByTestId("check-part-response");
  await expect(response).toContainText("$.ok");
  await expect(response).toContainText("boolean is not string");
  await expect(response).toContainText("src/ledgerClient.ts");
  // the request side: the route reads { id } from the body but nothing types it, so this part is not proven
  await expect(details.getByTestId("check-part-request-body")).toContainText("Not proven");
  await expect(details.getByTestId("handoff-confirm")).toHaveCount(0); // signed out
  await expect(details).toContainText("Only people with write access");

  await page.getByTestId("process-link-api-vault").click();
  await expect(details.getByTestId("handoff-status")).toContainText("Hidden");
  const api = await (await page.request.get("/api/workspace/process?home=acme/flows")).text();
  expect(api).not.toContain("hunter2");
});

test("process: a maintainer confirms a handoff, it is remembered with their name, and clearing it puts it back", async ({ page }) => {
  await mapRepo(page, "acme/flows");
  await signIn(page);
  await page.goto("/workspace/process?home=acme/flows");
  await page.getByTestId("process-link-client-api").click();
  const details = page.getByTestId("handoff-details");
  await expect(details.getByTestId("handoff-review")).toHaveText("Not reviewed");
  await details.getByTestId("handoff-confirm").click();
  await expect(details.getByTestId("handoff-review")).toContainText("Confirmed by alice");

  await page.reload();
  await page.getByTestId("process-link-client-api").click();
  await expect(page.getByTestId("handoff-details").getByTestId("handoff-review")).toContainText("Confirmed by alice");

  await page.getByTestId("handoff-details").getByRole("button", { name: "Clear" }).click();
  await expect(page.getByTestId("handoff-details").getByTestId("handoff-review")).toHaveText("Not reviewed");
});

test("process: the shape data never reaches the browser during a scan", async ({ page }) => {
  const events: string[] = [];
  page.on("response", async (r) => { if (r.url().includes("/api/scan")) events.push(await r.text().catch(() => "")); });
  await mapRepo(page, "acme/flows");
  expect(events.join("")).not.toContain('"type":"contracts"');
});

test("process: it is reachable from the map, and every handoff found can be opened from a list", async ({ page }) => {
  await mapRepo(page, "acme/flows");
  await page.getByTestId("open-process").click();
  await expect(page).toHaveURL(/\/workspace\/process\?home=acme(%2F|\/)flows/);
  const list = page.getByTestId("found-list");
  await expect(list).toBeVisible();
  await list.getByTestId("found-item").first().click();
  await expect(page.getByTestId("handoff-details")).toContainText("A handoff found in the code");
  await expect(page.getByTestId("handoff-details").getByTestId("check-verdict").first()).toBeVisible();
});
