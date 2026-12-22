import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TwinGraph, TwinNode } from "@/lib/graph/types";
import { memoryPersist } from "@/lib/persist/memory";
import { parseWorkspace } from "@/lib/workspace/parse";

vi.mock("@/lib/persist", () => ({ persist: () => store }));
vi.mock("@/lib/auth/viewer", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/viewer")>()), authorizeRepo: vi.fn() }));

import { authorizeRepo } from "@/lib/auth/viewer";
import { GET, POST } from "./route";

let store = memoryPersist();
const HOME = "nexstaq/sw-digital-twin";
const WEB = "nexstaq/vaanam-web";
const n = (id: string, o: Partial<TwinNode> = {}): TwinNode => ({ id, level: 0, kind: "service", label: id, summary: "", state: "unknown", score: 0.5, spark: [], reasons: [], evidence: [{ path: "." }], criticality: 2, ...o });
const calling = (repo: string, host: string, workspace?: TwinGraph["workspace"]): TwinGraph => ({
  repo, deploys: [], workspace,
  nodes: [n("pkg:."), n("ext:h", { level: 1, parentId: "cl:external", kind: "external", label: host })],
  edges: [{ id: "e0", from: "pkg:.", to: "cl:external", kind: "http", throughput: 0.4, errorRate: 0, parts: [{ from: "pkg:.", to: "ext:h", kind: "http", label: "HTTP", evidence: [{ path: "src/client.ts", lines: "9" }] }] }],
});
const ws = parseWorkspace(`name: P
apps:
  - { id: twin, name: Twin, repos: [${HOME}], environments: [{ name: production, url: "https://twin.example.com" }] }
  - { id: vaanam, name: Vaanam, repos: [${WEB}], environments: [{ name: production, url: "https://vaanam.example.com" }] }
links:
  - { from: vaanam, to: twin, label: "sends telemetry", kind: other }
`).workspace!;
const allow = (read: string[], push: string[] = []) => vi.mocked(authorizeRepo).mockImplementation(async (_r, repo, opts) => {
  const list = opts?.need === "push" ? push : read;
  return list.includes(repo) ? ({ ok: true, private: false, login: "ada" } as never) : { ok: false, status: 403, message: "no" };
});
const get = () => GET(new Request(`http://x/api/workspace/links?home=${HOME}`, { headers: { cookie: "s=1" } }));
const post = (b: object) => POST(new Request("http://x/api/workspace/links", { method: "POST", body: JSON.stringify({ home: HOME, ...b }) }));

describe("/api/workspace/links", () => {
  beforeEach(async () => {
    store = memoryPersist();
    vi.mocked(authorizeRepo).mockReset();
    process.env.TWIN_WORKSPACES = "1";
    await store.putSnapshot(HOME, { sha: "s1", createdAt: 1, graph: calling(HOME, "vaanam.example.com", ws) });
    await store.putSnapshot(WEB, { sha: "s2", createdAt: 1, graph: calling(WEB, "twin.example.com") });
  });

  it("is off unless the switch is on", async () => {
    delete process.env.TWIN_WORKSPACES;
    expect((await get()).status).toBe(404);
  });
  it("combines what each readable repository's code shows with what a person declared, each citing its evidence", async () => {
    allow([HOME, WEB]);
    const j = await (await get()).json();
    const byId = Object.fromEntries(j.links.map((l: { id: string }) => [l.id, l]));
    expect(byId["twin>vaanam:http"]).toMatchObject({ sources: ["code"], status: "detected" });
    expect(byId["twin>vaanam:http"].evidence[0]).toMatchObject({ repo: HOME, path: "src/client.ts", lines: "9" });
    expect(byId["vaanam>twin:http"]).toMatchObject({ sources: ["code"] });
    expect(byId["vaanam>twin:other"]).toMatchObject({ status: "declared", label: "sends telemetry" });
  });
  it("uses no evidence from a repository the viewer cannot read", async () => {
    allow([HOME]);
    const j = await (await get()).json();
    expect(j.links.map((l: { id: string }) => l.id).sort()).toEqual(["twin>vaanam:http", "vaanam>twin:other"]);
    const evidence = j.links.flatMap((l: { evidence: { repo: string }[] }) => l.evidence);
    expect(evidence.length).toBeGreaterThan(0); // the readable repo still contributes
    expect(evidence.some((e: { repo: string }) => e.repo === WEB)).toBe(false); // nothing from the restricted one
    expect(j.links.some((l: { id: string }) => l.id === "vaanam>twin:http")).toBe(false); // the link only its code showed is absent
  });
  it("tells only someone with push access to the home repo that they can decide", async () => {
    allow([HOME, WEB], []);
    expect((await (await get()).json()).canEdit).toBe(false);
    allow([HOME, WEB], [HOME]);
    expect((await (await get()).json()).canEdit).toBe(true);
  });

  describe("deciding", () => {
    it("needs push access to the home repository", async () => {
      allow([HOME, WEB], []);
      expect((await post({ id: "twin>vaanam:http", status: "confirmed" })).status).toBe(403);
      expect(await store.getLinkDecisions(HOME)).toEqual({});
    });
    it("remembers who confirmed, with an edited label, and lets them clear it again", async () => {
      allow([HOME, WEB], [HOME]);
      const res = await post({ id: "twin>vaanam:http", status: "confirmed", label: "Reads invoices" });
      expect(res.status).toBe(200);
      expect((await res.json()).link).toMatchObject({ status: "confirmed", decidedBy: "ada", label: "Reads invoices", edited: true });
      expect((await store.getLinkDecisions(HOME))["twin>vaanam:http"]).toMatchObject({ status: "confirmed", by: "ada" });
      await post({ id: "twin>vaanam:http", status: "clear" });
      expect(await store.getLinkDecisions(HOME)).toEqual({});
    });
    it("cannot decide a link it cannot see, and says it does not exist", async () => {
      allow([HOME], [HOME]);
      expect((await post({ id: "vaanam>twin:http", status: "rejected" })).status).toBe(404);
      expect(await store.getLinkDecisions(HOME)).toEqual({});
    });
    it("refuses to override a declared link, and a malformed request", async () => {
      allow([HOME, WEB], [HOME]);
      expect((await post({ id: "vaanam>twin:other", status: "rejected" })).status).toBe(409);
      expect((await post({ id: "x", status: "maybe" })).status).toBe(400);
      expect((await POST(new Request("http://x/api/workspace/links", { method: "POST", body: "not json" }))).status).toBe(400);
    });
  });
});
