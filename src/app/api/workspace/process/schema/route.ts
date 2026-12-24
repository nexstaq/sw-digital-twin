import { withSetCookie } from "@/lib/auth/viewer";
import { LIMITS, rateLimit, tooMany } from "@/lib/security/ratelimit";
import { toJsonSchema } from "@/lib/shapes/jsonschema";
import { loadWorkspace } from "@/lib/workspace/load";
import { handoffForViewer } from "@/lib/workspace/viewerHandoffs";

/**
 * One side of a handoff as a JSON Schema: ?home=owner/name&id=shape:…&part=<label, e.g. "response">&side=sent|expected.
 * Names and types only. Only for a handoff this viewer can see, and only when that side could be read.
 */
export async function GET(req: Request) {
  const rl = rateLimit(req, LIMITS.handoffTest);
  if (!rl.ok) return tooMany(rl);
  const u = new URL(req.url);
  const id = u.searchParams.get("id") ?? "", part = u.searchParams.get("part") ?? "", side = u.searchParams.get("side");
  if (!id.startsWith("shape:") || id.length > 120 || part.length > 60 || (side !== "sent" && side !== "expected")) return Response.json({ error: "Bad request." }, { status: 400 });

  const w = await loadWorkspace(req, u.searchParams.get("home"));
  if (!w.ok) return Response.json({ error: w.message }, { status: w.status });
  const h = await handoffForViewer(w, id);
  const c = h?.checks.find((x) => x.label === part);
  if (!h || !c) return Response.json({ error: "No such handoff." }, { status: 404 });
  const s = side === "sent" ? c.producer : c.consumer;
  if ("unknown" in s) return Response.json({ error: `This side could not be read: ${s.reason}` }, { status: 422 });

  const title = `${h.key.replace(/^(http|queue|event):/, "")} ${c.label} (${side})`;
  const file = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "shape"}.schema.json`;
  return withSetCookie(new Response(JSON.stringify(toJsonSchema(s, title), null, 2), { headers: { "content-type": "application/schema+json", "content-disposition": `attachment; filename="${file}"`, "cache-control": "no-store" } }), w.setCookie);
}
