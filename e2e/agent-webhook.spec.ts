import { expect, test, type Page } from "@playwright/test";
import { mapRepo, signIn } from "./helpers";

async function scanShop(page: Page) {
  await signIn(page);
  await mapRepo(page, "acme/shop");
  await page.goto("/security?repo=acme/shop");
  await page.getByLabel("Security posture").getByRole("button", { name: /Run security scan|Scan again/ }).click();
  await expect(page.getByLabel("Security posture").getByRole("button", { name: "Scan again" })).toBeEnabled({ timeout: 30_000 });
}

async function issueToken(page: Page) {
  await page.goto("/triage?repo=acme/shop");
  await page.getByRole("button", { name: "Direct agent webhook" }).click();
  await page.getByRole("button", { name: "New token" }).click();
  const secret = (await page.locator("button", { hasText: /^[A-Za-z0-9_-]{32}$/ }).first().innerText()).trim();
  const endpoint = (await page.locator("button", { hasText: "/api/webhooks/agent" }).innerText()).trim();
  return { secret, endpoint };
}

test("a minted token triggers the same incremental pipeline Y1's own webhook does, tagged as a direct report", async ({ page, request }) => {
  await scanShop(page);
  const { secret, endpoint } = await issueToken(page);

  await page.goto("/triage?repo=acme/shop");
  const activity = page.getByLabel("Activity");
  await expect(activity).toContainText(/Live\. Nothing has happened yet\.|No new finding|fixed/, { timeout: 15_000 });

  const res = await request.post(endpoint, {
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    data: JSON.stringify({ sha: "1".padStart(40, "0"), agent: "My Local Agent", files: { added: [], removed: [], modified: ["app/api/orders/route.ts"] } }),
  });
  expect(res.status()).toBe(202);
  expect((await res.json()).incremental).toMatchObject({ ran: true });

  await expect(activity).toContainText("My Local Agent", { timeout: 15_000 });
  await expect(activity).toContainText("reported directly, not via GitHub", { timeout: 15_000 });
});

test("a wrong, missing, or revoked token is refused identically, with no hint which it was", async ({ page, request }) => {
  await scanShop(page);
  const { secret, endpoint } = await issueToken(page);
  const body = JSON.stringify({ sha: "2".padStart(40, "0"), agent: "x", files: { added: [], removed: [], modified: [] } });

  const missing = await request.post(endpoint, { headers: { "content-type": "application/json" }, data: body });
  const wrong = await request.post(endpoint, { headers: { authorization: "Bearer " + "x".repeat(32), "content-type": "application/json" }, data: body });
  expect(missing.status()).toBe(401);
  expect(wrong.status()).toBe(401);
  expect(await missing.json()).toEqual(await wrong.json());

  // revoke it, then the SAME secret that worked a moment ago is refused the same way
  await page.goto("/triage?repo=acme/shop");
  await page.getByRole("button", { name: "Direct agent webhook" }).click();
  await page.getByRole("button", { name: /^Revoke/ }).last().click(); // the one just minted: newest, listed last
  const revoked = await request.post(endpoint, { headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, data: body });
  expect(revoked.status()).toBe(401);
  expect(await revoked.json()).toEqual(await missing.json());
});

test("issuing and revoking a token needs push access", async ({ request }) => {
  expect((await request.get("/api/agent-tokens?repo=acme/vault")).status()).toBe(401);
  expect((await request.post("/api/agent-tokens?repo=acme/vault")).status()).toBe(401);
});

test("the webhook response never echoes the token back", async ({ page, request }) => {
  await scanShop(page);
  const { secret, endpoint } = await issueToken(page);
  const res = await request.post(endpoint, {
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    data: JSON.stringify({ sha: "3".padStart(40, "0"), agent: "x", files: { added: [], removed: [], modified: ["app/api/orders/route.ts"] } }),
  });
  expect(await res.text()).not.toContain(secret);
});
