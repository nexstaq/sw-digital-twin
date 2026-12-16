#!/usr/bin/env node
// L0: Claude Code hook -> sw-digital-twin live feed. Zero dependencies. Reads ONE hook payload on stdin, reduces it
// to { session, kind, agent, tool, op, path, label?, spawns? } (never file contents, prompts or tool output) and POSTs it.
// `label` is only ever a short description the caller gave a subagent, or a skill's name: one line, 80 characters, never the prompt.
// It must never slow down or break Claude: short timeout, every failure swallowed, always exits 0.
//
// Config (env wins over the file): TWIN_URL, TWIN_REPO ("owner/name"), TWIN_TOKEN, or ~/.sw-twin-live.json
// { "url": "http://localhost:3000", "repo": "owner/name", "token": "…" }
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, isAbsolute, sep } from "node:path";

const OPS = { Read: "read", Glob: "read", Grep: "read", Write: "write", Edit: "edit", MultiEdit: "edit", NotebookEdit: "edit", Bash: "run" };

const oneLine = (v) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) : "");
/** The id of the subagent a spawn call started, as the tool's result states it ("agentId: abc123"). */
function spawnedId(resp) {
  const text = typeof resp === "string" ? resp : JSON.stringify(resp ?? "");
  return /agentId:?\s*"?([A-Za-z0-9_-]{6,80})/.exec(text)?.[1];
}

export function reduce(p, projectDir) {
  const session = String(p.session_id ?? "").slice(0, 80);
  if (!session) return null;
  const agent = p.agent_type ? String(p.agent_type).slice(0, 60) : undefined;
  const agentId = p.agent_id ? String(p.agent_id).slice(0, 80) : undefined;
  switch (p.hook_event_name) {
    case "SessionStart": return { session, kind: "session_start", agent: "main" };
    case "SessionEnd": return { session, kind: "session_end" };
    case "SubagentStart": return { session, kind: "subagent_start", agent: agent ?? "subagent", agentId };
    case "SubagentStop": return { session, kind: "subagent_stop", agent: agent ?? "subagent", agentId };
    case "PostToolUse": {
      const tool = String(p.tool_name ?? "").slice(0, 40);
      if (!tool || tool === "SubagentHandback") return null; // the harness's own hand-back, not work the agent did
      const raw = p.tool_input?.file_path ?? p.tool_input?.notebook_path;
      let path;
      if (typeof raw === "string" && raw) {
        const rel = isAbsolute(raw) ? relative(projectDir, raw) : raw;
        // outside the project: say nothing about it rather than leak an unrelated path
        if (rel && !rel.startsWith("..") && !isAbsolute(rel)) path = rel.split(sep).join("/");
      }
      const ev = { session, kind: "tool", agent: agent ?? "main", agentId, tool, op: OPS[tool] ?? "other", path };
      if (tool === "Agent" || tool === "Task") { // a spawn: keep the description (3-5 words by convention), never the prompt
        const label = oneLine(p.tool_input?.description);
        if (label) ev.label = label;
        const id = spawnedId(p.tool_response);
        if (id) ev.spawns = id;
      } else if (tool === "Skill") { const label = oneLine(p.tool_input?.skill); if (label) ev.label = label; }
      return ev;
    }
    default: return null;
  }
}

/** env wins, then this project's own .claude/sw-twin-live.json (one repo per project, set up by sw-twin-connect), then ~/.sw-twin-live.json (one machine-wide repo). */
export function config(projectDir) {
  const read = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
  const file = (projectDir && read(join(projectDir, ".claude", "sw-twin-live.json"))) || read(join(homedir(), ".sw-twin-live.json")) || {};
  return { url: process.env.TWIN_URL ?? file.url, repo: process.env.TWIN_REPO ?? file.repo, token: process.env.TWIN_TOKEN ?? file.token };
}

async function main() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const ev = reduce(payload, process.env.CLAUDE_PROJECT_DIR || payload.cwd || process.cwd());
  const { url, repo, token } = config(process.env.CLAUDE_PROJECT_DIR || payload.cwd || process.cwd());
  if (!ev || !url || !repo || !token) return;
  for (const k of Object.keys(ev)) if (ev[k] === undefined) delete ev[k];
  await fetch(`${url.replace(/\/$/, "")}/api/live/events?repo=${encodeURIComponent(repo)}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(ev),
    signal: AbortSignal.timeout(1500),
  });
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(() => {}).finally(() => process.exit(0));
