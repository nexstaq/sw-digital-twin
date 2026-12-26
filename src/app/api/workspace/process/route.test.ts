import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createParsers } from "@/lib/ingest/parse";
import type { TwinGraph } from "@/lib/graph/types";
import { memoryPersist } from "@/lib/persist/memory";
import { detectBlocks, loadProject, readFrom, readQueueTriggers, type Block } from "@/lib/shapes";
import { parseProcess } from "@/lib/workspace/process";
import { parseWorkspace } from "@/lib/workspace/parse";

vi.mock("@/lib/persist", () => ({ persist: () => store }));
vi.mock("@/lib/auth/viewer", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/viewer")>()), authorizeRepo: vi.fn() }));

import { authorizeRepo } from "@/lib/auth/viewer";
import { GET, POST } from "./route";

let store = memoryPersist();
let parsers: Awaited<ReturnType<typeof createParsers>>;
beforeAll(async () => { parsers = await createParsers(); });
afterAll(() => parsers.dispose());

const HOME = "nexstaq/ledger";
const SHOP = "nexstaq/shop";
const VAULT = "nexstaq/vault";
const ws = parseWorkspace(`name: P
apps:
  - { id: ledger, name: Ledger, repos: [${HOME}] }
  - { id: shop, name: Shop, repos: [${SHOP}] }
  - { id: vault, name: Vault, repos: [${VAULT}] }
`).workspace!;
const graph = (repo: string, workspace?: TwinGraph["workspace"]): TwinGraph => ({ repo, deploys: [], nodes: [], edges: [], workspace });

async function contractsOf(files: Record<string, string>, triggers: { path: string; topic: string }[] = []): Promise<Block[]> {
  const lp = await loadProject(Object.keys(files), readFrom(files), parsers);
  try { return JSON.parse(JSON.stringify(detectBlocks(lp.project, { triggers }))) as Block[]; } finally { lp.dispose(); }
}

const PROCESS = `processes:
  - id: order
    name: Order to ledger
    steps:
      - { id: checkout, name: Checkout, repo: ${SHOP} }
      - { id: post, name: Post entry, repo: ${HOME}, block: "POST /api/orders" }
      - { id: notify, name: Notify, repo: ${HOME}, kind: queue, block: "queue:orders" }
      - { id: audit, name: Audit, repo: ${VAULT} }
      - { id: gone, name: Ghost, repo: ${HOME}, block: "DELETE /api/missing" }
    handoffs:
      - { from: checkout, to: post }
      - { from: checkout, to: notify, kind: queue }
      - { from: post, to: audit }
      - { from: post, to: gone }
`;

async function seed(opts: { shopTotal?: string } = {}) {
  store = memoryPersist();
  await store.putSnapshot(HOME, { sha: "h1", createdAt: 1, graph: graph(HOME, ws) });
  await store.putSnapshot(SHOP, { sha: "s1", createdAt: 1, graph: graph(SHOP) });
  await store.putSnapshot(VAULT, { sha: "v1", createdAt: 1, graph: graph(VAULT) });
  const homeBlocks = await contractsOf({
    "app/api/orders/route.ts": `export async function POST(req: Request) { return Response.json({ id: "o1", total: 12.5 }, { status: 201 }); }`,
    "app/api/q/route.ts": `import { handleCallback } from "@vercel/queue";\ntype M = { orderId: string; qty: number };\nexport const POST = handleCallback(async (m: M) => {});`,
  }, readQueueTriggers(JSON.stringify({ functions: { "app/api/q/route.ts": { experimentalTriggers: [{ type: "queue/v2beta", topic: "orders" }] } } })));
  const shopBlocks = await contractsOf({
    "src/c.ts": `type R = { id: string; total: ${opts.shopTotal ?? "number"} };\nexport async function place() { const res = await fetch("/api/orders", { method: "POST" }); const r: R = await res.json(); return r; }\nexport const go = (id: string) => send("orders", { orderId: id, qty: 1 });\nimport { send } from "@vercel/queue";`,
  });
  const vaultBlocks = await contractsOf({ "src/secret.ts": `bus.emit("vault.secret", { password: "hunter2" });` });
  const parsed = parseProcess(PROCESS, ws);
  await store.putContracts(HOME, { sha: "h1", createdAt: 5, blocks: homeBlocks, processes: parsed.processes, problems: parsed.problems, notes: [] });
  await store.putContracts(SHOP, { sha: "s1", createdAt: 6, blocks: shopBlocks, processes: [], problems: [], notes: [] });
  await store.putContracts(VAULT, { sha: "v1", createdAt: 7, blocks: vaultBlocks, processes: [], problems: [], notes: [] });
}

const allow = (read: string[], push: string[] = []) => vi.mocked(authorizeRepo).mockImplementation(async (_r, repo, opts) => {
  const list = opts?.need === "push" ? push : read;
  return list.includes(repo) ? ({ ok: true, private: false, login: "ada" } as never) : { ok: false, status: 403, message: "no" };
});
const get = () => GET(new Request(`http://x/api/workspace/process?home=${HOME}`, { headers: { cookie: "s=1" } }));
const post = (b: object) => POST(new Request("http://x/api/workspace/process", { method: "POST", body: JSON.stringify({ home: HOME, ...b }) }));

describe("/api/workspace/process", () => {
  beforeEach(async () => { vi.mocked(authorizeRepo).mockReset(); process.env.TWIN_WORKSPACES = "1"; await seed(); });

  it("is off unless the switch is on", async () => {
    delete process.env.TWIN_WORKSPACES;
    expect((await get()).status).toBe(404);
  });

  it("places each declared step and handoff against what the code shows", async () => {
    allow([HOME, SHOP, VAULT]);
    const j = await (await get()).json();
    const p = j.processes[0];
    expect(p).toMatchObject({ id: "order", name: "Order to ledger" });
    const step = (id: string) => p.steps.find((s: { id: string }) => s.id === id);
    expect(step("checkout").status).toBe("repo-only");
    expect(step("post")).toMatchObject({ status: "found", matched: expect.stringContaining("app/api/orders/route.ts") });
    expect(step("notify").status).toBe("found");
    expect(step("gone")).toMatchObject({ status: "not-found" });
    const h = (from: string, to: string) => p.handoffs.find((x: { from: string; to: string }) => x.from === from && x.to === to);
    // the shop calls POST /api/orders and expects total as a number; the route returns a number
    expect(h("checkout", "post")).toMatchObject({ status: "found", verdict: "match" });
    expect(h("checkout", "notify")).toMatchObject({ status: "found" });
    expect(h("post", "gone")).toMatchObject({ status: "broken" });
    expect(h("post", "audit")).toMatchObject({ status: "declared" }); // stated, but no code shows the route calling the vault
  });

  it("shows a mismatch with the differing field when the two ends disagree", async () => {
    await seed({ shopTotal: "string" });
    allow([HOME, SHOP, VAULT]);
    const j = await (await get()).json();
    const h = j.handoffs.find((x: { key: string }) => x.key === "http:POST /api/orders");
    expect(h.verdict).toBe("mismatch");
    const resp = h.checks.find((c: { label: string }) => c.label === "response");
    expect(resp.comparison.diffs[0]).toMatchObject({ kind: "type", path: "$.total", producer: "number", consumer: "string" });
    expect(j.processes[0].handoffs.find((x: { from: string; to: string }) => x.from === "checkout" && x.to === "post").verdict).toBe("mismatch");
  });

  it("uses nothing from a repository the viewer cannot read, and says the step is hidden", async () => {
    allow([HOME, SHOP]);
    const j = await (await get()).json();
    const p = j.processes[0];
    expect(p.steps.find((s: { id: string }) => s.id === "audit")).toMatchObject({ status: "restricted" });
    expect(p.handoffs.find((x: { to: string }) => x.to === "audit")).toMatchObject({ status: "hidden" });
    expect(JSON.stringify(j)).not.toContain("hunter2");
    expect(JSON.stringify(j)).not.toContain("vault.secret");
    expect(j.repos.find((r: { repo: string }) => r.repo === VAULT)).toEqual({ repo: VAULT, status: "restricted" });
  });

  it("draws the handoffs it found when no process is declared", async () => {
    await store.putContracts(HOME, { ...(await store.getContracts(HOME))!, processes: [], problems: [] });
    allow([HOME, SHOP, VAULT]);
    const j = await (await get()).json();
    expect(j.processes).toHaveLength(1);
    expect(j.processes[0]).toMatchObject({ id: "detected", detected: true });
    expect(j.processes[0].steps.map((s: { repo: string }) => s.repo).sort()).toEqual([HOME, SHOP]);
    expect(j.processes[0].handoffs.every((x: { status: string }) => x.status === "found")).toBe(true);
  });

  it("with handoffs only inside one repository, draws one box with their count and no arrow to itself", async () => {
    const blocks = await contractsOf({
      "app/api/orders/route.ts": `export async function POST() { return Response.json({ id: "o1" }); }`,
      "src/page.ts": `export async function go() { const res = await fetch("/api/orders", { method: "POST" }); return res.json(); }`,
    });
    await store.putContracts(HOME, { sha: "h1", createdAt: 5, blocks, processes: [], problems: [], notes: [] });
    await store.putContracts(SHOP, { sha: "s1", createdAt: 6, blocks: [], processes: [], problems: [], notes: [] });
    allow([HOME]);
    const j = await (await get()).json();
    expect(j.handoffs).toHaveLength(1);
    expect(j.processes[0]).toMatchObject({ id: "detected", detected: true, name: "Handoffs found inside this repository", handoffs: [] });
    expect(j.processes[0].steps).toEqual([expect.objectContaining({ repo: HOME, summary: "1 handoff inside this repository" })]);
  });

  it("asks for a rescan when a repository was scanned before shapes were read", async () => {
    store = memoryPersist();
    await store.putSnapshot(HOME, { sha: "h1", createdAt: 1, graph: graph(HOME, ws) });
    allow([HOME]);
    const j = await (await get()).json();
    expect(j.repos.find((r: { repo: string }) => r.repo === HOME).status).toBe("no-shapes");
    expect(j.notes[0]).toContain("Scan them again");
  });

  it("tells only someone with push access to the home repo that they can decide", async () => {
    allow([HOME, SHOP, VAULT], []);
    expect((await (await get()).json()).canEdit).toBe(false);
    allow([HOME, SHOP, VAULT], [HOME]);
    expect((await (await get()).json()).canEdit).toBe(true);
  });

  describe("deciding", () => {
    const id = async () => { allow([HOME, SHOP, VAULT], [HOME]); return (await (await get()).json()).handoffs.find((x: { key: string }) => x.key === "http:POST /api/orders").id as string; };
    it("needs push access to the home repository", async () => {
      const hid = await id();
      allow([HOME, SHOP, VAULT], []);
      expect((await post({ id: hid, status: "confirmed" })).status).toBe(403);
      expect(await store.getLinkDecisions(HOME)).toEqual({});
    });
    it("remembers who confirmed it and what the comparison looked like, and shows it stale after a change", async () => {
      const hid = await id();
      const res = await post({ id: hid, status: "confirmed", label: "Checked with finance" });
      expect(res.status).toBe(200);
      expect((await res.json()).handoff).toMatchObject({ review: "confirmed", decidedBy: "ada" });
      expect((await store.getLinkDecisions(HOME))[hid]).toMatchObject({ status: "confirmed", by: "ada", label: "Checked with finance", seen: expect.any(String) });
      // the shop now expects a string: the same handoff, a different comparison
      await seed({ shopTotal: "string" });
      await store.putLinkDecision(HOME, hid, { status: "confirmed", by: "ada", at: 1, seen: "an-older-fingerprint" });
      const j = await (await get()).json();
      expect(j.handoffs.find((x: { id: string }) => x.id === hid)).toMatchObject({ review: "stale" });
      await post({ id: hid, status: "clear" });
      expect(await store.getLinkDecisions(HOME)).toEqual({});
    });
    it("cannot decide a handoff it cannot see, and says it does not exist", async () => {
      const hid = await id();
      allow([HOME], [HOME]); // the shop (the other end) is not readable
      expect((await post({ id: hid, status: "rejected" })).status).toBe(404);
      expect(await store.getLinkDecisions(HOME)).toEqual({});
    });
    it("refuses malformed requests and ids that are not handoffs", async () => {
      allow([HOME, SHOP, VAULT], [HOME]);
      expect((await post({ id: "shop>vault:http", status: "confirmed" })).status).toBe(400); // a link id, not a handoff
      expect((await post({ id: "shape:x", status: "maybe" })).status).toBe(400);
      expect((await POST(new Request("http://x/api/workspace/process", { method: "POST", body: "not json" }))).status).toBe(400);
    });
  });
});
