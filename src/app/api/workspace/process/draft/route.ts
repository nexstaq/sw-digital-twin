import { withSetCookie } from "@/lib/auth/viewer";
import { LIMITS, rateLimit, tooMany } from "@/lib/security/ratelimit";
import { computeLinks } from "@/lib/workspace/computeLinks";
import { candidatesFor, previewProcess } from "@/lib/workspace/computeProcess";
import { loadWorkspace } from "@/lib/workspace/load";
import { parseProcess, ProcessSchema, serializeProcesses } from "@/lib/workspace/process";

/** What the workbench can pick from, as THIS viewer may see it: the repositories they can read with their blocks, and the processes already declared. */
export async function GET(req: Request) {
  const w = await loadWorkspace(req, new URL(req.url).searchParams.get("home"));
  if (!w.ok) return Response.json({ error: w.message }, { status: w.status });
  const c = await candidatesFor(w.view, w.view.home);
  const hidden = w.view.apps.flatMap((a) => a.repos).filter((r) => r.status === "restricted").length;
  return withSetCookie(Response.json({ name: w.view.name, home: w.view.home, apps: w.view.apps.map((a) => ({ id: a.id, name: a.name })), ...c, hidden }), w.setCookie);
}

/**
 * Places a draft process against the code as this viewer may see it, so the workbench can show each step and handoff's status and verdict
 * while it is edited. Read-only: nothing is stored, and no permission beyond reading the workspace is needed.
 */
export async function POST(req: Request) {
  const rl = rateLimit(req, LIMITS.write);
  if (!rl.ok) return tooMany(rl);
  const raw = await req.text();
  if (raw.length > 40_000) return Response.json({ error: "Too large." }, { status: 413 });
  let body: { home?: unknown; process?: unknown };
  try { body = JSON.parse(raw); } catch { return Response.json({ error: "Bad request." }, { status: 400 }); }
  if (typeof body.home !== "string") return Response.json({ error: "Bad request." }, { status: 400 });

  const w = await loadWorkspace(req, body.home);
  if (!w.ok) return Response.json({ error: w.message }, { status: w.status });

  const parsed = ProcessSchema.safeParse(body.process);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return withSetCookie(Response.json({ invalid: `${i.path.join(".") || "process"}: ${i.message}` }), w.setCookie);
  }
  const checked = parseProcess(serializeProcesses([parsed.data]), w.declaration);
  const draft = checked.processes[0] ?? parsed.data;
  const p = await previewProcess(w.view, w.view.home, await computeLinks(w.view, w.declaration, w.view.home), draft);
  return withSetCookie(Response.json({ ...p, problems: [...checked.errors, ...checked.problems] }), w.setCookie);
}
