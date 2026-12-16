import { expect, test, type APIRequestContext } from "@playwright/test";
import { mapRepo, signIn } from "./helpers";

/** Phase 4: a recorded build session is saved as the hook reports it, and replays on the same map. Uses acme/fresh (no other spec touches it). */
async function post(request: APIRequestContext, secret: string, body: object) {
  const res = await request.post("/api/live/events?repo=acme/fresh", { headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, data: JSON.stringify(body) });
  expect(res.status()).toBe(202);
}

test("a session the hook reports is recorded, listed, and replays on the map with a scrubber", async ({ page, request }) => {
  await signIn(page);
  await mapRepo(page, "acme/fresh");

  const minted = await page.request.post("/api/agent-tokens?repo=acme/fresh", { data: { label: "replay e2e" } });
  expect(minted.status()).toBe(201);
  const { secret } = (await minted.json()) as { secret: string };

  await post(request, secret, { session: "rec-1", kind: "session_start" });
  await post(request, secret, { session: "rec-1", kind: "tool", tool: "Write", op: "write", path: "app/api/orders/route.ts" });
  await post(request, secret, { session: "rec-1", kind: "tool", tool: "Edit", op: "edit", path: "app/api/orders/route.ts" });
  await post(request, secret, { session: "rec-1", kind: "session_end" });

  // maintainers only: the list is refused without a session
  expect((await request.get("/api/live/recordings?repo=acme/fresh")).status()).toBeGreaterThanOrEqual(401);
  const list = (await (await page.request.get("/api/live/recordings?repo=acme/fresh")).json()) as { recordings: { id: string; events: number; writes: number; ended: boolean }[] };
  expect(list.recordings.find((r) => r.id === "rec-1")).toMatchObject({ events: 4, writes: 2, ended: true });
  expect((await page.request.get("/api/live/recordings?repo=acme/fresh&id=nope")).status()).toBe(404);

  await page.goto("/scan?repo=acme/fresh");
  await page.getByRole("button", { name: "Replay a session" }).click();
  await page.getByRole("button", { name: /2 edits · \d+ agents?/ }).first().click();
  const replay = page.getByRole("group", { name: "Session replay" });
  await expect(replay).toBeVisible();
  await expect(replay).toContainText("Replaying a recording, not live");

  // scrub to the very start: nothing has happened yet; to the end: both edits are in the feed
  const slider = replay.getByRole("slider", { name: "Replay time" });
  await replay.getByRole("button", { name: /Pause/ }).click().catch(() => {}); // it starts playing; stop it before scrubbing
  await slider.fill(await slider.getAttribute("min") as string);
  await expect(page.getByText(/edited .*orders/)).toHaveCount(0);
  await slider.fill(await slider.getAttribute("max") as string);
  await expect(page.getByText(/edited .*orders/).first()).toBeVisible(); // the same change feed the live view uses, now fed by the recording
  // "where the work is": the folder the edits landed in, with how many files and edits, drawn on the map; click it for its files
  const work = page.getByRole("region", { name: "Where the work is" });
  await expect(work).toContainText("app/api/");
  await expect(work).toContainText("1 file · 2 edits");
  await work.getByRole("button", { name: /orders.*1 file · 2 edits/ }).click();
  await expect(work.getByRole("region", { name: "Changed files" })).toContainText("app/api/orders/route.ts");
  // an edited block names the files behind "N files edited": jump to it from the change list and its drawer lists them, with who wrote them
  await page.getByRole("button", { name: /edited .*orders/ }).first().click();
  const files = page.getByRole("region", { name: "Changed files" });
  await expect(files).toContainText("app/api/orders/route.ts");
  await expect(files).toContainText("main ×2");
  // the build flow: one lane for main with its two writes as marks, and the replay cursor on it
  await page.getByRole("button", { name: /Build flow/ }).click();
  const flow = page.getByRole("figure", { name: /Build flow/ });
  await expect(flow).toBeVisible();
  await expect(flow.getByRole("group", { name: "main lane" })).toBeVisible();
  await expect(flow.getByTitle(/POST \/api\/orders · /).first()).toBeVisible();
  await page.getByRole("button", { name: "Close build flow" }).click();
  await expect(flow).toHaveCount(0);
  // the live-operations ticker and the per-agent chips on the block are fed by the same recording
  await expect(page.getByText("Live operations")).toBeVisible();
  await expect(page.getByText(/edited .*orders/).first()).toBeVisible();
  await expect(page.getByTitle(/main wrote 2 times here/).first()).toBeVisible();
  // the impact card summarises the session up to the scrubber: it appears with the edit and is gone again at the start
  const impact = page.getByRole("region", { name: "Session impact" });
  await expect(impact).toContainText("Impact so far");
  await expect(impact).toContainText("blocks touched");
  await expect(impact).toContainText(/2 writes in 1 file/);
  await slider.fill(await slider.getAttribute("min") as string);
  await expect(page.getByText(/edited .*orders/)).toHaveCount(0); // and it goes away again when scrubbed back
  await expect(impact).toHaveCount(0);

  await page.getByRole("button", { name: "Back to live" }).click();
  await expect(page.getByRole("group", { name: "Session replay" })).toHaveCount(0);
});

