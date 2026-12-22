import { z } from "zod";

/** What a person decided about one detected cross-application link. Kept with the HOME repository of the workspace. */
export const LinkDecisionSchema = z.object({
  status: z.enum(["confirmed", "rejected"]),
  /** an edit: the person's own wording for the link */
  label: z.string().trim().min(1).max(60).optional(),
  /** GitHub login of the person who decided (audit) */
  by: z.string().min(1).max(80),
  at: z.number().int().nonnegative(),
});
export type LinkDecision = z.infer<typeof LinkDecisionSchema>;

/** most decisions one workspace keeps; a decision is a few dozen bytes */
export const MAX_DECISIONS = 300;
