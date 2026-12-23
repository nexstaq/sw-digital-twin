import type { Parser } from "@/lib/ingest/parse";
import { FN_TYPES, enclosingFn, findBinding, fnOf, named, paramName, paramNodes, typeFromUses, typeOfExpr } from "./infer";
import { lookup, newCtx, tsType, type Ctx, type FileIdx, type Project } from "./ts";
import { UNKNOWN, lineSpan, type Field, type Shape, type TypeNode, type UnknownShape } from "./types";

type N = ReturnType<Parser["parse"]>["rootNode"];

/**
 * The places where data leaves or enters code, with the shape of that data: what each HTTP route returns and expects, what each
 * HTTP call sends and expects back, and what each queue or event producer sends and consumer expects.
 * A producer and a consumer that share a `key` are the two ends of one handoff (matched and compared in a later step).
 * What cannot be told is an explicit `unknown` contract with a reason; nothing is left out.
 */
export type BlockKind = "http-route" | "http-call" | "queue-send" | "queue-receive" | "event-emit" | "event-listen";
export interface Contract { label: string; shape: Shape | UnknownShape }
export interface Block {
  key: string;
  name: string;
  kind: BlockKind;
  path: string;
  lines: string;
  /** an HTTP call: the host written in the URL, when it is written out */
  host?: string;
  /** what this block sends out / what it takes in */
  outputs: Contract[];
  inputs: Contract[];
  notes: string[];
}
export interface QueueTrigger { path: string; topic: string }
export interface DetectOptions {
  repo?: string;
  /** shapes read from OpenAPI documents (named "METHOD /path 201" or "METHOD /path request") */
  openapi?: Shape[];
  /** which route consumes which topic (from vercel.json) */
  triggers?: QueueTrigger[];
}

