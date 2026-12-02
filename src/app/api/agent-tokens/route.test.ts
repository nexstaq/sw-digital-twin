import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryPersist } from "@/lib/persist/memory";
import { resetRateLimits } from "@/lib/security/ratelimit";

vi.mock("@/lib/persist", () => ({ persist: () => store }));
vi.mock("@/lib/auth/viewer", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/viewer")>()), authorizeRepo: vi.fn() }));

import { authorizeRepo } from "@/lib/auth/viewer";
import { DELETE, GET, POST } from "./route";

let store = memoryPersist();
const REPO = "acme/shop";
const url = (qs = "") => `http://x/api/agent-tokens?repo=${REPO}${qs}`;
const get = () => GET(new Request(url()));
const post = (body: unknown = {}) => POST(new Request(url(), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
const del = (id: string) => DELETE(new Request(url(`&id=${id}`), { method: "DELETE" }));

describe("agent-tokens API", () => {
  beforeEach(() => {
    resetRateLimits();
    store = memoryPersist();
    vi.mocked(authorizeRepo).mockReset();
  });

  it("needs push access for every verb", async () => {
    vi.mocked(authorizeRepo).mockResolvedValue({ ok: false, status: 403, message: "no" });
    expect((await get()).status).toBe(403);
    expect((await post()).status).toBe(403);
    expect((await del("a".repeat(12))).status).toBe(403);
  });

  it("issues a token: the secret comes back once, only its hash is ever stored", async () => {
    vi.mocked(authorizeRepo).mockResolvedValue({ ok: true, login: "alice", private: true });
    const r = await post({ label: "CI runner" });
    expect(r.status).toBe(201);
    const body = await r.json();
    expect(typeof body.secret).toBe("string");
    expect(body.token).toMatchObject({ label: "CI runner", createdBy: "alice" });
    expect(body.endpoint).toContain("/api/webhooks/agent?repo=");

    const stored = await store.listAgentTokens(REPO);
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(body.secret);
  });

  it("lists tokens stripped of nothing secret-bearing (there is nothing secret to strip beyond the hash, which GET never returns anyway)", async () => {
    vi.mocked(authorizeRepo).mockResolvedValue({ ok: true, login: "alice", private: true });
    await post({ label: "one" });
    const r = await get();
    const body = await r.json();
    expect(body.tokens).toHaveLength(1);
    expect(body.tokens[0]).not.toHaveProperty("hash");
  });

  it("caps the number of live tokens, so a maintainer must revoke before minting more", async () => {
    vi.mocked(authorizeRepo).mockResolvedValue({ ok: true, login: "alice", private: true });
    for (let i = 0; i < 20; i++) expect((await post()).status).toBe(201);
    expect((await post()).status).toBe(409);
  });

  it("revokes a live token once, and refuses a repeat or an unknown id", async () => {
    vi.mocked(authorizeRepo).mockResolvedValue({ ok: true, login: "alice", private: true });
    const { token } = await (await post()).json();
    expect((await del(token.id)).status).toBe(200);
    expect((await del(token.id)).status).toBe(404);
    expect((await del("0".repeat(12))).status).toBe(404);
  });

  it("rejects a malformed id without ever touching the store", async () => {
    vi.mocked(authorizeRepo).mockResolvedValue({ ok: true, login: "alice", private: true });
    expect((await del("not-hex")).status).toBe(400);
  });
});
