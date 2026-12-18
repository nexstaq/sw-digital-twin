import { expect, test } from "@playwright/test";
import { errorBox, mapRepo, tile, tiles, watchProblems } from "./helpers";

test("paste a repo URL, read the verdict, and drill down to the failing step", async ({ page }) => {
  const problems = watchProblems(page);
  await mapRepo(page, "acme/shop");

  // L0: the whole system in a handful of blocks, with a verdict anyone can read
  await expect(page.getByText("NO-GO").first()).toBeVisible();
  await expect(tile(page, "CI/CD pipelines")).toContainText("CI is failing");
  expect(await tiles(page).count()).toBeGreaterThanOrEqual(4);

  // L1: open the failing block from its drawer
  await tile(page, "CI/CD pipelines").click();
  await expect(page.locator("aside")).toContainText("Failing");
  await page.getByRole("button", { name: /Open \d+ inner parts/ }).click();
  await expect(tile(page, "Latest run failed")).toBeVisible();
  await expect(page.getByRole("navigation").getByText("CI/CD pipelines")).toBeVisible(); // the breadcrumb

  // L2: double-clicking the workflow opens its jobs; the failing job names the failing step
  await tile(page, "Latest run failed").dblclick();
  const failing = tile(page, "Run unit tests");
  await expect(failing).toBeVisible();
  await expect(failing).toContainText("failed");
  await expect(tile(page, "lint")).not.toContainText("failed");
  await failing.click();
  await expect(page.locator("aside")).toContainText("Run unit tests");

  // the drill-down is a URL, so it can be shared
  expect(page.url()).toContain("z=");
  expect(problems).toEqual([]);
});

test("an unknown repository gives a clear message, not a blank page", async ({ page }) => {
  await page.goto("/scan");
  await page.getByLabel("GitHub repository").fill("acme/does-not-exist");
  await page.getByRole("button", { name: "Map it" }).click();
  await expect(errorBox(page)).toContainText(/private|name is wrong|sign in/i);
  await expect(tiles(page)).toHaveCount(0);
});

test("a malformed repository is refused before anything is fetched", async ({ page }) => {
  await page.goto("/scan");
  await page.getByLabel("GitHub repository").fill("not a repo!!");
  await page.getByRole("button", { name: "Map it" }).click();
  await expect(errorBox(page)).toContainText(/owner\/repo/);
});

