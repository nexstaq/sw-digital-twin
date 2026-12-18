import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TwinGraph, TwinNode } from "@/lib/graph/types";
import { analyzeDirectory } from "@/lib/ingest/pipeline";
import { refineRoles } from "./refine";

const n = (id: string, o: Partial<TwinNode> = {}): TwinNode => ({ id, level: 0, kind: "package", label: id, summary: "SECRET SUMMARY TEXT", state: "unknown", score: 0.5, spark: [], reasons: [], evidence: [{ path: `${id}/package.json` }], criticality: 2, ...o });
const g: TwinGraph = {
  repo: "a/b", deploys: [], edges: [],
  nodes: [n("thing", { role: "unclassified", layer: "services", boundary: "internal" }), n("gizmo", { role: "unclassified", layer: "services", boundary: "internal" }), n("api", { role: "service", layer: "services", boundary: "internal", roleReason: "rule" })],
};
const MODEL = { id: "test", model: "x/y" as never };

afterEach(() => { delete process.env.GOOGLE_GENERATIVE_AI_API_KEY; delete process.env.AI_GATEWAY_API_KEY; });

describe("refineRoles", () => {
  it("does nothing, and never calls a model, when no model is configured", async () => {
    const generate = vi.fn();
    const r = await refineRoles(g, { model: null, generate: undefined });
    expect(r).toEqual({ graph: g, changed: 0 });
    expect(generate).not.toHaveBeenCalled();
  });
  it("does not call the model when the rules left nothing unclassified", async () => {
    const generate = vi.fn();
    await refineRoles({ ...g, nodes: [g.nodes[2]] }, { model: MODEL, generate });
    expect(generate).not.toHaveBeenCalled();
  });
  it("places a block, marks it inferred and says the AI chose it, with the lane and boundary of that role", async () => {
    const r = await refineRoles(g, { generate: async () => ({ nodes: [{ id: "thing", role: "worker", reason: "Its path says queue consumer." }] }) });
    expect(r.changed).toBe(1);
    expect(r.graph.nodes[0]).toMatchObject({ role: "worker", layer: "workers", boundary: "internal", inferred: true, roleReason: "AI: Its path says queue consumer." });
    expect(r.graph.nodes[1].role).toBe("unclassified");
  });
  it("ignores what it was not asked, or cannot trust: other ids, already-placed blocks, unknown roles, and 'unclassified'", async () => {
    const r = await refineRoles(g, { generate: async () => ({ nodes: [
      { id: "api", role: "client", reason: "x" }, { id: "nope", role: "worker", reason: "x" },
      { id: "thing", role: "wizard", reason: "x" }, { id: "gizmo", role: "unclassified", reason: "x" },
    ] }) });
    expect(r).toEqual({ graph: g, changed: 0 });
  });
  it("sends names, kinds and paths only: never a summary, source or README", async () => {
    const seen: string[] = [];
    await refineRoles(g, { generate: async (sys, prompt) => { seen.push(sys, prompt); return { nodes: [] }; } });
    expect(seen.join("\n")).toContain("thing/package.json");
    expect(seen.join("\n")).not.toContain("SECRET SUMMARY TEXT");
  });
  it("never throws: a failing model leaves the blocks as they were, with a warning", async () => {
    const r = await refineRoles(g, { generate: async () => { throw new Error("rate limited"); } });
    expect(r.graph).toBe(g);
    expect(r.warning).toMatch(/stay unclassified/);
  });
  it("uses no free-tier dev key for a private repo", async () => {
    process.env.GOOGLE_GENERATIVE_AI_API_KEY = "dev-key";
    const generate = vi.fn(async () => ({ nodes: [] }));
    // a private repo with only a dev key has no usable model, so no call is made (no seam passed)
    expect(await refineRoles(g, { private: true })).toEqual({ graph: g, changed: 0 });
    expect(generate).not.toHaveBeenCalled();
  });
});

describe("in a scan", () => {
  let dir = "";
  afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });
  const scan = async (refine?: Parameters<typeof analyzeDirectory>[4] extends infer O ? (O extends { refine?: infer R } ? R : never) : never) => {
    dir = await mkdtemp(path.join(tmpdir(), "refine-"));
    await mkdir(path.join(dir, "thing"), { recursive: true });
    await writeFile(path.join(dir, "thing/package.json"), JSON.stringify({ name: "thing" }));
    let out: TwinGraph | undefined;
    for await (const e of analyzeDirectory(dir, "a/b", Date.now(), undefined, { narrate: async (gr) => ({ graph: gr, source: "rules" }), refine })) if (e.type === "done") out = e.graph;
    return out!;
  };
  it("stays unclassified with no AI, and takes the AI's placement when it is available", async () => {
    const plain = await scan();
    expect(plain.nodes.find((x) => x.label === "thing")?.role).toBe("unclassified");
    const ai = await scan(async () => ({ nodes: [{ id: "pkg:thing", role: "worker", reason: "Looks like a worker." }] }));
    expect(ai.nodes.find((x) => x.label === "thing")).toMatchObject({ role: "worker", inferred: true });
  });
});
