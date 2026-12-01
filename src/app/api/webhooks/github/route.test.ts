import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/github/app", () => ({ tokenFor: vi.fn(async () => "tok") }));
vi.mock("@/lib/security/incremental", () => ({ runIncrementalScan: vi.fn(async () => ({ repo: "acme/shop", sha: "a".repeat(40), changedFiles: [], affectedNodes: [], newOrChanged: [], fixed: [] })) }));
vi.mock("@/lib/persist", () => ({ persist: () => ({ putTriageEvent: mockPutTriageEvent, getAgentAllowlist: mockGetAgentAllowlist, getGatePolicy: async () => null, getGateOverrides: async () => ({}) }) }));
vi.mock("@/lib/github/checks", () => ({ upsertCheckRun: vi.fn(async () => undefined), upsertPrComment: vi.fn(async () => undefined) }));
vi.mock("@/lib/github/pull-request", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/github/pull-request")>()), prFiles: vi.fn(async () => ({ added: ["new.ts"], removed: [], modified: [] })) }));

import { tokenFor } from "@/lib/github/app";
import { upsertCheckRun, upsertPrComment } from "@/lib/github/checks";
import { prFiles } from "@/lib/github/pull-request";
import { runIncrementalScan } from "@/lib/security/incremental";
import { POST } from "./route";

const mockPutTriageEvent = vi.fn(async () => undefined);
const mockGetAgentAllowlist = vi.fn(async () => [] as string[]);

const SECRET = "whsec";
const SHA = "a".repeat(40);
const sign = (body: string) => `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;

const send = (body: unknown, o: { event?: string; sig?: string | null; raw?: string } = {}) => {
  const raw = o.raw ?? JSON.stringify(body);
  const headers: Record<string, string> = { "content-type": "application/json", "x-github-event": o.event ?? "push" };
  if (o.sig !== null) headers["x-hub-signature-256"] = o.sig ?? sign(raw);
  return POST(new Request("http://x/api/webhooks/github", { method: "POST", headers, body: raw }));
};

const push = (over: Record<string, unknown> = {}) => ({
  ref: "refs/heads/main", after: SHA,
  repository: { full_name: "acme/shop", default_branch: "main" },
  commits: [{ added: ["new.ts"], removed: [], modified: [] }],
  ...over,
});
const pullRequest = (over: Record<string, unknown> = {}) => ({
  action: "synchronize", number: 7,
  pull_request: { head: { sha: SHA } },
  repository: { full_name: "acme/shop" },
  ...over,
});

describe("POST /api/webhooks/github", () => {
  beforeEach(() => {
    process.env.GITHUB_WEBHOOK_SECRET = SECRET;
    for (const m of [runIncrementalScan, tokenFor, upsertCheckRun, upsertPrComment, prFiles, mockPutTriageEvent, mockGetAgentAllowlist]) vi.mocked(m).mockClear();
    mockGetAgentAllowlist.mockResolvedValue([]);
  });
  afterEach(() => { delete process.env.GITHUB_WEBHOOK_SECRET; });

  it("503s when no webhook secret is configured, never falling open", async () => {
    delete process.env.GITHUB_WEBHOOK_SECRET;
    expect((await send(push())).status).toBe(503);
    expect(runIncrementalScan).not.toHaveBeenCalled();
  });
  it("rejects a bad or missing signature", async () => {
    expect((await send(push(), { sig: "sha256=" + "0".repeat(64) })).status).toBe(401);
    expect((await send(push(), { sig: null })).status).toBe(401);
  });
  it("answers ping without touching anything else", async () => {
    const r = await send({}, { event: "ping" });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, pong: true });
    expect(runIncrementalScan).not.toHaveBeenCalled();
  });
  it("rejects invalid JSON", async () => {
    expect((await send({}, { raw: "{not json" })).status).toBe(400);
  });
  it("ignores an event this app does not act on", async () => {
    const r = await send({ repository: { full_name: "acme/shop" } }, { event: "issues" });
    expect(r.status).toBe(202);
    expect(await r.json()).toEqual({ ok: true, ignored: true });
    expect(runIncrementalScan).not.toHaveBeenCalled();
  });

  describe("push", () => {
    it("triggers an incremental scan and a check run, with the right repo, sha, token and files", async () => {
      const r = await send(push());
      expect(r.status).toBe(202);
      expect(await r.json()).toMatchObject({ ok: true, repo: "acme/shop", incremental: { ran: true } });
      expect(tokenFor).toHaveBeenCalledWith("acme/shop");
      expect(runIncrementalScan).toHaveBeenCalledWith({ repo: "acme/shop", sha: SHA, token: "tok", files: { added: ["new.ts"], removed: [], modified: [] } });
      expect(upsertCheckRun).toHaveBeenCalledWith(expect.objectContaining({ repo: "acme/shop", sha: SHA, token: "tok" }));
      expect(upsertPrComment).not.toHaveBeenCalled(); // a push has no PR to comment on
      expect(mockPutTriageEvent).toHaveBeenCalledWith("acme/shop", expect.objectContaining({ kind: "push", sha: SHA }));
    });
    it("tags the feed event with the agent a commit's Co-authored-by trailer names (Z0)", async () => {
      await send(push({ commits: [{ added: ["new.ts"], removed: [], modified: [], message: "fix\n\nCo-authored-by: Claude <noreply@anthropic.com>" }] }));
      expect(mockPutTriageEvent).toHaveBeenCalledWith("acme/shop", expect.objectContaining({ agent: { name: "Claude Code", confidence: "high" } }));
    });
    it("consults the repo's own agent allow-list, which a maintainer can change without a deploy", async () => {
      mockGetAgentAllowlist.mockResolvedValueOnce(["our-internal-bot"]);
      await send(push({ commits: [{ added: ["new.ts"], removed: [], modified: [], author: { username: "our-internal-bot" } }] }));
      expect(mockGetAgentAllowlist).toHaveBeenCalledWith("acme/shop");
      expect(mockPutTriageEvent).toHaveBeenCalledWith("acme/shop", expect.objectContaining({ agent: { name: "our-internal-bot", confidence: "high" } }));
    });
    it("leaves an ordinary human push untagged", async () => {
      await send(push());
      expect(mockPutTriageEvent).toHaveBeenCalledWith("acme/shop", expect.not.objectContaining({ agent: expect.anything() }));
    });
    it("a push to a non-default branch never triggers a scan", async () => {
      const r = await send(push({ ref: "refs/heads/feature" }));
      expect(await r.json()).toMatchObject({ incremental: { ran: false } });
      expect(runIncrementalScan).not.toHaveBeenCalled();
      expect(upsertCheckRun).not.toHaveBeenCalled();
      expect(mockPutTriageEvent).not.toHaveBeenCalled();
    });
    it("a push that touched nothing (an empty merge commit) never triggers a scan", async () => {
      const r = await send(push({ commits: [] }));
      expect(await r.json()).toMatchObject({ incremental: { ran: false } });
      expect(runIncrementalScan).not.toHaveBeenCalled();
    });
    it("an incremental scan failure is reported, not thrown: the delivery still succeeds so GitHub does not hammer retries", async () => {
      vi.mocked(runIncrementalScan).mockRejectedValueOnce(new Error("boom"));
      const r = await send(push());
      expect(r.status).toBe(202);
      expect(await r.json()).toMatchObject({ ok: true, incremental: { ran: false, error: "boom" } });
    });
    it("a non-push handled event (e.g. workflow_run) still pokes but never runs an incremental scan", async () => {
      const r = await send({ repository: { full_name: "acme/shop" } }, { event: "workflow_run" });
      expect(await r.json()).toMatchObject({ ok: true, repo: "acme/shop", incremental: { ran: false } });
      expect(runIncrementalScan).not.toHaveBeenCalled();
    });
    it("never runs an incremental scan for a non-push event, even if its payload happens to carry push-shaped fields", async () => {
      const r = await send(push(), { event: "workflow_run" });
      expect(await r.json()).toMatchObject({ incremental: { ran: false } });
      expect(runIncrementalScan).not.toHaveBeenCalled();
    });
  });

  describe("pull_request", () => {
    it("re-analyzes the PR's current diff without persisting, posts a check run and a PR comment", async () => {
      const r = await send(pullRequest(), { event: "pull_request" });
      expect(r.status).toBe(202);
      expect(await r.json()).toMatchObject({ ok: true, repo: "acme/shop", incremental: { ran: true } });
      expect(prFiles).toHaveBeenCalledWith("acme/shop", 7, "tok");
      expect(runIncrementalScan).toHaveBeenCalledWith({ repo: "acme/shop", sha: SHA, token: "tok", files: { added: ["new.ts"], removed: [], modified: [] }, persist: false });
      expect(upsertCheckRun).toHaveBeenCalledWith(expect.objectContaining({ repo: "acme/shop", sha: SHA }));
      expect(upsertPrComment).toHaveBeenCalledWith(expect.objectContaining({ repo: "acme/shop", prNumber: 7 }));
      expect(mockPutTriageEvent).toHaveBeenCalledWith("acme/shop", expect.objectContaining({ kind: "pull_request", prNumber: 7, sha: SHA }));
    });
    it("tags the feed event from a PR label naming a known agent", async () => {
      await send(pullRequest({ pull_request: { head: { sha: SHA }, labels: [{ name: "copilot" }] } }), { event: "pull_request" });
      expect(mockPutTriageEvent).toHaveBeenCalledWith("acme/shop", expect.objectContaining({ agent: { name: "GitHub Copilot", confidence: "high" } }));
    });
    it("an action that cannot change the diff (closed, labeled) never triggers a scan", async () => {
      const r = await send(pullRequest({ action: "closed" }), { event: "pull_request" });
      expect(await r.json()).toMatchObject({ incremental: { ran: false } });
      expect(runIncrementalScan).not.toHaveBeenCalled();
      expect(upsertCheckRun).not.toHaveBeenCalled();
    });
    it("a PR with no files touched never triggers a scan, but still answers cleanly", async () => {
      vi.mocked(prFiles).mockResolvedValueOnce({ added: [], removed: [], modified: [] });
      const r = await send(pullRequest(), { event: "pull_request" });
      expect(await r.json()).toMatchObject({ incremental: { ran: false } });
      expect(runIncrementalScan).not.toHaveBeenCalled();
    });
    it("a push event never fetches PR files or posts a PR comment", async () => {
      await send(push());
      expect(prFiles).not.toHaveBeenCalled();
      expect(upsertPrComment).not.toHaveBeenCalled();
    });
  });
});
