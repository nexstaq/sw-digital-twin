import { parse } from "yaml";
import { MAX_WORKSPACE_REPOS, WorkspaceSchema, type Workspace } from "./types";

/** `.twin/workspace.yml` -> a workspace, or the reasons it is not one. Never throws. */
export function parseWorkspace(text: string): { workspace?: Workspace; errors: string[] } {
  let raw: unknown;
  try { raw = parse(text); } catch (e) { return { errors: [`.twin/workspace.yml is not valid YAML: ${e instanceof Error ? e.message.split("\n")[0] : "parse error"}`] }; }
  const r = WorkspaceSchema.safeParse(raw);
  if (!r.success) {
    const i = r.error.issues[0];
    return { errors: [`.twin/workspace.yml: ${i.path.join(".") || "file"}: ${i.message}`] };
  }
  const ws = r.data;
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const a of ws.apps) { if (ids.has(a.id)) errors.push(`Two applications share the id "${a.id}".`); ids.add(a.id); }
  for (const l of ws.links) {
    if (!ids.has(l.from) || !ids.has(l.to)) errors.push(`A declared link names an application that is not declared: ${l.from} to ${l.to}.`);
    else if (l.from === l.to) errors.push(`A declared link goes from "${l.from}" to itself.`);
  }
  const repos = new Set(ws.apps.flatMap((a) => a.repos));
  if (repos.size > MAX_WORKSPACE_REPOS) errors.push(`A workspace holds at most ${MAX_WORKSPACE_REPOS} repositories; this one lists ${repos.size}.`);
  return errors.length ? { errors } : { workspace: ws, errors: [] };
}
