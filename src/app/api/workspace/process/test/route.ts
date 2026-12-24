import { z } from "zod";
import { withSetCookie } from "@/lib/auth/viewer";
import { LIMITS, rateLimit, tooMany } from "@/lib/security/ratelimit";
import { testHandoff } from "@/lib/shapes/handoffTest";
import { loadWorkspace } from "@/lib/workspace/load";
import { handoffForViewer } from "@/lib/workspace/viewerHandoffs";

const Body = z.object({ home: z.string().max(200), id: z.string().max(120).startsWith("shape:") });

/**
 * "Test this handoff": made-up values the sender's shape allows, checked against the receiver's shape (see src/lib/shapes/handoffTest.ts).
 * Pure computation on two stored shapes. It never calls an endpoint, publishes to a queue or emits an event, and uses no real data.
 * Anyone who can see the handoff can run it; it changes nothing.
 */
export async function POST(req: Request) {
  const rl = rateLimit(req, LIMITS.handoffTest);
  if (!rl.ok) return tooMany(rl);
  const raw = await req.text();
  if (raw.length > 2_000) return Response.json({ error: "Too large." }, { status: 413 });
  let body: z.infer<typeof Body> | null = null;
  try { const r = Body.safeParse(JSON.parse(raw)); body = r.success ? r.data : null; } catch { body = null; }
  if (!body) return Response.json({ error: "Bad request." }, { status: 400 });

  const w = await loadWorkspace(req, body.home);
  if (!w.ok) return Response.json({ error: w.message }, { status: w.status });
  const h = await handoffForViewer(w, body.id);
  if (!h) return Response.json({ error: "No such handoff." }, { status: 404 });
  return withSetCookie(Response.json({ test: testHandoff(h) }), w.setCookie);
}
