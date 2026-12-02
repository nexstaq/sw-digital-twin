import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryPersist } from "@/lib/persist/memory";
import { resetRateLimits } from "@/lib/security/ratelimit";

vi.mock("@/lib/persist", () => ({ persist: () => store }));
vi.mock("@/lib/auth/viewer", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/viewer")>()), authorizeRepo: vi.fn() }));

import { authorizeRepo } from "@/lib/auth/viewer";
import { GET, PUT } from "./route";

let store = memoryPersist();
const REPO = "acme/shop";
const get = () => GET(new Request(`http://x/api/security/schedule?repo=${REPO}`));
const put = (cadence: string) => PUT(new Request("http://x/api/security/schedule", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo: REPO, cadence }) }));

describe("PUT /api/security/schedule", () => {
  beforeEach(() => {
    resetRateLimits();
    store = memoryPersist();
    vi.mocked(authorizeRepo).mockResolvedValue({ ok: true, login: "alice", private: true });
  });

  it("needs push access", async () => {
    vi.mocked(authorizeRepo).mockResolvedValue({ ok: false, status: 403, message: "no" });
    expect((await put("daily")).status).toBe(403);
    expect((await get()).status).toBe(403);
  });

  it("turning a schedule on, then choosing a cadence again, clears a guardrail pause (T3): a maintainer's own choice always wins", async () => {
    await store.putSchedule(REPO, { cadence: "daily", enabledBy: "alice", enabledAt: 1, pausedBy: "guardrail", pausedAt: 500 });
    const r = await put("weekly");
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.schedule).not.toHaveProperty("pausedBy");
    expect(body.schedule).not.toHaveProperty("pausedAt");
    expect(body.schedule.cadence).toBe("weekly");
    expect(await store.getSchedule(REPO)).toEqual(body.schedule);
  });

  it("re-enabling keeps the run history (lastRunAt/lastStatus), only clearing the pause", async () => {
    await store.putSchedule(REPO, { cadence: "daily", enabledBy: "alice", enabledAt: 1, lastRunAt: 999, lastStatus: "ok", pausedBy: "guardrail", pausedAt: 500 });
    await put("daily");
    expect(await store.getSchedule(REPO)).toMatchObject({ lastRunAt: 999, lastStatus: "ok" });
  });

  it("turning it off removes the schedule outright, same as before", async () => {
    await store.putSchedule(REPO, { cadence: "daily", enabledBy: "alice", enabledAt: 1 });
    await put("off");
    expect(await store.getSchedule(REPO)).toBeNull();
  });
});
