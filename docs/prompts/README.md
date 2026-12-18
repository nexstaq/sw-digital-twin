# Implementation prompts: architecture, flows, multi-application

Three prompts, written as GCAO (Goal, Context, Actions, Output), to be built in order. Each depends on the one before it.

| # | Prompt | Builds |
|---|---|---|
| 1 | [01-architecture-view.md](01-architecture-view.md) | Roles, layers, trust boundaries and typed, evidence-backed interactions for ONE repo, shown as an "Architecture" lens |
| 2 | [02-flows.md](02-flows.md) | Named flows (request, data, process paths) derived statically, declared in a file, and confirmed by OpenTelemetry |
| 3 | [03-multi-application.md](03-multi-application.md) | A workspace of several apps across several repos: Landscape, drill-down, Process view with live metrics |

## Decisions (made 2026-12-18)
1. **Rules first, AI as an option.** Classification and interaction detection work with no AI. When the AI settings and API tokens are present (the same `AI_GATEWAY_API_KEY` / `GOOGLE_GENERATIVE_AI_API_KEY` switch the plain-English descriptions already use), the AI turns on automatically and may refine what the rules could not decide. Anything it adds is labelled `inferred` with its reason and is checked against evidence the same way. With no keys, nothing changes.
2. **Declarations live in a file first.** Flows and processes are declared in `.twin/*.yml` in the repo (reviewable, versioned). Screens to edit them can come later.
3. **Pilot: sw-digital-twin together with vaanam-web.** The first workspace models these two apps and how they connect. See the pilot section of 03.

## Rules that apply to all three
- Every node and edge cites evidence (path:lines) or is flagged `inferred` with a confidence and a one-line reason. Nothing is invented.
- The verdict, security score, shares and alerts do not change for architecture reasons.
- Stored graphs from before still render.
- No span, prompt, file content or user identifier is stored beyond an explicit allowlist.
- tsc, eslint, vitest and the Playwright suite stay green at every commit.
