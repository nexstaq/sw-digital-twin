# Data shapes and handoffs

The **Shape Reader** (`src/lib/shapes`) turns code and schema files into data shapes, and the **block detectors** say, for each place data leaves or enters code, what shape it has. Read-only: files are parsed, never run, imported or fetched. Nothing here is a sample of real data, only names and types.

## Reading a shape (`readShapes`)
- TypeScript and JavaScript: interfaces (with `extends`), type aliases, unions, intersections, `Partial` / `Required` / `Pick` / `Omit` / `Record` / `Promise`, and `z.infer`.
- zod: objects, optional / nullable / default, enums (including `z.enum(CONST)`), literals, arrays, unions, records, tuples, `extend` / `merge` / `pick` / `omit` / `partial`, spreads of `Base.shape`, schemas built from other schemas.
- OpenAPI 3 (JSON or YAML): named schemas, plus each operation's JSON request body and 2xx response. JSON Schema: the root and `$defs`.

Names are followed across files (`loadProject`): relative imports and the `@/` alias, through re-exports, up to 4 hops, 60 imported files and 1,200 reads per project. Entry files you ask for are always read (up to 400). Nothing outside the repository is read; packages are not followed.

## What it will not claim
| Marker | Meaning |
|---|---|
| `unknown` (with a reason) | the shape could not be read; never a guess |
| `partial` / medium confidence | part could not be followed: a type from a package, a `.transform()`, `z.lazy`, a cycle, a method, an untyped value |
| `truncated` | a size or depth limit cut it short (files over 400,000 characters, depth 8, 200 fields per object, a node budget) |
| source `inferred` | worked out from a value (an object literal, a `const`) rather than read from a declared type or schema |

A later comparison must never call a partial, truncated or unknown shape a match.

## Blocks (`detectBlocks`)
Each block has a `key` that a producer and a consumer share, its `outputs` (what it sends) and `inputs` (what it takes in), each with file:line evidence.

| Block | Key | Outputs | Inputs |
|---|---|---|---|
| Next.js route handler | `http:POST /api/orders/{id}` | each 2xx `Response.json(…)` by status, or a declared `NextResponse<T>`; OpenAPI shape for the same route | `await req.json()` typed by `as T`, `: T`, `Schema.parse`, a typed callee, or the field names destructured from it |
| `fetch`, `$fetch<T>`, `api.post<T>(url, body)` | `http:GET /v1/ping` (path; host kept separately) | the `JSON.stringify(x)` body sent | `.json()` typed the same ways, or the type argument |
| Vercel Queues | `queue:<topic>` | `send(topic, payload)` | a `handleCallback` route; its topic comes from `vercel.json` `experimentalTriggers` |
| BullMQ | `queue:<name>` | `queue.add(job, data)` | `new Worker(name, job => …)` via `Job<T>`, `job.data as T`, `Schema.parse(job.data)` |
| Kafka (kafkajs) | `queue:<topic>` | `send({ topic, messages: [{ value: JSON.stringify(x) }] })` | `consumer.run({ eachMessage })` with a typed `JSON.parse` |
| SQS | `queue:<name>` | `new SendMessageCommand({ QueueUrl, MessageBody })` | a handler typed `SQSEvent` (its queue is wired in infrastructure, so the key is unmatched) |
| EventEmitter, socket.io | `event:<name>` | `x.emit("name", payload)` | `x.on("name", (payload: T) => …)`; common non-app events (`data`, `error`, …) are ignored |

## Limits, stated plainly
- Types are read from what is written. There is no type checker, so a value whose type comes from a package, a deep generic or an untyped call is `unknown`.
- Express, Fastify, Hono and Pages Router routes are not detected yet (Next.js App Router only). Python is not read.
- A URL built by string concatenation or an unreadable variable cannot be matched to a route; the block says so.
- A queue consumer with no `vercel.json` trigger has an unknown topic. `vercel.ts` is not read, only `vercel.json`.
- Traffic that goes through a wrapper (an auth helper, a shared `request()` function) is only read where the wrapper is a plain function taking the handler.

## Checking a handoff (`compareShapes`, `pairHandoffs`)
A producer's shape is compared with the shape its consumer expects, field by field.

