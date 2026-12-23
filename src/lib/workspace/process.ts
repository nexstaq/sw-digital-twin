import { parse } from "yaml";
import { z } from "zod";
import type { Workspace } from "./types";

/**
 * A process: steps across the repositories of one workspace, and the handoffs between them. Declared in `.twin/process.yml` in the home
 * repository (reviewable, versioned), like the workspace file. The file says what is MEANT to happen; whether each handoff is seen in
 * the code or in traces, and whether the data matches, is worked out later and never written here.
 */
const RepoSlug = z.string().regex(/^[\w.-]+\/[\w.-]+$/).refine((s) => !s.includes(".."), "not a repository").transform((s) => s.toLowerCase());
const Id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/, "use lower-case letters, digits and dashes");

export const STEP_KINDS = ["http", "event", "queue", "manual"] as const;
export const MAX_PROCESSES = 5;
export const MAX_STEPS = 12;
export const MAX_HANDOFFS = 20;

export const StepSchema = z.object({
  id: Id,
  name: z.string().trim().min(1).max(80),
  /** the repository that does this step; a manual step (a person does it) may have none */
  repo: RepoSlug.optional(),
  /** a route or block in that repository's map, e.g. "POST /api/orders" or a node id */
  block: z.string().trim().min(1).max(160).optional(),
  kind: z.enum(STEP_KINDS).default("http"),
});

export const HandoffSchema = z.object({
  from: Id,
  to: Id,
  kind: z.enum(STEP_KINDS).default("http"),
  label: z.string().trim().min(1).max(60).optional(),
  /** a name for the data that moves, used later to look up its shape; never the data itself */
  carries: z.string().trim().min(1).max(120).optional(),
});

export const ProcessSchema = z.object({
  id: Id,
  name: z.string().trim().min(1).max(80),
  steps: z.array(StepSchema).min(1).max(MAX_STEPS),
  handoffs: z.array(HandoffSchema).max(MAX_HANDOFFS).default([]),
});

export const ProcessFileSchema = z.object({ processes: z.array(ProcessSchema).min(1).max(MAX_PROCESSES) });

export type Step = z.infer<typeof StepSchema>;
export type Handoff = z.infer<typeof HandoffSchema>;
export type Process = z.infer<typeof ProcessSchema>;

/**
 * `.twin/process.yml` -> processes, plus anything wrong with them. Never throws.
 * - `errors`: the file cannot be used at all (bad YAML, wrong shape, over a limit). `processes` is then empty.
 * - `problems`: parts that were dropped or look wrong (a step in a repository the workspace does not hold, a handoff to nowhere).
 *   The rest of the process is kept, so one typo does not hide the whole diagram.
 * Pass the workspace to check each step's repository against it.
 */