test("the build flow gives two parallel subagents of the same type their own lanes", async ({ page, request }) => {
  await signIn(page);
  await mapRepo(page, "acme/fresh");
  const minted = await page.request.post("/api/agent-tokens?repo=acme/fresh", { data: { label: "flow e2e" } });
  const { secret } = (await minted.json()) as { secret: string };

  const s = "par-1";
  await post(request, secret, { session: s, kind: "session_start" });
  await post(request, secret, { session: s, kind: "tool", tool: "Agent", op: "other", label: "Build the orders model", spawns: "a1" });
  await post(request, secret, { session: s, kind: "tool", tool: "Agent", op: "other", label: "Build the orders panel", spawns: "a2" });
  await post(request, secret, { session: s, kind: "subagent_start", agent: "general-purpose", agentId: "a1" });
  await post(request, secret, { session: s, kind: "subagent_start", agent: "general-purpose", agentId: "a2" });
  await post(request, secret, { session: s, kind: "tool", agent: "general-purpose", agentId: "a1", tool: "Write", op: "write", path: "app/api/orders/route.ts" });
  await post(request, secret, { session: s, kind: "tool", agent: "general-purpose", agentId: "a2", tool: "Edit", op: "edit", path: "app/api/orders/route.ts" });
  await post(request, secret, { session: s, kind: "tool", agent: "general-purpose", agentId: "a2", tool: "Skill", op: "other", label: "vercel:deploy" });
  await post(request, secret, { session: s, kind: "tool", tool: "Edit", op: "edit", path: "app/api/orders/route.ts" });
  await post(request, secret, { session: s, kind: "subagent_stop", agent: "general-purpose", agentId: "a1" });
  await post(request, secret, { session: s, kind: "subagent_stop", agent: "general-purpose", agentId: "a2" });
  await post(request, secret, { session: s, kind: "session_end" });

  await page.goto("/scan?repo=acme/fresh");
  await page.getByRole("button", { name: "Replay a session" }).click();
  await page.getByRole("button", { name: /3 edits · \d+ agents?/ }).first().click();
  await page.getByRole("button", { name: /Build flow/ }).click();
  const flow = page.getByRole("figure", { name: /Build flow/ });
  await expect(flow.getByRole("group", { name: "main lane" })).toBeVisible();
  await expect(flow.getByRole("group", { name: "general-purpose lane" })).toHaveCount(2); // same type, two lanes
  await expect(page.getByText(/3 agents · 3 writes/)).toBeVisible();
  // traceability: each lane says what its subagent was started to do (tied by id, so same-type lanes are told apart), and which skill it used
  await expect(flow.getByRole("group", { name: "general-purpose lane" }).first()).toBeVisible();
  await expect(flow.getByText("Build the orders model")).toBeVisible();
  await expect(flow.getByText("Build the orders panel")).toBeVisible();
  await expect(flow.getByText("skill · vercel:deploy")).toBeVisible();
});

test("the map offers to connect a project's Claude Code: mints a token and shows the exact command for this repo", async ({ page }) => {
  await signIn(page);
  await mapRepo(page, "acme/fresh");
  await page.getByRole("button", { name: /Connect a project/ }).click();
  await page.getByRole("button", { name: "Create a token and show the command" }).click();
  const cmd = page.getByLabel("Connect command");
  await expect(cmd).toContainText("--repo acme/fresh");
  await expect(cmd).toContainText("sw-twin-connect.mjs");
  await expect(cmd).toContainText(/TWIN_TOKEN=[A-Za-z0-9_-]{32} /); // the token goes in the environment, not on the command line
});
