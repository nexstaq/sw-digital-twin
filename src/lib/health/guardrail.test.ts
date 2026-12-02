import { describe, expect, it } from "vitest";
import type { Schedule } from "@/lib/security/types";
import { pauseForGuardrail } from "./guardrail";

const schedule = (over: Partial<Schedule> = {}): Schedule => ({ cadence: "daily", enabledBy: "ada", enabledAt: 1, ...over });

describe("pauseForGuardrail", () => {
  it("pauses an active schedule, recording who (the guardrail) and when", () => {
    const s = pauseForGuardrail(schedule(), 1000);
    expect(s).toMatchObject({ pausedBy: "guardrail", pausedAt: 1000 });
    expect(s.cadence).toBe("daily"); // everything else about the schedule is untouched
  });
  it("never re-pauses an already-paused schedule: the original pausedAt is preserved", () => {
    const already = schedule({ pausedBy: "guardrail", pausedAt: 500 });
    expect(pauseForGuardrail(already, 1000)).toEqual(already);
  });
});
