import { describe, expect, it } from "vitest";
import { hashSecret, newSecret } from "@/lib/share/token";
import { matchAgentToken, newAgentTokenId, type AgentToken } from "./agentToken";

const token = (secret: string, over: Partial<AgentToken> = {}): AgentToken =>
  ({ id: newAgentTokenId(), hash: hashSecret(secret), createdBy: "alice", createdAt: 1, ...over });

describe("matchAgentToken", () => {
  it("matches a live token by its secret", () => {
    const secret = newSecret();
    const t = token(secret);
    expect(matchAgentToken([t], secret)).toEqual(t);
  });
  it("a wrong secret, a secret matching no stored token, and a malformed secret all answer null alike", () => {
    const t = token(newSecret());
    expect(matchAgentToken([t], newSecret())).toBeNull();
    expect(matchAgentToken([t], "not-the-right-shape")).toBeNull();
    expect(matchAgentToken([], newSecret())).toBeNull();
  });
  it("rejects a malformed secret even when a stored token's hash happens to match it exactly", () => {
    const malformed = "not-the-right-shape";
    const t = token(malformed); // a token whose stored hash is hashSecret(malformed)
    expect(matchAgentToken([t], malformed)).toBeNull();
  });
  it("a revoked token never matches, even with its correct secret", () => {
    const secret = newSecret();
    const t = token(secret, { revokedAt: 100 });
    expect(matchAgentToken([t], secret)).toBeNull();
  });
  it("checks every token, not just the first, and never confuses one token's secret for another's", () => {
    const s1 = newSecret(), s2 = newSecret();
    const t1 = token(s1, { id: "t1" }), t2 = token(s2, { id: "t2" });
    expect(matchAgentToken([t1, t2], s2)).toEqual(t2);
    expect(matchAgentToken([t1, t2], s1)).toEqual(t1);
  });
});

describe("newAgentTokenId", () => {
  it("is hex, and two calls never collide in practice", () => {
    const ids = new Set(Array.from({ length: 50 }, () => newAgentTokenId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{12}$/);
  });
});
