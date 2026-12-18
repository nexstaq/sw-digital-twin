import { DATASTORE_LIBS, EXTERNAL_LIBS } from "../knowledge";
import type { Detector, RawEdge, RawNode } from "../types";
import { lines, manifestDirs, owningDir, pkgId, slug } from "../util";

/**
 * Interactions: HOW components talk, not just that they import something. Text rules over source files, each result
 * cites file:line. Where a rule rests on a method name alone (could be a Map.set) the edge is flagged `inferred`.
 * Covers: outbound HTTP (literal host or env-configured URL), database reads vs writes, queue producers and
 * consumers (with the topic when it is a literal), inbound webhooks, and sign-in providers.
 */
const SRC = /\.(tsx?|jsx?|mjs|cjs|py)$/;
const SKIP = /\.(test|spec|d)\.[tj]sx?$|(^|\/)(__tests__|tests?|e2e|fixtures?|node_modules|docs?|dist|build|out|coverage|\.next[\w-]*|\.vercel)\//;
const MAX_FILES = 1500;

const HTTP_CALL = /\b(fetch|axios|got|ky|superagent|urlopen|requests\.(get|post|put|delete|patch)|httpx\.|http\.request|https\.request|\$http)\b/;
const URL_LITERAL = /https?:\/\/([a-z0-9][a-z0-9.-]*\.[a-z]{2,})(?::\d+)?/gi;
const IGNORE_HOST = /^(localhost|example\.(com|org|net)|(www\.)?(w3|schema|json-schema)\.org|.*\.(test|local|internal|invalid)|.*\.example)$/i;
/** a base URL held in a constant: the string starts with the URL, so it is an address and not prose */
const URL_CONST = /(?:=|:)\s*['"`](https?:\/\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,})/i;
const ENV_URL = /(?:process\.env\.|import\.meta\.env\.|env\.|environ\[\s*['"]|getenv\(\s*['"])([A-Z][A-Z0-9_]*(?:URL|URI|HOST|ENDPOINT|BASE)[A-Z0-9_]*)/g;

const WRITE_SQL = /\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE)\b/i;
const WRITE_CALL = /\.(insert|insertOne|insertMany|create|createMany|update|updateOne|updateMany|upsert|delete|deleteOne|deleteMany|save|put|putObject|setex|hset|lpush|rpush|commit)\s*\(/;

const PRODUCE = /\.(add|send|sendMessage|sendBatch|publish|produce|enqueue|sendToQueue|xadd)\s*\(/;
const CONSUME = /new\s+Worker\s*\(|\.subscribe\s*\(|\.consume\s*\(|\.process\s*\(|createConsumer|consumer\.run\s*\(|receiveMessage|handleMessage|@\w*\.task\b|@shared_task/;
const TOPIC = /(?:topic|queue|queueName|QueueUrl)\s*[:=]\s*['"]([\w./:-]+)['"]|new\s+(?:Queue|Worker)\s*\(\s*['"]([\w./:-]+)['"]/;

const WEBHOOK_PATH = /(^|\/)(api\/)?(.*\/)?webhooks?(\/|\.|$)/i;
const WEBHOOK_ROUTE = /\.(post|put|all)\s*\(\s*['"`]\/[^'"`]*webhook[^'"`]*['"`]/i;
const IDENTITY = /^(clerk|auth\.?js|auth0|firebase|supabase|okta|cognito|keycloak)$/i;

const importsLib = (text: string, key: string) =>
  text.includes(key) && new RegExp(`(?:from|require\\(|import)\\s*\\(?\\s*['"]${key.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}(?:/[^'"]*)?['"]|^\\s*(?:import|from)\\s+${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "m").test(text);

type Acc = { edge: RawEdge; seen: Set<string> };

export const interactionsDetector: Detector = {
  name: "Interactions",
  async detect(ctx) {
    const nodes = new Map<string, RawNode>();
    const acc = new Map<string, Acc>();
    const dirs = manifestDirs(ctx.files);

    const node = (n: RawNode) => { if (!nodes.has(n.id)) nodes.set(n.id, n); };
    const edge = (e: RawEdge & { file: string; line: number }) => {
      const key = `${e.from}>${e.to}>${e.kind}`;
      const cur = acc.get(key) ?? { edge: { from: e.from, to: e.to, kind: e.kind, evidence: [], label: e.label, inferred: e.inferred, reason: e.reason }, seen: new Set() };
      const ev = `${e.file}:${e.line}`;
      if (!cur.seen.has(ev) && cur.edge.evidence!.length < 3) { cur.seen.add(ev); cur.edge.evidence!.push({ path: e.file, lines: lines(e.line) }); }
      // one clear match makes the link clear: inferred only while every match is a guess
      if (!e.inferred) { cur.edge.inferred = undefined; cur.edge.reason = undefined; }
      acc.set(key, cur);
    };

    for (const file of ctx.files.filter((f) => SRC.test(f) && !SKIP.test(f)).slice(0, MAX_FILES)) {
      const dir = owningDir(file, dirs);
      if (dir === undefined) continue;
      const pid = pkgId(dir);
      const text = await ctx.read(file);
      if (!text) continue;
      const rows = text.split("\n");
      const at = (i: number) => ({ file, line: i + 1 });

      const dsKeys = Object.keys(DATASTORE_LIBS).filter((k) => importsLib(text, k));
      const queues = dsKeys.filter((k) => DATASTORE_LIBS[k].kind === "queue");
      const stores = dsKeys.filter((k) => DATASTORE_LIBS[k].kind === "datastore");

      // sign-in providers
      for (const [k, label] of Object.entries(EXTERNAL_LIBS)) {
        if (IDENTITY.test(label) && importsLib(text, k)) {
          const i = rows.findIndex((r) => r.includes(k));
          node({ id: `ext:${slug(label)}`, kind: "external", group: "external", label, summary: `Sign-in provider (imports ${k}).`, evidence: [{ path: file, lines: lines(i + 1) }] });
          edge({ from: pid, to: `ext:${slug(label)}`, kind: "auth", label: "sign-in", ...at(Math.max(0, i)) });
        }
      }

      // inbound webhooks: a route whose path says so
      const hook = WEBHOOK_PATH.test(file) && /(^|\/)(route|index|handler|webhook)\.[tj]s$|webhooks?\.(py|[tj]s)$/.test(file) ? 0 : rows.findIndex((r) => WEBHOOK_ROUTE.test(r));
      if (hook >= 0) {
        node({ id: "ext:webhook-senders", kind: "external", group: "external", label: "Webhook senders", summary: "Third parties that call this repo's webhook endpoints.", evidence: [{ path: file, lines: lines(hook + 1) }] });
        edge({ from: "ext:webhook-senders", to: pid, kind: "event", label: "webhook", ...at(hook) });
      }

      const callsHttp = rows.some((r) => HTTP_CALL.test(r));
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (/^\s*(\/\/|#|\*|\/\*)/.test(row)) continue;

        // outbound HTTP
        if (HTTP_CALL.test(row)) {
          for (const m of row.matchAll(URL_LITERAL)) {
            const host = m[1].toLowerCase();
            if (IGNORE_HOST.test(host)) continue;
            node({ id: `ext:${slug(host)}`, kind: "external", group: "external", label: host, summary: `Called over HTTP at ${host}.`, evidence: [{ path: file, lines: lines(i + 1) }] });
            edge({ from: pid, to: `ext:${slug(host)}`, kind: "http", label: "HTTP", ...at(i) });
          }
          for (const m of row.matchAll(ENV_URL)) {
            node({
              id: `ext:cfg-${slug(m[1])}`, kind: "external", group: "external", label: m[1], summary: `Called at the address set in ${m[1]}. Where that points is not in this repo.`,
              evidence: [{ path: file, lines: lines(i + 1) }],
            });
            edge({ from: pid, to: `ext:cfg-${slug(m[1])}`, kind: "http", label: "HTTP", inferred: true, reason: `The address comes from ${m[1]}, so the target is not known from the code.`, ...at(i) });
          }
        }

        // a base URL kept in a constant while the call is elsewhere in the file: a guess, so it says so
        if (callsHttp && !HTTP_CALL.test(row)) {
          const c = URL_CONST.exec(row);
          const host = c && new URL(c[1]).hostname.toLowerCase();
          if (host && !IGNORE_HOST.test(host)) {
            node({ id: `ext:${slug(host)}`, kind: "external", group: "external", label: host, summary: `Called over HTTP at ${host}.`, evidence: [{ path: file, lines: lines(i + 1) }] });
            edge({ from: pid, to: `ext:${slug(host)}`, kind: "http", label: "HTTP", inferred: true, reason: "The address is set in a constant and this file makes HTTP calls; the call itself is on another line.", ...at(i) });
          }
        }

        // database writes (a file that imports a store and writes to it)
        if (stores.length && (WRITE_SQL.test(row) || WRITE_CALL.test(row))) {
          const sql = WRITE_SQL.test(row);
          for (const k of stores) {
            const ds = DATASTORE_LIBS[k];
            node({ id: `ds:${slug(ds.label)}`, kind: "datastore", group: "data", label: ds.label, summary: `Accessed from code (imports ${k}).`, evidence: [{ path: file }] });
            edge({ from: pid, to: `ds:${slug(ds.label)}`, kind: "writes", label: "writes", inferred: sql ? undefined : true, reason: sql ? undefined : "A method named like a write (insert, update, save …) in a file that uses this store.", ...at(i) });
          }
        }

        // queues
        if (queues.length) {
          const topic = TOPIC.exec(row);
          const name = topic?.[1] ?? topic?.[2];
          for (const k of queues) {
            const ds = DATASTORE_LIBS[k];
            const qid = `ds:${slug(ds.label)}`;
            node({ id: qid, kind: "queue", group: "data", label: ds.label, summary: `Accessed from code (imports ${k}).`, evidence: [{ path: file }] });
            if (CONSUME.test(row)) edge({ from: qid, to: pid, kind: "event", label: name ? `consumes ${name}` : "consumes", ...at(i) });
            else if (PRODUCE.test(row)) edge({ from: pid, to: qid, kind: "event", label: name ? `publishes ${name}` : "publishes", inferred: true, reason: "A method named like a send or publish in a file that uses this queue.", ...at(i) });
          }
        }
      }
    }
    return { nodes: [...nodes.values()], edges: [...acc.values()].map((a) => a.edge) };
  },
};
