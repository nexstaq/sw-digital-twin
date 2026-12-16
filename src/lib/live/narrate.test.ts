import { describe, expect, it } from "vitest";
import type { AgentRow } from "./events";
import type { FileChange } from "./files";
import { collapseRuns, folderOf, groupRoster, nowLine, runsLabel, whereLabel, workAreas } from "./narrate";

const f = (path: string, writes = 1, lastTs = 1, agent = "main", created = false): FileChange => ({ path, nodeId: null, agents: [{ agent, writes }], writes, created, lastTs });
const row = (o: Partial<AgentRow>): AgentRow => ({ key: "k", session: "s", name: "main", state: "working", lastTs: 1, startedAt: 0, edits: 0, reads: 0, ...o });

describe("narrate", () => {
  it("names the folder a file lives in, shallow enough to read", () => {
    expect(folderOf("src/lib/live/files.ts")).toBe("src/lib/live");
    expect(folderOf("src/components/twin/deep/er/x.tsx")).toBe("src/components/twin");
    expect(folderOf("README.md")).toBe("(project root)");
  });
  it("groups files into work areas, most recent first, with who did what", () => {
    const a = workAreas([f("src/lib/live/a.ts", 2, 5, "main"), f("src/lib/live/b.ts", 1, 9, "general-purpose", true), f("docs/x.md", 1, 3)]);
    expect(a.map((x) => x.folder)).toEqual(["src/lib/live", "docs"]);
    expect(a[0]).toMatchObject({ writes: 3, created: 1, lastTs: 9 });
    expect(a[0]!.agents).toEqual([{ agent: "main", writes: 2 }, { agent: "general-purpose", writes: 1 }]);
  });
  it("labels where a block's edits landed", () => {
    expect(whereLabel([])).toBeUndefined();
    expect(whereLabel([f("src/lib/live/a.ts", 3), f("src/lib/live/b.ts")])).toBe("src/lib/live");
    expect(whereLabel([f("src/lib/live/a.ts", 3), f("docs/x.md")])).toBe("src/lib/live +1");
  });
  it("says in one sentence what is happening, or nothing", () => {
    expect(nowLine([row({ state: "done" })])).toBeNull();
    expect(nowLine([row({ name: "general-purpose", lastTool: "Edit", lastPath: "src/lib/live/x.ts" })])).toBe("general-purpose is editing src/lib/live");
    expect(nowLine([row({ lastTool: "run" })])).toBe("main is running a command");
  });
  it("collapses a roster of repeats and runs of the same operation", () => {
    const g = groupRoster([row({ name: "general-purpose", state: "done" }), row({ name: "general-purpose", state: "done" }), row({ name: "main", state: "working" })]);
    expect(g.map((x) => [x.name, x.state, x.count])).toEqual([["main", "working", 1], ["general-purpose", "done", 2]]);
    const c = collapseRuns([{ agent: "main", verb: "ran a command", target: "" }, { agent: "main", verb: "ran a command", target: "" }, { agent: "main", verb: "read", target: "x" }]);
    expect(c.map((x) => x.count)).toEqual([2, 1]);
    expect(runsLabel("ran a command", 7)).toBe("ran 7 commands");
  });
});
