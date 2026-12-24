---
name: read-data-shapes
description: >-
  Read the data shapes that cross boundaries in a codebase: what each HTTP route, fetch call, queue send/receive and event
  emit/listen sends and expects, and whether one repository's output matches another's input. Use when asked what a route or
  queue carries, whether two services agree on a payload, why a handoff between repositories breaks, or to check a contract
  before changing it. Runs the twin's Shape Reader (names and types only, nothing executed, nothing sent).
---

# Read data shapes

The Shape Reader is the same code the twin uses to draw the process view, so answers here match what the twin shows.
It parses files, it never runs them, and it reports names and types only, never sample or real data.

## Run it

From the sw-digital-twin checkout (use its absolute path from elsewhere):

```bash
node scripts/shapes.mjs scan <folder>                       # one repository: its routes, calls, queues, events
node scripts/shapes.mjs pair api=<folderA> web=<folderB>    # which output of one feeds which input of the other
```

Options for `pair`: `--test` adds the sample test (made-up values checked against the receiver), `--json` prints the data the twin stores,
`--fail-on-mismatch` exits 1 if any handoff is a mismatch (useful before merging). `scan` also takes `--json`.
`name=path` labels a folder. Up to 6 folders. The folder can be any checkout; the tool reads files inside it only.

## Read the answer honestly

- **MATCH / COMPATIBLE**: both sides were read fully and agree (compatible: the sender also sends fields the receiver ignores).
- **MISMATCH**: a field is missing, has a different type, or is optional where the receiver requires it. Report the path (`$.order.items[].qty`), both types, and both file:line locations. A "was it renamed?" hint is a guess; say so.
- **NOT PROVEN**: at least one side could not be read (an untyped `res.json()`, a type from a package, `any`). This is **not** "fine". Say which side and why, and what would make it provable (a zod schema or a type annotation on that line).
- Unmatched blocks mean no partner was found in the folders given (a URL built by concatenation, a route in a repository not passed in). Do not conclude that nothing calls it.
- Not covered: Express, Fastify, Pages Router, Python, concatenated URLs, `fetch` inside `Promise.all`, `.then()` chains. Read the "Limits" section of `docs/SHAPES.md` before saying a handoff does not exist.

## Optional: propose shapes for the unreadable parts (labelled inferred, re-checked)

Only when the user wants more than "not proven". For each unknown shape worth resolving, read the code yourself, then write a proposals file
**outside the repository** (the scratchpad or a temp dir) and run the tool with `--proposals`:

```json
[{ "repo": "web", "key": "http:POST /api/orders", "part": "response", "side": "expected",
   "evidence": { "path": "src/client.ts", "lines": "12-18" },
   "shape": { "id": "string", "total": "number", "note?": "string", "kind": "'a'|'b'", "items": [{ "qty": "number" }] } }]
```

`side` is `sent` (what that block sends: a route's response, a call's request body, a queue send's message) or `expected` (what it takes in).
`part` is the start of the contract label as printed (`response`, `request body`, `message`). Types: `string number boolean null date bigint`,
`'a'|'b'` for allowed values, `[T]` for a list, `{…}` for an object, a trailing `?` on a name for optional.

The tool **re-checks** each proposal: the cited lines must exist inside the repository and must mention every field name and value you
propose, and it never replaces a shape the rules did read. Accepted ones are labelled *inferred* and can only produce a MISMATCH or stay NOT
PROVEN, never a MATCH. Report accepted and rejected proposals separately, and never present an inferred result as proven.

## Never

- Never read, print or paste real data, secrets, `.env` files, or production payloads to "fill in" a shape.
- Never write into the repository being read; this tool writes nothing there.
- Never treat a proposal as a finding until it has been accepted, and never as a pass.
