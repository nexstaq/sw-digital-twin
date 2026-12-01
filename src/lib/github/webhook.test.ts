import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { pushDiff, repoOfEvent, verifySignature } from "./webhook";

describe("verifySignature", () => {
  const sign = (secret: string, body: string) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  it("accepts a correctly signed body, rejects a wrong secret, a tampered body, and a missing header", () => {
    const body = JSON.stringify({ a: 1 });
    expect(verifySignature("s", body, sign("s", body))).toBe(true);
    expect(verifySignature("s", body, sign("other", body))).toBe(false);
    expect(verifySignature("s", body + "x", sign("s", body))).toBe(false);
    expect(verifySignature("s", body, null)).toBe(false);
    expect(verifySignature("s", body, "not-sha256=abc")).toBe(false);
  });
  it("never throws on a header of the wrong length (constant-time compare needs matching buffer sizes)", () => {
    expect(verifySignature("s", "x", "sha256=ab")).toBe(false);
  });
});

describe("repoOfEvent", () => {
  it("reads the repo from a handled event, lowercased", () => {
    expect(repoOfEvent("push", { repository: { full_name: "Acme/Shop" } })).toBe("acme/shop");
  });
  it("ignores an event this app does not act on, and a payload with no usable repo", () => {
    expect(repoOfEvent("issues", { repository: { full_name: "acme/shop" } })).toBeNull();
    expect(repoOfEvent("push", {})).toBeNull();
    expect(repoOfEvent(null, { repository: { full_name: "acme/shop" } })).toBeNull();
    expect(repoOfEvent("push", { repository: { full_name: "not a repo name" } })).toBeNull();
  });
});

describe("pushDiff", () => {
  const push = (over: Record<string, unknown> = {}) => ({
    ref: "refs/heads/main", after: "a".repeat(40),
    repository: { full_name: "acme/shop", default_branch: "main" },
    commits: [{ added: ["new.ts"], removed: [], modified: ["old.ts"] }],
    ...over,
  });

  it("unions the files touched across every commit in the push", () => {
    const d = pushDiff(push({ commits: [{ added: ["a.ts"], removed: [], modified: [] }, { added: [], removed: [], modified: ["b.ts"] }] }));
    expect(d).toEqual({ repo: "acme/shop", sha: "a".repeat(40), files: { added: ["a.ts"], removed: [], modified: ["b.ts"] } });
  });
  it("a push to a non-default branch is ignored", () => {
    expect(pushDiff(push({ ref: "refs/heads/feature" }))).toBeNull();
  });
  it("a branch delete (all-zero sha) is ignored", () => {
    expect(pushDiff(push({ after: "0".repeat(40) }))).toBeNull();
  });
  it("a malformed payload (missing fields, a bad repo name, a short sha) is ignored, not thrown on", () => {
    expect(pushDiff({})).toBeNull();
    expect(pushDiff(push({ repository: { full_name: "not-a-repo", default_branch: "main" } }))).toBeNull();
    expect(pushDiff(push({ after: "short" }))).toBeNull();
    expect(pushDiff(null)).toBeNull();
  });
  it("a file removed later in the same push is counted as removed, not added or modified", () => {
    const d = pushDiff(push({ commits: [{ added: ["x.ts"], removed: [], modified: [] }, { added: [], removed: ["x.ts"], modified: [] }] }));
    expect(d!.files).toEqual({ added: [], removed: ["x.ts"], modified: [] });
  });
  it("ignores a non-string entry in a commit's file lists, instead of letting it through untyped", () => {
    const d = pushDiff(push({ commits: [{ added: ["ok.ts", 123, { path: "x" }, null], removed: [], modified: [] }] }));
    expect(d!.files.added).toEqual(["ok.ts"]);
  });
  it("a file added then modified in the same push stays counted as added, not also modified", () => {
    const d = pushDiff(push({ commits: [{ added: ["x.ts"], removed: [], modified: [] }, { added: [], removed: [], modified: ["x.ts"] }] }));
    expect(d!.files).toEqual({ added: ["x.ts"], removed: [], modified: [] });
  });
});
