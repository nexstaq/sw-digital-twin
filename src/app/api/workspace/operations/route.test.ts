import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TwinGraph } from "@/lib/graph/types";
import { memoryPersist } from "@/lib/persist/memory";
import { parseWorkspace } from "@/lib/workspace/parse";

vi.mock("@/lib/persist", () => ({ persist: () => store }));
vi.mock("@/lib/auth/viewer", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/viewer")>()), authorizeRepo: vi.fn() }));

import { authorizeRepo } from "@/lib/auth/viewer";
import { GET } from "./route";

let store = memoryPersist();
const HOME = "nexstaq/sw-digital-twin";
const WEB = "nexstaq/vaanam-web";
const g = (repo: string, workspace?: TwinGraph["workspace"]): TwinGraph => ({ repo, deploys: [], edges: [], workspace, nodes: [{ id: "pkg:app", level: 0, kind: "service", label: "app", summary: "", state: "unknown", score: 0.5, spark: [], reasons: [], evidence: [{ path: "." }], criticality: 2 }] });
const ws = parseWorkspace(`name: P\napps:\n  - { id: twin, name: Twin, repos: [${HOME}] }\n  - { id: vaanam, name: Vaanam, repos: [${WEB}] }\n`).workspace!;
const allow = (...ok: string[]) => vi.mocked(authorizeRepo).mockImplementation(async (_r, repo) => (ok.includes(repo) ? ({ ok: true, private: false } as never) : { ok: false, status: 403, message: "no" }));
const get = () => GET(new Request(`http://x/api/workspace/operations?home=${HOME}`));

describe("GET /api/workspace/operations", () => {
  beforeEach(async () => {
    store = memoryPersist();
    vi.mocked(authorizeRepo).mockReset();
    process.env.TWIN_WORKSPACES = "1";
    await store.putSnapshot(HOME, { sha: "s1", createdAt: 1, graph: g(HOME, ws) });
    await store.putSnapshot(WEB, { sha: "s2", createdAt: 1, graph: g(WEB) });
    const ts = Math.floor(Date.now() / 300_000) * 300_000;
    await store.putBuckets(WEB, [{ source: "otlp-metric", key: "vaanam-web|active_users", ts, p95Ms: 321 }, { source: "otlp", key: "vaanam-web", ts, requests: 12, errors: 0, p95Ms: 90 }]);
    await store.putBuckets(HOME, [{ source: "otlp", key: "twin", ts, requests: 3, errors: 0, p95Ms: 40 }]);
  });

  it("is off unless the switch is on", async () => {
    delete process.env.TWIN_WORKSPACES;
    expect((await get()).status).toBe(404);
  });
  it("gives each app the numbers of the repositories the viewer can read", async () => {
    allow(HOME, WEB);
    const j = await (await get()).json();
    expect(j.apps.map((a: { id: string; usersNow: number | null; requestsPerMin: number | null }) => [a.id, a.usersNow, a.requestsPerMin])).toEqual([["twin", null, 3], ["vaanam", 321, 12]]);
    expect(j.hidden).toBe(0);
  });
  it("never reads, and never returns, the numbers of a repository the viewer cannot read", async () => {
    allow(HOME);
    const text = await (await get()).text();
    const j = JSON.parse(text);
    expect(j.hidden).toBe(1);
    expect(j.apps[1]).toMatchObject({ id: "vaanam", usersNow: null, requestsPerMin: null, services: [], repos: [{ repo: WEB, status: "restricted" }] });
    // its name is declared in the home repo and may show, with its status; its numbers and services must not
    expect(text).not.toMatch(/321/);
    expect(JSON.stringify(j.apps[1])).not.toMatch(/usersSeries|"service"|"lastSeen"/);
  });
});
