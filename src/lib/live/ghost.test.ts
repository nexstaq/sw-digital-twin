import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { explainVerdict } from "@/lib/graph/verdict";
import type { TwinEdge, TwinGraph, TwinNode } from "@/lib/graph/types";
import { diffGraphs, mergeGhosts, withoutGhosts } from "./ghost";
import { analyzeLocal, localDirFor } from "./local";
import { ghostState, noteSessionStart, noteWrite, resetGhosts } from "./refresh";

const node = (id: string, o: Partial<TwinNode> = {}): TwinNode => ({ id, level: 0, kind: "package", label: id, summary: "", state: "nominal", score: 1, spark: [], reasons: [], evidence: [{ path: `${id}/x.ts` }], criticality: 2, ...o });
const edge = (from: string, to: string, kind: TwinEdge["kind"] = "calls"): TwinEdge => ({ id: `${from}>${to}`, from, to, kind, throughput: 0.5, errorRate: 0 });
const graph = (nodes: TwinNode[], edges: TwinEdge[] = []): TwinGraph => ({ repo: "o/r", nodes, edges, deploys: [] });

describe("diffGraphs", () => {
  it("reports only what was added or removed, comparing edges by endpoints and kind", () => {
    const base = graph([node("a"), node("b")], [edge("a", "b")]);
    const now = graph([node("a"), node("c")], [edge("a", "b"), edge("a", "c")]);
    const d = diffGraphs(base, now);
    expect(d.nodes.map((n) => n.id)).toEqual(["c"]);
    expect(d.edges.map((e) => e.id)).toEqual(["a>c"]);
    expect(d.removed).toEqual(["b"]);
  });
});

describe("mergeGhosts", () => {
  const shown = graph([node("svc"), node("svc/r", { level: 1, parentId: "svc" })], []);
  it("marks ghosts provisional, re-levels them under the shown parent, and never replaces a real node", () => {
    const m = mergeGhosts(shown, { nodes: [node("new", { level: 2, parentId: "svc" }), node("svc", { label: "IMPOSTOR" })], edges: [edge("svc", "new")], removed: [] });
    const n = m.nodes.find((x) => x.id === "new")!;
    expect(n).toMatchObject({ provisional: true, level: 1, state: "unknown", parentId: "svc" });
    expect(m.nodes.find((x) => x.id === "svc")!.label).toBe("svc");
    expect(m.edges.find((e) => e.id === "svc>new")?.provisional).toBe(true);
  });
  it("drops a ghost whose parent is not on the shown map, and edges with a missing end", () => {
    const m = mergeGhosts(shown, { nodes: [node("orphan", { level: 1, parentId: "not-shown" })], edges: [edge("svc", "orphan"), edge("ghost1", "svc")], removed: [] });
    expect(m).toBe(shown);
  });
  it("withoutGhosts restores the shown map exactly", () => {
    const m = mergeGhosts(shown, { nodes: [node("new")], edges: [edge("svc", "new")], removed: [] });
    expect(withoutGhosts(m).nodes.map((n) => n.id)).toEqual(["svc", "svc/r"]);
    expect(withoutGhosts(shown)).toBe(shown);
  });
});

describe("a ghost never moves the verdict", () => {
  it("is the same GO with or without a provisional block (even an unknown top-level one)", () => {
    const real = graph([node("svc", { state: "nominal" })]);
    const withGhost = mergeGhosts(real, { nodes: [node("new")], edges: [], removed: [] });
    expect(withGhost.nodes).toHaveLength(2);
    expect(explainVerdict(withGhost)).toEqual(explainVerdict(real));
  });
});

describe("localDirFor", () => {
  const env = (o: Record<string, string>) => o as unknown as NodeJS.ProcessEnv;
  it("needs an exact repo match and an absolute path, and refuses on a deployed server", () => {
    expect(localDirFor("O/R", env({ TWIN_LOCAL_REPO: "o/r=/tmp/x" }))).toBe("/tmp/x");
    expect(localDirFor("o/other", env({ TWIN_LOCAL_REPO: "o/r=/tmp/x" }))).toBeNull();
    expect(localDirFor("o/r", env({ TWIN_LOCAL_REPO: "o/r=relative/x" }))).toBeNull();
    expect(localDirFor("o/r", env({ TWIN_LOCAL_REPO: "o/r=/tmp/x", VERCEL: "1" }))).toBeNull();
    expect(localDirFor("o/r", env({ TWIN_LOCAL_REPO: "o/r=/tmp/x", NODE_ENV: "production" }))).toBeNull();
    expect(localDirFor("o/r", env({}))).toBeNull();
  });
});

describe("local analysis end to end", () => {
  let dir: string | undefined;
  afterEach(async () => { resetGhosts(); delete process.env.TWIN_LOCAL_REPO; if (dir) await rm(dir, { recursive: true, force: true }); dir = undefined; });
  const put = async (rel: string, body: string) => { await mkdir(path.dirname(path.join(dir!, rel)), { recursive: true }); await writeFile(path.join(dir!, rel), body); };

  it("sees a new route and a new external service an agent adds after the baseline", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "twin-local-"));
    await put("package.json", JSON.stringify({ name: "app", dependencies: { next: "1" } }));
    await put("app/page.tsx", "export default function P() { return null }\n");
    const base = await analyzeLocal(dir, "o/r");
    await put("app/api/pay/route.ts", 'import Stripe from "stripe";\nexport async function POST() { return new Response("ok") }\n');
    const d = diffGraphs(base, await analyzeLocal(dir, "o/r"));
    expect(d.nodes.map((n) => n.label)).toEqual(expect.arrayContaining(["POST /api/pay"]));
    expect(d.nodes.some((n) => n.kind === "external")).toBe(true);
    expect(d.edges.length).toBeGreaterThan(0);
  }, 30_000);

  it("the refresher takes a baseline at session start, then publishes only the difference after a write", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "twin-local-"));
    await put("package.json", JSON.stringify({ name: "app", dependencies: { next: "1" } }));
    await put("app/page.tsx", "export default function P() { return null }\n");
    process.env.TWIN_LOCAL_REPO = `o/r=${dir}`;
    const until = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 100)); };
    noteSessionStart("o/r", false);
    await until(() => ghostState("o/r").version >= 1);
    expect(ghostState("o/r").ghost.nodes).toEqual([]);
    await put("app/api/pay/route.ts", "export async function GET() { return new Response('ok') }\n");
    noteWrite("o/r");
    await until(() => ghostState("o/r").version >= 2);
    expect(ghostState("o/r").ghost.nodes.map((n) => n.label)).toContain("GET /api/pay");
    expect(ghostState("o/r").error).toBeUndefined();
  }, 30_000);
});
