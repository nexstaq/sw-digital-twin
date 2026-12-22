import { z } from "zod";

const RepoSlug = z.string().regex(/^[\w.-]+\/[\w.-]+$/).refine((s) => !s.includes(".."), "not a repository").transform((s) => s.toLowerCase());
const Id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/, "use lower-case letters, digits and dashes");

/** One application: a product people recognise, built from one or more repositories, running in one or more environments. */
export const AppSchema = z.object({
  id: Id,
  name: z.string().min(1).max(80),
  owner: z.string().max(80).optional(),
  /** 1 = low, 2 = normal, 3 = critical to the business */
  criticality: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(2),
  repos: z.array(RepoSlug).min(1).max(6),
  environments: z.array(z.object({ name: z.string().min(1).max(40), url: z.string().url().max(200).optional() })).max(6).default([]),
});

/** A connection between two applications that a person states outright. */
export const DeclaredLinkSchema = z.object({
  from: Id,
  to: Id,
  label: z.string().trim().min(1).max(60).optional(),
  kind: z.enum(["http", "event", "data", "ci", "other"]).default("http"),
});

/**
 * A workspace: the applications that make up one business system. Declared in `.twin/workspace.yml` in a "home" repository
 * (reviewable, versioned). The declaration says what exists; what connects it is found or confirmed later, with evidence.
 */
export const WorkspaceSchema = z.object({
  name: z.string().min(1).max(80),
  apps: z.array(AppSchema).min(1).max(8),
  /** connections a person states outright ("declared"): no evidence needed, and the file is the record of who said so */
  links: z.array(DeclaredLinkSchema).max(30).default([]),
});

export type App = z.infer<typeof AppSchema>;
export type Workspace = z.infer<typeof WorkspaceSchema>;
export type DeclaredLink = z.infer<typeof DeclaredLinkSchema>;

/** Most repositories one workspace may hold. Scans of N repositories are read from stored maps, so the cap bounds the work per request. */
export const MAX_WORKSPACE_REPOS = 12;

/** A block of one repository, named so it cannot collide with a block of another: "owner/name::pkg:apps/web". */
export const refId = (repo: string, nodeId: string) => `${repo.toLowerCase()}::${nodeId}`;
export function splitRef(ref: string): { repo: string; nodeId: string } | null {
  const i = ref.indexOf("::");
  return i > 0 && i < ref.length - 2 ? { repo: ref.slice(0, i), nodeId: ref.slice(i + 2) } : null;
}

/** Workspaces are behind a switch while they are being built: set TWIN_WORKSPACES=1. */
export const workspacesEnabled = (env: NodeJS.ProcessEnv = process.env) => env.TWIN_WORKSPACES === "1";
