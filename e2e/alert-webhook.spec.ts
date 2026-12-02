import { expect, test, type Page } from "@playwright/test";
import { mapRepo, signIn } from "./helpers";

async function scanShop(page: Page) {
  await signIn(page);
  await mapRepo(page, "acme/shop");
  await page.goto("/security?repo=acme/shop");
  await page.getByLabel("Security posture").getByRole("button", { name: /Run security scan|Scan again/ }).click();
  await expect(page.getByLabel("Security posture").getByRole("button", { name: "Scan again" })).toBeEnabled({ timeout: 30_000 });
}

async function openPanel(page: Page) {
  await page.goto("/triage?repo=acme/shop");
  await page.getByRole("button", { name: "Alert webhook" }).click();
}

/** Tests share one dev server/store across the whole run; start each test from a clean slate for this repo. */
async function clearWebhook(page: Page) {
  await page.request.delete("/api/alert-webhook?repo=acme/shop");
}

/** Other tests (in this file and elsewhere, e.g. schedule.spec.ts) may leave acme/shop's schedule configured. */
async function clearSchedule(page: Page) {
  await page.request.put("/api/security/schedule", { headers: { "content-type": "application/json" }, data: JSON.stringify({ repo: "acme/shop", cadence: "off" }) });
}

test("a maintainer can configure a webhook, see the secret once, and it survives a reload (without the secret)", async ({ page }) => {
  await scanShop(page);
  await clearWebhook(page);
  await openPanel(page);
  await page.getByLabel("Webhook URL").fill("https://example.com/hook");
  await page.getByRole("button", { name: "Save" }).click();
  const secretBox = page.locator("button", { hasText: /^[A-Za-z0-9_-]{30,}$/ });
  await expect(secretBox).toBeVisible();
  const secret = (await secretBox.innerText()).trim();

  await openPanel(page);
  await expect(page.getByText("https://example.com/hook")).toBeVisible();
  expect(await page.content()).not.toContain(secret);
});

test("rejects a non-https URL in the real UI, without saving anything", async ({ page }) => {
  await scanShop(page);
  await clearWebhook(page);
  await openPanel(page);
  await page.getByLabel("Webhook URL").fill("http://example.com/hook");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await openPanel(page);
  await expect(page.getByText("http://example.com/hook")).toHaveCount(0);
});

test("a maintainer can remove a configured webhook", async ({ page }) => {
  await scanShop(page);
  await clearWebhook(page);
  await openPanel(page);
  await page.getByLabel("Webhook URL").fill("https://example.com/hook");
  await page.getByRole("button", { name: "Save" }).click();
  await openPanel(page);
  await page.getByRole("button", { name: "Remove alert webhook" }).click();
  await openPanel(page);
  await expect(page.getByLabel("Webhook URL")).toBeVisible(); // back to the empty-state form
});

test("configuring and removing the webhook needs push access", async ({ request }) => {
  expect((await request.get("/api/alert-webhook?repo=acme/vault")).status()).toBe(401);
  expect((await request.post("/api/alert-webhook?repo=acme/vault", { data: { url: "https://example.com/hook" } })).status()).toBe(401);
  expect((await request.delete("/api/alert-webhook?repo=acme/vault")).status()).toBe(401);
});

const otlpSpan = (startMs: number, ms: number, o: Record<string, unknown> = {}) => ({ startTimeUnixNano: `${startMs}000000`, endTimeUnixNano: `${startMs + ms}000000`, kind: 2, ...o });
const otlpBody = (spans: unknown[], name = "api") => JSON.stringify({ resourceSpans: [{ resource: { attributes: [{ key: "service.name", value: { stringValue: name } }] }, scopeSpans: [{ spans }] }] });
const postOtlp = (request: import("@playwright/test").APIRequestContext, spans: unknown[]) =>
  request.post("/api/otlp/v1/traces", { headers: { authorization: "Bearer e2e-otlp-key", "x-twin-repo": "acme/shop", "content-type": "application/json" }, data: otlpBody(spans) });

test("real OTLP ingestion stores buckets and never fails even with a webhook configured that points nowhere real", async ({ page, request }) => {
  await scanShop(page);
  await clearWebhook(page);
  await openPanel(page);
  await page.getByLabel("Webhook URL").fill("https://e2e-receiver.example.net/hook");
  await page.getByRole("button", { name: "Save" }).click();

  const r = await postOtlp(request, [otlpSpan(Date.now(), 5)]);
  expect(r.status()).toBe(200);
  expect(await r.json()).toEqual({ partialSuccess: {} });
});

test("T3: sustained failing telemetry auto-pauses this repo's own scheduled re-scan, and the settings page says so", async ({ page, request }) => {
  await scanShop(page);
  await clearWebhook(page);
  await clearSchedule(page);
  await openPanel(page);
  await page.getByLabel("Webhook URL").fill("https://e2e-receiver.example.net/hook");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("button", { hasText: /^[A-Za-z0-9_-]{30,}$/ })).toBeVisible(); // waits for the save to actually land before navigating away

  // turn scheduled re-scans on first
  await page.goto("/security?repo=acme/shop");
  await page.getByLabel("Sources and integrations").getByText("Sources and live testing").click();
  await page.getByLabel("Scan schedule").selectOption("daily");
  await expect(page.getByLabel("Scheduled scans")).toContainText("Enabled by");

  // 10 healthy 5-minute buckets (each a separate, earlier bucket, never merging into one), then the two most
  // recent buckets both bad: runtimeHealth only reports "failing" once the last two consecutive buckets agree
  const STEP = 300_000;
  const base = Date.now();
  // the bad buckets must be the two MOST RECENT of all, at or after "now" - otherwise an unrelated bucket left by
  // another test (e.g. a healthy span posted a moment earlier, for the same repo/key) could end up more recent and
  // crowd them out of runtimeHealth's "last two" window
  for (let i = 0; i < 10; i++) await postOtlp(request, [otlpSpan(base - (11 - i) * STEP, 5)]);
  for (let i = 0; i < 2; i++) await postOtlp(request, [otlpSpan(base - (1 - i) * STEP, 5, { status: { code: 2 } })]);

  await page.goto("/security?repo=acme/shop");
  await page.getByLabel("Sources and integrations").getByText("Sources and live testing").click();
  await expect(page.getByLabel("Scheduled scans")).toContainText("Paused automatically", { timeout: 15_000 });

  // a maintainer can turn it back on in one action
  await page.getByLabel("Scan schedule").selectOption("weekly");
  await expect(page.getByLabel("Scheduled scans")).not.toContainText("Paused automatically");
});