export function parseProcess(text: string, workspace?: Workspace): { processes: Process[]; problems: string[]; errors: string[] } {
  let raw: unknown;
  try { raw = parse(text); } catch (e) { return { processes: [], problems: [], errors: [`.twin/process.yml is not valid YAML: ${e instanceof Error ? e.message.split("\n")[0] : "parse error"}`] }; }
  const r = ProcessFileSchema.safeParse(raw);
  if (!r.success) {
    const i = r.error.issues[0];
    return { processes: [], problems: [], errors: [`.twin/process.yml: ${i.path.join(".") || "file"}: ${i.message}`] };
  }

  const repos = workspace ? new Set(workspace.apps.flatMap((a) => a.repos)) : null;
  const problems: string[] = [];
  const seenProcess = new Set<string>();
  const processes: Process[] = [];

  for (const p of r.data.processes) {
    const at = `Process "${p.id}"`;
    if (seenProcess.has(p.id)) { problems.push(`${at}: another process already uses this id, so this one was skipped.`); continue; }
    seenProcess.add(p.id);

    const stepIds = new Set<string>();
    const steps: Step[] = [];
    for (const s of p.steps) {
      if (stepIds.has(s.id)) { problems.push(`${at}: two steps share the id "${s.id}"; the second was dropped.`); continue; }
      stepIds.add(s.id);
      if (!s.repo && s.kind !== "manual") problems.push(`${at}: step "${s.id}" names no repository, so nothing can be checked for it.`);
      if (s.repo && repos && !repos.has(s.repo)) problems.push(`${at}: step "${s.id}" is in ${s.repo}, which is not part of this workspace.`);
      steps.push(s);
    }

    const handoffs: Handoff[] = [];
    const seen = new Set<string>();
    for (const h of p.handoffs) {
      if (h.from === h.to) { problems.push(`${at}: a handoff goes from "${h.from}" to itself; it was dropped.`); continue; }
      const missing = [h.from, h.to].filter((x) => !stepIds.has(x));
      if (missing.length) { problems.push(`${at}: a handoff names ${missing.map((m) => `"${m}"`).join(" and ")}, which ${missing.length > 1 ? "are not steps" : "is not a step"} of this process; it was dropped.`); continue; }
      const key = `${h.from}>${h.to}:${h.kind}`;
      if (seen.has(key)) { problems.push(`${at}: the handoff ${h.from} to ${h.to} (${h.kind}) is listed twice; the second was dropped.`); continue; }
      seen.add(key);
      handoffs.push(h);
    }

    // a step nothing connects to, in a process of several steps, is probably a forgotten handoff
    if (steps.length > 1) {
      const linked = new Set(handoffs.flatMap((h) => [h.from, h.to]));
      for (const s of steps) if (!linked.has(s.id)) problems.push(`${at}: step "${s.id}" has no handoff to or from it.`);
    }
    if (hasCycle(steps, handoffs)) problems.push(`${at}: its handoffs loop back on themselves. A loop is allowed (a retry, a reply), but check it is meant.`);

    processes.push({ ...p, steps, handoffs });
  }
  return { processes, problems, errors: [] };
}

function hasCycle(steps: Step[], handoffs: Handoff[]): boolean {
  const next = new Map<string, string[]>();
  for (const h of handoffs) next.set(h.from, [...(next.get(h.from) ?? []), h.to]);
  const state = new Map<string, 1 | 2>(); // 1 = on the current path, 2 = done
  const visit = (id: string): boolean => {
    if (state.get(id) === 1) return true;
    if (state.get(id) === 2) return false;
    state.set(id, 1);
    for (const n of next.get(id) ?? []) if (visit(n)) return true;
    state.set(id, 2);
    return false;
  };
  return steps.some((s) => visit(s.id));
}

const q = (s: string) => JSON.stringify(s); // a JSON string is a valid YAML double-quoted string, so any text is safe to write
const flow = (o: Record<string, string | undefined>) => `{ ${Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${q(v!)}`).join(", ")} }`;

/**
 * Processes -> the text of `.twin/process.yml`. One step or handoff per line so a change reads cleanly in a diff.
 * Defaults (kind: http) are written out only when they differ, so what is written reads as what was meant.
 * Always parses back to the same processes (see the round-trip test).
 */
export function serializeProcesses(processes: Process[]): string {
  const out = ["# Processes across this workspace's repositories. Edited with the workbench; safe to edit by hand.", "processes:"];
  for (const p of processes) {
    out.push(`  - id: ${q(p.id)}`, `    name: ${q(p.name)}`, "    steps:");
    for (const s of p.steps) out.push(`      - ${flow({ id: s.id, name: s.name, repo: s.repo, block: s.block, kind: s.kind === "http" ? undefined : s.kind })}`);
    if (p.handoffs.length) {
      out.push("    handoffs:");
      for (const h of p.handoffs) out.push(`      - ${flow({ from: h.from, to: h.to, kind: h.kind === "http" ? undefined : h.kind, label: h.label, carries: h.carries })}`);
    } else out.push("    handoffs: []");
  }
  return out.join("\n") + "\n";
}