test("the Ask-AI box says plainly when AI is off, rather than failing silently", async ({ page }) => {
  await mapRepo(page, "acme/shop");
  await tile(page, "CI/CD pipelines").click();
  await page.getByLabel("Ask AI about this node").fill("what should I check first?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.locator("aside").getByRole("alert")).toContainText(/AI|off|Set/i);
});

test("the Architecture lens places blocks by role, in layers, and says what it guessed", async ({ page }) => {
  const problems = watchProblems(page);
  await mapRepo(page, "acme/shop");
  await page.getByRole("tab", { name: "Architecture" }).click();

  // every block now says what it is and whether it is public, internal or third-party
  await expect(tile(page, "CI/CD pipelines")).toContainText("Pipeline · internal");
  const roles = await tiles(page).allInnerTexts();
  expect(roles.some((t) => /Data store · internal|External service · third-party/.test(t))).toBe(true);

  // lanes run left to right: the delivery pipeline sits to the right of the data lane
  const box = async (name: string) => (await tile(page, name).boundingBox())!;
  const data = tiles(page).filter({ hasText: /Data store/ }).first();
  if (await data.count()) expect((await box("CI/CD pipelines")).x).toBeGreaterThan((await data.boundingBox())!.x);
  expect(problems).toEqual([]);
});

test("clicking a link in the Architecture lens shows which file proves it", async ({ page }) => {
  await mapRepo(page, "acme/shop");
  await expect(tile(page, "Data & messaging")).toBeVisible(); // the other lenses keep the group box
  await page.getByRole("tab", { name: "Architecture" }).click();
  // the fixture's src/orders.ts writes to Postgres and calls a ledger over HTTP: both links carry that evidence
  // the data store and the ledger are blocks of their own, with the link going to them, not to a "Data & messaging" box
  await expect(tile(page, "PostgreSQL")).toContainText("Data store · internal");
  await expect(tile(page, "Data & messaging")).toHaveCount(0);
  const labels = page.locator(".react-flow__edge-text, .react-flow__edge text");
  await expect(labels.filter({ hasText: /writes|HTTP/ }).first()).toBeAttached();
  const edges = page.locator(".react-flow__edge");
  let card = false;
  for (let i = 0; i < (await edges.count()) && !card; i++) {
    await edges.nth(i).click({ force: true }).catch(() => {});
    card = await page.getByTestId("edge-evidence").isVisible().catch(() => false);
  }
  expect(card).toBe(true);
  await expect(page.getByTestId("edge-evidence")).toContainText(/src\/orders\.ts:\d+/);
});

test("flows: pick one and its path is numbered on the map, each step citing a file", async ({ page }) => {
  await mapRepo(page, "acme/flows");
  await page.getByRole("tab", { name: "Architecture" }).click();
  const picker = page.getByTestId("flow-picker");
  await expect(picker).toContainText(/Flows \(\d+\)/);
  await picker.getByRole("button", { name: /Flows/ }).click();

  // found in the code: the route's own file writes to Postgres and calls the ledger
  await picker.getByRole("button", { name: /POST \/api\/ledger/ }).click();
  await expect(picker.locator("ol li")).toHaveCount(4); // route, service, PostgreSQL, ledger
  await expect(page.getByTestId("flow-step")).toHaveCount(3); // the route sits inside the app block, which carries step 1
  await expect(picker).toContainText("app/api/ledger/route.ts");
  await expect(picker).toContainText("writes");

  // declared in .twin/flows.yml, and labelled as such
  await picker.getByRole("button", { name: /Change/ }).click();
  await expect(picker).toContainText("declared in .twin/flows.yml");
  await picker.getByRole("button", { name: /A customer pays/ }).click();
  await expect(page.getByTestId("flow-step")).toHaveCount(2);
  await picker.getByRole("button", { name: "Clear" }).click();
  await expect(page.getByTestId("flow-step")).toHaveCount(0);
});

test("observed flows: telemetry turns steps from not seen to seen, and no span is kept", async ({ page, request }) => {
  const now = Date.now();
  const attrs = (o: Record<string, string>) => ({ attributes: Object.entries(o).map(([key, v]) => ({ key, value: { stringValue: v } })) });
  const post = (spans: unknown[]) => request.post("/api/otlp/v1/traces", {
    headers: { authorization: "Bearer e2e-otlp-key", "x-twin-repo": "acme/flows", "content-type": "application/json" },
    data: JSON.stringify({ resourceSpans: [{ resource: { attributes: [{ key: "service.name", value: { stringValue: "acme-shop" } }] }, scopeSpans: [{ spans }] }] }),
  });
  const span = (kind: number, a: Record<string, string>) => ({ startTimeUnixNano: `${now}000000`, endTimeUnixNano: `${now + 20}000000`, kind, ...attrs(a) });

  // the route and the database are seen; the ledger is not
  expect((await post([span(2, { "http.route": "/api/ledger", "http.request.method": "POST", "enduser.id": "u-1" }), span(3, { "db.system": "postgresql", "db.statement": "SELECT 1" })])).ok()).toBe(true);
  const open = async () => {
    await mapRepo(page, "acme/flows");
    await page.getByRole("tab", { name: "Architecture" }).click();
    const picker = page.getByTestId("flow-picker");
    await picker.getByRole("button", { name: /Flows/ }).click();
    await picker.getByRole("button", { name: /POST \/api\/ledger/ }).click();
    return picker;
  };
  let picker = await open();
  await expect(page.getByTestId("flow-observed")).toContainText(/(3 of 4 steps seen|All 4 steps seen)/);
  await expect(picker.getByTestId("step-seen").first()).toBeVisible();

  // the ledger is called: every step is now seen
  expect((await post([span(3, { "server.address": "api.acme-ledger.io", "url.full": "https://api.acme-ledger.io/v1?token=SECRET" })])).ok()).toBe(true);
  picker = await open();
  await expect(page.getByTestId("flow-observed")).toContainText("All 4 steps seen");
  await expect(picker.getByTestId("step-seen")).toHaveCount(4);

  // what the app returns about those links holds totals only
  const j = await (await page.request.get("/api/observed?repo=acme/flows")).text();
  expect(j).toContain("postgresql");
  for (const secret of ["SELECT 1", "SECRET", "u-1", "url.full"]) expect(j).not.toContain(secret);
});
