import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryPersist } from "@/lib/persist/memory";

vi.mock("@/lib/persist", () => ({ persist: () => store }));
vi.mock("@/lib/auth/viewer", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/viewer")>()), authorizeOrg: vi.fn() }));
vi.mock("@/lib/auth/github", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/github")>()), listRepos: vi.fn() }));

import { listRepos } from "@/lib/auth/github";
import { authorizeOrg } from "@/lib/auth/viewer";
import { GET } from "./route";

const store = memoryPersist();
const call = (org?: string) => GET(new Request(`http://x/api/org/dashboard${org !== undefined ? `?org=${org}` : ""}`));

describe("GET /api/org/dashboard", () => {
  beforeEach(() => { vi.mocked(authorizeOrg).mockReset(); vi.mocked(listRepos).mockReset(); });

  it("needs an org name", async () => { expect((await call()).status).toBe(400); });

  it("refuses anyone who is not this org's own owner/admin, and never even asks GitHub for the repo list", async () => {
    vi.mocked(authorizeOrg).mockResolvedValue({ ok: false, status: 403, message: "no" });
    const r = await call("acme");
    expect(r.status).toBe(403);
    expect(listRepos).not.toHaveBeenCalled();
  });

  it("only ever includes repos actually owned by this org, even if the token can see others too", async () => {
    vi.mocked(authorizeOrg).mockResolvedValue({ ok: true, login: "alice", token: "tok" });
    vi.mocked(listRepos).mockResolvedValue([
      { fullName: "acme/shop", private: true, canPush: true, owner: "acme" },
      { fullName: "other/thing", private: false, canPush: true, owner: "other" },
    ]);
    const r = await call("acme");
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.org).toBe("acme");
    expect(body.repos.map((x: { repo: string }) => x.repo)).toEqual(["acme/shop"]);
  });

  it("502s cleanly when GitHub cannot be reached, rather than reporting an empty org", async () => {
    vi.mocked(authorizeOrg).mockResolvedValue({ ok: true, login: "alice", token: "tok" });
    vi.mocked(listRepos).mockRejectedValue(new Error("down"));
    expect((await call("acme")).status).toBe(502);
  });

  it("pulls each repo's own findings and triage data from Persist, not GitHub", async () => {
    vi.mocked(authorizeOrg).mockResolvedValue({ ok: true, login: "alice", token: "tok" });
    vi.mocked(listRepos).mockResolvedValue([{ fullName: "acme/shop", private: true, canPush: true, owner: "acme" }]);
    await store.putFindings("acme/shop", { repo: "acme/shop", sha: "a".repeat(40), scannedAt: 1, stats: { files: 1, packages: 1, lockfiles: 1 }, warnings: [], findings: [] });
    const r = await call("acme");
    const body = await r.json();
    expect(body.repos[0]).toMatchObject({ repo: "acme/shop", scanned: true });
  });
});
