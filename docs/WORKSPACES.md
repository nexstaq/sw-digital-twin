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

## See it: the workspace page
`/workspace?home=owner/name` (and the "Workspace" link in the map's left panel when the repo declares one) shows each application as a card: **users now, requests per minute, error rate and the slowest service's p95**, with its services listed underneath. It refreshes every 10 seconds. The same data is at `GET /api/workspace/operations?home=owner/name`.
- A service belongs to the application that owns the repository named in its telemetry (`x-twin-repo`), not to a guess from names.
- **Users are the highest count any of the application's services reports, not their sum**: they are the application's people, and adding services would count one person several times. Requests are added; the error rate is weighted by traffic.
- A repository you cannot read is never queried: its application shows as "you can't see this application", or, if it has other repositories, they show and a line says some were left out. Its service names and numbers are not in the page or the API response (tested signed out and signed in).
- A workspace with nothing reporting shows dashes, not zeros.

## See it: the Landscape

`/workspace/landscape?home=owner/name` draws each application as a box and the links between them as arrows. Every link says how we know:

- **Found in the code**: a call in one application's repository to a hostname that is, or is a subdomain of, another application's declared environment address. The evidence is the file and line.
- **Seen in traces**: a service of one application called another application's address (needs telemetry; see LIVE-OPS.md). A link seen only in traces is allowed, and says so.
- **Declared**: stated under `links:` in `.twin/workspace.yml` (`from`, `to`, optional `label`, `kind`). Changing one means editing the file.

Found links wait in a review queue. Someone with **push access to the home repository** can confirm, reject, or reword one. The decision is kept with the home repository together with **who decided and when**, and shows in the details panel. Rejected links leave the map but stay listed, and can be put back.

Viewer scoping: evidence is read only from repositories the viewer can read. A restricted repository adds no call, hostname or count, and a link only its code showed does not appear. To decide a link you must be able to see it.

Limits, not hidden: shared packages, shared stores or topics, CI links and event contracts are not detected yet (backlog A8b2). Links are not risk-rated yet (A8c2).

## Names
Blocks of different repositories can share an id (`pkg:.`). Across a workspace they are written `owner/name::id` (`src/lib/workspace/types.ts: refId, splitRef`).

## Not built yet
- Links between applications (detected from the code and the telemetry, with evidence, then confirmed or rejected by a person).
- The Landscape view (apps and the links between them) and the Process view (business steps mapped to blocks, with per-step numbers).
- One live timeline across the repositories of a workspace.
- Who confirmed which link (audit).
