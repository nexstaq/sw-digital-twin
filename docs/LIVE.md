# Live agent sessions (L0)

Watch your own Claude Code sessions on the map: which agents and subagents are working, and which blocks they are editing right now, before anything is pushed.

```
Claude Code hook ─► scripts/claude-live-hook.mjs ─► POST /api/live/events ─► in-memory log ─► SSE /api/live/stream ─► /scan
```

## What leaves your machine
Only `{ session, kind, agent, agentId, tool, op, path }`. `path` is repo-relative and omitted if the file is outside the project. **No file contents, edits, prompts or command output are ever read or sent.** The server stamps its own time. Events live in server memory for 30 minutes (max 500 per repo) and are never written to disk or mixed into findings.

## Turn it on
1. Open the repo's settings (Access / agent tokens) and create an **agent token** (the same token Z5 uses). The secret shows once.
2. Create `~/.sw-twin-live.json` (chmod 600):
   `{ "url": "http://localhost:3000", "repo": "owner/name", "token": "<secret>" }`
3. Add to `~/.claude/settings.json` (or the project's `.claude/settings.json`), with your absolute path:
```json
{
  "hooks": {
    "SessionStart":  [{ "hooks": [{ "type": "command", "command": "node /ABS/PATH/sw-digital-twin/scripts/claude-live-hook.mjs" }] }],
    "PostToolUse":   [{ "hooks": [{ "type": "command", "command": "node /ABS/PATH/sw-digital-twin/scripts/claude-live-hook.mjs" }] }],
    "SubagentStart": [{ "hooks": [{ "type": "command", "command": "node /ABS/PATH/sw-digital-twin/scripts/claude-live-hook.mjs" }] }],
    "SubagentStop":  [{ "hooks": [{ "type": "command", "command": "node /ABS/PATH/sw-digital-twin/scripts/claude-live-hook.mjs" }] }],
    "SessionEnd":    [{ "hooks": [{ "type": "command", "command": "node /ABS/PATH/sw-digital-twin/scripts/claude-live-hook.mjs" }] }]
  }
}
```
4. Open `/scan?repo=owner/name` (you need push access). The "Live agents" box fills in and edited blocks show an accent badge.

The hook has a 1.5 s timeout, swallows every error and always exits 0, so it cannot slow down or break a session. Remove the hooks to turn it off; revoke the token to cut it off server-side.

## New blocks and links before a commit (L1)
Two display-only layers sit on the map while an agent works. Both are dashed and tagged "new · not committed", can never change the GO / NO-GO verdict (`explainVerdict` ignores anything `provisional`), and are never stored, shared or alerted on.

1. **Drafts** (instant, no setup): a written path in a folder no block cites yet shows a placeholder block named after the folder.
2. **Ghosts** (a few seconds later, local mode): the app re-runs the real detectors over your working tree and diffs it against **git HEAD**. A new route, package, datastore or external service appears as a real block, with its real links. A draft disappears once a ghost or a scan covers its folder.

Because the baseline is HEAD, "not committed" means exactly that: it survives a server restart, and committing clears the markers on its own (the stream notices HEAD moved). Only files git tracks, or new files it would not ignore, are analysed, so build output (`.next`, test results) never reads as new. Outside a git checkout it falls back to "the tree when the first session started".

Turn local mode on by starting the dev server with `TWIN_LOCAL_REPO=owner/name=/absolute/path npm run dev` (or put the line in `.env.local`). It refuses to run on Vercel or with `NODE_ENV=production`, and reads only that one directory. Nothing leaves the machine. Analysis is debounced 1.5 s after a write and single-flight; a shell command re-analyses at most every 10 s.

## Seeing what changed without hunting for it (L2)
- **What's changing** (left panel): a plain-English list, newest first: "added POST /api/x · by main · 9s ago", "edited sw-digital-twin · 3 files", "linked A → B". **Click an entry** and the map opens every level above the block, selects it and centres the camera on it.
- **Tags on blocks**, at every level: violet = new and not committed ("+ POST /api/x" when it is one thing, "+3 new inside" otherwise), blue = edited ("edited · 2 files", "~4 edited inside"). Neither colour is a health colour. They stay for as long as the work is uncommitted (edits: 10 minutes).
- **Motion**: a new block blooms once, a block an agent just touched flashes once, a new link draws in bright and settles. All of it is off under `prefers-reduced-motion`.
- **Follow mode** (toggle in the panel, off by default): the map flies to whatever an agent last wrote to, at most one move every 2.5 s, so a burst of edits glides and the last one always lands. Turn it off to explore freely.

## How secure is each connection (L3)
Every link on the map gets a rating (high / medium / low / not rated yet), computed in the browser from the map as shown plus the latest security scan (`src/lib/security/edges.ts`, maintainers only, same as the Security page). **Click a link** for a plain-English card: the score, each reason with its weight, and a "How is this rated?" list of every rule. In the **Risk lens** links are coloured by rating. A link an agent has just added is rated the moment it appears (shown as a pill in the change list).

Rules (all listed in the app): public endpoints at the calling end (+15), writes with no authentication check (+30), a pipeline an outsider can trigger (+35), leaves your system for a third party (+10), reaches stored data or a queue (+10), a committed secret at either end (+20), findings at either end by worst severity (+3 to +30, the far end counts half), a vulnerable build-time dependency (+10). 45 or more is high, 20 or more medium.

It never reads missing evidence as safe: with no scan, or for a link that is new and uncommitted, a low score is shown as "not rated yet" and the card says it is based on structure only. It orders attention; it never changes a finding's severity or the safety score.

The map joins blocks at the top level, so a new link inside an existing pair of top-level blocks (say a new route calling a service the package already uses) merges into the link that is already drawn: you see the new block, not a new line.

## Record and replay a build session (Phase 4)
Every event the hook reports is also written into its session's **recording** (`src/lib/live/recorder.ts`): paths, tool names and agent names only, never contents or prompts, at most 3000 events per session and the 20 newest sessions per repo. It is saved when the session ends and every 25 events, so a crashed session is not lost. Storage uses the normal persistence layer (file locally, Postgres when `DATABASE_URL` is set).

In the map's left panel, **Replay a session** lists them (maintainers only, the same rule as the live view). Pick one and a scrubber appears with play/pause and 1x / 5x / 20x / 60x speed. The scrubber sets the *clock* that the live derivations read (`rosterFrom`, `liveMarks`, `draftBlocks`, `changeFeed`, all take a `now`), so the roster, working tags, new-block drafts, the change list, Follow mode and link ratings all behave exactly as they did then. **Back to live** returns to the live feed.

Limit: the analysed "uncommitted blocks and links" view (ghosts) is not recorded, so a replay shows new blocks as dashed drafts only.

## Session impact
Under the change list, a **Session impact** card answers "what did this build do to my system": blocks touched, how many are new, new links with their security rating, a one-line headline, and **Copy** (a Markdown summary for a pull request: names and counts only, no paths). Live it covers the last 30 minutes of agent work; in a replay it reads **Impact so far** and grows as you scrub. It is computed from the same change feed and link ratings as the map (`src/lib/impact/impact.ts`), so the three can never disagree. Each link line flies to its block.

## Running it on a deployed app, for other repos
**Shared live log (B2).** The live agent log is a method on the persistence layer (`appendLive` / `listLive`). With `DATABASE_URL` set it lives in a Postgres table (`live_events`, last 30 minutes, at most 500 per repo, trimmed on write), so every server instance sees every event, and the stream polls it every 1.5 s. Without a database it stays in one process's memory, which is right for local use. Recordings already use the same database. Uncommitted-block previews (ghosts) stay local-only by design: they read your working tree.

**Connect a project (per repo).** Each project gets its own repo and token:
1. In the map's left panel, **Connect a project's Claude Code** creates an agent token for that repo and shows the command. (Or create the token under Triage, Direct agent webhook.)
2. In the project's folder, run `TWIN_TOKEN=... node /path/to/sw-digital-twin/scripts/sw-twin-connect.mjs --url https://your-app --repo owner/name --dir .`
3. Restart Claude Code in that folder.

It checks the token with the server first (no event is created), copies the hook to `~/.sw-twin/`, writes `.claude/sw-twin-live.json` (mode 600) and adds the hook to `.claude/settings.local.json` without disturbing your other settings, and makes sure git ignores both files. `--dry-run` shows what it would do; `--uninstall` removes only what it added. The hook reads its target in this order: environment, the project's `.claude/sw-twin-live.json`, then `~/.sw-twin-live.json`, so different projects can report to different repos and servers.

## Reading the map while agents work
The map's blocks are coarse (all of `src/` is one block), so three layers say what is happening inside them:
- **Where the work is** (top right of the map): the folders agents are changing, as tiles with file and edit counts, one dot per agent, a bar for how much, and a glow while being written to. Click a tile for its files. It hides while a block's drawer is open.
- **A sentence at the top** ("general-purpose is editing src/lib/live") while an agent is working.
- **Tiles say where**: "edited 3 files · src/lib/live" instead of only a count. Select a block for the files themselves.
The left panel groups repeats ("general-purpose ×5 finished", "ran 7 commands") and scrolls.

## Traceability: what each subagent was for
A lane or roster row says not just "general-purpose" but what it was started to do, and which skills it used. The hook now also sends two short things it used not to: for a spawn call, its **description** (the 3-5 word label its caller gave it, capped at 80 characters, one line) plus the id of the subagent it started, so the description lands on exactly that lane even when two subagents of the same type run in parallel; and for a Skill call, the skill's **name**. It still never sends a prompt, file contents or tool output. Seen in: the roster (purpose under the name), the build-flow lane label (name, purpose, skills), the operations list ("delegated: Build the model", "used skill vercel:deploy"), and recordings. If you do not want descriptions sent, remove the `label` lines in `scripts/claude-live-hook.mjs`; everything else works without them.

## Build flow
In the map's left panel, the **Build flow** button opens a sheet over the map with one lane per agent (two subagents of the same type get separate lanes) and time running left to right.
- Marks show writes, reads and commands; connectors show where main handed work to a subagent.
- The window selector (All, Last 5 min, Last 1 min) zooms the time axis, and the sheet follows the replay scrubber.
- Clicking a mark jumps to its block on the map.
- Command marks never include the command text, only that a command ran.

## Limits (see BACKLOG)
- **Per server instance**: fine locally; deployed across instances needs the shared queue (B2).
- **Draft blocks (L1)**: a folder an agent writes to that no scanned node cites (at most 8, first two segments under `services/`, `packages/` etc., else the top folder) appears as a dashed-state "unknown" block with no links, glowing while the agent works, and disappears after the 2-minute window. Root-level files never make one. It is a view-only hint: it is not stored, not scanned, and has no edges until the next scan. Selecting it still opens the normal drawer, and the edit/hide controls there do nothing useful for it yet.
- Verified against a real Claude Code session (2026-12-16): `SessionStart`, `SubagentStart/Stop`, `PostToolUse` and `SessionEnd` payloads carry `session_id`, `hook_event_name`, `tool_name`, `tool_input.file_path` (absolute), and, inside a subagent, `agent_id` + `agent_type`, as the hook expects. The hook's POST to a running server was exercised end to end (202, roster shows `main` and a `general-purpose` subagent). The harness also emits a `SubagentHandback` pseudo-tool, which the hook drops.
