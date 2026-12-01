import { describe, expect, it } from "vitest";
import { prEvent, prFiles } from "./pull-request";

const SHA = "a".repeat(40);
const payload = (over: Record<string, unknown> = {}) => ({
  action: "synchronize", number: 7,
  pull_request: { head: { sha: SHA } },
  repository: { full_name: "Acme/Shop" },
  ...over,
});

describe("prEvent", () => {
  it("reads repo (lowercased), number and head sha for opened/synchronize/reopened", () => {
    for (const action of ["opened", "synchronize", "reopened"]) {
      expect(prEvent(payload({ action }))).toEqual({ repo: "acme/shop", number: 7, sha: SHA });
    }
  });
  it("ignores an action that cannot change the diff (closed, labeled, ...)", () => {
    expect(prEvent(payload({ action: "closed" }))).toBeNull();
    expect(prEvent(payload({ action: "labeled" }))).toBeNull();
  });
  it("ignores a malformed payload instead of throwing", () => {
    expect(prEvent({})).toBeNull();
    expect(prEvent(null)).toBeNull();
    expect(prEvent(payload({ number: -1 }))).toBeNull();
    expect(prEvent(payload({ number: "7" }))).toBeNull();
    expect(prEvent(payload({ pull_request: { head: { sha: "short" } } }))).toBeNull();
    expect(prEvent(payload({ repository: { full_name: "not-a-repo" } }))).toBeNull();
  });
});

describe("prFiles", () => {
  const gh = (files: unknown[], ok = true) => (async () => Response.json(files, { status: ok ? 200 : 404 })) as unknown as typeof fetch;

  it("sorts each file by its GitHub status: added, removed, everything else treated as modified", async () => {
    const r = await prFiles("acme/shop", 7, "tok", gh([
      { filename: "new.ts", status: "added" },
      { filename: "gone.ts", status: "removed" },
      { filename: "changed.ts", status: "modified" },
    ]));
    expect(r).toEqual({ added: ["new.ts"], removed: ["gone.ts"], modified: ["changed.ts"] });
  });
  it("a rename clears the old path and re-analyzes the new one", async () => {
    const r = await prFiles("acme/shop", 7, "tok", gh([{ filename: "new-name.ts", status: "renamed", previous_filename: "old-name.ts" }]));
    expect(r.modified).toContain("new-name.ts");
    expect(r.removed).toContain("old-name.ts");
  });
  it("returns nothing without a token, and never calls GitHub", async () => {
    let called = false;
    const f = (async () => { called = true; return Response.json([]); }) as unknown as typeof fetch;
    expect(await prFiles("acme/shop", 7, undefined, f)).toEqual({ added: [], removed: [], modified: [] });
    expect(called).toBe(false);
  });
  it("returns nothing (not a throw) when GitHub answers with an error", async () => {
    expect(await prFiles("acme/shop", 7, "tok", gh([], false))).toEqual({ added: [], removed: [], modified: [] });
  });
});
