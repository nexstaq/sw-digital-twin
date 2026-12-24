import { expect, test } from "@playwright/test";
import { mapRepo } from "./helpers";

test("test this handoff: made-up values show which field would not be accepted, an unreadable part is not called a pass, and a side exports as JSON Schema", async ({ page }) => {
  await mapRepo(page, "acme/flows");
  await page.goto("/workspace/process?home=acme/flows");
  await page.getByTestId("process-link-client-api").click();

  const requests: string[] = [];
  page.on("request", (r) => { if (!r.url().includes("localhost:3300")) requests.push(r.url()); });
  await page.getByTestId("handoff-test").click();
  const result = page.getByTestId("test-result");
  const response = result.getByTestId("test-part-response");
  await expect(response).toContainText("Some samples would not be accepted");
  await expect(response).toContainText("a boolean arrives where a string is expected");
  await expect(response).toContainText('"ok": true');
  // the request body's expected side could not be read, so it is "cannot be tested", never accepted
  await expect(result.getByTestId("test-part-request-body")).toContainText("Cannot be tested");
  expect(requests).toEqual([]); // nothing went anywhere else

  // export what the receiver expects
  const href = await page.getByTestId("check-part-response").getByTestId("export-schema").nth(1).getAttribute("href");
  const res = await page.request.get(href!);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-disposition"]).toContain("attachment");
  expect(await res.json()).toMatchObject({ type: "object", properties: { ok: { type: "string" } }, required: ["ok"] });
});
