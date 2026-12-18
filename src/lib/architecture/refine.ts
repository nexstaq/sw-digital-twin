import { generateText, Output } from "ai";
import { z } from "zod";
import { resolveModel, type ResolvedModel } from "@/lib/narrate/model";
import type { TwinGraph, TwinNode } from "@/lib/graph/types";
import { RoleSchema } from "@/lib/graph/schemas";
import { placementOf, type Role } from "./classify";

/**
 * Optional AI step for blocks the rules could not place ("unclassified"). Rules come first and always run; this only fills gaps,
 * and only when AI settings and keys are present (the same switch the plain-English descriptions use). Everything it adds is
 * marked inferred, says it came from the AI, and is checked: an unknown id, an unknown role or "unclassified" is ignored, and a
 * block the rules already placed is never touched. Only names, kinds and file PATHS are sent: no source, no README.
 */
const MAX_NODES = 25;
const ROLES = RoleSchema.options.filter((r) => r !== "unclassified");

const Out = z.object({
  nodes: z.array(z.object({
    id: z.string().describe("Exactly one of the ids provided."),
    role: z.string().describe(`One of: ${ROLES.join(", ")}.`),
    reason: z.string().describe("One short sentence on why, based only on the name and path given."),
  })),
});
export type Refinement = z.infer<typeof Out>;

const SYSTEM = `You place software components into architectural roles. For each component, choose the single best role from the list, using only its name, kind and file path. If the evidence is too thin to choose, leave it out of your answer. Do not invent components. Roles: ${ROLES.join(", ")}.`;

export interface RefineOptions {
  model?: ResolvedModel | null;
  private?: boolean;
  signal?: AbortSignal;
  /** test seam: replaces the model call */
  generate?: (system: string, prompt: string) => Promise<Refinement>;
}
export interface RefineResult { graph: TwinGraph; changed: number; warning?: string }

const describe = (g: TwinGraph, n: TwinNode) => {
  const parent = g.nodes.find((p) => p.id === n.parentId)?.label;
  return `- id: ${n.id} | name: ${n.label} | kind: ${n.kind}${parent ? ` | inside: ${parent}` : ""} | path: ${n.evidence[0]?.path ?? "?"}`;
};

/** Never throws; with no model and no test seam it returns the graph untouched. */
export async function refineRoles(graph: TwinGraph, opts: RefineOptions = {}): Promise<RefineResult> {
  const todo = graph.nodes.filter((n) => n.role === "unclassified").slice(0, MAX_NODES);
  if (!todo.length) return { graph, changed: 0 };
  const model = opts.model === undefined ? resolveModel(process.env, { allowDevKey: !opts.private }) : opts.model;
  if (!model && !opts.generate) return { graph, changed: 0 };
  try {
    const prompt = `Components:\n${todo.map((n) => describe(graph, n)).join("\n")}`;
    const out = opts.generate
      ? await opts.generate(SYSTEM, prompt)
      : (await generateText({
        model: model!.model, system: SYSTEM, prompt, temperature: 0, maxRetries: 1, output: Output.object({ schema: Out }),
        abortSignal: opts.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(45_000)]) : AbortSignal.timeout(45_000),
      })).output;

    const ask = new Set(todo.map((n) => n.id));
    const picks = new Map<string, { role: Role; reason: string }>();
    for (const x of out.nodes) {
      const role = ROLES.find((r) => r === x.role);
      if (ask.has(x.id) && role && !picks.has(x.id)) picks.set(x.id, { role, reason: x.reason.replace(/\s+/g, " ").trim().slice(0, 140) || "Chosen by the AI from the name and path." });
    }
    if (!picks.size) return { graph, changed: 0 };
    return {
      changed: picks.size,
      graph: {
        ...graph,
        nodes: graph.nodes.map((n) => {
          const p = picks.get(n.id);
          return p ? { ...n, role: p.role, ...placementOf(p.role), inferred: true, roleReason: `AI: ${p.reason}` } : n;
        }),
      },
    };
  } catch (e) {
    return { graph, changed: 0, warning: `The AI could not place the unclassified blocks (${e instanceof Error ? e.message.slice(0, 80) : "error"}); they stay unclassified.` };
  }
}
