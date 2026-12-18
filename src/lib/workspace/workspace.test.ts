import { describe, expect, it } from "vitest";
import { GraphSchema } from "@/lib/graph/schemas";
import type { TwinGraph, TwinNode } from "@/lib/graph/types";
import { assemble } from "./assemble";
import { parseWorkspace } from "./parse";
import { refId, splitRef } from "./types";

const YML = `name: Nexstaq platform
apps:
  - id: twin
    name: Digital twin
    owner: siva
    criticality: 3
    repos: [nexstaq/sw-digital-twin]
    environments:
      - { name: production, url: "https://sw-digital-twin.vercel.app" }
  - id: vaanam
    name: Vaanam
    repos: [NexStaq/vaanam-web]
`;

describe("parseWorkspace", () => {
  it("reads apps, repos (lower-cased), criticality default and environments", () => {
    const { workspace, errors } = parseWorkspace(YML);
    expect(errors).toEqual([]);
    expect(workspace!.apps[1]).toMatchObject({ id: "vaanam", repos: ["nexstaq/vaanam-web"], criticality: 2, environments: [] });
    expect(workspace!.apps[0].environments[0].name).toBe("production");
  });
  it("explains bad YAML, bad shape, duplicate ids and too many repositories without throwing", () => {
    expect(parseWorkspace("apps: [").errors[0]).toMatch(/not valid YAML/);
    expect(parseWorkspace("name: x\napps: []").errors[0]).toMatch(/apps/);
    expect(parseWorkspace("name: x\napps:\n  - { id: a, name: A, repos: [o/r] }\n  - { id: a, name: B, repos: [o/s] }").errors[0]).toMatch(/share the id/);
    expect(parseWorkspace("name: x\napps:\n  - { id: a, name: A, repos: [not a repo] }").errors[0]).toMatch(/repos/);
    const many = Array.from({ length: 7 }, (_, i) => `  - { id: a${i}, name: A, repos: [o/r${i}a, o/r${i}b] }`).join("\n");
    expect(parseWorkspace(`name: x\napps:\n${many}`).errors.join()).toMatch(/at most 12|apps/);
  });
});

describe("namespaced ids", () => {
  it("cannot collide across repositories, and round-trips", () => {
    expect(refId("Acme/Shop", "pkg:.")).toBe("acme/shop::pkg:.");
    expect(refId("a/b", "pkg:.")).not.toBe(refId("a/c", "pkg:."));
    expect(splitRef("acme/shop::route:pkg:.:GET:/x")).toEqual({ repo: "acme/shop", nodeId: "route:pkg:.:GET:/x" });
    expect(splitRef("no-separator")).toBeNull();
  });
});

const node = (id: string, o: Partial<TwinNode> = {}): TwinNode => ({ id, level: 0, kind: "service", label: id, summary: "", state: "unknown", score: 0.5, spark: [], reasons: [], evidence: [{ path: "." }], criticality: 2, ...o });
const graphOf = (repo: string, labels: string[]): TwinGraph => ({ repo, deploys: [], edges: [], nodes: labels.map((l) => node(`pkg:${l}`, { label: l, role: "service", layer: "services" })) });

describe("assemble: what each viewer is allowed to see", () => {
  const { workspace } = parseWorkspace(YML);
  const store: Record<string, TwinGraph | null> = {
    "nexstaq/sw-digital-twin": graphOf("nexstaq/sw-digital-twin", ["twin-app"]),
    "nexstaq/vaanam-web": graphOf("nexstaq/vaanam-web", ["web", "mobile"]),
  };
  const deps = (readable: string[], fail: string[] = []) => ({
    canRead: async (r: string) => readable.includes(r),
    latest: async (r: string) => { if (fail.includes(r)) throw new Error("boom"); const g = store[r]; return g ? { graph: g, sha: "abc1234" } : null; },
  });

  it("shows everything to someone who can read every repository, with namespaced block ids", async () => {
    const v = await assemble(workspace!, "nexstaq/sw-digital-twin", deps(Object.keys(store)));
    expect(v).toMatchObject({ hidden: 0, partial: false, name: "Nexstaq platform" });
    expect(v.apps[1].repos[0].blocks!.map((b) => b.ref)).toEqual(["nexstaq/vaanam-web::pkg:web", "nexstaq/vaanam-web::pkg:mobile"]);
    expect(v.apps[1].repos[0]).toMatchObject({ status: "ok", commit: "abc1234", roles: { service: 2 } });
  });
  it("gives a viewer without access to one repository NOTHING from it: no blocks, counts, roles or commit", async () => {
    const v = await assemble(workspace!, "nexstaq/sw-digital-twin", deps(["nexstaq/sw-digital-twin"]));
    expect(v.apps[1].repos[0]).toEqual({ repo: "nexstaq/vaanam-web", status: "restricted" });
    expect(v.hidden).toBe(1);
    expect(JSON.stringify(v.apps[1])).not.toMatch(/pkg:web|pkg:mobile|abc1234|"blocks"|"roles"/);
    expect(v.apps[0].repos[0].status).toBe("ok"); // the rest of the workspace still shows
  });
  it("is partial, not failed, when one repository was never scanned or errors", async () => {
    store["nexstaq/vaanam-web"] = null;
    expect((await assemble(workspace!, "h/h", deps(Object.keys(store)))).apps[1].repos[0].status).toBe("not-scanned");
    store["nexstaq/vaanam-web"] = graphOf("nexstaq/vaanam-web", ["web"]);
    const v = await assemble(workspace!, "h/h", deps(Object.keys(store), ["nexstaq/vaanam-web"]));
    expect(v.apps[1].repos[0].status).toBe("error");
    expect(v.apps[0].repos[0].status).toBe("ok");
    expect(v.partial).toBe(true);
  });
});

describe("a stored map carries its workspace", () => {
  it("parses, and old maps without one still do", () => {
    const g = { ...graphOf("a/b", ["x"]), workspace: parseWorkspace(YML).workspace };
    expect(GraphSchema.safeParse(g).success).toBe(true);
    expect(GraphSchema.safeParse(graphOf("a/b", ["x"])).success).toBe(true);
  });
});

describe("in a scan", () => {
  it("attaches the declared workspace to the home repo's map, and turns a bad file into a warning, not a failure", async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { analyzeDirectory } = await import("@/lib/ingest/pipeline");
    const run = async (yml: string) => {
      const dir = await mkdtemp(path.join(tmpdir(), "ws-"));
      try {
        await mkdir(path.join(dir, ".twin"), { recursive: true });
        await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "home" }));
        await writeFile(path.join(dir, ".twin/workspace.yml"), yml);
        let done: { graph: TwinGraph; warnings: string[] } | undefined;
        for await (const e of analyzeDirectory(dir, "a/home", Date.now(), undefined, { narrate: async (gr) => ({ graph: gr, source: "rules" }) })) if (e.type === "done") done = e;
        return done!;
      } finally { await rm(dir, { recursive: true, force: true }); }
    };
    const ok = await run(YML);
    expect(ok.graph.workspace?.apps.map((a) => a.id)).toEqual(["twin", "vaanam"]);
    const bad = await run("apps: [");
    expect(bad.graph.workspace).toBeUndefined();
    expect(bad.warnings.join()).toMatch(/workspace\.yml is not valid YAML/);
  });
});
