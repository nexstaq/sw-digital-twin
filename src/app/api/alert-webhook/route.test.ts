import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryPersist } from "@/lib/persist/memory";
import { resetRateLimits } from "@/lib/security/ratelimit";

vi.mock("@/lib/persist", () => ({ persist: () => store }));
vi.mock("@/lib/auth/viewer", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/viewer")>()), authorizeRepo: vi.fn() }));

import { authorizeRepo } from "@/lib/auth/viewer";
import { DELETE, GET, POST } from "./route";

let store = memoryPersist();
const REPO = "acme/shop";
const url = (qs = "") => `http://x/api/alert-webhook?repo=${REPO}${qs}`;
const get = () => GET(new Request(url()));
const post = (body: unknown) => POST(new Request(url(), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
const del = () => DELETE(new Request(url(), { method: "DELETE" }));

describe("alert-webhook config API", () => {
  beforeEach(() => {
    resetRateLimits();
    store = memoryPersist();
    vi.mocked(authorizeRepo).mockReset();
  });

  it("needs push access for every verb", async () => {
    vi.mocked(authorizeRepo).mockResolvedValue({ ok: false, status: 403, message: "no" });
    expect((await get()).status).toBe(403);
    expect((await post({ url: "https://example.com/hook" })).status).toBe(403);
    expect((await del()).status).toBe(403);
  });

  it("creates a webhook: the secret comes back once, GET never returns it", async () => {
    vi.mocked(authorizeRepo).mockResolvedValue({ ok: true, login: "alice", private: true });
    const r = await post({ url: "https://example.com/hook" });
    expect(r.status).toBe(201);
    const body = await r.json();
    expect(typeof body.secret).toBe("string");
    expect(body.webhook).toEqual({ url: "https://example.com/hook", createdBy: "alice", createdAt: expect.any(Number) });

    const got = await (await get()).json();
    expect(got.webhook).toEqual(body.webhook);
    expect(JSON.stringify(got)).not.toContain(body.secret);

    const stored = await store.getAlertWebhook(REPO);
    expect(stored!.secret).toBe(body.secret);
  });

  it("rejects an http URL, embedded credentials, or a raw IP", async () => {
    vi.mocked(authorizeRepo).mockResolvedValue({ ok: true, login: "alice", private: true });
    for (const bad of ["http://example.com/hook", "https://user:pass@example.com/hook", "https://127.0.0.1/hook"]) {
      expect((await post({ url: bad })).status, bad).toBe(400);
    }
  });

  it("GET with no webhook configured returns null, not an error", async () => {
    vi.mocked(authorizeRepo).mockResolvedValue({ ok: true, login: "alice", private: true });
    expect((await get().then((r) => r.json())).webhook).toBeNull();
  });

  it("creating again replaces the previous webhook outright, resetting its last-alerted state", async () => {
    vi.mocked(authorizeRepo).mockResolvedValue({ ok: true, login: "alice", private: true });
    await store.putAlertWebhook(REPO, { url: "https://old.example.com/hook", secret: "old", createdBy: "alice", createdAt: 1, lastStates: { "otlp:api": "failing" } });
    await post({ url: "https://new.example.com/hook" });
    const stored = await store.getAlertWebhook(REPO);
    expect(stored?.url).toBe("https://new.example.com/hook");
    expect(stored?.lastStates).toEqual({});
  });

  it("deletes the webhook", async () => {
    vi.mocked(authorizeRepo).mockResolvedValue({ ok: true, login: "alice", private: true });
    await post({ url: "https://example.com/hook" });
    expect((await del()).status).toBe(200);
    expect(await store.getAlertWebhook(REPO)).toBeNull();
  });
});
