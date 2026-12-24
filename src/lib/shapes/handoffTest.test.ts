import { describe, expect, it } from "vitest";
import { compareShapes } from "./compare";
import { testHandoff } from "./handoffTest";
import { toJsonSchema } from "./jsonschema";
import type { HandoffCheck } from "./pair";
import { buildSamples, checkSample } from "./sample";
import type { Field, Shape, TypeNode, UnknownShape } from "./types";

const S: TypeNode = { k: "prim", t: "string" }, N: TypeNode = { k: "prim", t: "number" }, B: TypeNode = { k: "prim", t: "boolean" };
const f = (name: string, type: TypeNode, optional = false): Field => ({ name, type, optional });
const obj = (...fields: Field[]): TypeNode => ({ k: "object", fields });
const shape = (root: TypeNode, o: Partial<Shape> = {}): Shape => ({ name: "S", root, source: "ts", evidence: { path: "a.ts", lines: "1-2" }, confidence: "high", ...o });
const unknown = (reason = "an untyped value"): UnknownShape => ({ unknown: true, reason });
const handoff = (producer: Shape | UnknownShape, consumer: Shape | UnknownShape, label = "request body"): HandoffCheck => ({
  id: "shape:x", key: "http:POST /x", kind: "http", from: { repo: "a/a", block: "b", path: "a.ts", lines: "1" }, to: { repo: "b/b", block: "b", path: "b.ts", lines: "1" },
  checks: [{ label, producer, consumer, comparison: compareShapes(producer, consumer) }], verdict: "match", fingerprint: "f", review: "unreviewed",
});

describe("buildSamples", () => {
  it("builds made-up values: required fields only, and all fields", () => {
    const set = buildSamples(obj(f("id", S), f("qty", N), f("note", S, true), f("when", { k: "prim", t: "date" })));
    expect(set.blind).toEqual([]);
    expect(set.samples.map((s) => s.label)).toEqual(["required fields only", "all fields"]);
    expect(JSON.parse(set.samples[0].json)).toEqual({ id: "example", qty: 1, when: "2026-01-01T00:00:00.000Z" });
    expect(JSON.parse(set.samples[1].json)).toHaveProperty("note", "example");
  });
  it("tries each variant of a union and an enum, and each literal", () => {
    const set = buildSamples(obj(f("kind", { k: "enum", v: ["a", "b", "c"] }), f("pay", { k: "union", of: [obj(f("card", S)), obj(f("iban", S))] })));
    const seen = set.samples.map((s) => JSON.parse(s.json));
    expect(seen.map((x) => x.kind)).toEqual(["a", "b", "c"]); // no optional fields, so "required only" and "all fields" are the same sample
    expect(seen.some((x) => "card" in x.pay) && seen.some((x) => "iban" in x.pay)).toBe(true);
  });
  it("says where it cannot sample instead of guessing", () => {
    const set = buildSamples(obj(f("a", { k: "unknown" }), f("b", { k: "prim", t: "any" }), f("c", { k: "ref", name: "<Money?>" })));
    expect(set.blind.join("|")).toMatch(/\$\.a .*could not be read.*\$\.b .*any.*\$\.c .*Money/);
  });
  it("drops a field that is only ever undefined and keeps lists to one item", () => {
    const set = buildSamples(obj(f("gone", { k: "prim", t: "undefined" }), f("tags", { k: "array", of: S })));
    expect(JSON.parse(set.samples[0].json)).toEqual({ tags: ["example"] });
  });
});

describe("checkSample", () => {
  const ok = (v: unknown, t: TypeNode) => checkSample(v, t).issues;
  it("accepts what fits and ignores extra fields", () => {
    expect(ok({ id: "a", extra: 1 }, obj(f("id", S)))).toEqual([]);
    expect(ok({}, obj(f("id", S, true)))).toEqual([]);
  });
  it("names the field that is missing, the wrong type, or not allowed", () => {
    expect(ok({}, obj(f("id", S)))).toEqual([{ path: "$.id", message: "it is missing" }]);
    expect(ok({ id: 1 }, obj(f("id", S)))[0]).toMatchObject({ path: "$.id", message: "a number arrives where a string is expected" });
    expect(ok({ k: "z" }, obj(f("k", { k: "enum", v: ["a", "b"] })))[0].message).toContain('"z" is not one of');
    expect(ok({ l: [1, "x"] }, obj(f("l", { k: "array", of: N })))[0].path).toBe("$.l[]");
  });
  it("treats null in a nullable union as fine, and a union as passing when any member does", () => {
    expect(ok({ a: null }, obj(f("a", { k: "union", of: [S, { k: "prim", t: "null" }] })))).toEqual([]);
    expect(ok({ a: true }, obj(f("a", { k: "union", of: [S, N] })))[0].message).toContain("none of the types");
  });
  it("reports unreadable expectations as blind, not as a pass", () => {
    const v = checkSample({ a: 1 }, obj(f("a", { k: "unknown" })));
    expect(v.issues).toEqual([]);
    expect(v.blind[0]).toContain("$.a");
  });
});

