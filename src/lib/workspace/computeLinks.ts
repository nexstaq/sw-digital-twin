import { summarize } from "@/lib/flows/observed";
import { persist } from "@/lib/persist";
import type { WorkspaceView } from "./assemble";
import { detectLinks, type CrossLink, type RepoData } from "./links";
import type { Workspace } from "./types";

const DAY = 24 * 3_600_000;

/**
 * The cross-application links as one viewer may see them. Evidence is read ONLY from repositories the viewer can read (status "ok" in
 * their view), so a restricted repository contributes nothing: no call, no hostname, no count. Declared links come from the home
 * repository's file, which the viewer had to be able to read to get here.
 */
export async function computeLinks(view: WorkspaceView, declaration: Workspace, home: string, now = Date.now()): Promise<CrossLink[]> {
  const store = persist();
  const readable = [...new Set(view.apps.flatMap((a) => a.repos).filter((r) => r.status === "ok").map((r) => r.repo))];
  const data: RepoData[] = await Promise.all(readable.map(async (repo): Promise<RepoData> => {
    const last = (await store.listSnapshots(repo)).at(-1);
    const [snap, buckets] = await Promise.all([last ? store.getSnapshot(repo, last.sha) : null, store.getBuckets(repo, now - DAY)]);
    return { repo, graph: snap?.graph, observed: summarize(buckets.filter((b) => b.source === "otlp-edge"), now, DAY) };
  }));
  return detectLinks(declaration, data, await store.getLinkDecisions(home));
}
