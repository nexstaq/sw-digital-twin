# Flows

A flow is a named path through the architecture: where work enters, then what it touches, in order. Pick one in the Architecture lens (bottom right) and its blocks are numbered, the rest fade, and each step shows the file that proves it.

## Two sources
**Found in the code** (`src/lib/flows/derive.ts`). An entry point plus the interactions found in the *same file*:
- a route (`POST /api/orders`) → its service → what that file writes to, reads, calls over HTTP, publishes, or signs in with;
- a webhook route → the service → what the webhook file does;
- a queue consumer → the service → what the consumer file does.

Links are attributed to a package, not to one handler. So an interaction in some other file is **not** claimed for the route, and a route whose own file shows nothing gets no flow. This is deliberate: a flow you cannot trace to a file would be a guess dressed as a fact. At most 12 are kept, longest first.

**Declared** in `.twin/flows.yml` in the repo:

```yaml
flows:
  - name: A customer pays
    trigger: Browser          # optional, shown as the start
    steps: [acme-shop, Stripe]   # component names, as shown on the map
```

Names are matched ignoring case against a block's name, its plain-English name, or its id. A declared flow replaces a found one that starts at the same block. Problems are reported, never silently dropped:
- a name that matches nothing → listed as a scan warning, and the flow is hidden if fewer than two steps remain;
- two steps with no known link → kept, marked "declared, no link known" (low confidence);
- a route and the service that contains it need no link.

## What a step says
Each step has a label (writes, HTTP, sign-in, handled by …), the evidence rows, a confidence (high: in the entry point's own file or a known link; low: declared with no known link) and an "inferred" tag when the underlying link is a guess.

## Not built yet
- **Observed flows.** Nothing here is confirmed by runtime traffic yet. That needs the OpenTelemetry ingest to keep per-link totals (caller, callee, route), which it discards today (backlog A7). Until then every flow is "found in the code" or "declared", and the picker does not claim it was seen running.
- Flows across several repos (backlog A8).
- Branching flows (a path that splits). Each flow is a straight line.
