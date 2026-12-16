import { createHmac } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { mapRepo, signIn } from "./helpers";

/** Maps acme/fresh (a repo no other spec touches: earlier files leave agent activity on acme/shop that this file must not see) and gives it a baseline security scan: runIncrementalScan needs both to do anything at all. */
async function mapAndScan(page: Page) {
  await mapRepo(page, "acme/fresh");
  await page.goto("/security?repo=acme/fresh");
  await page.getByLabel("Security posture").getByRole("button", { name: /Run security scan|Scan again/ }).click();
  await expect(page.getByLabel("Security posture").getByRole("button", { name: "Scan again" })).toBeEnabled({ timeout: 30_000 });
  await page.goto("/scan?repo=acme/fresh");
  // canEdit resolves asynchronously (a fetch), and only then does the live-activity SSE subscription open; give it
  // a moment before anyone pokes it, since there is no visible status text for this overlay to wait on instead
  await page.waitForTimeout(2000);
}

const WEBHOOK_SECRET = "e2e-webhook-secret"; // matches playwright.config.ts's env for the app server
const sign = (body: string) => `sha256=${createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex")}`;

let pushCount = 0;
function postPush(request: APIRequestContext, modified: string[]) {
  const sha = (++pushCount).toString(16).padStart(40, "0");
  const body = JSON.stringify({
    ref: "refs/heads/main", after: sha,
    repository: { full_name: "acme/fresh", default_branch: "main" },
    commits: [{ added: [], removed: [], modified }],
  });
  return request.post("/api/webhooks/github", { headers: { "content-type": "application/json", "x-github-event": "push", "x-hub-signature-256": sign(body) }, data: body });
}

const activityBadge = (page: Page) => page.getByRole("img", { name: /Recently touched by an agent/ });

test("a push lights up the map with a distinct, verdict-coloured marker within a bounded time (Z4)", async ({ page, request }) => {
  await signIn(page);
  await mapAndScan(page);
  await expect(activityBadge(page)).toHaveCount(0); // nothing has happened yet

  const res = await postPush(request, ["app/api/orders/route.ts"]);
  expect(res.status()).toBe(202);
  expect((await res.json()).incremental).toMatchObject({ ran: true });

  await expect(activityBadge(page)).toBeVisible({ timeout: 15_000 });
});

test("the marker still carries the same information under reduced motion, as a static ring rather than a pulse", async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page);
  await mapAndScan(page);

  const res = await postPush(request, ["app/api/orders/route.ts"]);
  expect(res.status()).toBe(202);
  await expect(activityBadge(page)).toBeVisible({ timeout: 15_000 });

  // the badge's own pulse ring is a real element; prefers-reduced-motion must actually turn its animation off
  const ring = activityBadge(page).locator(".pulse-ring").first();
  await expect(ring).toHaveCSS("animation-name", "none");
});

test("without push access, the map shows no overlay at all: the live feed it is built from needs push access", async ({ page }) => {
  await mapRepo(page, "acme/fresh"); // anonymous: no sign-in
  await expect(activityBadge(page)).toHaveCount(0);
});
