import { beforeEach, describe, expect, it } from "vitest";
import { POST } from "./route";
import { persist } from "@/lib/persist";
import { liveEvents, resetLive } from "@/lib/live/store";
import { resetRateLimits } from "@/lib/security/ratelimit";
import { hashSecret, newSecret } from "@/lib/share/token";

const call = (token: string | null, body: unknown, repo = "o/r") =>
  POST(new Request(`http://t/api/live/events?repo=${repo}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }));

describe("POST /api/live/events", () => {
  beforeEach(() => { resetLive(); resetRateLimits(); });
  it("refuses a missing or wrong token identically, accepts a live one, rejects a bad body", async () => {
    const secret = newSecret();
    await persist().addAgentToken("o/r", { id: "aabbccddeeff", hash: hashSecret(secret), createdBy: "t", createdAt: 1 });
    const a = await call(null, {}), b = await call(newSecret(), {});
    expect([a.status, b.status]).toEqual([401, 401]);
    expect(await a.json()).toEqual(await b.json());
    expect((await call(secret, { session: "s", kind: "nope" })).status).toBe(400);
    expect((await call(secret, { session: "s", kind: "tool", op: "edit", path: "src/a.ts", extra: 1 })).status).toBe(400);
    expect((await call(secret, { session: "s", kind: "tool", op: "edit", path: "src/a.ts" })).status).toBe(202);
    expect(liveEvents("o/r")).toHaveLength(1);
  });
});
