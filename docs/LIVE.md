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

## Limits (see BACKLOG)
- **Per server instance**: fine locally; deployed across instances needs the shared queue (B2).
- **Draft blocks (L1)**: a folder an agent writes to that no scanned node cites (at most 8, first two segments under `services/`, `packages/` etc., else the top folder) appears as a dashed-state "unknown" block with no links, glowing while the agent works, and disappears after the 2-minute window. Root-level files never make one. It is a view-only hint: it is not stored, not scanned, and has no edges until the next scan. Selecting it still opens the normal drawer, and the edit/hide controls there do nothing useful for it yet.
- Verified against a real Claude Code session (2026-12-16): `SessionStart`, `SubagentStart/Stop`, `PostToolUse` and `SessionEnd` payloads carry `session_id`, `hook_event_name`, `tool_name`, `tool_input.file_path` (absolute), and, inside a subagent, `agent_id` + `agent_type`, as the hook expects. The hook's POST to a running server was exercised end to end (202, roster shows `main` and a `general-purpose` subagent). The harness also emits a `SubagentHandback` pseudo-tool, which the hook drops.