describe("testHandoff", () => {
  it("passes when everything that can be sent is accepted and nothing was left unread", () => {
    const t = testHandoff(handoff(shape(obj(f("id", S), f("n", N, true))), shape(obj(f("id", S), f("n", N, true)))));
    expect(t.status).toBe("pass");
    expect(t.parts[0].samples.length).toBeGreaterThan(0);
  });
  it("fails with the field and a sample when the receiver wants something the sender does not send", () => {
    const t = testHandoff(handoff(shape(obj(f("id", S))), shape(obj(f("id", S), f("total", N)))));
    expect(t.status).toBe("fail");
    expect(t.parts[0].samples[0].issues).toEqual([{ path: "$.total", message: "it is missing" }]);
    expect(t.parts[0].samples[0].json).toContain('"id": "example"');
  });
  it("fails for a type difference and for a Date the receiver expects but JSON turns into a string", () => {
    expect(testHandoff(handoff(shape(obj(f("ok", B))), shape(obj(f("ok", S))))).status).toBe("fail");
    expect(testHandoff(handoff(shape(obj(f("at", S))), shape(obj(f("at", { k: "prim", t: "date" }))))).parts[0].samples[0].issues[0].message).toContain("JSON has no dates");
    expect(testHandoff(handoff(shape(obj(f("at", { k: "prim", t: "date" }))), shape(obj(f("at", S))))).status).toBe("pass");
  });
  it("cannot test, and never passes, when either side could not be read or is only partly read", () => {
    expect(testHandoff(handoff(unknown(), shape(obj(f("id", S))))).parts[0]).toMatchObject({ status: "cannot-test", samples: [] });
    expect(testHandoff(handoff(shape(obj(f("id", S))), unknown("no type"))).parts[0].reasons[0]).toContain("no type");
    expect(testHandoff(handoff(shape(obj(f("id", { k: "unknown" }))), shape(obj(f("id", S))))).parts[0].reasons[0]).toContain("a guess");
    const partly = testHandoff(handoff(shape(obj(f("id", S))), shape(obj(f("id", S)), { partial: true })));
    expect(partly.status).toBe("cannot-test");
    expect(partly.parts[0].reasons[0]).toContain("not proof");
  });
  it("still fails on a definite problem even when part of the receiver is unreadable", () => {
    const t = testHandoff(handoff(shape(obj(f("a", S))), shape(obj(f("a", N), f("b", { k: "unknown" })))));
    expect(t.status).toBe("fail");
  });
  it("flags it when the comparison and the samples disagree", () => {
    const a = handoff(shape(obj(f("id", S))), shape(obj(f("id", S), f("total", N))));
    a.checks[0].comparison = { ...a.checks[0].comparison, verdict: "match" };
    expect(testHandoff(a).parts[0].disagrees).toContain("found no problem");
    const b = handoff(shape(obj(f("id", S))), shape(obj(f("id", S))));
    b.checks[0].comparison = { ...b.checks[0].comparison, verdict: "mismatch" };
    expect(testHandoff(b).parts[0].disagrees).toContain("every sample was accepted");
  });
  it("works for several checks and takes the worst", () => {
    const h = handoff(shape(obj(f("id", S))), shape(obj(f("id", S))));
    h.checks.push({ label: "response", producer: shape(obj(f("ok", B))), consumer: shape(obj(f("ok", S))), comparison: compareShapes(shape(obj(f("ok", B))), shape(obj(f("ok", S)))) });
    const t = testHandoff(h);
    expect(t.parts.map((p) => p.status)).toEqual(["pass", "fail"]);
    expect(t.status).toBe("fail");
  });
});

describe("toJsonSchema", () => {
  it("exports names and types, required fields, enums, unions, dates and maps", () => {
    const s = toJsonSchema(shape(obj(f("id", S), f("when", { k: "prim", t: "date" }), f("n", N, true), f("kind", { k: "enum", v: ["a", "b"] }), f("tags", { k: "array", of: S }), f("m", { k: "record", of: N }), f("u", { k: "union", of: [S, { k: "prim", t: "null" }, { k: "prim", t: "undefined" }] }))), "Order");
    expect(s).toMatchObject({ $schema: "https://json-schema.org/draft/2020-12/schema", title: "Order", type: "object", required: ["id", "when", "kind", "tags", "m", "u"] });
    const p = (s as { properties: Record<string, unknown> }).properties;
    expect(p.when).toEqual({ type: "string", format: "date-time" });
    expect(p.kind).toEqual({ enum: ["a", "b"] });
    expect(p.tags).toEqual({ type: "array", items: { type: "string" } });
    expect(p.m).toEqual({ type: "object", additionalProperties: { type: "number" } });
    expect(p.u).toEqual({ anyOf: [{ type: "string" }, { type: "null" }] });
    expect(s).not.toHaveProperty("x-twin-partial");
    expect(s.description).toContain("a.ts:1-2");
  });
  it("marks a schema partial when something could not be read, and never invents a type for it", () => {
    const s = toJsonSchema(shape(obj(f("a", { k: "unknown" }), f("b", { k: "ref", name: "<Money?>" }))), "X") as { properties: Record<string, { description: string }> };
    expect(s).toHaveProperty("x-twin-partial", true);
    expect(s.properties.a).toEqual({ description: "could not be read" });
    expect(s.properties.b.description).toContain("Money");
  });
});
