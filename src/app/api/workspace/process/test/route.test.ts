import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createParsers } from "@/lib/ingest/parse";
import type { TwinGraph } from "@/lib/graph/types";
import { memoryPersist } from "@/lib/persist/memory";
import { detectBlocks, loadProject, readFrom, type Block } from "@/lib/shapes";
import { parseWorkspace } from "@/lib/workspace/parse";

vi.mock("@/lib/persist", () => ({ persist: () => store }));
vi.mock("@/lib/auth/viewer", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/viewer")>()), authorizeRepo: vi.fn() }));

import { authorizeRepo } from "@/lib/auth/viewer";
import { GET as schema } from "../schema/route";
import { POST } from "./route";

let store = memoryPersist();
let parsers: Awaited<ReturnType<typeof createParsers>>;
beforeAll(async () => { parsers = await createParsers(); });
afterAll(() => parsers.dispose());

const HOME = "nexstaq/ledger", SHOP = "nexstaq/shop";
const ws = parseWorkspace(`name: P\napps:\n  - { id: ledger, name: Ledger, repos: [${HOME}] }\n  - { id: shop, name: Shop, repos: [${SHOP}] }\n`).workspace!;
const graph = (repo: string, workspace?: TwinGraph["workspace"]): TwinGraph => ({ repo, deploys: [], nodes: [], edges: [], workspace });
async function blocksOf(files: Record<string, string>): Promise<Block[]> {
  const lp = await loadProject(Object.keys(files), readFrom(files), parsers);
  try { return JSON.parse(JSON.stringify(detectBlocks(lp.project, {}))) as Block[]; } finally { lp.dispose(); }
}
const allow = (read: string[]) => vi.mocked(authorizeRepo).mockImplementation(async (_r, repo) => (read.includes(repo) ? ({ ok: true, private: false, login: "ada" } as never) : { ok: false, status: 403, message: "no" }));
const post = (b: object) => POST(new Request("http://x/api/workspace/process/test", { method: "POST", body: JSON.stringify({ home: HOME, ...b }) }));
const exportSchema = (q: Record<string, string>) => schema(new Request(`http://x/api/workspace/process/schema?${new URLSearchParams({ home: HOME, ...q })}`, { headers: { cookie: "s=1" } }));
let ID = "";

describe("test this handoff", () => {
  beforeEach(async () => {
    vi.mocked(authorizeRepo).mockReset(); process.env.TWIN_WORKSPACES = "1"; store = memoryPersist();
    await store.putSnapshot(HOME, { sha: "h", createdAt: 1, graph: graph(HOME, ws) });
    await store.putSnapshot(SHOP, { sha: "s", createdAt: 1, graph: graph(SHOP) });
    await store.putContracts(HOME, { sha: "h", createdAt: 1, processes: [], problems: [], notes: [], blocks: await blocksOf({ "app/api/orders/route.ts": `export async function POST(req: Request) { const b = (await req.json()) as { sku: string }; return Response.json({ id: b.sku, total: 12.5 }, { status: 201 }); }` }) });
    await store.putContracts(SHOP, { sha: "s", createdAt: 1, processes: [], problems: [], notes: [], blocks: await blocksOf({ "src/c.ts": `type R = { id: string; total: string };\nexport async function place() { const res = await fetch("/api/orders", { method: "POST" }); const r: R = await res.json(); return r; }` }) });
    allow([HOME, SHOP]);
    const { GET } = await import("../route");
    ID = (await (await GET(new Request(`http://x/api/workspace/process?home=${HOME}`, { headers: { cookie: "s=1" } }))).json()).handoffs[0].id;
  });

  it("builds samples from what is sent and says which would not be accepted, with no network call", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    try {
      const j = await (await post({ id: ID })).json();
      expect(spy).not.toHaveBeenCalled();
      const response = j.test.parts.find((p: { label: string }) => p.label === "response");
      expect(response.status).toBe("fail");
      expect(response.samples[0].issues).toEqual([{ path: "$.total", message: "a number arrives where a string is expected" }]);
      expect(response.samples[0].json).toContain('"id": "example"');
      expect(response.samples[0].json).not.toContain("o1"); // made up, never the code's own value
      expect(j.test.status).toBe("fail");
      // the route expects a body but the caller's is not typed, so it cannot be tested, never "passed"
      expect(j.test.parts.find((p: { label: string }) => p.label === "request body").status).toBe("cannot-test");
    } finally { spy.mockRestore(); }
  });

  it("is not available for a handoff the viewer cannot see, and refuses bad requests", async () => {
    allow([HOME]);
    expect((await post({ id: ID })).status).toBe(404);
    allow([HOME, SHOP]);
    expect((await post({ id: "nope" })).status).toBe(400);
    expect((await POST(new Request("http://x/api/workspace/process/test", { method: "POST", body: "x" }))).status).toBe(400);
  });

  it("exports one side as a JSON Schema file, only for a handoff the viewer can see and only when that side was read", async () => {
    const res = await exportSchema({ id: ID, part: "response", side: "expected" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("attachment");
    expect(await res.json()).toMatchObject({ $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: { id: { type: "string" }, total: { type: "string" } }, required: ["id", "total"] });
    expect((await (await exportSchema({ id: ID, part: "response", side: "sent" })).json()).properties.total).toEqual({ type: "number" });
    expect((await exportSchema({ id: ID, part: "request body", side: "sent" })).status).toBe(422);
    expect((await exportSchema({ id: ID, part: "nothing", side: "sent" })).status).toBe(404);
    expect((await exportSchema({ id: ID, part: "response", side: "other" })).status).toBe(400);
    allow([HOME]);
    expect((await exportSchema({ id: ID, part: "response", side: "sent" })).status).toBe(404);
  });
});