export const MAX_BLOCKS = 400;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const unq = (s: string) => s.replace(/^['"`]|['"`]$/g, "");

// ------------------------------------------------------------------ building contracts
function shape(label: string, t: TypeNode, c: Ctx, file: FileIdx, at: N): Shape {
  const src = c.guessed ? "inferred" : c.zod ? "zod" : "ts";
  return { name: label, root: t, source: src, evidence: { path: file.path, lines: lineSpan(at) }, confidence: c.guessed || c.partial || c.truncated ? "medium" : "high", ...(c.partial ? { partial: true } : {}), ...(c.truncated ? { truncated: true } : {}) };
}
const known = (label: string, t: TypeNode, c: Ctx, file: FileIdx, at: N): Contract => ({ label, shape: shape(label, t, c, file, at) });
const unknown = (label: string, reason: string, file: FileIdx, at?: N): Contract => ({ label, shape: { unknown: true, reason, evidence: { path: file.path, ...(at ? { lines: lineSpan(at) } : {}) } } });

/** the payload of a value read in code: its declared type from how it is used next, else what the code says about its use */
function payload(label: string, refs: N[], file: FileIdx, project: Project, at: N, why: string): Contract {
  const c = newCtx(project, file);
  const r = typeFromUses(refs, c);
  if (r) return known(label, r.t, c, file, r.at);
  return unknown(label, why, file, at);
}
/** the payload given as an expression (what a producer passes to send/emit/add) */
function sent(label: string, expr: N | undefined, file: FileIdx, project: Project, at: N, tsArg?: N | null): Contract {
  const c = newCtx(project, file);
  if (tsArg) return known(label, tsType(tsArg, c, 0), c, file, tsArg); // an explicit type argument says it outright
  if (!expr) return unknown(label, "No payload is passed.", file, at);
  const t = typeOfExpr(expr, c);
  if (t.k === "unknown") return unknown(label, "The payload's type cannot be worked out from the code here (give it a type annotation or build it with a typed schema).", file, expr);
  return known(label, t, c, file, expr);
}

// ------------------------------------------------------------------ small helpers
const argsOf = (call: N): N[] => (named(call, "arguments")?.namedChildren ?? []).filter((x) => x.type !== "comment");
const typeArg = (call: N): N | null => named(call, "type_arguments")?.namedChildren.find((x) => x.type !== "comment") ?? null;
const calls = (root: N): N[] => root.descendantsOfType("call_expression");
const calleeText = (call: N) => fnOf(call)?.text ?? "";

/** a string written out, or a `const NAME = "…"` in this file */
function stringValue(n: N | undefined): string | null {
  if (!n) return null;
  if (n.type === "string") return unq(n.text);
  if (n.type === "template_string" && !n.namedChildren.some((x) => x.type === "template_substitution")) return unq(n.text);
  if (n.type === "identifier") {
    const b = findBinding(n.text, n);
    const v = b?.kind === "var" ? named(b.declarator, "value") : null;
    return v && v !== n ? stringValue(v) : null;
  }
  return null;
}
const imported = (file: FileIdx, name: string, specs: string[]) => { const i = file.imports.get(name); return !!i && specs.includes(i.spec); };

function lookupFnFor(arg: N | undefined, c: Ctx): { fn: N; file: FileIdx } | null {
  if (!arg) return null;
  if (FN_TYPES.has(arg.type)) return { fn: arg, file: c.file };
  if (arg.type === "identifier") { const h = lookup(c, arg.text); return h?.decl.kind === "fn" ? { fn: h.decl.node, file: h.file } : null; }
  return null;
}
/** the first parameter's uses inside a handler, or its declared type */
function paramPayload(label: string, fn: N, fnFile: FileIdx, project: Project, why: string, at: N, idx = 0): Contract {
  const p = paramNodes(fn)[idx];
  const c = newCtx(project, fnFile);
  if (!p) return unknown(label, "The handler takes no parameter, so nothing is read.", fnFile, fn);
  const annot = p.type === "identifier" ? null : named(p, "type");
  if (annot) return known(label, tsType(annot, c, 0), c, fnFile, annot);
  const name = paramName(p);
  const body = named(fn, "body");
  if (!name || !body) return unknown(label, why, fnFile, p);
  const refs = body.descendantsOfType("identifier").filter((x) => x.text === name && !(x.parent?.type === "pair" && x.parent.childForFieldName("key")?.id === x.id));
  return payload(label, refs, fnFile, project, at, why);
}

// ------------------------------------------------------------------ HTTP routes (Next.js App Router)
const ROUTE_FILE = /(^|\/)app\/(.+\/)?route\.(ts|tsx|js|jsx|mts|mjs)$/;
export function routePathOf(file: string): string | null {
  if (!ROUTE_FILE.test(file)) return null;
  const m = /(?:^|\/)app\/(.*)$/.exec(file);
  if (!m) return null;
  const segs = m[1].split("/").slice(0, -1).filter((x) => !/^\(.*\)$/.test(x) && !x.startsWith("@"));
  const out = segs.map((x) => x.replace(/^\[\[\.\.\.(.+)\]\]$/, "{...$1}").replace(/^\[\.\.\.(.+)\]$/, "{...$1}").replace(/^\[(.+)\]$/, "{$1}"));
  return "/" + out.join("/");
}
/** `Promise<NextResponse<T>>` or `NextResponse<T>` on a handler: T */
function responseGeneric(fn: N): N | null {
  const rt = named(fn, "return_type");
  let t: N | undefined = rt?.namedChildren[0];
  const argsOfGeneric = (g: N) => (named(g, "type_arguments") ?? g.namedChildren.find((x) => x.type === "type_arguments"))?.namedChildren.filter((x) => x.type !== "comment") ?? [];
  const nameOf = (g: N) => (named(g, "name") ?? g.namedChildren[0])?.text ?? "";
  if (t?.type === "generic_type" && nameOf(t) === "Promise") t = argsOfGeneric(t)[0];
  if (t?.type === "generic_type" && /^(NextResponse|TypedResponse|Response)$/.test(nameOf(t))) return argsOfGeneric(t)[0] ?? null;
  return null;
}
const normTemplate = (p: string) => p.replace(/\{[^}]*\}/g, "{}");

function routeBlocks(file: FileIdx, project: Project, opts: DetectOptions, out: Block[]): void {
  const routePath = routePathOf(file.path);
  if (!routePath) return;
  for (const ch of file.root.namedChildren) {
    const decl = ch.type === "export_statement" ? named(ch, "declaration") : null;
    if (!decl) continue;
    if (decl.type === "function_declaration") {
      const m = named(decl, "name")?.text ?? "";
      if (METHODS.includes(m)) out.push(httpRoute(m, routePath, decl, decl, file, project, opts));
    } else if (decl.type === "lexical_declaration") {
      for (const v of decl.namedChildren) {
        const m = named(v, "name")?.text ?? "";
        const val = named(v, "value");
        if (v.type !== "variable_declarator" || !METHODS.includes(m) || !val) continue;
        if (FN_TYPES.has(val.type)) { out.push(httpRoute(m, routePath, val, v, file, project, opts)); continue; }
        if (val.type === "call_expression") {
          if (/(^|\.)handle(Node)?Callback$/.test(calleeText(val))) { queueConsumerRoute(val, v, file, project, opts, out); continue; }
          const inner = argsOf(val).find((a) => FN_TYPES.has(a.type)); // withAuth(async (req) => …)
          if (inner) { const b = httpRoute(m, routePath, inner, v, file, project, opts); b.notes.push(`Wrapped by ${calleeText(val)}(…); the wrapper's own behaviour is not read.`); out.push(b); continue; }
        }
        out.push({ key: `http:${m} ${routePath}`, name: `${m} ${routePath}`, kind: "http-route", path: file.path, lines: lineSpan(v), outputs: [unknown("response", "The handler could not be found in this file.", file, v)], inputs: [], notes: [] });
      }
    }
  }
}

function httpRoute(method: string, routePath: string, fn: N, at: N, file: FileIdx, project: Project, opts: DetectOptions): Block {
  const block: Block = { key: `http:${method} ${routePath}`, name: `${method} ${routePath}`, kind: "http-route", path: file.path, lines: lineSpan(at), outputs: [], inputs: [], notes: [] };
  const body = named(fn, "body");
  const reqName = paramNodes(fn)[0] ? paramName(paramNodes(fn)[0]) : null;

  // outputs: a declared response type wins; otherwise each 2xx JSON response, by status
  const generic = responseGeneric(fn);
  if (generic) { const c = newCtx(project, file); block.outputs.push(known("response", tsType(generic, c, 0), c, file, generic)); }
  else if (body) {
    const byStatus = new Map<number, { c: Ctx; ts: TypeNode[]; at: N }>();
    let unresolvedStatus = false;
    const add = (arg: N | undefined, init: N | undefined, node: N) => {
      let status = 200;
      const st = init?.type === "object" ? init.namedChildren.find((p) => p.type === "pair" && unq(named(p, "key")?.text ?? "") === "status") : undefined;
      if (st) { const v = named(st, "value")?.text ?? ""; if (/^\d{3}$/.test(v)) status = Number(v); else { unresolvedStatus = true; return; } }
      if (status < 200 || status >= 300 || status === 204 || status === 205) return;
      if (!arg) return;
      const e = byStatus.get(status) ?? { c: newCtx(project, file), ts: [], at: node };
      e.ts.push(typeOfExpr(arg, e.c));
      byStatus.set(status, e);
    };
    for (const call of calls(body)) {
      if (/^(Next)?Response\.json$/.test(calleeText(call))) { const a = argsOf(call); add(a[0], a[1], call); }
    }
    for (const nw of body.descendantsOfType("new_expression")) {
      if (!/^(Next)?Response$/.test(named(nw, "constructor")?.text ?? "")) continue;
      const a = argsOf(nw);
      const first = a[0];
      if (first?.type === "call_expression" && calleeText(first) === "JSON.stringify") add(argsOf(first)[0], a[1], nw);
    }
    for (const [status, e] of [...byStatus.entries()].sort((x, y) => x[0] - y[0])) {
      const t = e.ts.length === 1 ? e.ts[0] : { k: "union" as const, of: e.ts };
      block.outputs.push(known(`${status} response`, t, e.c, file, e.at));
    }
    if (!block.outputs.length) block.outputs.push(unknown("response", unresolvedStatus ? "The response status is not a plain number, so its body is not read." : "No JSON response was found in the handler (it may return a stream, a redirect or a non-JSON body).", file, at));
  } else block.outputs.push(unknown("response", "The handler has no body to read.", file, at));

  // what an OpenAPI document says about the same route
  for (const s of opts.openapi ?? []) {
    const m = /^([A-Z]+) (\S+) (\d{3}|request)$/.exec(s.name);
    if (!m || m[1] !== method || normTemplate(m[2]) !== normTemplate(routePath)) continue;
    if (m[3] === "request") block.inputs.push({ label: "request body (documented)", shape: s });
    else block.outputs.push({ label: `${m[3]} response (documented)`, shape: s });
  }

  // inputs: the request body, if the handler reads it as JSON
  if (body && reqName) {
    const reads = calls(body).filter((call) => { const f = fnOf(call); return f?.type === "member_expression" && named(f, "property")?.text === "json" && named(f, "object")?.text === reqName; });
    if (reads.length) {
      const c = newCtx(project, file);
      const r = typeFromUses([reads[0]], c);
      if (r) block.inputs.unshift(known("request body", r.t, c, file, r.at));
      else {
        const fields = destructuredFields(reads[0]);
        if (fields) { const c2 = newCtx(project, file); c2.guessed = true; c2.partial = true; block.inputs.unshift(known("request body (fields read)", { k: "object", fields }, c2, file, reads[0])); }
        else block.inputs.unshift(unknown("request body", "The body is read with .json() but nothing says its shape. Parse it with a zod schema or give it a type.", file, reads[0]));
      }
    }
  }
  return block;
}

/** `const { a, b } = await x.json()` -> the names used, each of unknown type (the type was never stated) */
function destructuredFields(call: N): Field[] | null {
  let cur: N = call;
  while (cur.parent && (cur.parent.type === "await_expression" || cur.parent.type === "parenthesized_expression")) cur = cur.parent;
  const d = cur.parent;
  if (d?.type !== "variable_declarator") return null;
  const pat = named(d, "name");
  if (pat?.type !== "object_pattern") return null;
  const out: Field[] = [];
  for (const p of pat.namedChildren) {
    if (p.type === "shorthand_property_identifier_pattern") out.push({ name: p.text, type: UNKNOWN, optional: false });
    else if (p.type === "pair_pattern") { const k = named(p, "key"); if (k) out.push({ name: unq(k.text), type: UNKNOWN, optional: false }); }
    else if (p.type === "object_assignment_pattern") { const l = p.namedChildren[0]; if (l) out.push({ name: l.text, type: UNKNOWN, optional: true }); }
  }
  return out.length ? out : null;
}

// ------------------------------------------------------------------ queue consumer route: `export const POST = handleCallback(handler)`
function queueConsumerRoute(call: N, at: N, file: FileIdx, project: Project, opts: DetectOptions, out: Block[]): void {
  const c0 = newCtx(project, file);
  const h = lookupFnFor(argsOf(call)[0], c0);
  let input: Contract;
  const ta = typeArg(call);
  if (ta) { const c = newCtx(project, file); input = known("message", tsType(ta, c, 0), c, file, ta); }
  else if (h) input = paramPayload("message", h.fn, h.file, project, "The handler reads its message but nothing says its shape. Type the parameter or parse it with a zod schema.", at);
  else input = unknown("message", "The handler could not be found, so its message is not read.", file, at);
  const topics = (opts.triggers ?? []).filter((t) => globMatch(t.path, file.path)).map((t) => t.topic);
  if (!topics.length) {
    out.push({ key: `queue:?${file.path}`, name: `queue consumer (${file.path})`, kind: "queue-receive", path: file.path, lines: lineSpan(at), outputs: [], inputs: [input], notes: ["No experimentalTriggers entry in vercel.json names this route, so the topic is unknown (and a consumer with no trigger never receives messages)."] });
    return;
  }
  for (const topic of new Set(topics)) out.push({ key: `queue:${topic}`, name: `consumer of ${topic}`, kind: "queue-receive", path: file.path, lines: lineSpan(at), outputs: [], inputs: [input], notes: [] });
}

function globMatch(pattern: string, file: string): boolean {
  const norm = (s: string) => s.replace(/^\.?\//, "");
  const re = new RegExp("^" + norm(pattern).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\0").replace(/\*/g, "[^/]*").replace(/\0/g, ".*") + "$");
  return re.test(norm(file)) || re.test(norm(file).replace(/^src\//, ""));
}

/** vercel.json `functions[path].experimentalTriggers[{type:"queue/…", topic}]` -> which route consumes which topic */
export function readQueueTriggers(text: string): QueueTrigger[] {
  try {
    const j = JSON.parse(text) as { functions?: Record<string, { experimentalTriggers?: { type?: string; topic?: string }[] }> };
    const out: QueueTrigger[] = [];
    for (const [p, f] of Object.entries(j.functions ?? {})) for (const t of f.experimentalTriggers ?? []) if (typeof t.topic === "string" && /^queue/.test(t.type ?? "queue")) out.push({ path: p, topic: t.topic });
    return out;
  } catch { return []; }
}

// ------------------------------------------------------------------ HTTP calls
/** `${BASE}/orders/${order.id}?x=1` -> { path: "/orders/{id}" } ; an absolute URL also gives its host */
export function parseUrl(n: N | undefined): { host?: string; path: string } | null {
  if (!n) return null;
  let s: string;
  if (n.type === "string") s = unq(n.text);
  else if (n.type === "template_string") {
    s = "";
    for (const ch of n.namedChildren) {
      if (ch.type === "string_fragment") s += ch.text;
      else if (ch.type === "template_substitution") { const ids = ch.descendantsOfType(["identifier", "property_identifier"]); s += `{${ids[ids.length - 1]?.text ?? ""}}`; }
    }
  } else if (n.type === "identifier") { const v = stringValue(n); if (v === null) return null; s = v; }
  else return null;
  s = s.split("#")[0].split("?")[0];
  let host: string | undefined;
  const abs = /^https?:\/\/([^/]+)(\/.*)?$/.exec(s);
  if (abs) { host = abs[1].includes("{") ? undefined : abs[1].toLowerCase(); s = abs[2] ?? "/"; }
  else if (s.startsWith("{")) { s = s.replace(/^\{[^}]*\}/, ""); if (!s.startsWith("/")) return null; }
  else if (!s.startsWith("/")) return null;
  s = s.replace(/\/+$/, "") || "/";
  return { ...(host ? { host } : {}), path: s };
}

function jsonCallsOf(fetchCall: N): N[] {
  let cur: N = fetchCall;
  while (cur.parent && (cur.parent.type === "await_expression" || cur.parent.type === "parenthesized_expression")) cur = cur.parent;
  const parent = cur.parent;
  const isJson = (m: N | null | undefined) => m?.type === "member_expression" && named(m, "property")?.text === "json" && m.parent?.type === "call_expression";
  if (parent && isJson(parent)) return [parent.parent!];
  if (parent?.type === "variable_declarator") {
    const nm = named(parent, "name");
    const fn = enclosingFn(parent);
    const scope = fn ? named(fn, "body") : parent.tree.rootNode;
    if (nm?.type === "identifier" && scope) return calls(scope).filter((x) => { const f = fnOf(x); return isJson(f) && named(f!, "object")?.text === nm.text; });
  }
  if (parent?.type === "member_expression" && named(parent, "property")?.text === "then" && parent.parent?.type === "call_expression") {
    return calls(parent.parent).filter((x) => isJson(fnOf(x)));
  }
  return [];
}

function httpCallBlocks(file: FileIdx, project: Project, out: Block[]): void {
  for (const call of calls(file.root)) {
    const callee = fnOf(call);
    if (!callee) continue;
    const args = argsOf(call);
    let method = "GET";
    let urlNode: N | undefined;
    let init: N | undefined;
    let generic: N | null = null;
    let kind: "fetch" | "client" = "fetch";
    if (callee.text === "fetch" || callee.text === "globalThis.fetch") { urlNode = args[0]; init = args[1]; }
    else if (callee.text === "$fetch" && typeArg(call)) { urlNode = args[0]; init = args[1]; generic = typeArg(call); kind = "client"; }
    else if (callee.type === "member_expression" && /^(get|post|put|patch|delete)$/.test(named(callee, "property")?.text ?? "") && typeArg(call) && parseUrl(args[0])) {
      urlNode = args[0]; generic = typeArg(call); kind = "client"; method = named(callee, "property")!.text.toUpperCase();
    } else continue;
    if (!urlNode) continue;
    const initObj = init?.type === "object" ? init : undefined;
    const pair = (k: string) => initObj?.namedChildren.find((p) => p.type === "pair" && unq(named(p, "key")?.text ?? "") === k);
    const m = pair("method");
    if (m) { const v = stringValue(named(m, "value") ?? undefined); if (v) method = v.toUpperCase(); }
    const url = parseUrl(urlNode);
    const block: Block = {
      key: `http:${method} ${url?.path ?? "?"}`, name: `${method} ${url ? (url.host ? url.host : "") + url.path : "(unresolved URL)"}`,
      kind: "http-call", path: file.path, lines: lineSpan(call), ...(url?.host ? { host: url.host } : {}), outputs: [], inputs: [], notes: [],
    };
    if (!url) block.notes.push("The URL is not a string that can be read from the code, so this call cannot be matched to a route.");

    // what it sends
    const bodyPair = pair("body");
    const bodyVal = bodyPair ? named(bodyPair, "value") : null;
    if (bodyVal) {
      if (bodyVal.type === "call_expression" && calleeText(bodyVal) === "JSON.stringify") block.outputs.push(sent("request body", argsOf(bodyVal)[0], file, project, bodyVal));
      else block.outputs.push(unknown("request body", "The body is not built with JSON.stringify(…), so its shape is not read.", file, bodyVal));
    } else if (kind === "client" && callee.type === "member_expression" && /^(post|put|patch)$/.test(named(callee, "property")?.text ?? "") && args[1]) {
      block.outputs.push(sent("request body", args[1], file, project, args[1]));
    }

    // what it expects back
    if (generic) { const c = newCtx(project, file); block.inputs.push(known("response", tsType(generic, c, 0), c, file, generic)); }
    else {
      const js = jsonCallsOf(call);
      if (!js.length) block.inputs.push(unknown("response", "The response is not read as JSON here, so no shape is expected of it.", file, call));
      else block.inputs.push(payload("response", [js[0]], file, project, js[0], "The response is parsed with .json() but nothing says its shape. Parse it with a zod schema or give it a type."));
    }
    out.push(block);
  }
}

// ------------------------------------------------------------------ queues and events
const NOT_APP_EVENTS = new Set(["data", "end", "error", "close", "open", "exit", "connection", "message", "drain", "finish", "readable", "pipe", "unhandledRejection", "uncaughtException", "SIGINT", "SIGTERM", "beforeExit", "listening", "request", "upgrade", "connect", "disconnect", "ready", "timeout", "abort", "load", "resize"]);

function msgBlocks(file: FileIdx, project: Project, opts: DetectOptions, out: Block[]): void {
  const c0 = newCtx(project, file);
  const importsQueueSdk = (name: string) => {
    const i = file.imports.get(name);
    if (!i) return false;
    if (i.spec === "@vercel/queue") return true;
    const f = i.path ? project.files.get(i.path) : null; // `export const { send } = new QueueClient(…)` in a local module
    return !!f && [...f.imports.values()].some((x) => x.spec === "@vercel/queue");
  };
  const boundToNew = (recv: N | null, ctor: string): N | null => {
    if (recv?.type !== "identifier") return null;
    const b = findBinding(recv.text, recv);
    const v = b?.kind === "var" ? named(b.declarator, "value") : null;
    return v?.type === "new_expression" && named(v, "constructor")?.text === ctor ? v : null;
  };

  for (const call of calls(file.root)) {
    const callee = fnOf(call);
    if (!callee) continue;
    const args = argsOf(call);
    const prop = callee.type === "member_expression" ? named(callee, "property")?.text : undefined;
    const recv = callee.type === "member_expression" ? named(callee, "object") : null;

    // Vercel Queues: send("topic", payload)
    if ((callee.type === "identifier" && callee.text === "send" && importsQueueSdk("send") && args.length >= 2) || (prop === "send" && args.length >= 2 && boundToNew(recv, "QueueClient"))) {
      const topic = stringValue(args[0]);
      out.push({ key: `queue:${topic ?? "?"}`, name: `send to ${topic ?? "(topic not written out)"}`, kind: "queue-send", path: file.path, lines: lineSpan(call), outputs: [sent("payload", args[1], file, project, call, typeArg(call))], inputs: [], notes: topic ? [] : ["The topic is not a string that can be read from the code."] });
      continue;
    }
    // Kafka producer: send({ topic, messages: [{ value: JSON.stringify(x) }] })
    if (prop === "send" && args[0]?.type === "object") {
      const o = args[0];
      const pr = (k: string) => o.namedChildren.find((p) => p.type === "pair" && unq(named(p, "key")?.text ?? "") === k);
      const topicPair = pr("topic"), msgs = pr("messages");
      if (topicPair && msgs) {
        const topic = stringValue(named(topicPair, "value") ?? undefined);
        const arr = named(msgs, "value");
        const vals = arr?.type === "array" ? arr.namedChildren.filter((m) => m.type === "object").map((m) => m.namedChildren.find((p) => p.type === "pair" && unq(named(p, "key")?.text ?? "") === "value")).filter((p): p is N => !!p).map((p) => named(p, "value")!) : [];
        const stringified = vals.map((v) => (v.type === "call_expression" && calleeText(v) === "JSON.stringify" ? argsOf(v)[0] : undefined));
        const contract = stringified.length && stringified.every(Boolean)
          ? sent("payload", stringified[0], file, project, call)
          : unknown("payload", "The message value is not built with JSON.stringify(…), so its shape is not read.", file, call);
        out.push({ key: `queue:${topic ?? "?"}`, name: `produce to ${topic ?? "(topic not written out)"}`, kind: "queue-send", path: file.path, lines: lineSpan(call), outputs: [contract], inputs: [], notes: topic ? [] : ["The topic is not a string that can be read from the code."] });
        continue;
      }
    }
    // BullMQ producer: queue.add("job", data)
    if (prop === "add" && args.length >= 2) {
      const q = boundToNew(recv, "Queue");
      if (q && (imported(file, "Queue", ["bullmq", "bull"]))) {
        const name = stringValue(argsOf(q)[0]);
        out.push({ key: `queue:${name ?? "?"}`, name: `add to ${name ?? "(queue name not written out)"}`, kind: "queue-send", path: file.path, lines: lineSpan(call), outputs: [sent("payload", args[1], file, project, call, typeArg(q))], inputs: [], notes: name ? [] : ["The queue name is not a string that can be read from the code."] });
        continue;
      }
    }
    // EventEmitter / socket.io: x.emit("event", payload)
    if (prop === "emit" && args.length >= 1) {
      const ev = stringValue(args[0]);
      if (ev && !NOT_APP_EVENTS.has(ev)) {
        out.push({ key: `event:${ev}`, name: `emit ${ev}`, kind: "event-emit", path: file.path, lines: lineSpan(call), outputs: [args[1] ? sent("payload", args[1], file, project, call) : unknown("payload", "The event carries no payload.", file, call)], inputs: [], notes: [] });
        continue;
      }
    }
    // listeners: x.on("event", (payload: T) => …)
    if ((prop === "on" || prop === "once" || prop === "addListener") && args.length >= 2) {
      const ev = stringValue(args[0]);
      if (ev && !NOT_APP_EVENTS.has(ev)) {
        const h = lookupFnFor(args[1], c0);
        out.push({ key: `event:${ev}`, name: `listen to ${ev}`, kind: "event-listen", path: file.path, lines: lineSpan(call), outputs: [], inputs: [h ? paramPayload("payload", h.fn, h.file, project, "The listener reads its payload but nothing says its shape. Type the parameter or parse it with a zod schema.", call) : unknown("payload", "The listener is not a function that can be read here.", file, call)], notes: [] });
        continue;
      }
    }
    // Kafka consumer: consumer.run({ eachMessage }) with a subscribe in the same file
    if (prop === "run" && args[0]?.type === "object") {
      const each = args[0].namedChildren.find((p) => (p.type === "pair" && unq(named(p, "key")?.text ?? "") === "eachMessage") || (p.type === "method_definition" && named(p, "name")?.text === "eachMessage"));
      if (each) {
        const fn = each.type === "method_definition" ? each : lookupFnFor(named(each, "value") ?? undefined, c0)?.fn;
        const topics = calls(file.root).filter((x) => /\.subscribe$/.test(calleeText(x))).flatMap((x) => { const o = argsOf(x)[0]; const t = o?.type === "object" ? o.namedChildren.find((p) => p.type === "pair" && unq(named(p, "key")?.text ?? "") === "topic") : undefined; const v = t ? stringValue(named(t, "value") ?? undefined) : null; return v ? [v] : []; });
        const parses = fn ? calls(fn).filter((x) => calleeText(x) === "JSON.parse") : [];
        const input = parses.length ? payload("payload", [parses[0]], file, project, parses[0], "The message is parsed with JSON.parse but nothing says its shape. Cast it to a type or parse it with a zod schema.") : unknown("payload", "The handler does not JSON.parse the message value, so its shape is not read.", file, call);
        const uniq = [...new Set(topics)];
        out.push({ key: `queue:${uniq.length === 1 ? uniq[0] : "?"}`, name: `consume ${uniq.length === 1 ? uniq[0] : "(topic not found)"}`, kind: "queue-receive", path: file.path, lines: lineSpan(call), outputs: [], inputs: [input], notes: uniq.length === 1 ? [] : ["The topic could not be told from a single subscribe({ topic }) in this file."] });
        continue;
      }
    }
    // SQS producer: new SendMessageCommand({ QueueUrl, MessageBody: JSON.stringify(x) }) is a `new`, handled below
  }

  for (const nw of file.root.descendantsOfType("new_expression")) {
    const ctor = named(nw, "constructor")?.text;
    const args = argsOf(nw);
    // BullMQ consumer
    if (ctor === "Worker" && imported(file, "Worker", ["bullmq", "bull"]) && args.length >= 2) {
      const name = stringValue(args[0]);
      const h = lookupFnFor(args[1], c0);
      const ta = typeArg(nw);
      let input: Contract;
      if (ta) { const c = newCtx(project, file); input = known("payload", tsType(ta, c, 0), c, file, ta); }
      else if (h) {
        const p = paramNodes(h.fn)[0];
        const pn = p ? paramName(p) : null;
        const body = named(h.fn, "body");
        const annot = p && p.type !== "identifier" ? named(p, "type") : null;
        const jobGeneric = annot?.namedChildren[0]?.type === "generic_type" ? (named(annot.namedChildren[0], "type_arguments") ?? annot.namedChildren[0].namedChildren.find((x) => x.type === "type_arguments"))?.namedChildren[0] : undefined; // job: Job<T>
        if (jobGeneric) { const c = newCtx(project, h.file); input = known("payload", tsType(jobGeneric, c, 0), c, h.file, jobGeneric); }
        else {
          const refs = pn && body ? body.descendantsOfType("member_expression").filter((m) => named(m, "object")?.text === pn && named(m, "property")?.text === "data") : [];
          input = refs.length ? payload("payload", refs, h.file, project, nw, "The job's data is read but nothing says its shape. Cast it to a type or parse it with a zod schema.") : unknown("payload", "The worker does not read job.data in a way that shows its shape.", file, nw);
        }
      } else input = unknown("payload", "The worker's handler is not a function that can be read here.", file, nw);
      out.push({ key: `queue:${name ?? "?"}`, name: `worker for ${name ?? "(queue name not written out)"}`, kind: "queue-receive", path: file.path, lines: lineSpan(nw), outputs: [], inputs: [input], notes: name ? [] : ["The queue name is not a string that can be read from the code."] });
    }
    // SQS producer
    if (ctor === "SendMessageCommand" && imported(file, "SendMessageCommand", ["@aws-sdk/client-sqs"]) && args[0]?.type === "object") {
      const o = args[0];
      const pr = (k: string) => o.namedChildren.find((p) => p.type === "pair" && unq(named(p, "key")?.text ?? "") === k);
      const url = stringValue(named(pr("QueueUrl") ?? o, "value") ?? undefined);
      const mb = pr("MessageBody") ? named(pr("MessageBody")!, "value") : null;
      const name = url ? url.split("/").pop() : null;
      const contract = mb?.type === "call_expression" && calleeText(mb) === "JSON.stringify" ? sent("payload", argsOf(mb)[0], file, project, mb) : unknown("payload", "The message body is not built with JSON.stringify(…), so its shape is not read.", file, nw);
      out.push({ key: `queue:${name ?? "?"}`, name: `send to ${name ?? "(queue not written out)"}`, kind: "queue-send", path: file.path, lines: lineSpan(nw), outputs: [contract], inputs: [], notes: name ? [] : ["The queue URL is not a string that can be read from the code."] });
    }
  }

  // SQS consumer: a handler whose parameter is typed SQSEvent; the queue itself is wired in infrastructure
  for (const fnNode of file.root.descendantsOfType(["function_declaration", "arrow_function", "function_expression"])) {
    const p = paramNodes(fnNode)[0];
    const annot = p && p.type !== "identifier" ? named(p, "type") : null;
    if (!annot || annot.text.replace(/^:\s*/, "") !== "SQSEvent") continue;
    const parses = calls(fnNode).filter((x) => calleeText(x) === "JSON.parse" && /\.body\b/.test(argsOf(x)[0]?.text ?? ""));
    const input = parses.length ? payload("payload", [parses[0]], file, project, parses[0], "The message body is parsed with JSON.parse but nothing says its shape. Cast it to a type or parse it with a zod schema.") : unknown("payload", "The handler does not JSON.parse a record body, so its shape is not read.", file, fnNode);
    out.push({ key: `queue:?${file.path}`, name: `SQS consumer (${file.path})`, kind: "queue-receive", path: file.path, lines: lineSpan(fnNode), outputs: [], inputs: [input], notes: ["Which queue feeds this function is set in infrastructure, not in the code."] });
  }
}

// ------------------------------------------------------------------ all of it
/** every block in the files of a project. Order is stable: by file, then by position. */
export function detectBlocks(project: Project, opts: DetectOptions = {}): Block[] {
  const out: Block[] = [];
  const files = [...project.files.values()].sort((a, b) => a.path.localeCompare(b.path));
  for (const f of files) {
    if (out.length >= MAX_BLOCKS) break;
    routeBlocks(f, project, opts, out);
    httpCallBlocks(f, project, out);
    msgBlocks(f, project, opts, out);
  }
  const blocks = out.slice(0, MAX_BLOCKS);
  if (opts.repo) {
    const stamp = (c: Contract): Contract => ("unknown" in c.shape ? { ...c, shape: { ...c.shape, evidence: c.shape.evidence ? { ...c.shape.evidence, repo: opts.repo } : undefined } } : { ...c, shape: { ...c.shape, evidence: { ...c.shape.evidence, repo: opts.repo } } });
    for (const b of blocks) { b.outputs = b.outputs.map(stamp); b.inputs = b.inputs.map(stamp); }
  }
  return blocks;
}

