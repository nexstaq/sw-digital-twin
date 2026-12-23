import { withSetCookie } from "@/lib/auth/viewer";
import { LIMITS, rateLimit, tooMany } from "@/lib/security/ratelimit";
import { computeLinks } from "@/lib/workspace/computeLinks";
import { computeProcess } from "@/lib/workspace/computeProcess";
import { followTrace, recentTraces } from "@/lib/workspace/computeTrace";
import { loadWorkspace } from "@/lib/workspace/load";

/**
 * Follow one request across the workspace's repositories, against one process: ?home=owner/name&trace=<32 hex>&process=<id>.
 * Without `trace`, the recent traces this viewer can see. Needs TWIN_TRACE_HOPS=1 (what is kept is described in src/lib/trace/types.ts);
 * only repositories the viewer can read contribute, so a trace may look shorter to them than it is.
 */
export async function GET(req: Request) {
  const rl = rateLimit(req, LIMITS.trace);
  if (!rl.ok) return tooMany(rl);
  const u = new URL(req.url);
  const w = await loadWorkspace(req, u.searchParams.get("home"));
  if (!w.ok) return Response.json({ error: w.message }, { status: w.status });
  if (process.env.TWIN_TRACE_HOPS !== "1") return withSetCookie(Response.json({ enabled: false }), w.setCookie);

  const trace = (u.searchParams.get("trace") ?? "").trim().slice(0, 64);
  if (!trace) return withSetCookie(Response.json({ enabled: true, recent: await recentTraces(w.view) }), w.setCookie);

  const payload = await computeProcess(w.view, w.view.home, await computeLinks(w.view, w.declaration, w.view.home));
  const wanted = u.searchParams.get("process");
  const process_ = payload.processes.find((p) => p.id === wanted) ?? payload.processes[0] ?? null;
  return withSetCookie(Response.json({ enabled: true, process: process_?.id ?? null, result: await followTrace(w.view, process_, trace) }), w.setCookie);
}
