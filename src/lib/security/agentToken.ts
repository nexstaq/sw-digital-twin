import { randomBytes, timingSafeEqual } from "node:crypto";
import { hashSecret, SECRET } from "@/lib/share/token";

/**
 * Z5: a maintainer-issued, revocable credential for an agent platform's own tooling to trigger a scan directly,
 * without going through a GitHub webhook. Same shape and mechanics as a read-only share token (`src/lib/share/token.ts`)
 * - only a hash is ever stored, the secret is shown once - but a distinct type: this one can trigger a write (a scan,
 * stored as the repo's current findings), a read-only share link cannot, so revoking one must never touch the other.
 */
export interface AgentToken {
  id: string;
  hash: string;
  label?: string;
  createdBy: string;
  createdAt: number;
  revokedAt?: number;
}

export const newAgentTokenId = () => randomBytes(6).toString("hex");

/**
 * The live token this secret matches, or null - for a wrong secret, a missing one, and a revoked one alike, so a
 * caller can never learn from the response which of the three it was. Constant-time compare; no early exit, so
 * checking against more tokens never reveals which one (if any) matched sooner.
 */
export function matchAgentToken(tokens: AgentToken[], secret: string): AgentToken | null {
  if (!SECRET.test(secret)) return null;
  const want = Buffer.from(hashSecret(secret), "hex");
  let found: AgentToken | null = null;
  for (const t of tokens) {
    const have = Buffer.from(t.hash, "hex");
    if (have.length === want.length && timingSafeEqual(have, want) && !t.revokedAt) found = t;
  }
  return found;
}
