import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryPersist } from "@/lib/persist/memory";
import { appendEntry, type StoredRun } from "@/lib/sim/audit";

vi.mock("@/lib/persist", () => ({ persist: () => store }));
vi.mock("@/lib/auth/viewer", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/viewer")>()), authorizeRepo: vi.fn(async () => ({ ok: true, private: false, login: "alice" })) }));

import { authorizeRepo } from "@/lib/auth/viewer";
import { GET } from "./route";

const store = memoryPersist();
const REPO = "acme/shop";

const call = (qs: string) => GET(new Request(`http://x/api/security/report?repo=${REPO}${qs}`));

function run(runId: string, ts: number): StoredRun {
  const e1 = appendEntry(undefined, { ts, runId, agent: "system", kind: "roe", summary: "roe" });
  const e2 = appendEntry(e1, { ts: ts + 10, runId, agent: "system", kind: "end", summary: "stop=finished" });
  return { runId, repo: REPO, ts, kind: "whitebox", roeHash: "a".repeat(64), window: { notBefore: ts - 60_000, notAfter: ts + 60_000 }, head: e2.hash, audit: [e1, e2] };
}

describe("GET /api/security/report?format=compliance", () => {
  beforeEach(() => { vi.mocked(authorizeRepo).mockClear(); });

  it("needs push access, same as every other report format", async () => {
    vi.mocked(authorizeRepo).mockResolvedValueOnce({ ok: false, status: 403, message: "no" });
    expect((await call("&format=compliance")).status).toBe(403);
  });
  it("rejects an inverted or equal from/to range", async () => {
    expect((await call(`&format=compliance&from=${Date.now()}&to=${Date.now() - 1000}`)).status).toBe(400);
  });
  it("never needs a security scan to exist: a repo with no findings still gets a (possibly empty) compliance report", async () => {
    const r = await call("&format=compliance");
    expect(r.status).toBe(200);
    expect(await r.text()).toMatch(/Continuous-assurance report/);
  });
  it("includes only runs inside the requested period", async () => {
    const now = Date.now();
    await store.putRun(run("in", now));
    await store.putRun(run("out", now - 200 * 24 * 3_600_000));
    const r = await call(`&format=compliance&from=${now - 1000}&to=${now + 1000}`);
    const html = await r.text();
    expect(html).toContain("in");
    expect(html).not.toContain(">out<");
  });
  it("serves a locked-down CSP, like every other HTML report", async () => {
    const r = await call("&format=compliance");
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
  });
});
