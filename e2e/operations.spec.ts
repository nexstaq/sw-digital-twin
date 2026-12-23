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

test("workspace: each application's numbers, and a repository you cannot read is left out entirely", async ({ page, request }) => {
  const now = Date.now();
  const send = async (repo: string, svc: string, users: number) => {
    const headers = { authorization: "Bearer e2e-otlp-key", "x-twin-repo": repo, "content-type": "application/json" };
    const resource = { attributes: [{ key: "service.name", value: { stringValue: svc } }] };
    expect((await request.post("/api/otlp/v1/metrics", { headers, data: JSON.stringify({ resourceMetrics: [{ resource, scopeMetrics: [{ metrics: [{ name: "active_users", gauge: { dataPoints: [{ asInt: String(users), timeUnixNano: `${now}000000` }] } }] }] }] }) })).ok()).toBe(true);
    expect((await request.post("/api/otlp/v1/traces", { headers, data: JSON.stringify({ resourceSpans: [{ resource, scopeSpans: [{ spans: [{ startTimeUnixNano: `${now}000000`, endTimeUnixNano: `${now + 30}000000`, kind: 2 }] }] }] }) })).ok()).toBe(true);
  };
  await send("acme/flows", "acme-shop", 211);
  await send("acme/vault", "vault-core", 999); // a private repository

  // the home repository declares the workspace when it is scanned (acme/flows is public)
  await mapRepo(page, "acme/flows");

  // signed out: the public app shows its numbers; the private one is named, but nothing about it is shown
  await page.goto("/workspace?home=acme/flows");
  await expect(page.getByTestId("app-shop").getByTestId("app-users-now")).toHaveText("211");
  await expect(page.getByTestId("app-vault").getByTestId("app-restricted")).toBeVisible();
  await expect(page.getByTestId("workspace-hidden")).toContainText("1 repository");
  const anon = await (await page.request.get("/api/workspace/operations?home=acme/flows")).text();
  expect(anon).not.toContain("vault-core");
  expect(anon).not.toMatch(/:999\b/); // the private app's user count (a bare "999" can appear inside a timestamp)
  expect(await page.content()).not.toContain("vault-core");

  // signed in as a maintainer of both: the private application shows its numbers too
  await signIn(page);
  await page.goto("/workspace?home=acme/flows");
  await expect(page.getByTestId("app-vault").getByTestId("app-users-now")).toHaveText("999");
  await expect(page.getByTestId("app-vault")).toContainText("vault-core");
  await expect(page.getByTestId("workspace-hidden")).toHaveCount(0);
});
