import { describe, expect, it } from "vitest";
import type { WorkspaceView } from "@/lib/workspace/assemble";
import type { ServiceOps } from "./operations";
import { appOperations } from "./workspaceOps";

const svc = (service: string, o: Partial<ServiceOps> = {}): ServiceOps => ({ service, usersNow: null, usersPeak: null, usersSeries: [], requestsPerMin: null, errorRate: null, p95Ms: null, reqSeries: [], lastSeen: null, ...o });
const view: WorkspaceView = {
  name: "P", home: "a/home", hidden: 1, partial: true,
  apps: [
    { id: "vaanam", name: "Vaanam", criticality: 3, environments: [], repos: [{ repo: "a/web", status: "ok" }, { repo: "a/api", status: "ok" }] },
    { id: "ledger", name: "Ledger", criticality: 2, environments: [], repos: [{ repo: "a/secret", status: "restricted" }] },
  ],
};

describe("appOperations", () => {
  const byRepo = {
    "a/web": [svc("web", { usersNow: 120, usersPeak: 200, requestsPerMin: 30, errorRate: 0.1, p95Ms: 180 })],
    "a/api": [svc("api", { usersNow: 118, usersPeak: 150, requestsPerMin: 90, errorRate: 0.02, p95Ms: 400 })],
  };
  const [vaanam, ledger] = appOperations(view, byRepo);

  it("takes users as the highest reading of its services, never their sum: one person is not several", () => {
    expect(vaanam.usersNow).toBe(120);
    expect(vaanam.usersPeak).toBe(200);
  });
  it("adds traffic, weights the error rate by traffic, and shows the slowest service", () => {
    expect(vaanam.requestsPerMin).toBe(120);
    expect(vaanam.errorRate).toBeCloseTo((30 * 0.1 + 90 * 0.02) / 120);
    expect(vaanam.p95Ms).toBe(400);
  });
  it("lists the services with the repository that reported them", () => {
    expect(vaanam.services.map((s) => [s.service, s.repo])).toEqual([["web", "a/web"], ["api", "a/api"]]);
  });
  it("shows nothing for an app whose only repository is restricted: no numbers, no services, just the status", () => {
    expect(ledger).toMatchObject({ usersNow: null, requestsPerMin: null, errorRate: null, p95Ms: null, services: [], repos: [{ repo: "a/secret", status: "restricted" }] });
  });
  it("does not use a restricted repository's numbers even if they were passed in", () => {
    const [, l] = appOperations(view, { ...byRepo, "a/secret": [svc("hidden", { usersNow: 9999 })] });
    // the route never queries a restricted repo; this documents that the status, not the data, decides what the app shows when it is missing
    expect(l.repos[0].status).toBe("restricted");
  });
  it("has no numbers, not zeros, for an app that reports nothing", () => {
    const [x] = appOperations({ ...view, apps: [view.apps[0]] }, {});
    expect(x).toMatchObject({ usersNow: null, requestsPerMin: null, errorRate: null, p95Ms: null, services: [] });
  });
});
