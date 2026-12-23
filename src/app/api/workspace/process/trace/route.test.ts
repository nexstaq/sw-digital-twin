import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TwinGraph } from "@/lib/graph/types";
import { memoryPersist } from "@/lib/persist/memory";
import { parseWorkspace } from "@/lib/workspace/parse";

vi.mock("@/lib/persist", () => ({ persist: () => store }));
vi.mock("@/lib/auth/viewer", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/viewer")>()), authorizeRepo: vi.fn() }));

import { authorizeRepo } from "@/lib/auth/viewer";
import { GET } from "./route";

let store = memoryPersist();
const HOME = "nexstaq/ledger", VAULT = "nexstaq/vault";
const ws = parseWorkspace(`name: P\napps:\n  - { id: ledger, name: Ledger, repos: [${HOME}] }\n  - { id: vault, name: Vault, repos: [${VAULT}] }\n`).workspace!;
const graph = (repo: string, workspace?: TwinGraph["workspace"]): TwinGraph => ({ repo, deploys: [], nodes: [], edges: [], workspace });
const TR = "d".repeat(32);
const get = (q = "") => GET(new Request(`http://x/api/workspace/process/trace?home=${HOME}${q}`, { headers: { cookie: "s=1" } }));
const allow = (read: string[]) => vi.mocked(authorizeRepo).mockImplementation(async (_r, repo) => (read.includes(repo) ? ({ ok: true, private: false, login: "ada" } as never) : { ok: false, status: 403, message: "no" }));

describe("/api/workspace/process/trace", () => {
  beforeEach(async () => {
    vi.mocked(authorizeRepo).mockReset(); process.env.TWIN_WORKSPACES = "1"; process.env.TWIN_TRACE_HOPS = "1"; store = memoryPersist();
    await store.putSnapshot(HOME, { sha: "x", createdAt: 1, graph: graph(HOME, ws) });
    await store.putSnapshot(VAULT, { sha: "x", createdAt: 1, graph: graph(VAULT) });
    const now = Date.now();
    await store.putHops(HOME, [{ trace: TR, span: "1".repeat(16), service: "a", kind: "server", op: "GET /api/x", start: now - 1000, dur: 5, error: false }], now);
    await store.putHops(VAULT, [{ trace: TR, span: "2".repeat(16), service: "v", kind: "server", op: "GET /secret-route", start: now - 900, dur: 5, error: false }], now);
  });

  it("says it is switched off unless TWIN_TRACE_HOPS=1", async () => {
    delete process.env.TWIN_TRACE_HOPS; allow([HOME, VAULT]);
    expect(await (await get(`&trace=${TR}`)).json()).toEqual({ enabled: false });
  });
  it("lists recent traces and follows one, using only repositories the viewer can read", async () => {
    allow([HOME]);
    const recent = await (await get()).json();
    expect(recent.recent).toEqual([expect.objectContaining({ trace: TR, spans: 1, repos: 1 })]);
    const r = await (await get(`&trace=${TR}`)).json();
    expect(r.result.spans.map((s: { op: string }) => s.op)).toEqual(["GET /api/x"]);
    expect(JSON.stringify(r)).not.toContain("secret-route");
    allow([HOME, VAULT]);
    expect((await (await get(`&trace=${TR}`)).json()).result.spans).toHaveLength(2);
  });
  it("refuses a workspace the viewer cannot reach", async () => {
    allow([]);
    expect((await get(`&trace=${TR}`)).status).toBeGreaterThanOrEqual(403);
  });
});
