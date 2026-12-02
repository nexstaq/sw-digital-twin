import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryPersist } from "@/lib/persist/memory";
import { resetRateLimits } from "@/lib/security/ratelimit";
import { hashSecret, newSecret } from "@/lib/share/token";

vi.mock("@/lib/github/app", () => ({ tokenFor: vi.fn(async () => "tok") }));
vi.mock("@/lib/github/bus", () => ({ poke: vi.fn() }));
vi.mock("@/lib/persist", () => ({ persist: () => store }));
vi.mock("@/lib/security/incremental", () => ({ runIncrementalScan: vi.fn(async () => ({ repo: "acme/shop", sha: "a".repeat(40), changedFiles: ["x.ts"], affectedNodes: [], newOrChanged: [], fixed: [] })) }));

import { tokenFor } from "@/lib/github/app";
import { poke } from "@/lib/github/bus";
import { runIncrementalScan } from "@/lib/security/incremental";
import { POST } from "./route";

let store = memoryPersist();
const SHA = "a".repeat(40);
const SECRET = newSecret();

const call = (o: { repo?: string; auth?: string | null; body?: unknown } = {}) =>
  POST(new Request(`http://x/api/webhooks/agent?repo=${encodeURIComponent(o.repo ?? "acme/shop")}`, {
    method: "POST",
    headers: { ...(o.auth !== null ? { authorization: o.auth ?? `Bearer ${SECRET}` } : {}), "content-type": "application/json" },
    body: JSON.stringify(o.body ?? { sha: SHA, agent: "Devin", files: { added: ["a.ts"], removed: [], modified: [] } }),
  }));

describe("POST /api/webhooks/agent", () => {
  beforeEach(async () => {
    resetRateLimits();
    store = memoryPersist();
    for (const m of [runIncrementalScan, tokenFor, poke]) vi.mocked(m).mockClear();
    await store.addAgentToken("acme/shop", { id: "t1", hash: hashSecret(SECRET), createdBy: "alice", createdAt: 1 });
  });

  it("a missing, wrong, and revoked token all get the exact same refusal", async () => {
    const missingRes = await call({ auth: null });
    const wrongRes = await call({ auth: `Bearer ${newSecret()}` });
    expect(missingRes.status).toBe(401);
    expect(wrongRes.status).toBe(401);
    const missing = await missingRes.json();
    expect(await wrongRes.json()).toEqual(missing);

    await store.revokeAgentToken("acme/shop", "t1", Date.now());
    const revokedRes = await call();
    expect(revokedRes.status).toBe(401);
    expect(await revokedRes.json()).toEqual(missing);
  });

  it("never echoes the token back in any response", async () => {
    const r = await call({ auth: `Bearer ${newSecret()}` });
    const text = await r.text();
    expect(text).not.toContain(SECRET);
  });

  it("a token minted for one repo never works against another, even with the exact same secret", async () => {
    expect((await call({ repo: "acme/other" })).status).toBe(401); // this secret is a live token for acme/shop only
  });

  it("a valid token runs the same incremental pipeline Y1's own webhook uses, and pokes the live feed", async () => {
    const r = await call();
    expect(r.status).toBe(202);
    const body = await r.json();
    expect(body.incremental).toEqual({ ran: true });
    expect(runIncrementalScan).toHaveBeenCalledWith({ repo: "acme/shop", sha: SHA, token: "tok", files: { added: ["a.ts"], removed: [], modified: [] } });
    expect(poke).toHaveBeenCalledWith("acme/shop");
  });

  it("tags the triage event with the caller's own agent name and the agent-webhook source, not a GitHub push", async () => {
    await call({ body: { sha: SHA, agent: "My Local Agent", files: { added: ["a.ts"], removed: [], modified: [] } } });
    const e = (await store.getTriageEvents("acme/shop")).at(-1)!;
    expect(e.agent).toEqual({ name: "My Local Agent", confidence: "high" });
    expect(e.source).toBe("agent-webhook");
    expect(e.kind).toBe("push");
  });

  it("rejects a malformed body: a bad sha, a missing agent name, or an unknown field", async () => {
    for (const bad of [{ sha: "not-a-sha", agent: "a", files: { added: [], removed: [], modified: [] } }, { sha: SHA, files: { added: [], removed: [], modified: [] } }, { sha: SHA, agent: "a", files: { added: [], removed: [], modified: [] }, extra: 1 }]) {
      expect((await call({ body: bad })).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it("with no touched files, does nothing (not even a token clone), but still answers 202", async () => {
    const r = await call({ body: { sha: SHA, agent: "a", files: { added: [], removed: [], modified: [] } } });
    expect(r.status).toBe(202);
    expect(runIncrementalScan).not.toHaveBeenCalled();
    expect(tokenFor).not.toHaveBeenCalled();
  });

  it("an incremental-scan failure is reported, not thrown, and never 500s", async () => {
    vi.mocked(runIncrementalScan).mockRejectedValueOnce(new Error("clone failed"));
    const r = await call();
    expect(r.status).toBe(202);
    expect((await r.json()).incremental).toEqual({ ran: false, error: "clone failed" });
  });

  it("refuses a repo name it cannot parse, before ever checking the token", async () => {
    const r = await call({ repo: "" });
    expect(r.status).toBe(400);
  });
});