| Verdict | Meaning |
|---|---|
| **match** | same fields, same types, both sides fully read |
| **compatible** | everything the consumer needs is sent with the right type; the producer sends more, or the consumer accepts more |
| **mismatch** | a needed field is missing (with a "was it renamed?" hint when a similar field is sent), has the wrong type, may be left out, or may be `null` where it is not accepted |
| **unknown** | a side could not be read, or part of it could not, and no definite problem was found in what could be. **Never reported as a match.** |

Each difference has a path (`$.order.items[].qty`), a kind (`missing`, `type`, `optional`, `extra`, `unused`, `unproven`) and a note. A definite problem in the readable part is a mismatch even when another part is unreadable. A field that looks missing is only "unproven" when the producer's shape is partial, since it may live in the part that was not read.

Rules worth knowing: `"a" | "b"` and `z.enum(["a","b"])` compare as the same; a `Date` arrives as a string, so a consumer expecting a `Date` is a mismatch; a value that may be `undefined` is an optional field (JSON drops it); a shape worked out from values rather than a declared type carries `trust: "inferred"`.

**Pairing.** An HTTP call is paired with a route of the same method whose path matches (`{id}` matches any segment), giving two checks: the request body and the response. A route with several 2xx bodies is compared as their union; if its own response cannot be read, the OpenAPI shape is used and the check says so. A queue send or event emit is paired with each consumer that has the same key. Only the repositories passed in are used. Calls to something no route in those repositories serves, and producers or consumers with no partner, are listed as unmatched with the reason.

**Decisions.** A person can confirm or reject a handoff. The decision is stored with who and when in the same store as link decisions, together with the fingerprint of the comparison they were looking at. If the comparison changes afterwards, the handoff shows as **stale** rather than keeping its old confirmation. Confirming an unknown verdict records that someone vouches for it; the verdict itself stays unknown.

Running this over this repository's own front end and back end (48 handoffs) gave 48 unknown and no mismatch: nearly every response is read with `res.json()` and never typed, so there is nothing to compare against. Typing those reads (a zod parse or a type) is what turns an unknown into a match or a mismatch.

## The process page (`/workspace/process?home=owner/name`)

Behind `TWIN_WORKSPACES=1`. A scan now also reads data shapes (routes, calls, queues, events, OpenAPI, `vercel.json` queue triggers) and the `.twin/process.yml` of the repository, and stores them per repository. The browser never receives this data during a scan; the server keeps it.

- **Steps** are placed against the stored blocks of their repository: found, repository only (no block named), not found, a person does it, not scanned, or not visible to you.
- **Handoffs** are *found* (the code shows a call or a producer and consumer between the two repositories; the worst verdict of its checks is shown), *declared* (stated, but nothing in the code shows it), *broken* (a step it needs is missing), *hidden* (one end is in a repository you cannot read) or *unchecked*.
- With no `.twin/process.yml`, the page draws the handoffs it found, one arrow per repository pair and kind.
- Viewer scoping is the same as the Landscape: contracts of a repository you cannot read are never loaded, and a hidden step shows only that it is hidden.
- **Confirm / reject** needs push access to the home repository and a handoff you can see. The decision records who, when and the comparison fingerprint; if the code changes the comparison, the review shows as "changed since it was reviewed". Confirming an unproven handoff records that you vouch for it; it stays "not proven".
- Scans made before this feature have no stored shapes. The page says "rescan needed" for them.

## The workbench (`/workspace/process/edit?home=owner/name`)

Behind `TWIN_WORKSPACES=1`. Edits the processes of `.twin/process.yml` and shows, while you edit, what the code says about each step and handoff.

