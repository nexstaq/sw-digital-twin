import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createParsers } from "@/lib/ingest/parse";
import type { TwinGraph } from "@/lib/graph/types";
import { memoryPersist } from "@/lib/persist/memory";
import { detectBlocks, loadProject, readFrom, type Block } from "@/lib/shapes";
import { parseWorkspace } from "@/lib/workspace/parse";

vi.mock("@/lib/persist", () => ({ persist: () => store }));
vi.mock("@/lib/auth/viewer", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/viewer")>()), authorizeRepo: vi.fn() }));

import { authorizeRepo } from "@/lib/auth/viewer";
import { GET, POST } from "./route";

let store = memoryPersist();
let parsers: Awaited<ReturnType<typeof createParsers>>;
beforeAll(async () => { parsers = await createParsers(); });
afterAll(() => parsers.dispose());

const HOME = "nexstaq/ledger", SHOP = "nexstaq/shop", VAULT = "nexstaq/vault";
const ws = parseWorkspace(`name: P
apps:
  - { id: ledger, name: Ledger, repos: [${HOME}] }
  - { id: shop, name: Shop, repos: [${SHOP}] }
  - { id: vault, name: Vault, repos: [${VAULT}] }
`).workspace!;
const graph = (repo: string, workspace?: TwinGraph["workspace"]): TwinGraph => ({ repo, deploys: [], nodes: [], edges: [], workspace });
async function blocksOf(files: Record<string, string>): Promise<Block[]> {
  const lp = await loadProject(Object.keys(files), readFrom(files), parsers);
  try { return JSON.parse(JSON.stringify(detectBlocks(lp.project, {}))) as Block[]; } finally { lp.dispose(); }
}
const allow = (read: string[]) => vi.mocked(authorizeRepo).mockImplementation(async (_r, repo) => (read.includes(repo) ? ({ ok: true, private: false, login: "ada" } as never) : { ok: false, status: 403, message: "no" }));
const get = () => GET(new Request(`http://x/api/workspace/process/draft?home=${HOME}`, { headers: { cookie: "s=1" } }));
const post = (process: unknown) => POST(new Request("http://x/api/workspace/process/draft", { method: "POST", body: JSON.stringify({ home: HOME, process }) }));

const draft = {
  id: "d", name: "Draft",
  steps: [{ id: "a", name: "Shop", repo: SHOP, kind: "http" }, { id: "b", name: "Orders", repo: HOME, block: "POST /api/orders", kind: "http" }, { id: "c", name: "Audit", repo: VAULT, kind: "http" }],
  handoffs: [{ from: "a", to: "b", kind: "http" }, { from: "b", to: "c", kind: "http" }],
};

describe("/api/workspace/process/draft", () => {
  beforeEach(async () => {
    vi.mocked(authorizeRepo).mockReset(); process.env.TWIN_WORKSPACES = "1"; store = memoryPersist();
    for (const [r, g] of [[HOME, graph(HOME, ws)], [SHOP, graph(SHOP)], [VAULT, graph(VAULT)]] as const) await store.putSnapshot(r, { sha: "x", createdAt: 1, graph: g });
    await store.putContracts(HOME, { sha: "x", createdAt: 1, blocks: await blocksOf({ "app/api/orders/route.ts": `export async function POST() { return Response.json({ id: "1" }); }` }), processes: [{ id: "old", name: "Old", steps: [{ id: "s", name: "S", repo: HOME, kind: "http" }], handoffs: [] }], problems: [], notes: [] });
    await store.putContracts(SHOP, { sha: "x", createdAt: 1, blocks: await blocksOf({ "src/c.ts": `export const f = () => fetch("/api/orders", { method: "POST" });` }), processes: [], problems: [], notes: [] });
    await store.putContracts(VAULT, { sha: "x", createdAt: 1, blocks: await blocksOf({ "src/v.ts": `bus.emit("vault.secret", { password: "hunter2" });` }), processes: [], problems: [], notes: [] });
  });

  it("lists the blocks a step could point at, only for repositories the viewer can read, and the declared processes", async () => {
    allow([HOME, SHOP]);
    const j = await (await get()).json();
    expect(j.repos.map((r: { repo: string }) => r.repo).sort()).toEqual([HOME, SHOP]);
    expect(j.repos.find((r: { repo: string }) => r.repo === HOME).blocks).toEqual([expect.objectContaining({ spec: "POST /api/orders", kind: "http-route" })]);
    expect(j.declared.map((p: { id: string }) => p.id)).toEqual(["old"]);
    expect(j.hidden).toBe(1);
    expect(JSON.stringify(j)).not.toContain("vault.secret");
  });

  it("places a draft against the code, and says a hidden step is hidden", async () => {
    allow([HOME, SHOP]);
    const j = await (await post(draft)).json();
    expect(j.process.steps.map((s: { status: string }) => s.status)).toEqual(["repo-only", "found", "restricted"]);
    expect(j.process.handoffs.map((h: { status: string }) => h.status)).toEqual(["found", "hidden"]);
    expect(j.handoffs).toHaveLength(1);
    expect(JSON.stringify(j)).not.toContain("hunter2");
  });

  it("explains a draft that is not valid yet instead of failing, and reports problems in one that is", async () => {
    allow([HOME, SHOP, VAULT]);
    expect((await (await post({ id: "d", name: "x", steps: [], handoffs: [] })).json()).invalid).toContain("steps");
    const j = await (await post({ ...draft, handoffs: [{ from: "a", to: "zzz", kind: "http" }] })).json();
    expect(j.problems.join(" ")).toContain('"zzz"');
  });

  it("stores nothing, and refuses a workspace the viewer cannot reach and malformed bodies", async () => {
    allow([SHOP]); // the home repo is not readable
    expect((await post(draft)).status).toBeGreaterThanOrEqual(403);
    allow([HOME, SHOP, VAULT]);
    await post(draft);
    expect(await store.getLinkDecisions(HOME)).toEqual({});
    expect((await store.getContracts(HOME))!.processes.map((p) => p.id)).toEqual(["old"]);
    expect((await POST(new Request("http://x/api/workspace/process/draft", { method: "POST", body: "nope" }))).status).toBe(400);
  });
});
