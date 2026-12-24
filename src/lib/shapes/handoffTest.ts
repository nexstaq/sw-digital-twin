import type { HandoffCheck } from "./pair";
import { buildSamples, checkSample, type Issue } from "./sample";
import type { Shape, UnknownShape } from "./types";

/**
 * "Test this handoff": for each thing that moves across it (a request body, a response, a message), build made-up values the sender's
 * shape allows and ask whether the receiver's shape would accept them. Runs entirely inside the twin: it reads two shapes and builds values;
 * it never calls an endpoint, publishes to a queue or emits an event.
 *
 * As with the comparison, "pass" is only said when nothing could be left unread. A shape with unknown, any or unresolved parts, or one the
 * reader only partly read, gives "cannot-test", never "pass".
 */
export type TestStatus = "pass" | "fail" | "cannot-test";
export interface SampleOutcome { label: string; json: string; issues: Issue[] }
export interface PartTest {
  label: string;
  status: TestStatus;
  /** why it cannot be tested, or what the failing samples have in common */
  reasons: string[];
  samples: SampleOutcome[];
  /** the type comparison and the samples gave different answers; look closely */
  disagrees?: string;
}
export interface HandoffTest { id: string; status: TestStatus; parts: PartTest[] }

const isShape = (s: Shape | UnknownShape): s is Shape => !("unknown" in s);
const worse = (a: TestStatus, b: TestStatus): TestStatus => (a === "fail" || b === "fail" ? "fail" : a === "cannot-test" || b === "cannot-test" ? "cannot-test" : "pass");

export function testHandoff(h: HandoffCheck): HandoffTest {
  const parts = h.checks.map((c): PartTest => {
    const { producer, consumer } = c;
    if (!isShape(producer)) return { label: c.label, status: "cannot-test", reasons: [`What is sent could not be read: ${producer.reason}`], samples: [] };
    if (!isShape(consumer)) return { label: c.label, status: "cannot-test", reasons: [`What is expected could not be read: ${consumer.reason}`], samples: [] };

    const set = buildSamples(producer.root);
    if (set.blind.length || !set.samples.length) {
      return { label: c.label, status: "cannot-test", reasons: set.blind.length ? [`A sample would be a guess: ${set.blind.join("; ")}.`] : ["The sender's shape allows no value to build a sample from."], samples: [] };
    }

    const reasons: string[] = [];
    const samples: SampleOutcome[] = [];
    const blind = new Set<string>();
    for (const s of set.samples) {
      const v = checkSample(s.value, consumer.root);
      samples.push({ label: s.label, json: s.json, issues: v.issues });
      v.blind.forEach((b) => blind.add(b));
    }
    const failing = samples.filter((s) => s.issues.length);
    let status: TestStatus;
    if (failing.length) { status = "fail"; reasons.push(`${failing.length} of ${samples.length} samples would not be accepted.`); }
    else {
      const open = [...(producer.partial || producer.truncated ? ["part of the sender's shape was not read"] : []), ...(consumer.partial || consumer.truncated ? ["part of the receiver's shape was not read"] : []), ...(blind.size ? [`what the receiver expects could not be read at ${[...blind].join("; ")}`] : [])];
      status = open.length ? "cannot-test" : "pass";
      if (open.length) reasons.push(`The samples passed, but ${open.join(", and ")}, so this is not proof.`);
    }

    let disagrees: string | undefined;
    const v = c.comparison.verdict;
    if (status === "fail" && (v === "match" || v === "compatible")) disagrees = "The type comparison found no problem, but a sample would not be accepted. One of the two is wrong; read the sample below.";
    if (status === "pass" && v === "mismatch") disagrees = "The type comparison found a mismatch, but every sample was accepted. The samples may not exercise the difference (for example an optional field, or a value that is only sometimes sent).";
    return { label: c.label, status, reasons, samples, ...(disagrees ? { disagrees } : {}) };
  });
  return { id: h.id, status: parts.reduce<TestStatus>((a, p) => worse(a, p.status), parts.length ? "pass" : "cannot-test"), parts };
}
