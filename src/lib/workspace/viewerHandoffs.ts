import type { HandoffCheck } from "@/lib/shapes/pair";
import { computeLinks } from "./computeLinks";
import { computeProcess } from "./computeProcess";
import type { loadWorkspace } from "./load";

type Loaded = Extract<Awaited<ReturnType<typeof loadWorkspace>>, { ok: true }>;

/** the handoff with this id, if it is one THIS viewer can see (found only between repositories they can read); null otherwise, for "no such handoff" */
export async function handoffForViewer(w: Loaded, id: string): Promise<HandoffCheck | null> {
  const p = await computeProcess(w.view, w.view.home, await computeLinks(w.view, w.declaration, w.view.home));
  return p.handoffs.find((h) => h.id === id) ?? null;
}
