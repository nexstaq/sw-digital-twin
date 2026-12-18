# Workspaces: several applications, several repositories

A workspace is the set of applications that make up one business system. This is the first slice: **the declaration, the namespacing and a viewer-safe read API**. The map, link detection and process views come next (docs/BACKLOG.md, A8b onwards).

## Declare it
In one "home" repository, `.twin/workspace.yml` (reviewable and versioned; the pilot is this repo's own file):

```yaml
name: Nexstaq platform
apps:
  - id: vaanam              # lower-case, digits, dashes
    name: Vaanam
    owner: siva
    criticality: 3          # 1 low, 2 normal, 3 critical
    repos: [nexstaq/vaanam-web]
    environments:
      - { name: production, url: "https://vaanam-web.nexstaq.com" }
```

Limits: 8 applications, 6 repositories per application, 12 repositories in all (the cap on work per request). Scanning the home repo reads the file and stores it with that repo's map. A bad file is reported as a scan warning, never a failure.

## Read it
`GET /api/workspace?home=owner/name`, only when the server has `TWIN_WORKSPACES=1`. It returns each application with its repositories, each marked:

| status | meaning |
|---|---|
| ok | the viewer can read it; top-level blocks, role counts and the commit come from its latest stored map |
| restricted | the viewer cannot read this repository: **no blocks, counts, roles or commit** are returned |
| not-scanned | readable, but never scanned |
| error | reading it failed; the others are unaffected |

Access is decided per repository by the same check its own map uses (`authorizeRepo`, view "map"), with the viewer's own session. The workspace never reads a repository for someone who could not read it themselves. The result is built only from stored maps, so one request costs a few reads, not scans.

## Names
Blocks of different repositories can share an id (`pkg:.`). Across a workspace they are written `owner/name::id` (`src/lib/workspace/types.ts: refId, splitRef`).

## Not built yet
- Links between applications (detected from the code and the telemetry, with evidence, then confirmed or rejected by a person).
- The Landscape view, the Process view and the Operations panel (users active now, throughput, errors, latency).
- An OpenTelemetry **metrics** endpoint, which active-user counts need.
- One live timeline across the repositories of a workspace.
- Who confirmed which link (audit).
