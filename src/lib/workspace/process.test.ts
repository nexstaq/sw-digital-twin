import { describe, expect, it } from "vitest";
import { parseProcess, serializeProcesses, type Process } from "./process";
import { parseWorkspace } from "./parse";

const ws = parseWorkspace(`name: P
apps:
  - { id: shop, name: Shop, repos: [Acme/Shop] }
  - { id: ledger, name: Ledger, repos: [acme/ledger] }
`).workspace!;

const ok = `processes:
  - id: order
    name: Order to ledger
    steps:
      - { id: checkout, name: Checkout, repo: Acme/Shop, block: "POST /api/orders" }
      - { id: post, name: Post to ledger, repo: acme/ledger, kind: queue }
      - { id: review, name: Finance review, kind: manual }
    handoffs:
      - { from: checkout, to: post, kind: queue, label: "order placed", carries: "OrderPlaced" }
      - { from: post, to: review }
`;

describe("parseProcess", () => {
  it("reads steps and handoffs, lower-cases repositories and fills defaults", () => {
    const r = parseProcess(ok, ws);
    expect(r.errors).toEqual([]);
    expect(r.problems).toEqual([]);
    const p = r.processes[0];
    expect(p.steps[0]).toMatchObject({ repo: "acme/shop", block: "POST /api/orders", kind: "http" });
    expect(p.steps[2]).toMatchObject({ kind: "manual" });
    expect(p.steps[2].repo).toBeUndefined();
    expect(p.handoffs[0]).toMatchObject({ kind: "queue", carries: "OrderPlaced" });
    expect(p.handoffs[1].kind).toBe("http");
  });

  it("never throws: bad YAML, wrong shape and empty input are errors, with no processes", () => {
    for (const t of ["processes: [", "", "hello", "processes: []", "processes: [{id: A B, name: x, steps: []}]"]) {
      const r = parseProcess(t, ws);
      expect(r.processes).toEqual([]);
      expect(r.errors).toHaveLength(1);
    }
  });

  it("enforces the limits as errors", () => {
    const step = (i: number) => `      - { id: s${i}, name: S${i}, kind: manual }\n`;
    expect(parseProcess(`processes:\n  - id: p\n    name: P\n    steps:\n${Array.from({ length: 13 }, (_, i) => step(i)).join("")}`).errors[0]).toContain("steps");
    const hand = Array.from({ length: 21 }, () => "      - { from: a, to: b }\n").join("");
    expect(parseProcess(`processes:\n  - id: p\n    name: P\n    steps:\n      - { id: a, name: A, kind: manual }\n      - { id: b, name: B, kind: manual }\n    handoffs:\n${hand}`).errors[0]).toContain("handoffs");
    const proc = (i: number) => `  - { id: p${i}, name: P${i}, steps: [{ id: a, name: A, kind: manual }] }\n`;
    expect(parseProcess(`processes:\n${Array.from({ length: 6 }, (_, i) => proc(i)).join("")}`).errors[0]).toContain("processes");
  });

  it("reports a step in a repository the workspace does not hold, but keeps the process", () => {
    const r = parseProcess(ok.replace("acme/ledger", "other/thing"), ws);
    expect(r.problems.join("\n")).toContain("other/thing, which is not part of this workspace");
    expect(r.processes[0].steps).toHaveLength(3);
  });

  it("does not check repositories when no workspace is given", () => {
    expect(parseProcess(ok.replace("acme/ledger", "other/thing")).problems).toEqual([]);
  });

  it("drops a handoff to an unknown step, and one to itself, and says so", () => {
    const r = parseProcess(ok + "      - { from: post, to: ghost }\n      - { from: post, to: post }\n", ws);
    expect(r.processes[0].handoffs).toHaveLength(2);
    expect(r.problems.join("\n")).toContain('"ghost", which is not a step');
    expect(r.problems.join("\n")).toContain("to itself");
  });

  it("drops duplicate steps and duplicate handoffs", () => {
    const dupStep = ok.replace("      - { id: review", "      - { id: post, name: Again, repo: acme/ledger }\n      - { id: review");
    const a = parseProcess(dupStep, ws);
    expect(a.processes[0].steps.filter((s) => s.id === "post")).toHaveLength(1);
    expect(a.problems.join("\n")).toContain('share the id "post"');
    const b = parseProcess(ok + "      - { from: post, to: review }\n", ws);
    expect(b.processes[0].handoffs).toHaveLength(2);
    expect(b.problems.join("\n")).toContain("listed twice");
  });

  it("skips a second process that reuses an id", () => {
    const two = `processes:
  - { id: p, name: One, steps: [{ id: a, name: A, kind: manual }] }
  - { id: p, name: Two, steps: [{ id: a, name: A, kind: manual }] }
`;
    const r = parseProcess(two);
    expect(r.processes.map((p) => p.name)).toEqual(["One"]);
    expect(r.problems[0]).toContain("already uses this id");
  });

  it("warns about a step nothing connects to, a step with no repository, and a loop", () => {
    const lonely = parseProcess(ok.replace("      - { from: post, to: review }\n", ""), ws);
    expect(lonely.problems.join("\n")).toContain('step "review" has no handoff');
    const noRepo = parseProcess(`processes:\n  - { id: p, name: P, steps: [{ id: a, name: A }] }\n`);
    expect(noRepo.problems[0]).toContain("names no repository");
    const loop = parseProcess(ok + "      - { from: review, to: checkout }\n", ws);
    expect(loop.problems.join("\n")).toContain("loop back");
    expect(loop.processes[0].handoffs).toHaveLength(3);
  });

  it("rejects hostile ids and repositories", () => {
    expect(parseProcess("processes:\n  - { id: '../x', name: P, steps: [{ id: a, name: A, kind: manual }] }\n").errors).toHaveLength(1);
    expect(parseProcess("processes:\n  - { id: p, name: P, steps: [{ id: a, name: A, repo: '../../etc/passwd' }] }\n").errors).toHaveLength(1);
    expect(parseProcess("processes:\n  - { id: p, name: P, steps: [{ id: a, name: A, kind: smoke-signal }] }\n").errors).toHaveLength(1);
  });
});

describe("serializeProcesses", () => {
  it("writes text that parses back to the same processes, including awkward characters", () => {
    const processes: Process[] = [{
      id: "order", name: 'Order: "to" ledger # 1',
      steps: [
        { id: "a", name: "Check: out", repo: "acme/web", block: "POST /api/orders/{id}", kind: "http" },
        { id: "b", name: "Queue", repo: "acme/api", block: "queue:orders", kind: "queue" },
        { id: "c", name: "Finance signs off", kind: "manual" },
      ],
      handoffs: [{ from: "a", to: "b", kind: "queue", label: "it's sent", carries: "OrderPlaced" }, { from: "b", to: "c", kind: "manual" }],
    }, { id: "solo", name: "Solo", steps: [{ id: "x", name: "X", repo: "acme/web", kind: "http" }], handoffs: [] }];
    const text = serializeProcesses(processes);
    expect(parseProcess(text).errors).toEqual([]);
    expect(parseProcess(text).processes).toEqual(processes);
    expect(text).not.toContain("kind: \"http\"");
  });
});
