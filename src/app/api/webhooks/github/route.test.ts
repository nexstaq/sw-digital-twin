import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/github/app", () => ({ tokenFor: vi.fn(async () => "tok") }));
vi.mock("@/lib/security/incremental", () => ({ runIncrementalScan: vi.fn(async () => ({ repo: "acme/shop" })) }));

import { tokenFor } from "@/lib/github/app";
import { runIncrementalScan } from "@/lib/security/incremental";
import { POST } from "./route";

const SECRET = "whsec";
const sign = (body: string) => `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;

const send = (body: unknown, o: { event?: string; sig?: string | null; raw?: string } = {}) => {
  const raw = o.raw ?? JSON.stringify(body);
  const headers: Record<string, string> = { "content-type": "application/json", "x-github-event": o.event ?? "push" };
  if (o.sig !== null) headers["x-hub-signature-256"] = o.sig ?? sign(raw);
  return POST(new Request("http://x/api/webhooks/github", { method: "POST", headers, body: raw }));
};

const push = (over: Record<string, unknown> = {}) => ({
  ref: "refs/heads/main", after: "a".repeat(40),
  repository: { full_name: "acme/shop", default_branch: "main" },
  commits: [{ added: ["new.ts"], removed: [], modified: [] }],
  ...over,
});

describe("POST /api/webhooks/github", () => {
  beforeEach(() => { process.env.GITHUB_WEBHOOK_SECRET = SECRET; vi.mocked(runIncrementalScan).mockClear(); vi.mocked(tokenFor).mockClear(); });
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

  it("a push to the default branch triggers an incremental scan with the right repo, sha, token and files", async () => {
    const r = await send(push());
    expect(r.status).toBe(202);
    expect(await r.json()).toMatchObject({ ok: true, repo: "acme/shop", incremental: { ran: true } });
    expect(tokenFor).toHaveBeenCalledWith("acme/shop");
    expect(runIncrementalScan).toHaveBeenCalledWith({ repo: "acme/shop", sha: "a".repeat(40), token: "tok", files: { added: ["new.ts"], removed: [], modified: [] } });
  });
  it("a push to a non-default branch never triggers a scan", async () => {
    const r = await send(push({ ref: "refs/heads/feature" }));
    expect(await r.json()).toMatchObject({ incremental: { ran: false } });
    expect(runIncrementalScan).not.toHaveBeenCalled();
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
