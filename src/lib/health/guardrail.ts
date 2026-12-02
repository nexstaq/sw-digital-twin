import type { Schedule } from "@/lib/security/types";

/**
 * T3: a guardrail that auto-pauses a repo's own scheduled re-scan on sustained failing telemetry - not a new
 * mechanism, the existing `Schedule`. Pure: the caller decides WHEN to call this (a transition into "failing", see
 * `alertRun.ts`) and persists the result.
 *
 * `runtimeHealth()` only ever reports "failing" once the last two consecutive buckets agree (its own internal
 * "last2.every" discipline, or an EWMA `hold` of 2) - one flaky sample can never reach this function at all, so no
 * second consecutive-check layer is needed on top of that.
 */
export function pauseForGuardrail(schedule: Schedule, now: number): Schedule {
  if (schedule.pausedBy) return schedule; // never re-pause an already-paused one
  return { ...schedule, pausedBy: "guardrail", pausedAt: now };
}
