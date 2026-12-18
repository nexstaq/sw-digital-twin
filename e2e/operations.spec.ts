import { expect, test } from "@playwright/test";
import { mapRepo, signIn } from "./helpers";

/** Mission control for operations: an app reports how many people are active, and the twin shows it live. Uses acme/flows. */
test("an active_users gauge and traces show up as users now, traffic, errors and speed, with nothing identifying kept", async ({ page, request }) => {
  const now = Date.now();
  const headers = { authorization: "Bearer e2e-otlp-key", "x-twin-repo": "acme/flows", "content-type": "application/json" };
  const res = (svc: string) => ({ attributes: [{ key: "service.name", value: { stringValue: svc } }] });

  // a signed-out visitor gets nothing from the operating numbers of this repo only when it is private; this one is public, so read is fine
  expect((await request.post("/api/otlp/v1/metrics", { headers: { ...headers, authorization: "Bearer wrong" }, data: "{}" })).status()).toBe(401);

  const metrics = await request.post("/api/otlp/v1/metrics", { headers, data: JSON.stringify({ resourceMetrics: [{ resource: res("vaanam-web"), scopeMetrics: [{ metrics: [
    { name: "active_users", gauge: { dataPoints: [{ asInt: "137", timeUnixNano: `${now}000000`, attributes: [{ key: "enduser.id", value: { stringValue: "user-4242" } }] }] } },
    { name: "process.cpu.time", gauge: { dataPoints: [{ asInt: "9" }] } },
  ] }] }] }) });
  expect(metrics.ok()).toBe(true);
  const span = (ms: number, err = false) => ({ startTimeUnixNano: `${now}000000`, endTimeUnixNano: `${now + ms}000000`, kind: 2, status: err ? { code: 2 } : undefined });
  const traces = await request.post("/api/otlp/v1/traces", { headers, data: JSON.stringify({ resourceSpans: [{ resource: res("vaanam-web"), scopeSpans: [{ spans: [span(40), span(60), span(250, true), span(90)] }] }] }) });
  expect(traces.ok()).toBe(true);

  await signIn(page);
  await mapRepo(page, "acme/flows");
  await page.getByRole("button", { name: /Operations (on|off)/ }).click();
  const panel = page.getByTestId("operations-panel");
  const card = panel.getByTestId("ops-vaanam-web");
  await expect(card).toBeVisible();
  await expect(card.getByTestId("ops-users-now")).toHaveText("137");
  await expect(card).toContainText("Errors");
  await expect(card).toContainText("Requests");
  await expect(card.getByRole("img", { name: "Active users per hour" })).toBeVisible();

  // the numbers come from totals only
  const api = await (await page.request.get("/api/operations?repo=acme/flows")).text();
  expect(api).toContain("vaanam-web");
  for (const secret of ["user-4242", "enduser", "process.cpu"]) expect(api).not.toContain(secret);

  // the two panels share the bottom of the screen: opening build flow closes this one
  await page.getByRole("button", { name: /Build flow (on|off)/ }).click();
  await expect(panel).toHaveCount(0);
});