- **Steps:** pick a repository (only ones you can read are offered) and optionally a block from that repository's scan (routes, queues, events), or type one.
- **Handoffs:** drag from the dot on the right of one step to the dot on the left of another, or use *Add handoff* (labelled selects, so it works by keyboard).
- **Live check:** each change is placed against the stored scans by `POST /api/workspace/process/draft`, read-only, nothing stored, scoped to what you can read. Problems (a step nothing connects to, a loop, a repository outside the workspace) show as you type.
- **Output:** the file as the workbench writes it (one step or handoff per line), and a diff against the same processes as written by the workbench, so a hand-formatted file shows its formatting as a one-time change. Copy or download.
- **Saving is not done by this page.** Nothing writes to a repository: the sign-in only has read access, so you put the file in the home repository through a normal commit or pull request. A "commit for me" button needs a write permission and a confirm-the-diff step; it is a separate piece of work (backlog A8e).
- **A step that already names a repository you cannot read** keeps that name in the editor (it is in the file you can read in the home repository, and dropping it would change the file when saved). The process page itself shows such steps only as hidden.

## Test this handoff, and JSON Schema export

In the details of a handoff on the process page, **Test this handoff** builds made-up values the sender's shape allows and asks whether the receiver's shape would accept each one (`src/lib/shapes/sample.ts`, `handoffTest.ts`). It is a second opinion next to the type comparison, reached a different way.

- **Samples:** `"example"`, `1`, `true`, an ISO date, names taken from enums and literals. Never a value from the code, a log or a database. For each union and enum, each variant is tried (the first 6), once with required fields only and once with all fields; at most 8 samples.
- **Nothing is sent.** It reads two stored shapes and builds values. It never calls an endpoint, publishes to a queue or emits an event, and it changes nothing, so anyone who can see the handoff can run it.
- **Pass means pass.** If the sender has an unknown, `any` or unresolved part, no sample is built ("a sample would be a guess"). If the receiver has one, or either side was only partly read, a clean run is shown as "cannot be tested", not as a pass. A definite failure is still reported as a failure.
- **Disagreement is shown.** If the comparison said match but a sample fails, or the comparison said mismatch but every sample passes (for example, the difference is an optional field that a sample did not include), the page says so.
- **Dates:** a `Date` is sent as an ISO string; a receiver that expects a `Date` gets a string, which is reported, as in the comparison.
- **Export:** each shape on a handoff has **Export JSON Schema** (draft 2020-12): names, types, required fields, enums, unions, dates (`format: date-time`), maps. Anything that could not be read is left open with a description, and the schema carries `x-twin-partial: true`. It cites the file and lines it was read from. Only for a handoff and a side you can see.

## Using the Shape Reader from a terminal or an assistant

The same reader is available outside the twin, as a command, a Claude Code skill and a subagent.

```bash
npm run shapes -- scan ../some-repo
npm run shapes -- pair api=../orders-api web=../storefront --test
node scripts/shapes.mjs pair a b --fail-on-mismatch      # exit 1 on a mismatch, for a pre-merge check
```

- **What it prints:** the same blocks, shapes, verdicts and differences as the process page (`--json` gives the data the twin stores). `--test` adds the sample test. Unmatched blocks and the reader's notes are listed, so silence is never mistaken for agreement.
- **Safety:** it reads files inside the folders you give it, runs nothing, sends nothing and writes nothing there. Its only output file is its own build under `.cache/`. It can be pointed at any checkout; it finds its parsers in this repository (`TWIN_ROOT`), not in the folder it reads.
- **Skill and agent:** `.claude/skills/read-data-shapes/SKILL.md` teaches an assistant to run it and to report honestly (not proven is not fine; unmatched is not "nothing calls it"). `.claude/agents/shape-reader.md` is a subagent that does a contract check and returns findings with file:line evidence; it cannot edit code. To use them in another project, copy both into that project's `.claude/` and give the agent the absolute path to this checkout's `scripts/shapes.mjs`.

### The optional model-assisted pass

Where the rules could not read a shape, an assistant that has read the code may **propose** one (`--proposals file.json`; the format is in the skill). A proposal is checked before it is used (`src/lib/shapes/proposals.ts`):

1. it must cite a file inside the repository and a range of at most 200 lines;
2. every field name and every allowed value it names must appear in those lines;
3. it only fills a shape the rules marked unknown, and never overrides one they read.

An accepted proposal is labelled *inferred* and partial, so it can raise a **mismatch** or leave the handoff **not proven**, and can never produce a match. Rejected proposals are listed with the reason. This is off unless you pass the file; the twin itself does not call a model for this.
