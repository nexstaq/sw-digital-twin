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
const g = (repo: string, workspace?: TwinGraph["workspace"]): TwinGraph => ({ repo, deploys: [], edges: [], workspace, nodes: [{ id: "pkg:app", level: 0, kind: "service", label: "app", summary: "", state: "unknown", score: 0.5, spark: [], reasons: [], evidence: [{ path: "." }], criticality: 2, role: "service" }] });
const ws = parseWorkspace("name: P\napps:\n  - { id: twin, name: Twin, repos: [nexstaq/sw-digital-twin] }\n  - { id: vaanam, name: Vaanam, repos: [nexstaq/vaanam-web] }\n").workspace!;
const get = (home = HOME) => GET(new Request(`http://x/api/workspace?home=${home}`));
const allow = (...ok: string[]) => vi.mocked(authorizeRepo).mockImplementation(async (_r, repo) => (ok.includes(repo) ? { ok: true, private: false } as never : { ok: false, status: 403, message: "no" }));

describe("GET /api/workspace", () => {
  beforeEach(async () => {
    store = memoryPersist();
    vi.mocked(authorizeRepo).mockReset();
    process.env.TWIN_WORKSPACES = "1";
    await store.putSnapshot(HOME, { sha: "s1", createdAt: 1, graph: g(HOME, ws) });
    await store.putSnapshot("nexstaq/vaanam-web", { sha: "s2", createdAt: 1, graph: g("nexstaq/vaanam-web") });
  });

  it("is off unless the switch is on", async () => {
    delete process.env.TWIN_WORKSPACES;
    expect((await get()).status).toBe(404);
  });
  it("needs read access to the home repository", async () => {
    allow();
    expect((await get()).status).toBe(403);
  });
  it("says so when the home repository declares no workspace", async () => {
    allow("a/plain");
    await store.putSnapshot("a/plain", { sha: "p", createdAt: 1, graph: g("a/plain") });
    const r = await get("a/plain");
    expect(r.status).toBe(404);
    expect((await r.json()).error).toMatch(/\.twin\/workspace\.yml/);
  });
  it("returns every repository to someone who can read all of them", async () => {
    allow(HOME, "nexstaq/vaanam-web");
    const j = await (await get()).json();
    expect(j.apps.map((a: { repos: { status: string }[] }) => a.repos[0].status)).toEqual(["ok", "ok"]);
    expect(j.hidden).toBe(0);
  });
  it("returns a repository the viewer cannot read as restricted, with none of its data", async () => {
    allow(HOME);
    const r = await get();
    const text = await r.text();
    expect(JSON.parse(text).apps[1].repos[0]).toEqual({ repo: "nexstaq/vaanam-web", status: "restricted" });
    expect(text).not.toContain("\"commit\":\"s2\""); // not its commit
    expect(JSON.stringify(JSON.parse(text).apps[1])).not.toMatch(/blocks|roles|commit/);
    expect(text).not.toContain("nexstaq/vaanam-web::");
  });
});
